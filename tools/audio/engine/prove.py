"""Play the finished bank the way the game does, measure it, and draw it.

    prove.py <out dir>     writes WAVs, spectrograms (JPEG) and the rpm coverage chart

Numbers are printed next to the same numbers for the untouched recording, because "no clicks" and "no
flutter" only mean something against what the real engine does.
"""
import sys
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import soundfile as sf
from scipy.ndimage import median_filter
from scipy.signal import butter, sosfiltfilt

from common import SR, load, source, stft_db
from downmix import fold
from player import Track, bank, render

BLUE, ORANGE, AQUA, INK, INK2 = "#257de0", "#f47230", "#00b894", "#191919", "#666666"


def line(*pts):
    """Piecewise-linear control curve from (seconds, value) points."""
    t, v = np.array(pts, float).T
    return np.interp(np.arange(int(t[-1] * SR)) / SR, t, v)


def smooth(x, sec):
    n = int(sec * SR) | 1
    return np.convolve(np.pad(x, n // 2, mode="edge"), np.ones(n) / n, "valid")


def scenes():
    wander = lambda n, rpm: rpm + 9 * np.sin(np.arange(n) / SR * 2 * np.pi * .7) + 6 * np.sin(np.arange(n) / SR * 2 * np.pi * 1.9)
    s = {}
    n = 6 * SR
    s["idle_800"] = (wander(n, 800), np.zeros(n) - 0.1)
    s["sweep_up_down"] = (smooth(line((0, 900), (.5, 900), (9.5, 6400), (9.8, 6400), (21.5, 900), (22.5, 900)), .1),
                          line((0, .9), (9.7, .9), (9.8, -1), (22.5, -1)))
    s["full_range_up"] = (smooth(line((0, 800), (.5, 800), (10, 6900), (10.5, 6900)), .1), line((0, 1), (10.5, 1)))
    for r in (2000, 3000, 4500, 6000):
        s[f"hold_load_{r}"] = (np.full(4 * SR, float(r)), np.ones(4 * SR))
    for r in (3000, 5000):
        s[f"hold_overrun_{r}"] = (np.full(4 * SR, float(r)), -np.ones(4 * SR))
    # pull through two gears, lift, coast
    s["drive"] = (smooth(line((0, 2300), (4, 6300), (4.05, 6300), (4.3, 4300), (9.5, 6200), (9.7, 6200), (16, 2600)), .06),
                  line((0, 1), (4.0, 1), (4.03, -1), (4.28, -1), (4.33, 1), (9.5, 1), (9.6, -1), (16, -1)))
    s["free_revs"] = (smooth(line((0, 800), (1, 800), (1.6, 5200), (3.8, 900), (4.4, 850), (5.1, 6500), (8, 850), (9, 800)), .08),
                      line((0, -.1), (9, -.1)))
    return s


def track_error(x, rpm):
    """Median and 95th percentile error of the loudest line near the commanded firing order, %."""
    win = 8192
    f, t, S = stft_db(x, SR, win, 1200, 4)
    want = np.interp(t, np.arange(len(rpm)) / SR, rpm)
    e = []
    for j, r in enumerate(want):
        # any of orders 2, 4, 6 may be loudest
        best = max((S[(m := np.abs(f / (r / 60 * k) - 1) < .05), j].max(), k, f[m][S[m, j].argmax()]) for k in (2, 4, 6))
        e.append(abs(best[2] / (r / 60 * best[1]) - 1) * 100)
    return np.median(e), np.percentile(e, 95)


def pitch_wobble(x, rpm):
    """How far the firing line strays from the commanded one from moment to moment, % rms, counting loud
    moments more. A grain that kept its own speed while the engine moved on would show up here."""
    f = rpm / 30
    z = x * np.exp(-2j * np.pi * np.cumsum(f) / SR)
    lp = butter(3, 15, fs=SR, output="sos")
    z = (sosfiltfilt(lp, z.real) + 1j * sosfiltfilt(lp, z.imag))[::48]
    d = z[1:] * np.conj(z[:-1])
    dev = np.angle(d) * 1000 / (2 * np.pi) / f[::48][1:len(d) + 1] * 100
    w = np.abs(d) / (np.interp(np.arange(len(d)), np.arange(0, len(d), 100), [np.median(np.abs(d[max(0, i - 200):i + 200])) for i in range(0, len(d), 100)]) + 1e-15)
    w = np.clip(w, 0, 2)
    return float(np.sqrt((w * np.clip(dev, -30, 30) ** 2).sum() / w.sum()))


def cycle_levels(x, rpm):
    c = np.cumsum(rpm / 120 / SR)
    at = np.searchsorted(c, np.arange(1, int(c[-1])))
    return np.array([10 * np.log10(np.mean(x[a:b] ** 2) + 1e-12) for a, b in zip(at[:-1], at[1:])])


def steps(x, rpm):
    """Unevenness of loudness from cycle to cycle, after taking out the slow trend: (std, worst), dB."""
    lv = cycle_levels(x, rpm)
    d = lv - median_filter(lv, 9, mode="nearest")
    return d.std(), np.abs(d).max()


def clicks(x):
    """Worst 1 ms burst above 6 kHz against its surroundings (40 ms), dB."""
    y = sosfiltfilt(butter(4, 6000, "high", fs=SR, output="sos"), x) ** 2
    e = y[:len(y) // 48 * 48].reshape(-1, 48).mean(1)
    return 10 * np.log10((e / (median_filter(e, 41) + 1e-14)).max())


def flutter(x, rpm, changes):
    """Steady hold only. How far loudness swings in step with the grain changes, dB peak to peak, below and
    above 1 kHz. The engine's own once-per-cycle beat is divided out, and the same measurement at moments
    unrelated to the changes is what remains by chance. Also the likeness of one cycle to the next."""
    k = 120 * SR / rpm
    t = np.array([c[0] for c in changes]) * SR
    t = t[(t > 2 * k) & (t < len(x) - 4 * k)]
    rows = []
    for lo, hi in ((80, 1000), (1000, 6000)):
        y = sosfiltfilt(butter(4, (lo, hi), "band", fs=SR, output="sos"), x) ** 2
        y = np.convolve(y, np.ones(int(k / 4)) / int(k / 4), "same")
        own = np.array([y[int(q * k):int(q * k) + int(k)] for q in range(int(len(y) / k) - 1)]).mean(0)

        def swing(at):
            p = np.mean([y[int(a - k):int(a - k) + 3 * int(k)] for a in at], 0)
            ph = int(np.round(at[0] % k))
            q = p / np.roll(np.tile(own, 3), -((ph - int(k)) % int(k)))[:len(p)]
            return 10 * np.log10(q.max() / q.min())

        rng = np.random.default_rng(0)
        cyc = np.round((t - t[0]) / k)
        chance = np.mean([swing(t[0] + k * (cyc + rng.integers(0, 3, len(t)))) for _ in range(12)])
        rows.append((swing(t), chance))
    k = int(round(k))
    like = lambda z: float(z[:-k] @ z[k:] / np.sqrt((z[:-k] @ z[:-k]) * (z[k:] @ z[k:])))
    return rows, like(x)

def picture(x, name, out, fmax=2500, rpm=None, win=4096, title=""):
    f, t, S = stft_db(x, SR, win, max(120, len(x) // 1500), 2)
    b = f <= fmax
    S = S[b]
    # level per column removed a little so that quiet and loud parts can both be read
    top = np.percentile(S, 99.7)
    fig, ax = plt.subplots(figsize=(17, 6.2), constrained_layout=True)
    ax.pcolormesh(t, f[b], S, cmap="magma", vmin=top - 62, vmax=top, shading="nearest", rasterized=True)
    if rpm is not None:
        tt = np.arange(0, len(rpm), SR // 20)
        ax.plot(tt / SR, np.full(len(tt), np.nan))
        for q in range(0, len(tt), 2):
            ax.plot([tt[q] / SR], [rpm[tt[q]] / 30], ".", color="#5fd7ff", ms=1.5)
    ax.set(xlabel="seconds", ylabel="Hz", title=title, xlim=(0, len(x) / SR))
    fig.savefig(out / f"{name}.jpg", dpi=100, pil_kwargs=dict(quality=82))
    plt.close(fig)


def coverage(doc, out):
    """How many grains lie within 4 % of each rpm: that is what the player can choose from."""
    rows = [("load", BLUE, "throttle open"), ("overrun", ORANGE, "throttle closed, in gear"), ("free", AQUA, "standing still")]
    plt.rcParams.update({"font.family": "Segoe UI", "font.size": 12, "text.color": INK, "axes.labelcolor": INK2,
                         "xtick.color": INK2, "ytick.color": INK2})
    fig, axes = plt.subplots(3, 1, figsize=(14, 8.4), sharex=True, constrained_layout=True)
    grid = np.arange(700, 7001, 10)
    for ax, (b, col, what) in zip(axes, rows):
        g = [q for q in doc["grains"] if q["bank"] == b]
        r = np.array([q["rpm"] for q in g])
        gear = np.array([q["seg"].startswith(("pull", "coast")) for q in g])
        n = (np.abs(r[None] / grid[:, None] - 1) <= .04).sum(1)
        ax.fill_between(grid, n, color=col, alpha=.14, lw=0)
        ax.plot(grid, n, color=col, lw=2)
        ax.plot(r[gear], np.full(gear.sum(), -3.2), "|", color=INK2, ms=7, mew=.7)
        ax.plot(r[~gear], np.full((~gear).sum(), -6.4), "|", color=col, ms=7, mew=.7)
        gap = np.diff(r).max()
        ax.set_title(f"{b}: {what}. {len(g)} grains, {r.min():.0f} to {r.max():.0f} rpm, widest gap {gap:.0f} rpm", loc="left", fontsize=13)
        ax.set_ylim(-9, max(30, n.max() * 1.1))
        ax.set_yticks([0, 10, 20, 30])
        ax.axhline(6, color=INK2, lw=.8, ls=(0, (4, 4)))
        ax.axvline(6500, color=INK2, lw=.8)
        ax.grid(axis="y", color="#e6e6e6", lw=.8)
        ax.set_axisbelow(True)
        for sp in ("top", "right", "left"):
            ax.spines[sp].set_visible(False)
        ax.tick_params(length=0)
    axes[0].text(6520, 27, "limiter 6,500", color=INK2, fontsize=11, va="top")
    axes[0].text(880, 27, "dashed line: 6 grains, the number the player draws from", color=INK2, fontsize=11, va="top")
    axes[1].set_ylabel("grains within 4 % of this rpm")
    axes[2].set_xlabel("engine rpm.   Ticks under each chart: every grain (upper row cut from driving in gear, lower row from standing still)")
    axes[2].set_xlim(700, 7020)
    fig.savefig(out / "rpm-coverage.png", dpi=100)
    plt.close(fig)


def main(out):
    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    doc = bank()
    coverage(doc, out)
    if "--chart-only" in sys.argv:
        return
    print(f"{'render':20s} {'rpm err med/95%':>16s} {'wobble':>8s} {'level step std/max':>19s} {'click dB':>9s} {'swing at grain change <1k / >1k (chance)':>42s} {'cycle likeness raw/cabin':>25s}")
    for name, (rpm, ld) in scenes().items():
        banks = ("free",) if name == "free_revs" else ("load", "overrun")
        log = []
        x = render(doc, rpm, ld, banks=banks, log=log)
        e = track_error(x, rpm)
        st = steps(x, rpm)
        fl = None
        if name.startswith("hold"):
            n = len(rpm)
            mine = log[:len(log) // 2] if ld[0] > 0 else log[len(log) // 2:]  # changes of the bank that is heard
            fl = flutter(x, rpm[0], [c for c in mine])
            cab = flutter(render(doc, rpm, ld, banks=banks, cabin=True), rpm[0], mine)[1]
        print(f"{name:20s} {e[0]:7.2f} / {e[1]:5.2f} % {pitch_wobble(x, rpm):6.2f} % {st[0]:9.2f} / {st[1]:5.2f} {clicks(x):9.1f} "
              + (f"{fl[0][0][0]:18.1f} ({fl[0][0][1]:.1f}) / {fl[0][1][0]:.1f} ({fl[0][1][1]:.1f}) dB {fl[1]:18.2f} / {cab:.2f}" if fl else ""))
        sf.write(out / f"{name}.wav", x * min(1.0, 0.7 / np.abs(x).max()), SR, subtype="PCM_16")
        if name in ("sweep_up_down", "drive", "free_revs"):
            y = render(doc, rpm, ld, banks=banks, cabin=True)
            sf.write(out / f"{name}_cabin.wav", y * min(1.0, 0.7 / np.abs(y).max()), SR, subtype="PCM_16")
        picture(x, name, out, rpm=None, title=f"{name}: rendered from the grain bank")
    # the same yardsticks on the untouched recording
    st = load(source("141245")[0]).astype(np.float64)
    ref = fold(st[int(120.1 * SR):int(145.2 * SR)])
    import pickle
    if len(sys.argv) > 2 and not sys.argv[2].startswith("--"):
        segs = {s["name"]: s for s in pickle.load(open(Path(sys.argv[2]) / "segments.pkl", "rb"))}
        for n in ("pull_120", "coast_134", "idle_b", "fall_8"):
            s = segs[n]
            a, b = int(s["am"].sample_of(s["ca"])), int(s["am"].sample_of(s["cb"]))
            x = s["raw"][a:b]
            rpm = s["am"].rpm_at(np.interp(np.arange(a, b, 64), s["am"].pos, s["am"].cyc), .5)
            rpm = np.interp(np.arange(b - a), np.arange(0, b - a, 64), rpm)
            e, q = track_error(x, rpm), steps(x, rpm)
            print(f"{'RECORDING ' + n:20s} {e[0]:7.2f} / {e[1]:5.2f} % {pitch_wobble(x, rpm):6.2f} % {q[0]:9.2f} / {q[1]:5.2f} {clicks(x):9.1f}")
    picture(ref, "recording_pull_and_coast", out, title="the real recording, for comparison: 141245, 120.1 to 145.2 s")


if __name__ == "__main__":
    main(sys.argv[1])
