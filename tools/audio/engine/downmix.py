"""Stereo to mono: the right capsule alone.

The two capsules are close to opposite polarity in the engine band, by an amount that changes with rpm.
Measured along every pull and coast (probe_downmix.py), strength of the firing line against the louder
capsule, median / worst 5 %, open throttle: right 0.0/-3.2 dB, left -3.2/-8.0, right turned in phase and
added to left -2.1/-4.8, plain sum -4.2/-11.6. The right capsule also repeats best from cycle to cycle.
One fixed capsule has a second advantage: every grain has the same tone, whichever pull it came from.
"""
import numpy as np
from scipy.signal import csd, welch

from common import SR, load, source

_H = None
N = 4096


def _filter():
    """Smooth complex curve: phase turn for the right channel times its share of the mix."""
    global _H
    if _H is None:
        acc = 0
        for k in ("141240", "141245"):
            st = load(source(k)[0]).astype(np.float64)
            _, p = csd(st[:, 1], st[:, 0], SR, nperseg=N)
            _, a = welch(st[:, 0], SR, nperseg=N)
            _, b = welch(st[:, 1], SR, nperseg=N)
            acc = acc + p / np.sqrt(a * b) * len(st)
        k = np.arange(len(acc))
        out = np.empty_like(acc)
        for i in range(len(acc)):
            w = np.exp(-0.5 * ((k - i) / max(1.0, i * 0.08)) ** 2)
            out[i] = (acc * w).sum() / w.sum()
        f = k * SR / N
        share = np.interp(f, [0, 430, 620, SR], [1, 1, 0, 0])
        _H = out / (np.abs(out) + 1e-12) * share
    return _H


def fold_phase_turned(st):
    """The rejected alternative, kept for the probe: left plus phase-turned right below 500 Hz."""
    H = _filter()
    n = len(st)
    nf = int(2 ** np.ceil(np.log2(n + 2 * N)))
    f = np.fft.rfftfreq(nf, 1 / SR)
    fk = np.arange(len(H)) * SR / N
    Hi = np.interp(f, fk, H.real) + 1j * np.interp(f, fk, H.imag)
    L = np.fft.rfft(st[:, 0], nf)
    R = np.fft.rfft(st[:, 1], nf) * Hi
    return np.fft.irfft((L + R) / (1 + np.abs(Hi)), nf)[:n]


def fold(st):
    return st[:, 1].copy()
