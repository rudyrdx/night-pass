"""Track every mapped segment, clean its rumble, and line all segments up on one crank-angle zero.

    analyse.py <work dir> [segment ...]     writes <work dir>/segments.pkl; with names, only redoes those
"""
import pickle
import sys
from multiprocessing import Pool
from pathlib import Path

import numpy as np
from scipy.ndimage import gaussian_filter1d
from scipy.signal import firwin, oaconvolve

from common import SR, load, source
from downmix import fold
from phase import AngleMap, Oversampled, cycles_matrix, lock, refine_cycles, rough_track
from segments import SEGMENTS

PAD = 0.25  # seconds kept on each side so filters and grains have real audio to lean on
HMAX = 48   # cycle harmonics used for alignment (order 24)
H = np.arange(1, HMAX + 1)
GRID = np.arange(600, 7700, 50.0)


def harmonics(ov, am, step=0.5):
    """Hann-weighted 2-cycle spectra at cycle harmonics; phase referred to the row's cycle count."""
    c0, M = cycles_matrix(ov, am, 512, 2, step)
    C = np.fft.rfft(M * np.hanning(1024), axis=1)[:, 2 * H]
    # rows start on fractional cycles when step < 1: turn phases back to a common zero
    C = C * np.exp(-2j * np.pi * H[None] * (c0[:, None] % 1.0))
    return c0 + 1.0, C


def clean_rumble(x, am, sigma, fc=230.0):
    """Below fc, keep only what repeats with the engine cycle (weighted mean of neighbouring
    cycles at the same crank angle). Road rumble and wind do not repeat, so they drop out."""
    lp = firwin(2 * 1200 + 1, fc, fs=SR)
    low = oaconvolve(x, lp, mode="same")
    ov = Oversampled(low)
    c = np.interp(np.arange(len(x)), am.pos, am.cyc)
    acc = np.zeros(len(x))
    den = np.zeros(len(x))
    for m in range(-6, 7):
        w = np.exp(-0.5 * (m / sigma) ** 2)
        if w < 0.01:
            continue
        cc = c + m
        ok = (cc >= am.cyc[0]) & (cc <= am.cyc[-1])
        v = np.zeros(len(x))
        v[ok] = ov.at(am.sample_of(cc[ok]))
        acc += w * v
        den += w * ok
    return x - low + acc / den


def one(job):
    """Track and clean one segment. x: mono fold, chans: the two capsules, t0: seconds of sample 0."""
    (name, f, bank, kind, an), x, chans, t0 = job
    free = kind == "free" and bank != "idle"
    fd = lock(chans, rough_track(chans[1], an, t0), smooth=0.03 if free else 0.08,
              orders=(1, 2, 3, 4, 6) if bank == "load" else (2,))
    am = AngleMap(fd, len(x))
    _, lags = refine_cycles([Oversampled(v) for v in chans], am, near=2.0 if free else 4.0, smooth=1.0 if free else 1.8)
    y = clean_rumble(x, am, sigma=1.0 if free else 2.0)
    # usable cycle range = inside the anchors
    ca = np.interp((an[0][0] - t0) * SR, am.pos, am.cyc)
    cb = np.interp((an[-1][0] - t0) * SR, am.pos, am.cyc)
    c, C = harmonics(Oversampled(y), am)
    rpm = am.rpm_at(c, 2.0)
    keep = (c >= ca) & (c <= cb)
    return dict(name=name, file=f, bank=bank, kind=kind, t0=t0, x=y, raw=x, am=am, ca=ca, cb=cb,
                c=c[keep], C=C[keep], rpm=rpm[keep], lagrms=float(np.std(lags)))


def main(work, *only):
    work = Path(work)
    work.mkdir(parents=True, exist_ok=True)
    files = {k: load(source(k)[0]) for k in ("141240", "141245")}
    jobs = []
    for seg in SEGMENTS:
        if only and seg[0] not in only:
            continue
        f, an = seg[1], seg[4]
        t0, t1 = max(0.0, an[0][0] - PAD), min(len(files[f]) / SR, an[-1][0] + PAD)
        st = files[f][int(t0 * SR):int(t1 * SR)].astype(np.float64)
        jobs.append((seg, fold(st), [st[:, 0], st[:, 1]], t0))
    with Pool(3) as pool:
        segs = pool.map(one, jobs, chunksize=1)
    if only:
        old = {s["name"]: s for s in pickle.load(open(work / "segments.pkl", "rb"))} | {s["name"]: s for s in segs}
        segs = [old[q[0]] for q in SEGMENTS]
    for s in segs:
        print(f"{s['name']:10s} {s['bank']:8s}{s['kind']:5s} {s['rpm'][0]:5.0f} -> {s['rpm'][-1]:5.0f} rpm  "
              f"{s['cb']-s['ca']:6.1f} cycles  biggest half-cycle step {np.abs(np.diff(s['rpm'])).max():4.0f} rpm")
    align_all(segs)
    pickle.dump(segs, open(work / "segments.pkl", "wb"))

def lag_curve(C, T, max_lag=None, around=None):
    grid = np.linspace(0, 1, 720, endpoint=False) if max_lag is None else np.linspace(-max_lag, max_lag, 161)
    E = np.exp(2j * np.pi * H[:, None] * grid[None])
    W = 1.0 / (np.sqrt(np.mean(np.abs(C) ** 2, 0)) * np.sqrt(np.mean(np.abs(T) ** 2, 0)) + 1e-9) ** 0.5
    return grid, np.real((C * np.conj(T) * W) @ E)  # peak at +lag: C is late by `lag`


class Ref:
    """Average cycle spectrum as a function of rpm, grown segment by segment."""

    def __init__(self):
        self.S = np.zeros((len(GRID), HMAX), complex)
        self.n = np.zeros(len(GRID))

    def add(self, rpm, C):
        for i, g in enumerate(GRID):
            w = np.exp(-0.5 * ((rpm - g) / 45.0) ** 2)
            if w.sum() > 0.5:
                self.S[i] += (w[:, None] * C).sum(0) / np.sqrt(w.sum())
                self.n[i] += np.sqrt(w.sum())

    def at(self, rpm):
        T = self.S / np.maximum(self.n, 1e-9)[:, None]
        ok = np.flatnonzero(self.n > 0)
        r = np.clip(rpm, GRID[ok[0]], GRID[ok[-1]])
        out = np.empty((len(rpm), HMAX), complex)
        for h in range(HMAX):
            out[:, h] = np.interp(r, GRID[ok], T[ok, h].real) + 1j * np.interp(r, GRID[ok], T[ok, h].imag)
        near = np.interp(rpm, GRID, (self.n > 0).astype(float)) > 0.5
        return out, near


def fit(seg, ref, fine=True):
    """Shift one segment onto the reference: one constant, then a slowly varying remainder."""
    T, near = ref.at(seg["rpm"])
    if near.sum() < 3:  # no overlap: use the closest end of the reference
        d = np.abs(seg["rpm"] - np.clip(seg["rpm"], GRID[ref.n > 0].min(), GRID[ref.n > 0].max()))
        near = d <= np.sort(d)[min(5, len(d) - 1)]
    grid, X = lag_curve(seg["C"][near], T[near])
    tot = X.sum(0)
    lag0 = grid[tot.argmax()]
    quality = tot.max() / np.abs(seg["C"][near] * np.conj(T[near]) /
              (np.sqrt(np.mean(np.abs(seg["C"][near]) ** 2, 0)) * np.sqrt(np.mean(np.abs(T[near]) ** 2, 0)) + 1e-9) ** 0.5).sum()
    apply(seg, seg["c"], np.full(len(seg["c"]), lag0))
    if fine and near.sum() > 8:
        # up to 100 degrees: a firing line that fades out and returns inverted can cost 90
        slow = 8.0 if seg["kind"] == "gear" else 2.5
        g, X = lag_curve(seg["C"][near], T[near], 0.14)
        X = gaussian_filter1d(X, slow, axis=0)
        lag = np.interp(np.arange(len(seg["c"])), np.flatnonzero(near), g[X.argmax(1)])
        apply(seg, seg["c"], gaussian_filter1d(lag, slow))
    return lag0, quality


def apply(seg, c, lag):
    """Move the segment's crank-angle zero later by `lag` cycles."""
    am = seg["am"]
    L = np.interp(am.cyc, c, lag)
    am.cyc = am.cyc - L
    seg["C"] = seg["C"] * np.exp(2j * np.pi * H[None] * lag[:, None])
    ends = np.interp([seg["ca"], seg["cb"]], c, lag)
    seg["ca"], seg["cb"] = seg["ca"] - ends[0], seg["cb"] - ends[1]
    seg["c"] = c - lag


def align_all(segs):
    by = {s["name"]: s for s in segs}
    load_order = ["pull_120", "pull_98", "pull_54", "pull_31", "pull_45", "pull_42", "pull_94", "pull_78", "pull_27", "pull_15",
                  "rev_7", "rev_5", "rev_4a", "rev_7b", "rev_15", "rev_15b", "pull_9"]
    over_order = ["coast_134", "coast_109", "coast_40", "coast_70", "coast_21", "fall_8", "fall_16",
                  "fall_26", "fall_5", "fall_7",
                  "fall_35", "fall_34", "fall_12", "fall_33", "fall_30", "fall_31",
                  "settle_10", "settle_18", "idle_b", "idle_a"]
    refs = {}
    for label, order in (("load", load_order), ("overrun", over_order)):
        ref = Ref()
        first = by[order[0]]
        if label == "overrun":
            # line the closed-throttle family up with the open-throttle one as well
            print("overrun reference vs load:", fit(first, refs["load"], fine=False))
        ref.add(first["rpm"], first["C"])
        for n in order[1:]:
            lag0, q = fit(by[n], ref)
            print(f"  {n:10s} shift {lag0*720:6.1f} deg   match {q:.2f}")
            ref.add(by[n]["rpm"], by[n]["C"])
        refs[label] = ref


if __name__ == "__main__":
    main(*sys.argv[1:])
