"""Shared helpers for the engine grain-bank tools."""
import subprocess
from pathlib import Path

import numpy as np

SR = 48000
ROOT = Path(__file__).resolve().parents[3]
RAW = ROOT / "assets-raw" / "audio" / "engine"
OUT = ROOT / "public" / "assets" / "audio" / "engine"


AUDIO = (".wav", ".aif", ".aiff", ".flac", ".ogg", ".mp3")


def source(rec):
    """Path of recording `rec` (a Freesound number) and whether it is only the lossy preview.
    A file in assets-raw/audio/engine/manual/ whose name contains the number wins over the preview."""
    manual = RAW / "manual"
    if manual.is_dir():
        for p in sorted(manual.iterdir()):
            if rec in p.name and p.suffix.lower() in AUDIO:
                return p, False
    return next(RAW.glob(f"{rec}_*-hq.ogg")), True


def load(path, sr=SR, mono=False):
    """Decode any audio file to float32 at `sr` through ffmpeg. Shape (n, ch)."""
    cmd = ["ffmpeg", "-v", "error", "-i", str(path), "-ar", str(sr), "-ac", "1" if mono else "2",
           "-af", "aresample=resampler=swr:filter_size=64:cutoff=0.97", "-f", "f32le", "-"]
    raw = subprocess.run(cmd, check=True, capture_output=True).stdout
    x = np.frombuffer(raw, dtype="<f4")
    return x.copy() if mono else x.reshape(-1, 2).copy()


def stft_db(x, sr, win, hop, pad=1):
    from scipy.signal import get_window
    w = get_window("hann", win)
    n = 1 + max(0, (len(x) - win) // hop)
    out = np.empty((win * pad // 2 + 1, n), np.float32)
    for i in range(n):
        s = x[i * hop:i * hop + win] * w
        out[:, i] = np.abs(np.fft.rfft(s, win * pad))
    out *= 2.0 / w.sum()
    f = np.fft.rfftfreq(win * pad, 1 / sr)
    t = (np.arange(n) * hop + win / 2) / sr
    return f, t, 20 * np.log10(out + 1e-7)
