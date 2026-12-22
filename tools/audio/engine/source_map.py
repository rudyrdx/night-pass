"""Picture of both recordings with every proven, tracked segment drawn over them: source_map.py <work> <out dir>"""
import pickle
import sys
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np

from common import SR, load, source, stft_db

segs = pickle.load(open(Path(sys.argv[1]) / "segments.pkl", "rb"))
col = {"load": "#5fd7ff", "overrun": "#ffffff", "idle": "#7dff9a"}
for rec, rows in (("141240", 3), ("141245", 4)):
    x = load(source(rec)[0])[:, 1]
    f, t, S = stft_db(x, SR, 8192, 1024, 1)
    b = f <= 280
    top = np.percentile(S[b], 99.7)
    fig, axes = plt.subplots(rows, 1, figsize=(17, 3.1 * rows), constrained_layout=True)
    span = 51.0 / 3 if rec == "141240" else len(x) / SR / rows
    for i, ax in enumerate(axes):
        m = (t >= i * span) & (t < (i + 1) * span)
        ax.pcolormesh(t[m], f[b], S[np.ix_(b, m)], cmap="magma", vmin=top - 60, vmax=top, shading="nearest", rasterized=True)
        for s in segs:
            if s["file"] != rec:
                continue
            c = np.arange(s["ca"], s["cb"], .25)
            at = s["am"].sample_of(c) / SR + s["t0"]
            if at[-1] < i * span or at[0] > (i + 1) * span:
                continue
            hz = s["am"].rpm_at(c, .5) / 30
            ax.plot(at, hz + 9, color=col[s["bank"]], lw=1.4)
            if i * span <= at[len(at) // 2] < (i + 1) * span:
                ax.text(at[len(at) // 2], hz[len(at) // 2] + 16, s["name"], color=col[s["bank"]], fontsize=8, ha="center")
        ax.set(xlim=(i * span, (i + 1) * span), ylim=(0, 280), ylabel="Hz")
    axes[0].set_title(f"{rec}: tracked firing line (drawn 9 Hz high so the real line stays visible). "
                      "Blue: throttle open. White: closed. Green: idle.  rpm = Hz x 30", fontsize=11)
    fig.savefig(Path(sys.argv[2]) / f"source-map-{rec}.jpg", dpi=100, pil_kwargs=dict(quality=80))
