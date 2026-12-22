"""Audio director's review tool: numbers and pictures for any rendered WAV / OGG.

    python t5_review.py <audio file> <out folder> [--fmax 2000] [--name label]

Prints: duration, RMS and peak, integrated loudness (ffmpeg ebur128), long-term
band levels against 1 kHz, clicks (6 kHz high-pass, 5 ms envelope, spikes more than
12 dB over the local 200 ms median), and the strongest low peak per second.
Writes <out>/<label>-low.jpg (0..fmax Hz) and <out>/<label>-full.jpg spectrograms.
"""
import os
import re
import subprocess
import sys

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
from scipy.ndimage import median_filter
from scipy.signal import butter, sosfilt, spectrogram, welch

SR = 48000


def load(path):
    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", path, "-f", "f32le", "-ac", "2", "-ar", str(SR), "-"],
        capture_output=True, check=True,
    ).stdout
    return np.frombuffer(raw, np.float32).reshape(-1, 2).astype(np.float64)


def lufs(path):
    err = subprocess.run(
        ["ffmpeg", "-nostats", "-i", path, "-filter_complex", "ebur128=peak=true", "-f", "null", "-"],
        capture_output=True, text=True,
    ).stderr
    tail = err[err.rfind("Summary:"):]
    i = re.search(r"I:\s*(-?[\d.]+) LUFS", tail)
    p = re.search(r"Peak:\s*(-?[\d.]+) dBFS", tail)
    lra = re.search(r"LRA:\s*(-?[\d.]+) LU", tail)
    return (float(i.group(1)) if i else None, float(p.group(1)) if p else None, float(lra.group(1)) if lra else None)


def db(x):
    return 20 * np.log10(np.maximum(x, 1e-12))


def main():
    path, out = sys.argv[1], sys.argv[2]
    fmax = float(sys.argv[sys.argv.index("--fmax") + 1]) if "--fmax" in sys.argv else 2000.0
    label = sys.argv[sys.argv.index("--name") + 1] if "--name" in sys.argv else os.path.splitext(os.path.basename(path))[0]
    os.makedirs(out, exist_ok=True)
    st = load(path)
    x = st.mean(axis=1)
    n = len(x)
    print(f"== {path}: {n / SR:.2f} s")
    corr = float(np.corrcoef(st[:, 0], st[:, 1])[0, 1]) if st[:, 0].std() > 0 and st[:, 1].std() > 0 else float("nan")
    print(f"   rms {db(np.sqrt((st ** 2).mean())):.1f} dBFS | sample peak {db(np.abs(st).max()):.1f} dBFS | L/R corr {corr:.2f}")
    i, tp, lra = lufs(path)
    print(f"   loudness {i} LUFS | true peak {tp} dBFS | loudness range {lra} LU")

    # long-term spectrum against 1 kHz
    f, p = welch(x, SR, nperseg=8192)
    def band(c):
        m = (f > c / 1.12) & (f < c * 1.12)
        return 10 * np.log10(p[m].mean() + 1e-20)
    ref = band(1000)
    print("   band level re 1 kHz: " + ", ".join(f"{c} Hz {band(c) - ref:+.1f}" for c in (55, 110, 150, 420, 3200, 8500, 14000)))

    # clicks
    sos = butter(4, 6000, "highpass", fs=SR, output="sos")
    hp = sosfilt(sos, x)
    w = int(0.005 * SR)
    env = np.sqrt(np.convolve(hp ** 2, np.ones(w) / w, "same"))[:: w // 2]
    edb = db(env)
    med = median_filter(edb, size=int(0.2 * SR / (w // 2)) | 1, mode="nearest")
    spikes = np.where((edb - med > 12) & (edb > -70))[0]
    times = sorted(set(round(float(s) * (w // 2) / SR, 2) for s in spikes))
    merged = []
    for t in times:
        if not merged or t - merged[-1] > 0.05:
            merged.append(t)
    print(f"   clicks: {len(merged)}" + (f" at {merged[:25]} s" if merged else ""))

    # strongest low peak per second (20..400 Hz)
    fs_, ts_, S = spectrogram(x, SR, nperseg=16384, noverlap=16384 - SR // 4)
    m = (fs_ >= 20) & (fs_ <= 400)
    pk = fs_[m][S[m].argmax(axis=0)]
    step = max(1, len(ts_) // 40)
    print("   strongest 20-400 Hz line (t s: Hz): " + ", ".join(f"{ts_[k]:.1f}: {pk[k]:.0f}" for k in range(0, len(ts_), step)))

    # pictures
    for kind, top, nper in (("low", fmax, 8192), ("full", 12000.0, 2048)):
        fs2, ts2, S2 = spectrogram(x, SR, nperseg=nper, noverlap=nper - max(64, int(n / 1700)))
        mm = fs2 <= top
        D = 10 * np.log10(S2[mm] + 1e-14)
        hi = np.percentile(D, 99.9)
        fig = plt.figure(figsize=(17, 5.2 if kind == "low" else 4.2), dpi=100)
        ax = fig.add_axes([0.045, 0.1, 0.945, 0.84])
        ax.imshow(D, origin="lower", aspect="auto", extent=[ts2[0], ts2[-1], 0, top], vmin=hi - 75, vmax=hi, cmap="magma")
        ax.set_xlabel("s")
        ax.set_ylabel("Hz")
        ax.set_title(f"{label} ({kind})", fontsize=9)
        ax.grid(alpha=0.18, lw=0.4)
        fig.savefig(os.path.join(out, f"{label}-{kind}.jpg"), pil_kwargs={"quality": 82})
        plt.close(fig)
    print(f"   pictures: {os.path.join(out, label)}-low.jpg, -full.jpg")


if __name__ == "__main__":
    main()
