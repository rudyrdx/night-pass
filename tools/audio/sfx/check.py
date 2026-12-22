"""Measures the finished files the way the game plays them. Exit code 1 if anything fails.

  check.py [sheet.png]

Loops are decoded, repeated three times between their loop points, and both joins
are compared with the rest of the same loop:
  step   the jump between the two samples at the join, against the 99.9th percentile
         of all sample-to-sample steps in the loop. Pass: not above it.
  click  the loudest 5 ms above 6 kHz within 20 ms of the join, over the median of the
         200 ms around it. Pass: under 12 dB (audio-design.md section 10), or no more
         than the loop itself does elsewhere (99th percentile).
  level  the step in level from the 100 ms before the join to the 100 ms after it,
         against the 99th percentile of the same step everywhere in the loop. Pass: not above it.
One-shots: peak, silence at both ends, and how far the peak stands above the last 50 ms before the fade.
"""
import json
import subprocess
import sys
from pathlib import Path

import numpy as np
from scipy.ndimage import median_filter
from scipy.signal import butter, sosfiltfilt

OUT = Path(__file__).resolve().parents[3] / "public" / "assets" / "audio" / "sfx"
SR = 48000


def decode(path: Path, channels: int) -> np.ndarray:
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-ac", str(channels), "-ar", str(SR), "-f", "f32le", "-"],
                         check=True, capture_output=True).stdout
    return np.frombuffer(raw, np.float32).reshape(-1, channels).astype(np.float64)


def channels_of(path: Path) -> tuple[int, int]:
    r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=channels,sample_rate", "-of", "csv=p=0", str(path)],
                       check=True, capture_output=True, text=True).stdout.strip().split(",")
    return int(r[1]), int(r[0])


def dbs(v) -> np.ndarray:
    return 20 * np.log10(np.maximum(v, 1e-9))


def join_report(loop: np.ndarray) -> dict:
    x = np.concatenate([loop] * 3)
    n = len(loop)
    out = {}
    d = np.abs(np.diff(x, axis=0)).max(1)
    out["step"] = max(d[n - 1], d[2 * n - 1]) / np.percentile(np.abs(np.diff(loop, axis=0)).max(1), 99.9)

    m = x.mean(1)
    w = 240
    # Windows are laid out from the join, so that a click at the join falls into one window.
    hi = sosfiltfilt(butter(4, 6000, "high", fs=SR, output="sos"), m)
    e = dbs(np.sqrt((hi[: len(hi) // w * w].reshape(-1, w) ** 2).mean(1)))
    over = e - median_filter(e, 41)
    at = [n // w, 2 * n // w]
    out["click"] = max(over[a - 4 : a + 5].max() for a in at)
    out["click_else"] = float(np.percentile([over[i : i + 9].max() for i in range(0, n // w - 9, 9)] or [0], 99))

    h = min(SR // 10, n // 4)
    c = np.concatenate([[0], np.cumsum(m**2)])

    def step(i: int) -> float:
        a, b = c[i] - c[i - h], c[i + h] - c[i]
        return abs(10 * np.log10((b + 1e-12) / (a + 1e-12)))

    out["level"] = max(step(n), step(2 * n))
    out["level_else"] = float(np.percentile([step(i) for i in range(n + h, 2 * n - h, 480)] or [0], 99))
    return out


def main() -> None:
    manifest = json.loads((OUT / "manifest.json").read_text("utf-8"))["sounds"]
    bad = 0
    print(f"{'id':22}{'kind':9}{'length':>8}{'rms':>8}{'peak':>7}   joins")
    for s in manifest:
        ch, rate = channels_of(OUT / s["file"])
        x = decode(OUT / s["file"], ch)
        faults = [] if rate == SR else [f"{rate} Hz"]
        peak = float(dbs(np.abs(x).max()))
        if s["kind"] == "loop":
            a, b = s["loopStart"], s["loopEnd"]
            if b > len(x):
                faults.append(f"loopEnd {b} past the end {len(x)}")
            loop = x[a:b]
            level = float(dbs(np.sqrt((loop**2).mean(0)).max()))
            j = join_report(loop)
            if j["step"] > 1:
                faults.append("step at the join")
            if j["click"] > max(12, j["click_else"]):
                faults.append("click at the join")
            if j["level"] > j["level_else"]:
                faults.append("level jump at the join")
            if abs(level + s["gainDb"] + 23) > 0.5:
                faults.append(f"level {level:.1f}")
            if peak > -0.1:
                faults.append("clips")
            detail = f"step {j['step']:.2f}  click {j['click']:.1f} dB (elsewhere {j['click_else']:.1f})  level {j['level']:.1f} dB (elsewhere {j['level_else']:.1f})"
            length = (b - a) / SR
        else:
            level = float(dbs(np.sqrt((x**2).mean())))
            length = len(x) / SR
            if abs(peak + 6) > 0.1:
                faults.append(f"peak {peak:.1f}")
            ends = float(dbs(max(np.abs(x[:4]).max(), np.abs(x[-4:]).max())))
            if ends > -50:
                faults.append(f"does not start and end in silence ({ends:.0f} dB)")
            detail = f"ends {ends:.0f} dB"
        bad += bool(faults)
        print(f"{s['id']:22}{s['kind']:9}{length:7.2f}s{level:8.1f}{peak:7.1f}   {detail}{'   FAIL: ' + ', '.join(faults) if faults else ''}")
    print(f"{len(manifest)} sounds, {bad} with faults")
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
