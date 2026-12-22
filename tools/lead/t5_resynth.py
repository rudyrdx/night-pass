"""Audio director's independent resynthesis from the delivered grain bank.

Not the game's player: a minimal one, to judge the bank itself. Picks among the
nearest grains at each cycle boundary, resamples to the commanded rpm, joins with
a 2 ms crossfade. Writes a WAV and prints how far it had to resample.

    python t5_resynth.py <out.wav> sweep|steady3000|idle|blips [seed]
"""
import json
import sys

import numpy as np
import soundfile as sf

ROOT = "public/assets/audio/engine/"
b = json.load(open(ROOT + "bank.json", encoding="utf-8"))
SR = b["sampleRate"]
audio = {k: sf.read(ROOT + v)[0] for k, v in b["files"].items() if k != "start"}
grains = {k: [g for g in b["grains"] if g["bank"] == k] for k in audio}
rpms = {k: np.array([g["rpm"] for g in v]) for k, v in grains.items()}
FADE = int(0.002 * SR)


def plan(kind):
    """List of (duration s, rpm at start, rpm at end, bank)."""
    if kind == "sweep":
        return [(1.0, 900, 900, "load"), (8.0, 900, 6400, "load"), (0.5, 6400, 6400, "load"), (8.0, 6400, 900, "overrun"), (1.0, 900, 900, "overrun")]
    if kind == "steady3000":
        return [(4.0, 3000, 3000, "load")]
    if kind == "idle":
        return [(6.0, 800, 800, "free")]
    if kind == "blips":
        return [(1.0, 800, 800, "free"), (0.5, 800, 4500, "free"), (1.2, 4500, 800, "free"), (0.8, 800, 800, "free"), (0.4, 800, 6200, "free"), (1.6, 6200, 800, "free"), (1.0, 800, 800, "free")]
    raise SystemExit("unknown plan")


def main():
    out, kind = sys.argv[1], sys.argv[2]
    rng = np.random.default_rng(int(sys.argv[3]) if len(sys.argv) > 3 else 1)
    segs = plan(kind)
    total = sum(s[0] for s in segs)
    y = np.zeros(int((total + 1) * SR))
    pos = 0
    last = None
    stretch = []
    t0 = 0.0
    for dur, r0, r1, bank in segs:
        end = int((t0 + dur) * SR)
        while pos < end:
            frac = (pos / SR - t0) / dur
            rpm = r0 * (r1 / r0) ** frac  # exponential glide
            order = np.argsort(np.abs(np.log(rpms[bank] / rpm)))[:5]
            order = [i for i in order if (bank, i) != last] or list(order)
            # prefer cleaner grains among the candidates
            w = np.array([10 ** (grains[bank][i]["hnr"] / 20) for i in order])
            i = int(rng.choice(order, p=w / w.sum()))
            g = grains[bank][i]
            last = (bank, i)
            ratio = rpm / g["rpm"]  # >1 plays faster
            stretch.append(abs(ratio - 1))
            src = audio[bank][g["offset"]: g["offset"] + g["length"] + int(FADE * ratio) + 2]
            n = int(round(g["length"] / ratio))
            idx = np.arange(n + FADE) * ratio
            idx = idx[idx < len(src) - 1]
            lo = idx.astype(int)
            fr = idx - lo
            piece = (src[lo] * (1 - fr) + src[lo + 1] * fr) * (0.1 / max(g["rms"], 1e-4))
            body = min(n, len(piece))
            ramp = np.linspace(0, 1, FADE)
            piece[:FADE] *= ramp
            if len(piece) > body:
                tail = len(piece) - body
                piece[body:] *= np.linspace(1, 0, tail)
            if pos + len(piece) > len(y):
                break
            # the previous grain's faded tail overlaps this grain's fade-in
            y[pos: pos + len(piece)] += piece
            pos += body
        t0 += dur
    y = y[:pos]
    sf.write(out, y / max(1.0, np.abs(y).max() / 0.9), SR, subtype="PCM_16")
    s = np.array(stretch)
    print(f"{kind}: {len(s)} grains played, resample median {100 * np.median(s):.1f}%, p95 {100 * np.percentile(s, 95):.1f}%, worst {100 * s.max():.1f}%")


if __name__ == "__main__":
    main()
