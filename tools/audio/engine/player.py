"""Offline stand-in for the game's engine voice: a line-by-line port of src/audio/dsp/engine.ts
(grain choice, half-cycle fades, 60 ms holds, whole-cycle starts, equal-power bank blend), so the
proof renders behave as the game does. Cabin tone and levels follow cabin.ts."""
import json

import numpy as np
import soundfile as sf
from scipy.signal import lfilter

from common import OUT, SR

FADE, HOLD, MAX_DETUNE, CANDIDATES, RECENT = 0.5, 0.06, 0.04, 6, 3
IDLE, LIMITER = 800.0, 6500.0


def fade(p):
    a = 0.5 - 0.5 * np.cos(np.pi * np.clip(p, 0, 1))
    b = 1 - a
    return a / np.sqrt(a * a + b * b + 1.2 * a * b)


class Track:
    def __init__(self, doc, bank):
        self.x, sr = sf.read(OUT / doc["files"][bank], dtype="float64")
        assert sr == SR and self.x.ndim == 1
        g = [q for q in doc["grains"] if q["bank"] == bank]
        for k in ("rpm", "offset", "length", "cycles", "rms", "hnr"):
            setattr(self, k, np.array([q[k] for q in g]))
        self.seg = [q["seg"] for q in g]


def choose(rpm, target, recent, rnd):
    lo = int(np.abs(rpm - target).argmin())
    hi = lo + 1
    first, pool, taken = -1, [], 0
    while taken < CANDIDATES and (lo >= 0 or hi < len(rpm)):
        if hi >= len(rpm) or (lo >= 0 and target - rpm[lo] <= rpm[hi] - target):
            i, lo = lo, lo - 1
        else:
            i, hi = hi, hi + 1
        taken += 1
        if pool and abs(rpm[i] / target - 1) > MAX_DETUNE:
            break
        if first < 0:
            first = i
        if i not in recent:
            pool.append(i)
    return pool[min(len(pool) - 1, int(rnd * len(pool)))] if pool else first


def cubic(s, pos):
    i = np.floor(pos).astype(int)
    f = pos - i
    i = np.clip(i, 1, len(s) - 3)
    a, b, c, d = s[i - 1], s[i], s[i + 1], s[i + 2]
    return ((((0.5 * (d - a) + 1.5 * (b - c)) * f + (a - 2.5 * b + 2 * c - 0.5 * d)) * f + 0.5 * (c - a)) * f) + b


def stream(tr, rpm, phase, rng, log=None):
    """One bank played along a phase track. Every grain is brought to the same loudness, as the game does."""
    out = np.zeros(len(phase))
    recent, voices, cur = [], [], None
    starts = np.searchsorted(phase, np.arange(np.ceil(phase[0]), np.floor(phase[-1]) + 1))
    for n0 in starts:
        cyc, r = np.round(phase[n0]), rpm[n0]
        if cur is not None:
            g, s = cur["g"], cur["start"]
            left = tr.cycles[g] - (cyc - s)
            if left >= 1 + FADE and abs(r / tr.rpm[g] - 1) <= MAX_DETUNE and (cyc - s) * 120 / r < HOLD:
                continue
            cur["end"] = cyc
        g = choose(tr.rpm, r, recent, rng.random())
        recent = (recent + [g])[-RECENT:]
        if log is not None:
            log.append((n0 / SR, r, tr.rpm[g]))
        cur = dict(g=g, start=cyc, end=np.inf, hard=cur is None)
        voices.append(cur)
    for v in voices:
        a, b = np.searchsorted(phase, [v["start"], v["end"] + FADE])
        p = phase[a:b] - v["start"]
        w = np.ones(len(p)) if v["hard"] else fade(p / FADE)
        q = (phase[a:b] - v["end"]) / FADE
        w = w * np.where(q > 0, fade(1 - q), 1.0)
        g = v["g"]
        k = tr.cycles[g]
        local = np.where(p < k, p, p - k)
        out[a:b] += w * cubic(tr.x, tr.offset[g] + local * tr.length[g] / k) / tr.rms[g]
    return out


def biquad(x, kind, f, q, db=0.0):
    w = 2 * np.pi * f / SR
    c, al = np.cos(w), np.sin(w) / (2 * q)
    if kind == "lowpass":
        b, a = [(1 - c) / 2, 1 - c, (1 - c) / 2], [1 + al, -2 * c, 1 - al]
    else:
        g = 10 ** (db / 40)
        b, a = [1 + al * g, -2 * c, 1 - al * g], [1 + al / g, -2 * c, 1 - al / g]
    return lfilter(np.array(b) / a[0], np.array(a) / a[0], x)


def render(doc, rpm, load, seed=1, banks=("load", "overrun"), cabin=False, log=None):
    """rpm and load (-1..1) per sample. Returns the engine at its design level (audio-design.md)."""
    rng = np.random.default_rng(seed)
    phase = np.cumsum(rpm / 120 / SR)
    # idle lope: each cycle up to 1.5 % fast or slow below 1200 rpm
    j = 1 + rng.uniform(-0.015, 0.015, int(phase[-1]) + 3)[phase.astype(int)] * (rpm < 1200)
    phase = np.cumsum(rpm * j / 120 / SR)
    a = 1 / (0.07 * SR)
    ld = lfilter([a], [1, a - 1], load, zi=[load[0] * (1 - a)])[0]
    u = np.clip((ld + 0.15) / 0.5, 0, 1)
    x = u * u * (3 - 2 * u) * np.pi / 2
    if len(banks) == 1:
        y = stream(Track(doc, banks[0]), rpm, phase, rng, log)
    else:
        y = stream(Track(doc, banks[0]), rpm, phase, rng, log) * np.sin(x)
        y += stream(Track(doc, banks[1]), rpm, phase, rng, log) * np.cos(x)
    r = np.clip((rpm - IDLE) / (LIMITER - IDLE), 0, 1)
    if cabin:  # two fixed tones cross-faded, close enough to the game's moving filter for a check
        op = biquad(biquad(biquad(y, "lowpass", 4000, .707), "peak", 150, 1.4, 3), "peak", 420, 1, 3)
        cl = biquad(biquad(y, "lowpass", 1600, .707), "peak", 150, 1.4, 3)
        k = np.clip(ld, 0, 1)
        y = op * k + cl * (1 - k)
    lev = -33 + 13 * r + 10 * np.clip(ld, 0, 1) ** 0.7 - 3 * np.clip(-ld, 0, 1)
    return y * 10 ** (lev / 20)


def bank():
    return json.loads((OUT / "bank.json").read_text(encoding="utf-8"))
