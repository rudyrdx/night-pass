"""Check picture: every engine cycle as one row over 0-720 degrees, sorted by rpm, per bank.
Good tracking and alignment = bands that run straight or drift slowly. raster.py <work> <out.png>"""
import pickle
import sys
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np

from phase import Oversampled, cycles_matrix

segs = pickle.load(open(Path(sys.argv[1]) / "segments.pkl", "rb"))
fig, axes = plt.subplots(1, 4, figsize=(20, 13), constrained_layout=True)
groups = [("load", "gear"), ("load", "free"), ("overrun", "gear"), ("overrun", "free")]
fig2, ax2 = plt.subplots(2, 1, figsize=(17, 11), constrained_layout=True)
for ax, (bank, kind) in zip(axes, groups):
    R, M, N = [], [], []
    for s in segs:
        if not (s["kind"] == kind and (s["bank"] == bank or (s["bank"] == "idle" and bank == "overrun"))):
            continue
        ov = Oversampled(s["x"])
        c0, m = cycles_matrix(ov, s["am"], 512, 1)
        k = (c0 >= s["ca"]) & (c0 + 1 <= s["cb"])
        rp = s["am"].rpm_at(c0 + .5)
        R.append(rp[k])
        M.append(m[k])
        N += [s["name"]] * k.sum()
    r = np.concatenate(R)
    m = np.concatenate(M)
    o = np.argsort(r)
    m = m[o] / np.sqrt((m[o] ** 2).mean(1, keepdims=True))
    # resample rows to an even rpm axis
    rg = np.arange(700, 7400, 10)
    img = m[np.clip(np.searchsorted(r[o], rg), 0, len(o) - 1)]
    gap = np.min(np.abs(r[o][None] - rg[:, None]), axis=1) > 60
    img[gap] = 0
    ax.imshow(img, aspect="auto", origin="lower", extent=[0, 720, 700, 7400], cmap="RdBu", vmin=-2.5, vmax=2.5)
    ax.set_title(f"{bank} / {kind}")
    ax.set_xticks(range(0, 721, 180))
fig.savefig(sys.argv[2], dpi=75)

for s in segs:
    c0 = np.arange(np.ceil(s["ca"]), s["cb"] - 1, 0.5)
    a, b = s["am"].sample_of(c0).astype(int), s["am"].sample_of(c0 + 1).astype(int)
    lv = [10 * np.log10(np.mean(s["x"][i:j] ** 2)) for i, j in zip(a, b)]
    ax2[0 if s["bank"] == "load" else 1].plot(s["am"].rpm_at(c0 + .5), lv, ".-", ms=3, lw=.7, label=s["name"])
for a, t in zip(ax2, ("load", "overrun and idle")):
    a.set_title(t); a.legend(fontsize=7, ncol=3); a.set_ylabel("cycle level, dB"); a.grid(alpha=.3); a.set_xlim(600, 7500)
fig2.savefig(sys.argv[2].replace(".png", "_levels.png"), dpi=80)
