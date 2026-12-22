"""Contact sheets for judging recordings by eye.

  look.py out.png [--rows N] file[:start-end] ...

Each row: log-frequency spectrogram (40 Hz - 20 kHz) over a level trace (dBFS,
10 ms windows). Speech shows as stacked moving bands at 100-4000 Hz, music as
steady parallel lines, clicks as full-height vertical lines, a passing car as a
broad hump lasting a few seconds.
"""
import sys
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import soundfile as sf
from scipy.signal import spectrogram


def load(arg: str):
    name, _, span = arg.partition("@")
    x, sr = sf.read(name, always_2d=True, dtype="float32")
    m = x.mean(1)
    t0 = 0.0
    if span:
        a, b = (float(v) for v in span.split("-"))
        m, t0 = m[int(a * sr) : int(b * sr)], a
    return Path(name).stem, m, sr, t0, x.shape[1]


def main() -> None:
    out, args = sys.argv[1], sys.argv[2:]
    fig, axes = plt.subplots(len(args), 2, figsize=(19, 2.7 * len(args)), squeeze=False, gridspec_kw={"width_ratios": [3, 1.3]})
    for (ax, ax2), arg in zip(axes, args):
        name, m, sr, t0, ch = load(arg)
        n = 2048 if len(m) > sr * 1.5 else 512
        hop = max(n // 4, len(m) // 2400)
        f, t, s = spectrogram(m, sr, nperseg=n, noverlap=n - min(hop, n), mode="psd")
        db = 10 * np.log10(s + 1e-14)
        top = np.percentile(db, 99.7)
        ax.pcolormesh(t + t0, f[1:], db[1:], vmin=top - 75, vmax=top, shading="nearest", cmap="magma", rasterized=True)
        ax.set_yscale("log")
        ax.set_ylim(40, min(20000, sr / 2))
        ax.set_title(f"{name}  {len(m) / sr:.1f}s  {ch}ch {sr}Hz", fontsize=9, loc="left")
        ax.locator_params(axis="x", nbins=24)
        w = max(1, int(sr * 0.01))
        k = len(m) // w
        r = 20 * np.log10(np.sqrt((m[: k * w].reshape(k, w) ** 2).mean(1)) + 1e-7)
        ax2.plot(np.arange(k) * 0.01 + t0, r, lw=0.5)
        ax2.set_ylim(-90, 0)
        ax2.grid(alpha=0.3)
        ax2.locator_params(axis="x", nbins=10)
    fig.tight_layout()
    fig.savefig(out, dpi=75)


if __name__ == "__main__":
    main()
