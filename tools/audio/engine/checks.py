"""Checks that the rpm labels are right, before any grain is cut.

1. Continuity: consecutive 5 ms frames of a track never differ by more than 8 %.
2. Octave, by cylinder signature. With the throttle open the four cylinders differ, so the sound
   repeats after 720 degrees clearly better than after 360, and no better after 1440 than after 720.
   A label twice or half the truth breaks one of the two rules. (Same question as: are the harmonics
   spaced half an engine order apart?) Every pull in gear has to pass this on its own.
3. Octave, by connection. With the throttle closed the cylinders sound alike, so rule 2 cannot decide.
   Those segments must connect in time, at a believable rate of change, to a segment that is already
   proven. The free revs start from the author's own figure: "Throttle blips up to 7000 RPM".
   Short coast-downs without such a neighbour must have the waveform of the proven closed-throttle
   segments at the same rpm. With the label doubled or halved they must not.
4. Rule 2 is itself tested by feeding it every pull with the label doubled and halved.

`python checks.py <work dir>` prints a table and exits 1 on any failure.
"""
import pickle
import sys
from pathlib import Path

import numpy as np

from common import SR, load, source
from phase import Oversampled

MAX_STEP = 0.08
MARGIN = 0.05
# (segment, proven neighbour, fastest believable change of ln(rpm) per second between them)
IN_GEAR, FREE = 0.35, 2.0
LINKS = [("pull_9", "pull_15", IN_GEAR), ("coast_21", "pull_15", IN_GEAR), ("coast_40", "pull_31", IN_GEAR),
         ("coast_70", "pull_54", IN_GEAR), ("coast_109", "pull_98", IN_GEAR),
         ("coast_134", "pull_120", IN_GEAR),
         ("fall_7", "rev_7", FREE), ("rev_7b", "fall_7", FREE), ("fall_8", "rev_7b", FREE), ("fall_5", "rev_7", FREE),
         ("rev_5", "fall_5", FREE), ("rev_4a", "rev_5", 1.0), ("settle_10", "fall_8", FREE)]
# same warm idle in the same recording: must agree in speed with a proven one
SAME_IDLE = [("settle_18", "settle_10"), ("idle_a", "settle_10"), ("idle_b", "settle_10")]
LINKS2 = [("fall_26", "idle_b", FREE), ("fall_16", "settle_18", FREE), ("rev_15b", "fall_16", FREE), ("rev_15", "rev_15b", 1.0)]
STATED_PEAK = ("rev_7", 7000, 0.10)


def similarity(ovs, am, ca, cb, factor=1.0, n_ang=256):
    """Mean normalised correlation of the sound with itself 0.5, 1 and 2 labelled cycles later, both
    capsules together: the one that is weaker on the firing line hears the single cylinders better.
    factor 2 pretends that the engine turns twice as fast as labelled, 0.5 half as fast."""
    span = 1.0 / factor  # one pretended cycle, in tracked cycles
    ang = np.arange(ca, cb, 1.0 / n_ang)
    ys = []
    for ov in ovs:
        y = ov.at(am.sample_of(ang))
        # keep orders 0.5 to 16: enough to tell cylinders apart, below the noisy top
        Y = np.fft.rfft(y)
        f = np.fft.rfftfreq(len(y), 1.0 / n_ang)
        Y[(f < 0.4) | (f > 32)] = 0
        ys.append(np.fft.irfft(Y, len(y)))
    y = np.array(ys)
    out = []
    for k in (0.5, 1.0, 2.0):
        s = int(round(k * span * n_ang))
        w = 2 * n_ang
        r = []
        for i in range(0, y.shape[1] - s - w, w):
            a, b = y[:, i:i + w], y[:, i + s:i + s + w]
            r.append((a * b).sum() / np.sqrt((a * a).sum() * (b * b).sum() + 1e-20))
        out.append(np.mean(r) if r else np.nan)
    return np.array(out)

def verdict(r):
    half, one, two = r
    if np.isnan(r).any():
        return "too short"
    if two > one + MARGIN:
        return "label too high"
    if half > one - MARGIN:
        return "label too low"
    return "ok"


ALIKE = ["fall_12", "fall_30", "fall_31", "fall_33", "fall_34", "fall_35"]
H = np.arange(1, 33)


def harmonic_rows(s, factor=1.0):
    """(rpm, unit vectors of the first 32 half-orders) once per cycle, the label multiplied by factor."""
    ov, am = Oversampled(s["raw"]), s["am"]
    span = 2.0 / factor
    out, rpm = [], []
    for c in np.arange(s["ca"], s["cb"] - span, 0.5):
        y = ov.at(am.sample_of(c + np.arange(1024) / 1024 * span)) * np.hanning(1024)
        v = np.fft.rfft(y)[2 * H]
        out.append(v / np.sqrt((np.abs(v) ** 2).sum()))
        rpm.append(am.rpm_at(c + span / 2, span) * factor)
    return np.array(rpm), np.array(out)


def alikeness(s, ref, factor=1.0):
    """Best match, over all crank turns, of each cycle to the average proven waveform at the labelled rpm."""
    r, V = harmonic_rows(s, factor)
    rr, R = ref
    E = np.exp(2j * np.pi * H[:, None] * np.arange(360)[None] / 360)
    got = []
    for a, v in zip(r, V):
        near = np.argsort(np.abs(rr / a - 1))[:12]
        near = near[np.abs(rr[near] / a - 1) < 0.06]
        if len(near):
            got.append(np.mean([np.real((v * np.conj(q)) @ E).max() for q in R[near]]))
    return float(np.median(got)) if got else 0.0


def ends(s):
    """(first second, rpm there, last second, rpm there) of a segment."""
    am = s["am"]
    a, b = am.sample_of(s["ca"]) / SR + s["t0"], am.sample_of(s["cb"]) / SR + s["t0"]
    return a, float(am.rpm_at(s["ca"] + .25, .5)), b, float(am.rpm_at(s["cb"] - .25, .5))


def check(segs, verbose=True):
    by = {s["name"]: s for s in segs}
    files = {k: load(source(k)[0]) for k in ("141240", "141245")}
    proof, bad = {}, []
    caught, tested = {2.0: 0, 0.5: 0}, {2.0: 0, 0.5: 0}
    say = print if verbose else (lambda *_: None)
    for s in segs:
        am = s["am"]
        t = np.arange(am.sample_of(s["ca"]), am.sample_of(s["cb"]), 0.005 * SR)
        rpm = am.rpm_at(np.interp(t, am.pos, am.cyc), 0.5)
        s["step"] = float(np.abs(np.diff(np.log(rpm))).max())
        s["span"] = (float(rpm.min()), float(rpm.max()))
        if s["bank"] == "load" and s["kind"] == "gear" and s["name"] != "pull_9":
            i = int(s["t0"] * SR)
            ov = [Oversampled(files[s["file"]][i:i + len(s["raw"]), ch].astype(np.float64)) for ch in (0, 1)]
            r = similarity(ov, am, s["ca"], s["cb"])
            v = verdict(r)
            if v == "ok":
                proof[s["name"]] = "signature: repeats at 360/720/1440 deg %.2f %.2f %.2f" % tuple(r)
            else:
                say(f"{s['name']}: {v}, {r}")
            for fac in (2.0, 0.5):
                tested[fac] += 1
                caught[fac] += verdict(similarity(ov, am, s["ca"], s["cb"], fac)) not in ("ok", "too short")
    n, want, tol = STATED_PEAK
    peak = by[n]["span"][1]
    if abs(peak / want - 1) <= tol:
        proof[n] = f"peak {peak:.0f} rpm against the author's {want}"

    def link(a, b, rate):
        if b not in proof:
            return
        x, y = ends(by[a]), ends(by[b])
        first, second = (x, y) if x[0] < y[0] else (y, x)
        gap = second[0] - first[2]
        change = abs(np.log(second[1] / first[3]))
        limit = rate * max(gap, 0) + 0.05
        # a link proves nothing if the limit would let an octave through
        if limit < 0.6 and change <= limit:
            proof[a] = f"connects to {b}: {first[3]:.0f} -> {second[1]:.0f} rpm across {gap:.2f} s"
        else:
            say(f"{a}: no link to {b}, change {change:.2f} against limit {limit:.2f} over {gap:.2f} s")

    for l in LINKS:
        link(*l)
    for a, b in SAME_IDLE:
        if b in proof:
            x, y = np.median(by[a]["rpm"]), np.median(by[b]["rpm"])
            if abs(x / y - 1) < 0.1:
                proof[a] = f"same warm idle as {b}: {x:.0f} against {y:.0f} rpm"
    for l in LINKS2:
        link(*l)
    known = [harmonic_rows(s) for s in segs if s["name"] in proof and s["bank"] != "load"]
    known = np.concatenate([k[0] for k in known]), np.concatenate([k[1] for k in known])
    for n in ALIKE:
        if n in by:
            q = [alikeness(by[n], known, fac) for fac in (1.0, 2.0, 0.5)]
            if q[0] > 0.7 and q[0] > max(q[1:]) + 0.1:
                proof[n] = "waveform as proven segments: %.2f (label doubled %.2f, halved %.2f)" % tuple(q)
            else:
                say(f"{n}: waveform match {q[0]:.2f}, doubled {q[1]:.2f}, halved {q[2]:.2f}: not decisive")
    for s in segs:
        ok = s["name"] in proof and s["step"] <= MAX_STEP
        if not ok:
            bad.append(s["name"])
        say(f"{s['name']:10s} {s['span'][0]:5.0f}-{s['span'][1]:5.0f} rpm  max 5 ms step {100*s['step']:4.1f} %  "
            f"{proof.get(s['name'], 'NOT PROVEN')}{'' if ok else '   <-- FAIL'}")
    say(f"pulls with the label doubled on purpose: {caught[2.0]}/{tested[2.0]} caught; halved: {caught[0.5]}/{tested[0.5]} caught")
    return bad, caught, tested

if __name__ == "__main__":
    segs = pickle.load(open(Path(sys.argv[1]) / "segments.pkl", "rb"))
    bad, caught, tested = check(segs)
    if bad:
        print("FAILED:", ", ".join(bad))
    sys.exit(1 if bad or caught != tested else 0)
