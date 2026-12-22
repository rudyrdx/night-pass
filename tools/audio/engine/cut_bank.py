"""Cut the engine grain bank from the tracked segments.

    cut_bank.py <work dir>     reads <work dir>/segments.pkl, writes public/assets/audio/engine/

Every grain is 2 to 4 whole engine cycles, starts at the same crank angle, and is resampled so that it
turns at one constant speed. Its rpm is therefore exact: cycles * 120 * 48000 / length.
"""
import json
import pickle
import sys
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy.ndimage import gaussian_filter1d

import checks
from common import OUT, SR, load, source
from downmix import fold
from phase import Oversampled

GUARD = 16  # real samples kept on both sides of every grain, for the player's interpolation

SHORT_FALLS = ["fall_12", "fall_30", "fall_31", "fall_33", "fall_34", "fall_35"]
# Which segments feed which bank. "match" segments are free revs used only beyond the speeds reached in
# gear; they are first equalised and levelled to the in-gear grains where the two overlap.
BANKS = {
    "load": dict(main=["pull_9", "pull_15", "pull_27", "pull_54", "pull_94", "pull_98", "pull_120", "pull_42", "pull_45", "pull_31"],
                 match=["rev_5", "rev_7", "rev_7b", "rev_15b"], overlap=(5600, 6290), above=6250),
    "overrun": dict(main=["coast_21", "coast_40", "coast_70", "coast_109", "coast_134"],
                    match=["fall_5", "fall_7", "fall_8", "fall_16", "fall_26", *SHORT_FALLS], overlap=(4700, 5700), above=5680, below=1800),
    "free": dict(main=["fall_5", "fall_7", "fall_8", "fall_16", "fall_26", *SHORT_FALLS], match=[], overlap=None, above=None),
}
IDLE = ["idle_a", "idle_b", "settle_10", "settle_18"]  # closed throttle, shared by all banks
LIMITS = {"pull_9": (0, 1750), "pull_54": (1350, 9999)}  # rpm range used from a segment
TOP = 7000
CLIP = 0.97  # a grain whose source touches this is not used

START = ("141240", 24.33, 28.45, 25.15, 27.2)  # recording, cut from, cut to, engine catches, idle steady


def cycles_for(rpm, kind, bank):
    if bank == "idle":
        return 3 if rpm < 800 or rpm > 1000 else 2
    if kind == "free":
        return 2 if rpm < 2500 else 3
    return 2 if rpm < 1150 else 3 if rpm < 2600 else 4


_ov = {}


def cut(seg, c, n, x=None):
    """One grain of n cycles from cycle position c. x: other version of the segment's sound."""
    key = (seg["name"], id(x))
    if key not in _ov:
        _ov[key] = Oversampled(seg["x"] if x is None else x)
    am = seg["am"]
    a, b = am.sample_of(c), am.sample_of(c + n)
    L = int(round(b - a))
    y = _ov[key].at(am.sample_of(c + np.arange(-GUARD, L + GUARD) * n / L))
    core = y[GUARD:-GUARD]
    return dict(rpm=n * 120 * SR / L, cycles=n, y=y, seg=seg["name"], c=c, t=a / SR + seg["t0"], dur=L / SR,
                db=10 * np.log10(np.mean(core ** 2) + 1e-12), hnr=hnr(core, n), coh=0.0)


def candidates(seg):
    """Every possible grain of a segment, one per cycle boundary. With the throttle closed and few revs
    the two halves of a cycle sound alike and the engine passes each speed in about one cycle, so grains
    may start half a cycle apart there; `agree` then turns them all onto the same crank angle."""
    am = seg["am"]
    lo, hi = LIMITS.get(seg["name"], (0, 9999))
    out = []
    for c in np.arange(np.ceil(seg["ca"]), np.floor(seg["cb"]) - 1, 0.5):
        if c % 1 and (seg["bank"] != "overrun" or am.rpm_at(c + 1, 2) > 2500):
            continue
        n = cycles_for(am.rpm_at(c + 1, 2), seg["kind"], seg["bank"])
        if c + n > seg["cb"]:
            continue
        g = cut(seg, c, n)
        if lo <= g["rpm"] <= min(hi, TOP):
            out.append(g)
    return out


HMAX = 48
H = np.arange(1, HMAX + 1)


def vector(g):
    """Complex strength of the first 48 half-orders of a grain."""
    y = g["y"][GUARD:-GUARD]
    return np.fft.rfft(y)[g["cycles"] * H] / len(y)


def agree(pool, segs, rounds=16):
    """Turn every grain (move its start) until it agrees with the grains of similar rpm, then score
    how well it does: coh = 1 is the same waveform as its neighbours, 0 unrelated."""
    rpm = np.array([g["rpm"] for g in pool])
    C = np.array([vector(g) for g in pool])
    C /= np.sqrt((np.abs(C) ** 2).sum(1, keepdims=True))
    K = np.exp(-0.5 * ((rpm[:, None] / rpm[None] - 1) / 0.012) ** 2)
    # the overlapping neighbours of a grain in its own recording always agree with it: give them less say
    name = np.array([g["seg"] for g in pool])
    c0 = np.array([g["c"] for g in pool])
    K[(name[:, None] == name[None]) & (np.abs(c0[:, None] - c0[None]) < 4)] *= 0.15
    np.fill_diagonal(K, 0)
    K /= K.sum(1, keepdims=True)
    W = 1 / (np.sqrt((np.abs(C) ** 2).mean(0)) + 1e-6) ** 0.5
    grid = np.linspace(-0.5, 0.5, 720, endpoint=False)
    E = np.exp(2j * np.pi * H[:, None] * grid[None])
    total = np.zeros(len(pool))
    start = None
    for r in range(rounds):
        T = K @ C
        if start is None:
            start = score_of(C, T)
        X = np.real((C * np.conj(T) * W) @ E)
        lag = grid[X.argmax(1)]
        lag[(np.arange(len(pool)) + r) % 2 == 0] = 0  # move half of them at a time, so that pairs cannot swap
        C = C * np.exp(2j * np.pi * H[None] * lag[:, None])
        total += lag
    coh = score_of(C, K @ C)
    print(f"  agreement between grains of similar rpm: {start.mean():.2f} before, {coh.mean():.2f} after")
    for g, v, q, l in zip(pool, C, coh, total):
        g["v"], g["coh"], g["turn"] = v, float(q), float((l + 0.5) % 1.0 - 0.5)
    return pool


def score_of(C, T):
    return np.real(C * np.conj(T)).sum(1) / np.sqrt((np.abs(C) ** 2).sum(1) * (np.abs(T) ** 2).sum(1) + 1e-20)


def firing_offset(load, closed):
    """Smooth turn against rpm that puts the firing pulses of the closed-throttle grains on top of the
    open-throttle ones, so that blending the two never cancels the firing line."""
    grid = np.arange(700, TOP, 50.0)

    def line(pool):
        r = np.array([g["rpm"] for g in pool])
        v = np.array([g["v"][3] for g in pool])  # half-order 4 = firing order
        w = np.exp(-0.5 * ((grid[:, None] / r[None] - 1) / 0.02) ** 2) + 1e-12
        return (w * v[None]).sum(1) / w.sum(1)

    X = line(closed) * np.conj(line(load))
    X = gaussian_filter1d(X.real, 2.0) + 1j * gaussian_filter1d(X.imag, 2.0)
    turn = gaussian_filter1d(np.unwrap(np.angle(X)) / (2 * np.pi * 4), 2.0)
    print("  closed-throttle grains turned by", np.round(turn[::12] * 720).astype(int).tolist(), "degrees along the rev range")
    return lambda rpm: np.interp(rpm, grid, turn)

def hnr(y, n):
    """Harmonic-to-noise ratio in dB, 20-2000 Hz: how alike neighbouring cycles of the grain are. The band
    has to start below the firing line, which is at 26 Hz at idle."""
    Y = np.fft.rfft(y)
    f = np.fft.rfftfreq(len(y), 1 / SR)
    Y[(f < 20) | (f > 2000)] = 0
    y = np.fft.irfft(Y, len(y))
    k = len(y) // n
    a, b = y[:k * (n - 1)], y[k:k * n]
    r = np.clip((a @ b) / np.sqrt((a @ a) * (b @ b) + 1e-20), 0.05, 0.995)
    return float(10 * np.log10(r / (1 - r)))


THIRDS = 1000 * 2.0 ** (np.arange(-14, 14) / 3)  # 40 Hz .. 16 kHz


def spectrum(grains):
    """Mean level per third octave, dB."""
    P = np.zeros(len(THIRDS))
    for g in grains:
        y = g["y"]
        p = np.abs(np.fft.rfft(y * np.hanning(len(y)))) ** 2 / len(y) ** 2
        f = np.fft.rfftfreq(len(y), 1 / SR)
        for i, c in enumerate(THIRDS):
            m = (f >= c * 2 ** (-1 / 4)) & (f < c * 2 ** (1 / 4))
            P[i] += p[m].mean() if m.any() else 0
    return 10 * np.log10(P / len(grains) + 1e-15)


def equalise(x, gain_db):
    n = len(x)
    nf = int(2 ** np.ceil(np.log2(n + 8192)))
    f = np.fft.rfftfreq(nf, 1 / SR)
    g = np.interp(np.log2(np.maximum(f, 20)), np.log2(THIRDS), gain_db)
    return np.fft.irfft(np.fft.rfft(x, nf) * 10 ** (g / 20), nf)[:n]


def curve(rpm, db, sigma=70.0):
    """Smooth level against rpm."""
    grid = np.arange(500, 7600, 10.0)
    w = np.exp(-0.5 * ((grid[:, None] - rpm[None]) / sigma) ** 2) + 1e-30
    return grid, (w * db[None]).sum(1) / w.sum(1)


def hiss(g):
    """Share of the grain above 1 kHz, dB. Where the firing line cancels at the microphone this jumps, and
    a player that levels every grain to the same loudness would turn it into a puff of noise."""
    y = g["y"][GUARD:-GUARD]
    p = np.abs(np.fft.rfft(y * np.hanning(len(y)))) ** 2
    f = np.fft.rfftfreq(len(y), 1 / SR)
    return 10 * np.log10(p[(f > 1000) & (f < 6000)].sum() / p[f <= 6000].sum())


def mark_hiss(cands):
    r, h = np.array([g["rpm"] for g in cands]), np.array([hiss(g) for g in cands])
    for g, a, b in zip(cands, r, h):
        g["over"] = float(b - np.median(h[np.abs(r / a - 1) < 0.10]))


def prune(gs, widest=125.0):
    """Drop grains that are noise more than engine (hnr below 0 dB) or have 2.5 dB more hiss than is
    normal around their rpm, worst first. A grain stays if dropping it would leave a hole: wider than
    `widest` rpm or 6 %, or, for the hissy ones, fewer than 6 grains within 4 %."""
    gs = sorted(gs, key=lambda g: g["rpm"])

    def hole_without(g, rest):
        r = np.array([q["rpm"] for q in rest])
        i = np.searchsorted(r, g["rpm"])
        return not 0 < i < len(r) or r[i] - r[i - 1] > min(widest, 0.06 * r[i - 1])

    for g in sorted(gs, key=lambda g: g["hnr"]):
        if g["hnr"] >= 0:
            break
        rest = [q for q in gs if q is not g]
        clean = any(q["hnr"] >= 0 and abs(q["rpm"] / g["rpm"] - 1) < 0.06 for q in rest)
        if clean and not hole_without(g, rest):
            gs = rest
    for g in sorted([g for g in gs if g["over"] > 2.5], key=lambda g: -g["over"]):
        rest = [q for q in gs if q is not g]
        r = np.array([q["rpm"] for q in rest])
        if not hole_without(g, rest) and (np.abs(r / g["rpm"] - 1) < .04).sum() >= 6:
            gs = rest
    return gs

def pick(cands, lo, hi, fine=0.0055):
    """Thin the candidates to an even spread: per small rpm step, the grain that is cleanest and agrees
    best with its neighbours, preferring sound that no chosen grain already contains."""
    chosen = []
    used = {}
    last = []
    edges = [lo]
    while edges[-1] < hi:
        r = edges[-1]
        edges.append(r + (6.0 if r < 1800 else max(6.0, r * fine)))
    for a, b in zip(edges[:-1], edges[1:]):
        best, score = None, -1e9
        for g in cands:
            if not a <= g["rpm"] < b:
                continue
            s = min(g["hnr"], 12.0) + 14.0 * g["coh"] - 3.0 * max(0.0, g["over"])
            s -= 2.0 * last[-3:].count(g["seg"])  # mix the source recordings instead of switching at one rpm
            for t, d in used.get(g["seg"], []):
                ov = min(t + d, g["t"] + g["dur"]) - max(t, g["t"])
                if ov > 0:
                    s -= 4.0 * ov / g["dur"]
            if s > score:
                best, score = g, s
        if best is not None:
            chosen.append(best)
            last.append(best["seg"])
            used.setdefault(best["seg"], []).append((best["t"], best["dur"]))
    return chosen


def main(work):
    segs = pickle.load(open(Path(work) / "segments.pkl", "rb"))
    bad, caught, tested = checks.check(segs, verbose=False)
    if caught != tested:
        sys.exit("the octave check no longer catches wrong labels; run checks.py")
    by = {s["name"]: s for s in segs if s["name"] not in bad}
    if bad:
        print("left out, rpm not proven:", ", ".join(bad))

    raw_files = {k: load(source(k)[0])[:, 1] for k in ("141240", "141245")}  # the capsule in use
    names = lambda key: dict.fromkeys(n for b in key for n in BANKS[b]["main"] + BANKS[b]["match"] if n in by)
    print("open throttle")
    opened = agree([g for n in names(["load"]) for g in candidates(by[n])], by)
    print("closed throttle")
    closed = agree([g for n in list(names(["overrun", "free"])) + [i for i in IDLE if i in by] for g in candidates(by[n])], by)
    offset = firing_offset(opened, closed)
    pools = {}
    for g in opened + closed:
        if g["seg"] not in names(["load"]):
            g["turn"] -= float(offset(g["rpm"]))
        pools.setdefault(g["seg"], []).append(g)

    def final(g, x=None):
        """Cut the grain again from its turned start. A turn can only move it within the segment."""
        seg = by[g["seg"]]
        c = g["c"] + g["turn"]
        if c < seg["ca"] - 0.5 or c + g["cycles"] > seg["cb"] + 0.5:
            c += 1 if c < seg["ca"] else -1
        out = dict(cut(seg, c, g["cycles"], x), coh=g["coh"])
        i = int(out["t"] * SR)
        out["peak"] = float(np.abs(raw_files[seg["file"]][i:i + int(out["dur"] * SR)]).max())
        return out

    idle = [final(g) for n in IDLE for g in pools.get(n, [])[::2]]
    banks = {}
    for bank, cfg in BANKS.items():
        main_g = [final(g) for n in cfg["main"] if n in by for g in pools[n]]
        extra = []
        if cfg["match"]:
            match = [n for n in cfg["match"] if n in by]
            lo, hi = cfg["overlap"]
            ref = spectrum([g for g in main_g if lo <= g["rpm"] <= hi])
            raw = spectrum([g for n in match for g in pools[n] if lo <= g["rpm"] <= hi])
            eq = np.clip(gaussian_filter1d(ref - raw, 1.0), -9, 9)
            eq[THIRDS < 80] = eq[THIRDS >= 80][0]  # below that the in-gear sound is road, not engine
            print(f"{bank}: free revs equalised to in-gear sound, dB per third octave "
                  f"{THIRDS[0]:.0f}-{THIRDS[-1]:.0f} Hz:", np.round(eq).astype(int).tolist())
            for n in match:
                x = equalise(by[n]["x"], eq)
                extra += [final(g, x) for g in pools[n] if g["rpm"] > cfg["above"]]
                # low down, in-gear coasting and standing coast-downs sound alike: no equaliser there
                extra += [final(g) for g in pools[n] if g["rpm"] < cfg.get("below", 0)]
        allg = main_g + extra
        r, d = np.array([g["rpm"] for g in allg]), np.array([g["db"] for g in allg])
        grid, lev = curve(r, d)
        near = np.abs(d - np.interp(r, grid, lev)) < np.where(r < 2500, 8, 5)
        allg = [g for g, ok in zip(allg, near) if ok]
        grid, lev = curve(r[near], d[near])
        first = min(g["rpm"] for g in allg)
        mark_hiss(allg)
        clipped = [g for g in allg if g["peak"] > CLIP]
        allg = [g for g in allg if g["peak"] <= CLIP]
        chosen = pick(allg, 700, TOP + 1, {"free": 0.002, "overrun": 0.004, "load": 0.0055}[bank])
        n = len(chosen)
        chosen = prune(chosen)
        print(f"{bank}: {len(clipped)} candidates skipped for clipping; {n - len(chosen)} noisy grains dropped, "
              f"{sum(g['hnr'] < 0 for g in chosen)} below 0 dB remain, most hiss left {max(g['over'] for g in chosen):.1f} dB over normal")
        idle_here = [dict(g) for g in idle if g["rpm"] < max(first, 860)]
        idle_db = np.mean([g["db"] for g in idle_here])
        for g in chosen:
            g["to"] = float(np.interp(g["rpm"], grid, lev))
        for g in idle_here:
            g["to"] = float(idle_db)
        banks[bank] = sorted(idle_here + chosen, key=lambda g: g["rpm"])
    # do the firing pulses of the two driving banks land together? 1 = always, -1 = they cancel
    def firing(gs, r):
        return sum(np.exp(-0.5 * ((g["rpm"] / r - 1) / 0.03) ** 2) * vector(g)[3] / 10 ** (g["db"] / 20) for g in gs)

    agree_at = {r: float(np.cos(np.angle(firing(banks["load"], r) * np.conj(firing(banks["overrun"], r))))) for r in range(1000, 6501, 500)}
    print("firing pulses of load and overrun in step (1 = yes, -1 = cancel):", {r: round(v, 2) for r, v in agree_at.items()})

    # one common scale, so the three files keep their natural levels against each other
    peak = max(np.abs(g["y"]).max() * 10 ** ((g["to"] - g["db"]) / 20) for b in banks.values() for g in b)
    scale = 0.97 / peak
    OUT.mkdir(parents=True, exist_ok=True)
    meta = []
    ranges = {}
    for bank, gs in banks.items():
        parts, at = [], 0
        for g in gs:
            y = g["y"] * 10 ** ((g["to"] - g["db"]) / 20) * scale
            core = y[GUARD:-GUARD]
            meta.append(dict(bank=bank, rpm=round(g["rpm"], 2), offset=at + GUARD, length=len(core), cycles=int(g["cycles"]),
                             rms=round(float(np.sqrt(np.mean(core ** 2))), 5), hnr=round(g["hnr"], 1), match=round(g["coh"], 2), seg=g["seg"], t=round(g["t"], 3)))
            parts.append(y)
            at += len(y)
        x = np.concatenate(parts)
        sf.write(OUT / f"{bank}.wav", np.round(x * 32767).astype(np.int16), SR, subtype="PCM_16")
        rp = np.array([g["rpm"] for g in gs])
        ranges[bank] = [round(float(rp[0])), round(float(rp[-1]))]
        in4 = np.array([(np.abs(rp / q - 1) <= .04).sum() for q in np.arange(800, 6501, 10)])
        few = np.arange(800, 6501, 10)[in4 < 6]
        print(f"         fewer than 6 grains within 4 % at {len(few)} of {len(in4)} speeds" + (f", {few.min()}-{few.max()} rpm" if len(few) else ""))
        print(f"{bank:8s} {len(gs):4d} grains  {rp[0]:.0f}-{rp[-1]:.0f} rpm  widest gap {np.diff(rp).max():.0f} rpm "
              f"at {rp[np.diff(rp).argmax()]:.0f}  {len(x)/SR:.1f} s  {2*len(x)/1e6:.1f} MB")

    # start-up, straight from the recording
    rec, a, b, catch, steady = START
    st = load(source(rec)[0])[int(a * SR):int(b * SR)].astype(np.float64)
    y = fold(st)
    n0, n1 = int(0.01 * SR), int(0.35 * SR)
    y[:n0] *= np.linspace(0, 1, n0)
    y[-n1:] *= np.cos(np.linspace(0, np.pi / 2, n1)) ** 2
    y *= min(scale, 0.97 / np.abs(y).max())
    sf.write(OUT / "start.wav", np.round(y * 32767).astype(np.int16), SR, subtype="PCM_16")

    credits = [
        dict(title="Renault 19 underhood acceleration", author="lovretta", source="https://freesound.org/people/lovretta/sounds/141240/",
             licence="CC0 1.0", changes="rpm-tracked, one microphone channel kept, low-frequency road rumble reduced, cut into engine-cycle grains, levelled; engine start cut out",
             preview=source("141240")[1]),
        dict(title="Reault 19 driving 2", author="lovretta", source="https://freesound.org/people/lovretta/sounds/141245/",
             licence="CC0 1.0", changes="rpm-tracked, one microphone channel kept, low-frequency road rumble reduced, cut into engine-cycle grains, levelled",
             preview=source("141245")[1]),
    ]
    in_gear = {b: round(max(g["rpm"] for g in gs if by[g["seg"]]["kind"] == "gear")) for b, gs in banks.items() if b != "free"}
    doc = dict(sampleRate=SR, cylinders=4, source=credits,
               files=dict(load="load.wav", overrun="overrun.wav", free="free.wav", start="start.wav"),
               range=ranges, idleRpm=round(float(np.median([g["rpm"] for g in idle]))),
               topRecordedInGear=in_gear,
               notes={f"loadAbove{in_gear['load']}": "standstill revs with the throttle opening, equalised to the in-gear sound",
                      f"overrunAbove{in_gear['overrun']}": "standstill revs with the throttle closed, equalised to the in-gear sound",
                      "free": "throttle closed only: falling revs and warm idle"},
               startCatch=round(catch - a, 2), startIdle=round(steady - a, 2))
    head = json.dumps(doc, indent=2)
    lines = ",\n    ".join(json.dumps(m) for m in meta)
    (OUT / "bank.json").write_text(head[:-2] + ',\n  "grains": [\n    ' + lines + "\n  ]\n}\n", encoding="utf-8")


if __name__ == "__main__":
    main(sys.argv[1])
