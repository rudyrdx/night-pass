"""Render spectrogram pages: specgram.py <in> <out.png> [--t0 s] [--t1 s] [--fmax Hz] [--win n] [--rows n] [--rpm trace.npz]"""
import argparse

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np

from common import SR, load, stft_db

ap = argparse.ArgumentParser()
ap.add_argument("src")
ap.add_argument("out")
ap.add_argument("--t0", type=float, default=0)
ap.add_argument("--t1", type=float, default=1e9)
ap.add_argument("--fmax", type=float, default=1000)
ap.add_argument("--fmin", type=float, default=0)
ap.add_argument("--win", type=int, default=8192)
ap.add_argument("--rows", type=int, default=3)
ap.add_argument("--range", type=float, default=65)
ap.add_argument("--trace")
a = ap.parse_args()

x = load(a.src).mean(axis=1)
t1 = min(a.t1, len(x) / SR)
x = x[int(a.t0 * SR):int(t1 * SR)]
hop = max(64, a.win // 16)
f, t, S = stft_db(x, SR, a.win, hop, 2)
t = t + a.t0
band = (f >= a.fmin) & (f <= a.fmax)
top = np.percentile(S[band], 99.8)
fig, axes = plt.subplots(a.rows, 1, figsize=(19, 4.1 * a.rows), squeeze=False, constrained_layout=True)
span = (t1 - a.t0) / a.rows
tr = np.load(a.trace) if a.trace else None
for i, ax in enumerate(axes[:, 0]):
    lo, hi = a.t0 + i * span, a.t0 + (i + 1) * span
    m = (t >= lo) & (t < hi)
    if m.sum() < 2:
        continue
    ax.pcolormesh(t[m], f[band], S[np.ix_(band, m)], cmap="magma", vmin=top - a.range, vmax=top, shading="nearest", rasterized=True)
    if tr is not None:
        k = (tr["t"] >= lo) & (tr["t"] < hi)
        ax.plot(tr["t"][k], tr["rpm"][k] / 30, "c.", ms=1.5)
    ax.set_xlim(lo, hi)
    ax.set_ylim(a.fmin, a.fmax)
    ax.set_xticks(np.arange(np.ceil(lo), hi, 1 if span > 12 else 0.25))
    ax.tick_params(axis="x", labelsize=7)
    ax.set_ylabel("Hz")
fig.savefig(a.out, dpi=100)
print("top dB", top, "dur", t1 - a.t0)
