"""Audio director's independent checks on the two engine recordings (read-only).

    python t5_check.py <recording.ogg> t0:t1 [t0:t1 ...]

For each time window prints the strongest spectral peaks below 600 Hz, the best
fundamental by harmonic summation, and left/right correlation in 50-400 Hz.
"""
import subprocess
import sys

import numpy as np
from scipy.signal import butter, sosfiltfilt

SR = 48000


def load(path):
    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", path, "-f", "f32le", "-ac", "2", "-ar", str(SR), "-"],
        capture_output=True, check=True,
    ).stdout
    return np.frombuffer(raw, np.float32).reshape(-1, 2)


def peaks(x, n=7, fmax=600.0):
    w = np.hanning(len(x))
    S = np.abs(np.fft.rfft(x * w))
    f = np.fft.rfftfreq(len(x), 1 / SR)
    m = f < fmax
    S, f = S[m], f[m]
    db = 20 * np.log10(S / S.max() + 1e-12)
    idx = [i for i in range(2, len(S) - 2) if S[i] > S[i - 1] and S[i] > S[i + 1] and S[i] >= S[i - 2] and S[i] >= S[i + 2] and f[i] > 15]
    idx.sort(key=lambda i: -S[i])
    out = sorted(idx[:n], key=lambda i: f[i])
    return [(round(float(f[i]), 1), round(float(db[i]), 1)) for i in out], (f, S)


def fundamental(f, S, lo=18.0, hi=270.0):
    """Harmonic summation over candidate firing frequencies (orders 1..6 of the candidate)."""
    best = []
    df = f[1]
    for f0 in np.arange(lo, hi, 0.25):
        s = 0.0
        for k in range(1, 7):
            j = int(round(f0 * k / df))
            if j + 1 < len(S):
                s += max(S[j - 1], S[j], S[j + 1]) / k ** 0.5
        best.append((s, f0))
    best.sort(reverse=True)
    return [(round(v, 2), round(s / best[0][0], 2)) for s, v in best[:1]] + [
        (round(v, 2), round(s / best[0][0], 2)) for s, v in best[1:400] if abs(v / best[0][1] - 1) > 0.2
    ][:3]


def main():
    x = load(sys.argv[1])
    sos = butter(4, [50, 400], "bandpass", fs=SR, output="sos")
    print(f"{sys.argv[1]}: {len(x) / SR:.1f} s")
    for spec in sys.argv[2:]:
        t0, t1 = (float(v) for v in spec.split(":"))
        seg = x[int(t0 * SR):int(t1 * SR)]
        mono = seg.mean(axis=1)
        pk, (f, S) = peaks(mono)
        l, r = sosfiltfilt(sos, seg[:, 0]), sosfiltfilt(sos, seg[:, 1])
        corr = float(np.corrcoef(l, r)[0, 1])
        lvl = 20 * np.log10(np.sqrt((l ** 2).mean()) / (np.sqrt((r ** 2).mean()) + 1e-12))
        print(f"\n[{t0}-{t1} s] L/R corr 50-400 Hz: {corr:.3f}, L-R level {lvl:+.1f} dB")
        print("  peaks (Hz, dB rel. strongest):", pk)
        print("  harmonic-sum candidates (Hz, score rel. best):", fundamental(f, S))


if __name__ == "__main__":
    main()
