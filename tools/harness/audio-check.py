"""Checks a WAV that the audio module rendered offline. See README.md.

  tools/.venv/Scripts/python.exe tools/harness/audio-check.py drive.wav --trace drive.json --png drive.png
  ... --self-test          prove that each check catches the fault it is for

The trace says what the engine was doing:
  JSON  {"rpmTrace": [[seconds, rpm], ...], "cylinders": 4}   as tests/audio/render.mjs writes it;
        "trace" as the name, {"t": .., "rpm": ..} as the points, or just the list also work
  CSV   a header line with t,rpm

Options: --cylinders 4   --out report.json
         --no-engine   there is no engine in this file: skip the pitch check
         --mix         the sound has natural ticks in it (rain, stones, impacts): list clicks, do not fail on them
Exit code: 0 passed, 1 a check failed, 2 could not run.
"""
import argparse
import csv
import json
import sys

import numpy as np
from scipy import linalg, signal

# Limits. A real engine recording is noisy, so the pitch limit is a quarter tone.
MAX_PITCH_CENTS = 50
# Measured on the self-test's engine: its own pulses reach 1.6 times the usual one and 4.3 spreads;
# the least visible of the planted clicks (a step of 0.08 under pulses of 0.3) 2.4 times and 7.0.
CLICK_RATIO = 2.0
CLICK_SPREADS = 6
MIN_NOTE = 0.4  # strength of the note at the expected pitch against the strongest at any pitch
MIN_TRACKED = 0.6


def load_trace(path):
    if path.lower().endswith(".csv"):
        with open(path, newline="") as f:
            rows = list(csv.DictReader(f))
        cylinders = None
    else:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        rows = data.get("rpmTrace", data.get("trace")) if isinstance(data, dict) else data
        if not rows:
            raise ValueError("no rpmTrace in the trace file")
        if not isinstance(rows[0], dict):
            rows = [{"t": r[0], "rpm": r[1]} for r in rows]
        cylinders = data.get("cylinders") if isinstance(data, dict) else None
    t = np.array([float(r["t"]) for r in rows])
    rpm = np.array([float(r["rpm"]) for r in rows])
    if len(t) < 2 or np.any(np.diff(t) <= 0):
        raise ValueError("the trace needs at least two points with rising times")
    return t, rpm, cylinders


# --- Clicks -------------------------------------------------------------------

def surprise(x, rate, order=24):
    """What each sample adds that the 24 before it did not predict.

    Tones and coloured noise are predictable, a jump is not, so this makes a
    click stand out that is far quieter than the sound it sits in.
    """
    n = int(0.05 * rate)
    out = np.zeros_like(x)
    padded = np.concatenate((np.zeros(order), x))
    for start in range(0, len(x), n):
        end = min(start + n, len(x))
        around = x[max(0, start - n // 2):end + n // 2]
        w = around * np.hanning(len(around))
        r = signal.fftconvolve(w, w[::-1])[len(w) - 1:len(w) + order]
        if r[0] < 1e-12:
            continue
        r[0] *= 1 + 1e-6
        a = linalg.solve_toeplitz(r[:-1], r[1:])
        # Column k of `past` is the signal k + 1 samples ago.
        past = np.lib.stride_tricks.sliding_window_view(padded[start:end + order - 1], order)[:, ::-1]
        out[start:end] = x[start:end] - past @ a
    return np.abs(out)


def find_clicks(x, rate, period):
    """Jumps in the waveform.

    An engine is a train of sharp pulses, so "sharp" alone proves nothing. Each
    firing period is compared with the 24 around it: the pulse is in all of them,
    a click is in one. `period` is the firing period in seconds at each sample
    (or one number), so this holds from idle to the limiter. A click that comes
    with every single firing cannot be told from the engine and is not found.
    """
    d = surprise(x, rate)
    period = np.broadcast_to(np.asarray(period, dtype=float), x.shape)
    edges, i = [0], 0
    while i < len(x):
        i += max(16, int(period[i] * rate))
        edges.append(min(i, len(x)))
    edges = np.unique(edges)
    if len(edges) < 26:
        return []
    peaks = np.maximum.reduceat(d, edges[:-1])
    around = np.lib.stride_tricks.sliding_window_view(np.pad(peaks, 12, mode="reflect"), 25)
    usual = np.median(around, axis=1)
    spread = 1.4826 * np.median(np.abs(around - usual[:, None]), axis=1)
    # Also loud enough to hear: 1/500 of full scale.
    hits = np.flatnonzero((peaks > usual + CLICK_SPREADS * spread) & (peaks > CLICK_RATIO * usual) & (peaks > 0.002))
    out = []
    for h in hits:
        at = edges[h] + int(np.argmax(d[edges[h]:edges[h + 1]]))
        if out and at - out[-1]["sample"] < 0.005 * rate:
            continue
        out.append({"sample": int(at), "t": round(float(at / rate), 4), "size": round(float(d[at]), 4),
                    "times_usual": round(float(peaks[h] / max(usual[h], 1e-9)), 1)})
    return out


def find_dropouts(x, rate):
    """Stretches of exact silence of 3 ms or more, with sound on both sides."""
    z = np.concatenate(([0], (x == 0).astype(int), [0]))
    starts, ends = np.flatnonzero(np.diff(z) == 1), np.flatnonzero(np.diff(z) == -1)
    return [{"t": round(a / rate, 4), "ms": round((b - a) / rate * 1000, 1)}
            for a, b in zip(starts, ends) if a > 0 and b < len(x) and b - a >= 0.003 * rate]


def find_clipping(channels, rate):
    runs = 0
    first = None
    for x in channels:
        hot = np.concatenate(([0], (np.abs(x) >= 0.9995).astype(int), [0]))
        a, b = np.flatnonzero(np.diff(hot) == 1), np.flatnonzero(np.diff(hot) == -1)
        long = a[(b - a) >= 3]
        runs += len(long)
        if len(long):
            first = min(first, long[0] / rate) if first is not None else long[0] / rate
    # Peaks between samples can clip in the sound card although no sample does.
    true_peak = max(np.max(np.abs(signal.resample_poly(x, 4, 1))) for x in channels)
    return {"runs": int(runs), "first_t": None if first is None else round(float(first), 3),
            "true_peak_db": round(20 * np.log10(max(true_peak, 1e-9)), 2)}


# --- Loudness (ITU-R BS.1770) -------------------------------------------------

def k_weight(x, rate):
    def biquad(kind, f0, q, gain=0.0):
        k = np.tan(np.pi * f0 / rate)
        if kind == "shelf":
            vh = 10 ** (gain / 20)
            vb = vh ** 0.4996667741545416
            a0 = 1 + k / q + k * k
            b = [(vh + vb * k / q + k * k) / a0, 2 * (k * k - vh) / a0, (vh - vb * k / q + k * k) / a0]
        else:
            a0 = 1 + k / q + k * k
            b = [1, -2, 1]
        return b, [1, 2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0]
    x = signal.lfilter(*biquad("shelf", 1681.974450955533, 0.7071752369554196, 3.999843853973347), x)
    return signal.lfilter(*biquad("high", 38.13547087602444, 0.5003270373238773), x)


def loudness(channels, rate):
    power = sum(k_weight(x, rate) ** 2 for x in channels)
    total = np.concatenate(([0], np.cumsum(power)))

    def windows(seconds, hop=0.1):
        n, h = int(seconds * rate), int(hop * rate)
        if len(power) < n:
            return np.array([]), np.array([])
        s = np.arange(0, len(power) - n + 1, h)
        return (s + n / 2) / rate, -0.691 + 10 * np.log10(np.maximum((total[s + n] - total[s]) / n, 1e-12))
    tm, m = windows(0.4)
    ts, st = windows(3.0)
    gated = m[m > -70]
    integrated = None
    if len(gated):
        e = 10 ** ((gated + 0.691) / 10)
        keep = e[gated > -0.691 + 10 * np.log10(e.mean()) - 10]
        integrated = -0.691 + 10 * np.log10(keep.mean())
    jump = {"db": 0.0, "t": None}
    if len(m) > 4:
        dm = np.abs(m[4:] - m[:-4])  # over 0.4 s, windows not overlapping
        dm[np.maximum(m[4:], m[:-4]) < -50] = 0
        jump = {"db": round(float(dm.max()), 1), "t": round(float(tm[4:][dm.argmax()]), 2)}
    r = lambda v: None if v is None else round(float(v), 1)
    return {"integrated_lufs": r(integrated), "momentary_max": r(m.max()) if len(m) else None,
            "momentary_min": r(m.min()) if len(m) else None, "biggest_change": jump,
            "over_time": [[round(float(a), 1), r(b)] for a, b in zip(ts[::10], st[::10])]}, (tm, m)


# --- Pitch --------------------------------------------------------------------

def engine_orders(x, rate, t, rpm, cylinders):
    """Compares the engine note with the rpm trace.

    The signal is resampled so that one unit of "time" is one crankshaft turn.
    Whatever follows the rpm then stands still in the spectrum, at its number of
    events per turn. A four-stroke engine fires cylinders/2 times per turn, so
    the note must sit at that order; its distance from there is the pitch error.
    """
    firing = cylinders / 2
    clock = np.arange(len(x)) / rate
    revs = np.concatenate(([0], np.cumsum(np.interp(clock, t, rpm) / 60)[:-1])) / rate
    per_rev = 64  # up to order 32
    if revs[-1] < 24:
        raise ValueError("the recording covers fewer than 24 turns of the engine")
    top = np.max(rpm) / 60 * per_rev / 2
    sos = signal.butter(8, min(0.99, 0.9 * top / (rate / 2)), output="sos")
    turned = np.interp(np.arange(0, revs[-1], 1 / per_rev), revs, signal.sosfiltfilt(sos, x))
    n = 16 * per_rev  # sixteen turns: 0.16 s at 6,000 rpm
    pad = 16
    f, frames, spec = signal.stft(turned, fs=per_rev, window="hann", nperseg=n, noverlap=n - 4 * per_rev, nfft=n * pad, boundary=None, padded=False)
    mag = np.abs(spec)
    at = np.interp(frames, revs, clock)

    # Which multiple of the expected frequency carries the note? Harmonics count too.
    ratios = np.geomspace(0.4, 2.5, 1200)
    score = np.zeros((len(ratios), mag.shape[1]))
    for h in (1, 2, 3):
        idx = np.clip(np.round(ratios * firing * h / f[1]).astype(int), 0, len(f) - 1)
        score += np.sqrt(mag[idx])
    # Within a semitone and a half: how far off, and is it a tone at all?
    near = np.abs(np.log2(ratios)) < 1.5 / 12
    best = ratios[near][score[near].argmax(axis=0)]
    cents = 1200 * np.log2(best)
    clear = score[near].max(axis=0) / np.maximum(np.median(score, axis=0), 1e-12)
    loud = mag.max(axis=0) > 1e-4
    ok = loud & (clear > 1.5)
    mean = (mag[:, loud] / np.maximum(mag[:, loud].max(axis=0), 1e-12)).mean(axis=1) if loud.any() else mag.mean(axis=1)
    overall = score[:, loud].mean(axis=1) if loud.any() else np.zeros(len(ratios))
    top_ratio = ratios[overall.argmax()] if loud.any() else None
    strongest = []
    for i in signal.find_peaks(mean, distance=int(0.3 / f[1]))[0]:
        if 0.3 < f[i] < 12:
            strongest.append((float(mean[i]), float(f[i])))
    strongest.sort(reverse=True)
    measured = np.abs(cents[ok])
    result = {
        "expected_order": firing,
        "frames": int(loud.sum()), "tracked_share": round(float(ok.sum() / max(loud.sum(), 1)), 3),
        "median_error_cents": round(float(np.median(cents[ok])), 1) if ok.any() else None,
        "p95_abs_error_cents": round(float(np.percentile(measured, 95)), 1) if ok.any() else None,
        "median_abs_error_cents": round(float(np.median(measured)), 1) if ok.any() else None,
        "median_error_hz": round(float(np.median((best[ok] - 1) * np.interp(at[ok], t, rpm) / 60 * firing)), 2) if ok.any() else None,
        "note_strength": round(float(overall[near].max() / max(overall.max(), 1e-12)), 2),
        "dominant_over_expected": None if top_ratio is None else round(float(top_ratio), 3),
        "strongest_orders": [{"order": round(o, 2), "level": round(v, 2)} for v, o in strongest[:6]],
    }
    if ok.any():
        w = int(np.argmax(np.where(ok, np.abs(cents), -1)))
        result["worst"] = {"t": round(float(at[w]), 2), "cents": round(float(cents[w]), 1)}
    return result, (at[ok], best[ok])


# --- Report -------------------------------------------------------------------

def analyse(channels, rate, trace=None, cylinders=4, engine=True, mix=False):
    channels = [np.asarray(c, dtype=float) for c in channels]
    mono = np.mean(channels, axis=0)
    if not np.all(np.isfinite(mono)):
        return {"passed": False, "failures": ["the file contains values that are not numbers"], "warnings": []}, {}
    clock = np.arange(len(mono)) / rate
    failures, warnings = [], []
    period = 0.02
    if trace is not None:
        t, rpm = trace
        period = 60 / np.maximum(np.interp(clock, t, rpm), 300) / (cylinders / 2)
    clicks = max((find_clicks(c, rate, period) for c in channels), key=len)
    dropouts = find_dropouts(mono, rate)
    clipping = find_clipping(channels, rate)
    loud, curve = loudness(channels, rate)
    r = {"seconds": round(len(mono) / rate, 2), "sample_rate": rate, "channels": len(channels),
         "clicks": {"count": len(clicks), "worst": sorted(clicks, key=lambda c: -c["size"])[:10]},
         "dropouts": dropouts[:10], "clipping": clipping, "loudness": loud,
         "dc_offset": round(float(mono.mean()), 4)}
    if np.max(np.abs(mono)) < 1e-4:
        failures.append("the file is silent")
    if clicks:
        (warnings if mix else failures).append(f"{len(clicks)} click(s), first at {min(c['t'] for c in clicks)} s")
    if dropouts:
        failures.append(f"{len(dropouts)} gap(s) of exact silence, first at {dropouts[0]['t']} s")
    if clipping["runs"]:
        failures.append(f"clips {clipping['runs']} time(s), first at {clipping['first_t']} s")
    elif clipping["true_peak_db"] > -0.1:
        warnings.append(f"peaks reach {clipping['true_peak_db']} dB between samples; leave 1 dB")
    if abs(r["dc_offset"]) > 0.02:
        warnings.append(f"constant offset of {r['dc_offset']}")
    if loud["biggest_change"]["db"] > 20:
        warnings.append(f"loudness jumps by {loud['biggest_change']['db']} dB near {loud['biggest_change']['t']} s")
    track = None
    if trace is not None and engine:
        if trace[0][-1] < clock[-1] - 0.5 or trace[0][0] > 0.5:
            warnings.append(f"the trace covers {trace[0][0]:.1f}-{trace[0][-1]:.1f} s of {clock[-1]:.1f} s")
        e, track = engine_orders(mono, rate, *trace, cylinders)
        r["engine"] = e
        if e["tracked_share"] < MIN_TRACKED:
            failures.append(f"no clear engine note at the expected pitch in {100 - e['tracked_share'] * 100:.0f}% of the sound (strongest at {e['dominant_over_expected']} times the expected frequency)")
        elif e["note_strength"] < MIN_NOTE:
            failures.append(f"the engine note sits at {e['dominant_over_expected']} times the expected firing frequency")
        elif e["median_abs_error_cents"] > MAX_PITCH_CENTS:
            failures.append(f"the engine note is off by {e['median_error_cents']} cents ({e['median_error_hz']} Hz) from the rpm trace")
        elif e["p95_abs_error_cents"] > 2 * MAX_PITCH_CENTS:
            warnings.append(f"the engine note strays up to {e['p95_abs_error_cents']} cents; worst at {e['worst']['t']} s")
    r["passed"], r["failures"], r["warnings"] = not failures, failures, warnings
    return r, {"mono": mono, "clicks": clicks, "track": track, "loudness": curve}


def draw(file, rate, r, extra, trace, cylinders):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    x = extra["mono"]
    fig, (a, b, c) = plt.subplots(3, 1, figsize=(16, 11), sharex=True, height_ratios=[4, 2, 1], layout="constrained")
    a.specgram(x + 1e-9, NFFT=4096, Fs=rate, noverlap=3072, cmap="magma", vmin=-130, vmax=-30)
    a.set(ylabel="frequency (Hz), low end", ylim=(0, 1200), title="PASS" if r["passed"] else "FAIL: " + "; ".join(r["failures"])[:170])
    b.specgram(x + 1e-9, NFFT=1024, Fs=rate, noverlap=512, cmap="magma", vmin=-130, vmax=-40)
    b.set(ylabel="frequency (Hz), all")
    if trace is not None:
        a.plot(trace[0], trace[1] / 60 * cylinders / 2, color="cyan", lw=1, ls="--", label="expected firing frequency")
        if extra["track"]:
            t, ratio = extra["track"]
            a.plot(t, ratio * np.interp(t, *trace) / 60 * cylinders / 2, ".", color="lime", ms=2, label="measured")
        a.legend(loc="upper right")
    for k in extra["clicks"][:200]:
        b.axvline(k["t"], color="white", lw=0.6)
    c.plot(*extra["loudness"], color="tab:blue")
    c.set(ylabel="loudness (LUFS, 0.4 s)", xlabel="seconds", ylim=(-60, 0))
    c.grid(alpha=0.3)
    fig.savefig(file, dpi=90)
    plt.close(fig)


# --- Self-test ----------------------------------------------------------------

def fake_engine(rate=48000, seconds=8, pitch=1.0, noise=0.02):
    """Pulses that follow an rpm sweep, uneven between cylinders like a real engine, plus noise."""
    rng = np.random.default_rng(1)
    t = np.linspace(0, seconds, 200)
    rpm = 900 + 5600 * np.sin(np.pi * t / seconds) ** 2
    clock = np.arange(int(rate * seconds)) / rate
    turns = np.cumsum(np.interp(clock, t, rpm) * pitch / 60) / rate
    fire = turns * 2
    gain = np.array([1.0, 0.8, 1.1, 0.7])[np.floor(fire).astype(int) % 4]
    since = (fire % 1) / (np.interp(clock, t, rpm) / 30)
    x = gain * np.exp(-since * 350) * np.sin(2 * np.pi * 140 * since) + 0.3 * np.sin(2 * np.pi * fire)
    x = signal.sosfilt(signal.butter(2, 6000, fs=rate, output="sos"), x)
    return 0.3 * x / np.max(np.abs(x)) + noise * 0.3 * rng.standard_normal(len(x)), (t, rpm)


def self_test():
    rate, bad = 48000, 0

    def expect(name, ok, detail):
        nonlocal bad
        bad += not ok
        print(("ok   " if ok else "BAD  ") + name + ("" if ok else f"   {detail}"))
    x, trace = fake_engine()
    r, _ = analyse([x], rate, trace)
    expect("a clean engine sweep passes", r["passed"] and r["engine"]["median_abs_error_cents"] < 10, [r["failures"], r["engine"]])
    y = x.copy()
    spots = [1.0, 2.5, 4.0, 5.5, 7.0]
    for s in spots:
        y[int(s * rate):int(s * rate) + 400] += 0.08 * np.exp(-np.arange(400) / 150)
    r, e = analyse([y], rate, trace)
    found = [any(abs(c["t"] - s) < 0.002 for c in e["clicks"]) for s in spots]
    expect("five small clicks are found at the right times, and nothing else", all(found) and r["clicks"]["count"] == 5, r["clicks"])
    y = x.copy()
    for s in np.arange(0.5, 7.5, 0.05):  # like a bad seam between grains
        y[int(s * rate):int(s * rate) + 200] += 0.08 * np.exp(-np.arange(200) / 60)
    r, _ = analyse([y], rate, trace)
    # Near idle there is a click in most firing periods, so some hide each other; half of the 140 is plenty to fail.
    expect("clicks at every grain seam (20 a second) are found", r["clicks"]["count"] > 70 and not r["passed"], r["clicks"]["count"])
    for cents in (100, -80):
        y, _ = fake_engine(pitch=2 ** (cents / 1200))
        r, _ = analyse([y], rate, trace)
        expect(f"an engine {cents} cents off is measured and fails", not r["passed"] and abs(r["engine"]["median_error_cents"] - cents) < 10, r["engine"])
    y, _ = fake_engine(pitch=1.5)
    r, _ = analyse([y], rate, trace)
    expect("an engine playing half as fast again fails", not r["passed"], r["engine"])
    y = np.interp(np.arange(len(x)) / rate, np.arange(len(x)) / rate + 0.6, x)  # sound 0.6 s late
    r, _ = analyse([y], rate, trace)
    expect("an engine sound that lags 0.6 s behind the rpm does not pass clean", bool(r["failures"] or r["warnings"]), r["engine"])
    r, _ = analyse([np.random.default_rng(2).standard_normal(len(x)) * 0.1], rate, trace)
    expect("noise with no engine in it fails", not r["passed"], r.get("engine"))
    r, _ = analyse([np.clip(x * 6, -1, 1)], rate, trace)
    expect("clipping is found", r["clipping"]["runs"] > 0 and not r["passed"], r["clipping"])
    y = x.copy()
    y[3 * rate:3 * rate + 480] = 0
    r, _ = analyse([y], rate, trace)
    expect("a 10 ms gap is found", len(r["dropouts"]) == 1 and r["dropouts"][0]["t"] == 3.0, r["dropouts"])
    r, _ = analyse([np.zeros(rate * 4)], rate, trace=None)
    expect("silence fails", not r["passed"], r["failures"])
    tone = np.sin(2 * np.pi * 997 * np.arange(rate * 5) / rate)
    level = loudness([tone], rate)[0]["integrated_lufs"]
    expect("a full-scale 997 Hz tone measures -3.0 LUFS (the standard's own example)", abs(level + 3.0) < 0.1, level)
    return 1 if bad else 0


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("wav", nargs="?")
    p.add_argument("--trace")
    p.add_argument("--cylinders", type=int)
    p.add_argument("--png")
    p.add_argument("--out")
    p.add_argument("--no-engine", action="store_true")
    p.add_argument("--mix", action="store_true")
    p.add_argument("--self-test", action="store_true")
    a = p.parse_args()
    if a.self_test:
        return self_test()
    if not a.wav:
        p.error("give a WAV file, or --self-test")
    import soundfile
    data, rate = soundfile.read(a.wav, always_2d=True)
    if len(data) < rate:
        raise ValueError("the file is shorter than one second")
    trace, cylinders = None, a.cylinders or 4
    if a.trace:
        t, rpm, c = load_trace(a.trace)
        trace, cylinders = (t, rpm), a.cylinders or c or 4
    r, extra = analyse(list(data.T), rate, trace, cylinders, engine=not a.no_engine, mix=a.mix)
    png = a.png or a.wav.rsplit(".", 1)[0] + ".check.png"
    if extra:
        draw(png, rate, r, extra, trace, cylinders)
    if a.out:
        with open(a.out, "w", encoding="utf-8") as f:
            json.dump(r, f, indent=1)
    print(("PASS  " if r["passed"] else "FAIL  ") + a.wav)
    for m in r["failures"]:
        print("      " + m)
    for m in r["warnings"]:
        print("      warning: " + m)
    if "loudness" in r:
        l = r["loudness"]
        print(f"      loudness {l['integrated_lufs']} LUFS overall, {l['momentary_min']} to {l['momentary_max']}; peak {r['clipping']['true_peak_db']} dB")
    if "engine" in r:
        e = r["engine"]
        print(f"      engine note {e['median_error_cents']} cents from the trace (95% within {e['p95_abs_error_cents']}), clear in {e['tracked_share'] * 100:.0f}% of the sound")
        print("      strongest orders " + ", ".join(f"{o['order']} ({o['level']})" for o in e["strongest_orders"]) + f"; firing order is {e['expected_order']:g}")
    elif trace is None:
        print("      no trace given: the engine's pitch was not checked")
    print("      picture " + png)
    return 0 if r["passed"] else 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, KeyError, RuntimeError) as e:
        print(f"audio-check could not run: {type(e).__name__}: {e}", file=sys.stderr)
        sys.exit(2)
