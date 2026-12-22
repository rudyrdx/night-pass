"""Crank-phase tracking of one mapped segment, and the change to the crank-angle domain."""
import numpy as np
from scipy.interpolate import PchipInterpolator
from scipy.ndimage import gaussian_filter1d
from scipy.signal import firwin, oaconvolve, resample_poly

from common import SR

DEC = 16
FS = SR // DEC
UP = 4  # oversampling for the angle-domain interpolation


def rough_track(x, anchors, t0):
    """Ridge near the anchors: Viterbi over a +-12 % band, scored on orders 1, 2, 3, 4 and 6."""
    n = len(x)
    hop = 240
    m = n // hop
    tt = np.arange(m) * hop / SR + t0
    base = PchipInterpolator(*np.array(anchors).T, extrapolate=True)(tt)
    dev = np.linspace(-0.12, 0.12, 49)
    win = int(np.clip(SR * 5.0 / base.mean() * 2, 2048, 9600))
    w = np.hanning(win)
    pad = np.pad(x, win // 2, mode="reflect")
    nf = 32768
    sc = np.zeros((len(dev), m))
    for j in range(m):
        S = np.abs(np.fft.rfft(pad[j * hop:j * hop + win] * w, nf))
        for order, k in ((2, 1.0), (1, .25), (3, .25), (4, .5), (6, .35)):
            q = base[j] * order / 2 * (1 + dev) * nf / SR
            i = q.astype(int)
            v = S[i] + (S[i + 1] - S[i]) * (q - i)
            sc[:, j] += k * v / (v.max() + 1e-9)
    K = 2
    D = sc.copy()
    Bk = np.zeros(sc.shape, int)
    G = len(dev)
    for j in range(1, m):
        prev = np.pad(D[:, j - 1], K, constant_values=-1e9)
        cand = np.stack([prev[K + k:K + k + G] - 0.05 * k * k for k in range(-K, K + 1)])
        b = cand.argmax(0)
        D[:, j] += cand[b, np.arange(G)]
        Bk[:, j] = b - K
    p = np.empty(m, int)
    p[-1] = D[:, -1].argmax()
    for j in range(m - 1, 0, -1):
        p[j - 1] = p[j] + Bk[p[j], j]
    f = gaussian_filter1d(base * (1 + dev[p]), 4)
    return np.interp(np.arange(0, n, DEC) / SR + t0, tt, f)


def lock(chans, fd, smooth=0.05, iters=3, orders=(1, 2, 3, 4, 6)):
    """Move the track onto the phase of the engine's harmonics.

    Uses the given orders from every channel. At some speeds a single order cancels at one microphone
    and its phase flips by half a turn; the other channel and orders outvote it there. With the
    throttle closed only the firing order (2) stands clear of the noise, so only that is used.
    smooth: seconds of averaging of the speed correction (long in gear, short for free revs)."""
    n = len(chans[0])
    td = np.arange(len(fd)) / FS
    g = max(smooth * 0.4, 0.012) * FS
    for it in range(iters):
        bw = (12.0, 9.0, 7.0)[min(it, 2)]
        lp = firwin(2 * int(1.6 * SR / bw / 2) + 1, bw, fs=SR)
        phi = 2 * np.pi * (np.cumsum(fd) - fd[0]) / FS
        fine = np.interp(np.arange(n) / SR, td, phi)
        dev, wgt = [], []
        for x in chans:
            for order in orders:
                k = order / 2
                E = oaconvolve(x * np.exp(-1j * k * fine), lp, mode="same")[::DEC]
                d = E[1:] * np.conj(E[:-1])
                pw = gaussian_filter1d(np.abs(d), g) + 1e-15
                d = gaussian_filter1d(d.real, g) + 1j * gaussian_filter1d(d.imag, g)
                # how steady the line is right now (1 = pure tone), and how strong against its norm
                steady = np.clip(np.abs(d) / pw, 0, 1)
                strong = np.sqrt(pw / (gaussian_filter1d(pw, 0.35 * FS) + 1e-15))
                dev.append(np.angle(d) * FS / (2 * np.pi) / k)
                wgt.append(k * steady ** 4 * np.clip(strong, 0, 2) ** 2 * (2.0 if order == 2 else 1.0))
        dev, wgt = np.array(dev), np.array(wgt) + 1e-9
        # weighted median across lines, then smooth in time
        o = np.argsort(dev, 0)
        ds, ws = np.take_along_axis(dev, o, 0), np.cumsum(np.take_along_axis(wgt, o, 0), 0)
        i = (ws >= ws[-1] * 0.5).argmax(0)
        med = ds[i, np.arange(ds.shape[1])]
        near = np.exp(-0.5 * ((dev - med) / 0.8) ** 2) * wgt
        tot = near.sum(0)
        est = (near * dev).sum(0) / tot
        conf = np.clip(tot / (gaussian_filter1d(tot, 0.5 * FS) + 1e-12), 0.01, 1.5)
        s = smooth * FS
        est = gaussian_filter1d(est * conf, s) / gaussian_filter1d(conf, s)
        fd = fd + np.concatenate([est[:1], est])
    return fd

class AngleMap:
    """Maps running engine cycles <-> sample position for one segment."""

    def __init__(self, fd, n):
        self.n = n
        self.pos = np.arange(len(fd)) * DEC
        self.cyc = np.concatenate([[0], np.cumsum((fd[1:] + fd[:-1]) / 2)]) / FS / 4.0

    def sample_of(self, c):
        return np.interp(c, self.cyc, self.pos)

    def shift(self, at_cycles, lag):
        """Add a smooth phase correction (in cycles) given at some cycle positions."""
        self.cyc = self.cyc - np.interp(self.cyc, at_cycles, lag)
        self.cyc = np.maximum.accumulate(self.cyc)

    def rpm_at(self, c, span=1.0):
        a, b = self.sample_of(c - span / 2), self.sample_of(c + span / 2)
        return 120.0 * SR * span / np.maximum(b - a, 1)


class Oversampled:
    def __init__(self, x):
        self.y = resample_poly(x, UP, 1).astype(np.float64)

    def at(self, s):
        """Cubic (Catmull-Rom) read at fractional sample positions, on a 4x oversampled signal."""
        p = np.clip(s * UP, 1, len(self.y) - 3)
        i = p.astype(int)
        f = p - i
        y = self.y
        a, b, c, d = y[i - 1], y[i], y[i + 1], y[i + 2]
        return b + 0.5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a)))


def cycles_matrix(ov, amap, n_ang=1024, span=1, step=1.0):
    """Rows of `span` engine cycles sampled at n_ang points per cycle, one row every `step` cycles."""
    c0 = np.arange(np.ceil(amap.cyc[0]), amap.cyc[-1] - span, step)
    ang = np.arange(n_ang * span) / n_ang
    M = ov.at(amap.sample_of((c0[:, None] + ang[None]).ravel())).reshape(len(c0), -1)
    return c0, M


def refine_cycles(ovs, amap, hmax=48, near=5.0, smooth=1.2, iters=5, max_lag=0.06):
    """Align every cycle to a running mean of its neighbours, using all harmonics of all channels.
    Removes the leftover jitter and keeps all harmonics in step."""
    w2 = np.hanning(1024)
    grid = np.linspace(-max_lag, max_lag, 241)
    h = np.arange(1, hmax + 1)
    E = np.exp(-2j * np.pi * np.tile(h, len(ovs))[:, None] * grid[None])
    lags = None
    for _ in range(iters):
        rows = [cycles_matrix(o, amap, 512, 2) for o in ovs]
        c0 = rows[0][0]
        C = np.hstack([np.fft.rfft(m * w2, axis=1)[:, 2 * h] for _, m in rows])
        # even out the harmonics locally in rpm, so a line in a dip counts for little
        loc = np.sqrt(gaussian_filter1d(np.abs(C) ** 2, near * 2, axis=0)) + 1e-9
        lev = np.sqrt(np.mean(loc ** 2, axis=1, keepdims=True))
        C = C / (loc ** 0.6 * lev ** 0.4)
        T = gaussian_filter1d(C.real, near, axis=0) + 1j * gaussian_filter1d(C.imag, near, axis=0)
        T -= C / (np.sqrt(2 * np.pi) * near)  # leave the cycle itself out
        lag = grid[np.real((C * np.conj(T)) @ E).argmax(1)]
        lags = gaussian_filter1d(lag, smooth)
        amap.shift(c0 + 1.0, -lags)
    return c0, lags
