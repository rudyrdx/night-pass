"""One picture with a small spectrogram of every shipped sound, loop points marked.

  sheet.py out.jpg [thrice-folder]

With a folder, also writes every loop played three times end to end as WAV, for
tools/lead/t5_review.py and for anyone with ears.
"""
import json
import sys
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import soundfile as sf
from scipy.signal import spectrogram

from check import OUT, SR, channels_of, decode

COLS = 5


def main() -> None:
    sounds = json.loads((OUT / "manifest.json").read_text("utf-8"))["sounds"]
    rows = -(-len(sounds) // COLS)
    fig, axes = plt.subplots(rows, COLS, figsize=(20, 2.2 * rows))
    for ax in axes.flat[len(sounds) :]:
        ax.axis("off")
    for ax, s in zip(axes.flat, sounds):
        x = decode(OUT / s["file"], channels_of(OUT / s["file"])[0])
        m = x.mean(1)
        n = 2048 if len(m) > 2 * SR else 512
        hop = max(n // 8, len(m) // 700)
        f, t, p = spectrogram(m, SR, nperseg=n, noverlap=max(0, n - hop))
        d = 10 * np.log10(p + 1e-14)
        top = np.percentile(d, 99.8)
        ax.pcolormesh(t, f[1:], d[1:], vmin=top - 70, vmax=top, shading="nearest", cmap="magma", rasterized=True)
        ax.set_yscale("log")
        ax.set_ylim(50, 16000)
        ax.tick_params(labelsize=6)
        ax.set_title(f"{s['id']}  {len(m) / SR:.2f} s", fontsize=8, loc="left", pad=2)
        if s["kind"] == "loop":
            for v in (s["loopStart"], s["loopEnd"]):
                ax.axvline(v / SR, color="cyan", lw=1.2)
            if len(sys.argv) > 2:
                folder = Path(sys.argv[2])
                folder.mkdir(parents=True, exist_ok=True)
                sf.write(folder / f"{s['id']}-x3.wav", np.concatenate([x[s["loopStart"] : s["loopEnd"]]] * 3), SR, subtype="PCM_16")
    fig.tight_layout(pad=0.4)
    fig.savefig(sys.argv[1], dpi=80, pil_kwargs={"quality": 80})


if __name__ == "__main__":
    main()
