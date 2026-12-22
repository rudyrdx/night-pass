"""Which fixed way of getting from stereo to mono keeps the engine best along whole pulls and coasts?

    probe_downmix.py <work dir>

For every tracked segment, twice per engine cycle: strength of the firing line (orders 2 and 4) in the
left capsule, the right capsule, the plain sum and the phase-turned fold. Printed: how far each falls
below the louder single capsule (median / worst 5 % of the time), and how much of the 40-1000 Hz sound
repeats from cycle to cycle.
"""
import pickle
import sys
from pathlib import Path

import numpy as np

from common import SR, load, source
from downmix import fold_phase_turned
from phase import Oversampled, cycles_matrix

segs = pickle.load(open(Path(sys.argv[1]) / "segments.pkl", "rb"))
files = {k: load(source(k)[0]).astype(np.float64) for k in ("141240", "141245")}
tot = {}
print(f"{'':10s} firing line below the louder capsule, median/worst 5 % dB    | cycle-to-cycle repeat 40-1000 Hz")
for s in segs:
    if s["bank"] == "idle":
        continue
    a = int(s["t0"] * SR)
    st = files[s["file"]][a:a + len(s["x"])]
    c = {"left": st[:, 0], "right": st[:, 1], "sum": st.mean(1), "fold": fold_phase_turned(st)}
    lev, rep = {}, {}
    for k, x in c.items():
        c0, M = cycles_matrix(Oversampled(x), s["am"], 512, 2, 0.5)
        ok = (c0 >= s["ca"]) & (c0 + 2 <= s["cb"])
        C = np.fft.rfft(M[ok] * np.hanning(1024), axis=1)
        lev[k] = 10 * np.log10(np.abs(C[:, 8]) ** 2 + np.abs(C[:, 16]) ** 2 + 1e-12)
        w = M[ok][::2]
        f = np.arange(513)[None] / 2 * s["am"].rpm_at(c0[ok][::2] + 1)[:, None] / 120
        F = np.fft.rfft(w, axis=1)
        F[(f < 40) | (f > 1000)] = 0
        w = np.fft.irfft(F, 1024, axis=1)
        p, q = w[:, :512], w[:, 512:]
        rep[k] = float((p * q).sum() / np.sqrt((p * p).sum() * (q * q).sum()))
    best = np.maximum(lev["left"], lev["right"])
    d = {k: lev[k] - best for k in c}
    print(f"{s['name']:10s} " + "  ".join(f"{k} {np.median(d[k]):5.1f}/{np.percentile(d[k], 5):5.1f}" for k in c)
          + "  | " + "  ".join(f"{k} {rep[k]:.2f}" for k in c))
    for k in c:
        tot.setdefault((s["bank"], k), []).append((d[k], rep[k], len(d[k])))
print()
for b in ("load", "overrun"):
    for k in ("left", "right", "sum", "fold"):
        d = np.concatenate([q[0] for q in tot[b, k]])
        r = np.average([q[1] for q in tot[b, k]], weights=[q[2] for q in tot[b, k]])
        print(f"{b:8s} {k:6s} median {np.median(d):5.1f}  worst 5 % {np.percentile(d, 5):6.1f}  time more than 1 dB down {100*np.mean(d < -1):3.0f} %   "
              f"more than 6 dB down {100*np.mean(d < -6):3.0f} %   repeat {r:.3f}")
