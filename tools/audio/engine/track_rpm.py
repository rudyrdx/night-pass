"""Track engine speed and crank phase through a recording.

    track_rpm.py <recording> <out.npz>

Step 1: ridge search (Viterbi) over a multi-harmonic score gives a rough rpm at 200 Hz.
Step 2: the recording is demodulated at the firing order (2 per rev, four cylinders) and its
        harmonics; the leftover phase corrects the rough track until it is phase locked.
Output: t (200 Hz grid), rpm, conf, and `cycle`, the running count of 720-degree engine cycles
at audio rate / 16.
"""
import sys

import numpy as np
from scipy.ndimage import gaussian_filter1d, uniform_filter1d
from scipy.signal import firwin, oaconvolve

from common import SR, load, stft_db

HOP = 240  # 200 Hz grid
FMIN, FMAX = 21.0, 262.0  # firing frequency: 630 .. 7860 rpm


def ridge(x):
    """Viterbi ridge of the firing frequency, on a log-frequency grid."""
    grid = np.exp(np.arange(np.log(FMIN), np.log(FMAX), 0.006))
    scores = []
    for win in (4096, 8192):
        pad = np.pad(x, win // 2)
        f, t, S = stft_db(pad, SR, win, HOP, 2)
        df = f[1]
        # whiten: subtract the local spectral floor so that loud low orders do not dominate
        m = int(2600 / df)
        S = S[:m]
        floor = uniform_filter1d(S, int(60 / df), axis=0)
        W = np.clip(S - floor, -3, 18)
        sc = np.zeros((len(grid), W.shape[1]), np.float32)
        for order, w in ((0.5, .4), (1, 1.0), (1.5, .35), (2, .6), (3, .4), (4, .2)):
            pos = grid * order / df
            i = np.floor(pos).astype(int)
            fr = (pos - i)[:, None]
            sc += w * (W[i] * (1 - fr) + W[i + 1] * fr)
        # raw level of the firing line itself breaks octave ties
        pos = np.round(grid / df).astype(int)
        lvl = S[pos] - S[: int(600 / df)].max(axis=0, keepdims=True)
        sc += 0.35 * np.clip(lvl, -40, 0)
        scores.append(sc)
    n = min(s.shape[1] for s in scores)
    sc = scores[0][:, :n] + scores[1][:, :n]
    # Viterbi, max slew 4 grid steps (2.4 %) per 5 ms
    K = 4
    pen = 1.2 * np.arange(-K, K + 1) ** 2 * 0.25
    D = np.empty_like(sc)
    B = np.zeros(sc.shape, np.int8)
    D[:, 0] = sc[:, 0]
    G = len(grid)
    for j in range(1, n):
        prev = np.pad(D[:, j - 1], K, constant_values=-1e9)
        cand = np.stack([prev[K + k:K + k + G] - pen[k + K] for k in range(-K, K + 1)])
        b = cand.argmax(0)
        D[:, j] = sc[:, j] + cand[b, np.arange(G)]
        B[:, j] = b - K
    path = np.empty(n, int)
    path[-1] = D[:, -1].argmax()
    for j in range(n - 1, 0, -1):
        path[j - 1] = path[j] + B[path[j], j]
    return grid[path], sc[path, np.arange(n)] - np.median(sc, axis=0)


def refine(x, f200, bw, iters=2):
    """Phase-lock to the firing line. f200 is the firing frequency on the 200 Hz grid."""
    dec = 16
    fs = SR // dec
    t = np.arange(len(x)) / SR
    tg = np.arange(len(f200)) * HOP / SR
    lp = firwin(2 * int(1.6 * SR / bw / 2) + 1, bw, fs=SR)
    td = t[::dec]
    fd = np.interp(td, tg, f200)
    for _ in range(iters):
        phi = 2 * np.pi * np.cumsum(fd) / fs
        phi -= phi[0]
        osc = np.exp(-1j * np.interp(t, td, phi))
        A = oaconvolve(x * osc, lp, mode="same")[::dec]
        # weight by amplitude: average the complex envelope, then read its phase advance
        d = A[1:] * np.conj(A[:-1])
        d = gaussian_filter1d(d.real, 0.012 * fs) + 1j * gaussian_filter1d(d.imag, 0.012 * fs)
        dev = np.angle(d) * fs / (2 * np.pi)
        fd = fd + np.concatenate([dev[:1], dev])
        fd = np.clip(fd, FMIN * 0.9, FMAX * 1.05)
    phi = 2 * np.pi * np.cumsum(fd) / fs
    return td, fd, phi / (2 * np.pi) / 4.0, np.abs(A)


def main(src, out):
    st = load(src)
    x = st[:, 1].astype(np.float64)  # right channel: strongest firing line (see downmix notes in build)
    f200, conf = ridge(x)
    f200 = gaussian_filter1d(f200, 3)
    td, fd, cyc, amp = refine(x, f200, bw=14.0)
    tg = np.arange(len(f200)) * HOP / SR
    np.savez_compressed(out, t=tg, rpm=np.interp(tg, td, fd) * 30, rough=f200 * 30, conf=conf,
                        td=td, cycle=cyc, amp=amp)
    print(src, "rpm range", (np.interp(tg, td, fd) * 30).min(), (np.interp(tg, td, fd) * 30).max())


if __name__ == "__main__":
    main(*sys.argv[1:3])
