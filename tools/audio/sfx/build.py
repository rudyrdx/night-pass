"""Cuts, loops and levels the recordings in assets-raw/audio/sfx and writes the manifest.

  build.py            build everything

Run fetch.py first, check.py afterwards. All output is 48 kHz.

- Loops sit at -23 dBFS RMS (loudest channel), one-shots peak at -6 dBFS. Both then
  need no correction, so gainDb is 0; a loop whose peaks would pass -1 dBFS is
  turned down instead, and gainDb says by how much to turn it up again. floorDb is
  the quietest 50 ms of a loop.
- loopStart and loopEnd are sample positions at 48 kHz. Opus files carry 0.25 s of
  the loop's own end before loopStart and of its own start after loopEnd, so the
  codec's edges are never heard; the join is then placed where the decoded sound fits best.
- A file the user downloaded by hand into assets-raw/audio/sfx/manual/ replaces the
  recording in SOUNDS under the same id, without any change here. manual.json lists
  the names it may have. The part to use is then found by measurement.
"""
import json
import subprocess
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy.ndimage import median_filter, uniform_filter1d
from scipy.signal import butter, sosfiltfilt

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
RAW = ROOT / "assets-raw" / "audio" / "sfx"
OUT = ROOT / "public" / "assets" / "audio" / "sfx"
SR = 48000
MARGIN = SR // 4
LOOP_RMS = -23.0
SHOT_PEAK = -6.0

# at: seconds in the recording. hp / lp: filter corners in Hz. even: smooth slow level changes.
# seconds: how much to take from a file the user supplied (default 30 for loops).
# Times were chosen from spectrograms (look.py) and the measurements in the report.
SOUNDS = [
    # ---- loops
    dict(id="cabin_roll", kind="loop", key="drive_gein", at=(312, 346), hp=35, lp=4000, even=True, stereo=True,
         note="Steady cruise heard inside a car, engine low in the mix."),
    dict(id="spray", kind="loop", key="car_in_rain", at=(44.5, 55.5), hp=700, lp=8000, even=True,
         note="Hiss of a car on a wet road; the engine below 700 Hz is filtered out."),
    dict(id="gravel", kind="loop", key="truck_gravel", at=(27.5, 48), hp=220, lp=6000, even=True,
         note="Heavy vehicle rolling on gravel."),
    dict(id="squeal", kind="loop", key="tire_squeals", at=(25.7, 29.2), hp=300, lp=7000, even=True, xf=0.5, seconds=3.5,
         note="One tyre squeal held at about 504 Hz; pitch it with the playback rate."),
    dict(id="wind", kind="loop", key="wind_steady", at=(27.5, 62), hp=80, lp=8000, even=True,
         note="Film-library wind, not recorded in a car."),
    dict(id="rain_roof", kind="loop", key="rain_gorica", at=(90.5, 121), hp=60, even=True, stereo=True,
         note="Rain on a parked car, heard inside."),
    dict(id="rain_roof_heavy", kind="loop", key="rain_beach", at=(290, 322), hp=120, stereo=True,
         note="Heavy rain on a parked car, heard inside; the sea below 120 Hz is filtered out."),
    dict(id="rain_glass", kind="loop", key="rain_ypsilanti", at=(13, 41), hp=500, stereo=True,
         note="Light rain in a parked car with separate drops ticking."),
    dict(id="rattle_bed", kind="loop", key="forest_road", at=(298, 325), hp=1200, even=True, stereo=True,
         note="Trim and fittings of a car on an unpaved forest road, heard inside; road rumble filtered out."),
    dict(id="scrape_metal", kind="loop", key="metal_scrape_red", at=(15.5, 22.6), hp=350, lp=7000, even=True,
         note="Continuous metal scrape, for guard rails."),
    dict(id="scrape_rough", kind="loop", key="belly_cement", at=(3.55, 7.55), hp=60, lp=10000, even=True, xf=0.8,
         note="Car body sliding on cement, for walls and rock."),
    dict(id="night_air", kind="loop", key="night_quiet", at=(371.5, 394.5), hp=60, even=True, stereo=True,
         note="Quiet night in the country."),
    dict(id="horn", kind="held", key="horn_2cv", at=(2.70, 3.33),
         note="Play from 0; repeat loopStart..loopEnd while held; on release switch loop off and let it run out."),
    # ---- one-shots
    dict(id="wiper_stroke_1", kind="oneshot", onset=False, key="rest_stop", at=(5.62, 6.50), hp=60, fade=0.12, note="One wiper stroke with its thump, heard inside, light rain behind it."),
    dict(id="wiper_stroke_2", kind="oneshot", onset=False, key="rest_stop", at=(6.50, 7.34), hp=60, fade=0.12),
    dict(id="wiper_stroke_3", kind="oneshot", onset=False, key="rest_stop", at=(8.18, 9.02), hp=60, fade=0.12),
    dict(id="gear_lever_1", kind="oneshot", key="gear_lever", at=(5.28, 6.05), hp=50),
    dict(id="gear_lever_2", kind="oneshot", key="gear_lever", at=(21.28, 22.05), hp=50),
    dict(id="gear_lever_3", kind="oneshot", key="gear_lever", at=(29.68, 30.45), hp=50),
    dict(id="handbrake_1", kind="oneshot", key="handbrake_a", at=(16.865, 17.30), hp=250),
    dict(id="handbrake_2", kind="oneshot", key="handbrake_a", at=(11.04, 11.32), hp=250),
    dict(id="handbrake_3", kind="oneshot", key="handbrake_a", at=(11.55, 11.80), hp=250),
    dict(id="impact_metal_1", kind="oneshot", key="crash_two", at=(0.05, 1.95), hp=40, fade=0.5),
    dict(id="impact_metal_2", kind="oneshot", key="crash_sweet", at=(0.45, 2.00), hp=40, fade=0.5),
    dict(id="impact_metal_3", kind="oneshot", key="side_swipes", at=(40.07, 41.75), hp=40, fade=0.4),
    dict(id="impact_concrete_1", kind="oneshot", key="cement_crash", at=(11.215, 12.9), hp=40, fade=0.5),
    dict(id="impact_concrete_2", kind="oneshot", key="cement_crash", at=(15.7, 17.2), hp=40, fade=0.4),
    dict(id="impact_concrete_3", kind="oneshot", key="stone_fall", at=(2.60, 3.95), hp=40, fade=0.5),
    dict(id="suspension_thump_1", kind="oneshot", key="volvo_bumpy", at=(1257.85, 1258.50), hp=35, attack=0.01, fade=0.25, note="Bump taken by an old car, heard inside."),
    dict(id="suspension_thump_2", kind="oneshot", key="volvo_bumpy", at=(1477.22, 1477.75), hp=35, attack=0.01, fade=0.25),
    dict(id="suspension_thump_3", kind="oneshot", key="volvo_bumpy", at=(480.23, 480.80), hp=35, attack=0.01, fade=0.25),
    dict(id="gravel_stones_1", kind="oneshot", key="truck_gravel", at=(9.61, 9.95), hp=300, fade=0.2),
    dict(id="gravel_stones_2", kind="oneshot", key="truck_gravel", at=(10.98, 11.27), hp=300, fade=0.15),
    dict(id="gravel_stones_3", kind="oneshot", key="rock_debris", at=(5.95, 6.75), hp=200, fade=0.3, note="Rock and dirt debris."),
    dict(id="exhaust_pop_1", kind="oneshot", key="backfire", at=(1.78, 2.55), hp=40, fade=0.45),
    dict(id="exhaust_pop_2", kind="oneshot", key="backfire", at=(3.97, 4.62), hp=40, fade=0.35),
    dict(id="exhaust_pop_3", kind="oneshot", key="backfire", at=(5.02, 5.78), hp=40, fade=0.4),
    dict(id="timer_beep", kind="oneshot", key="beep_gas", at=(21.26, 21.32), hp=600, fade=0.008, note="A gas detector's tone near 2.2 kHz, for the dashboard lap timer."),
]


def db(v: float) -> float:
    return 20 * np.log10(max(v, 1e-9))


def lin(d: float) -> float:
    return 10 ** (d / 20)


def decode(path: Path, at=None) -> np.ndarray:
    """Any audio file to float32 at 48 kHz, shape (samples, channels)."""
    channels = sf.info(str(path)).channels if path.suffix.lower() in (".wav", ".flac", ".ogg", ".mp3") else 2
    cut = ["-ss", str(at[0]), "-t", str(at[1] - at[0])] if at else []
    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", str(path), *cut, "-vn", "-ac", str(channels), "-ar", str(SR), "-f", "f32le", "-"],
        check=True, capture_output=True,
    ).stdout
    return np.frombuffer(raw, np.float32).reshape(-1, channels).astype(np.float64)


def tidy(x: np.ndarray, s: dict) -> np.ndarray:
    if not s.get("stereo"):
        x = x.mean(1, keepdims=True)
    if s.get("hp"):
        x = sosfiltfilt(butter(2, s["hp"], "high", fs=SR, output="sos"), x, axis=0)
    if s.get("lp"):
        x = sosfiltfilt(butter(2, s["lp"], "low", fs=SR, output="sos"), x, axis=0)
    return x


def rms(x: np.ndarray) -> float:
    """Of the loudest channel."""
    return float(np.sqrt((x**2).mean(0)).max())


def levels(x: np.ndarray, seconds: float) -> np.ndarray:
    w = int(seconds * SR)
    k = len(x) // w
    return 10 * np.log10((x[: k * w] ** 2).mean(1).reshape(k, w).mean(1) + 1e-12)


# ---- finding the part to use in a file nobody has looked at ----------------------------------------


def steady_part(x: np.ndarray, seconds: float) -> tuple[float, float]:
    """The stretch whose level changes least and that has the fewest sudden peaks."""
    l = levels(x, 0.1)
    n = min(int(seconds / 0.1), len(l) - 20)
    if n < 20:
        return 0.0, len(x) / SR
    best = min(
        range(10, len(l) - n - 9, 5),
        key=lambda i: np.ptp(uniform_filter1d(l[i : i + n], 20)) + 0.3 * (l[i : i + n].max() - np.median(l[i : i + n])),
        default=0,
    )
    return best * 0.1, (best + n) * 0.1


def events(x: np.ndarray, count: int, longest: float) -> list[tuple[float, float]]:
    """The clearest separate sounds, in order of time."""
    l = levels(x, 0.01)
    over = l - median_filter(l, 301)
    taken: list[tuple[float, float]] = []
    for i in np.argsort(-over):
        if len(taken) == count or over[i] < 10:
            break
        a = i
        while a > 0 and i - a < 15 and over[a - 1] > 6:
            a -= 1
        b = i
        while b < len(l) - 1 and (b - a) * 0.01 < longest and over[b + 1] > 3:
            b += 1
        span = (max(0, a - 1) * 0.01, (b + 2) * 0.01)
        if all(span[1] < t[0] or span[0] > t[1] for t in taken):
            taken.append(span)
    return sorted(taken)


# ---- making the sounds ------------------------------------------------------------------------------


def even_out(x: np.ndarray, window: float = 1.0, most: float = 7.0) -> np.ndarray:
    """Removes slow swells, wrapping round so that the loop's ends agree."""
    p = uniform_filter1d((x**2).mean(1), int(window * SR), mode="wrap")
    g = np.clip(10 * np.log10(p.mean() / np.maximum(p, 1e-12)), -most, most)
    return x * lin(uniform_filter1d(g, int(window * SR / 2), mode="wrap"))[:, None]


def close_loop(x: np.ndarray, xf: float) -> np.ndarray:
    """Folds the last xf seconds over the first. The end is slid by up to 25 ms to where the two agree best."""
    n = int(xf * SR)
    head = x[:n].mean(1)
    reach = int(0.025 * SR)
    tail = x[-(n + reach) :].mean(1)
    size = 1 << int(np.ceil(np.log2(len(tail) + n)))
    corr = np.fft.irfft(np.fft.rfft(tail, size) * np.conj(np.fft.rfft(head, size)), size)[: reach + 1]
    energy = np.convolve(tail**2, np.ones(n), "valid")[: reach + 1]
    score = corr / np.sqrt(energy * (head**2).sum() + 1e-12)
    slide = int(score.argmax())
    r = float(np.clip(score[slide], 0, 1))
    end = len(x) - reach + slide
    t = np.linspace(0, np.pi / 2, n)[:, None]
    a, b = np.cos(t), np.sin(t)
    fold = (x[end - n : end] * a + x[:n] * b) / np.sqrt(1 + 2 * r * a * b)
    return np.concatenate([x[n : end - n], fold])


def floor_of(x: np.ndarray) -> float:
    """The quietest 50 ms (1st percentile), dBFS."""
    return round(float(np.percentile(levels(x, 0.05), 1)), 1)


def make_loop(x: np.ndarray, s: dict) -> tuple[np.ndarray, float]:
    x = close_loop(x, s.get("xf", 1.5))
    if s.get("even"):
        x = even_out(x)
    x = x * lin(LOOP_RMS) / rms(x)
    over = max(0.0, db(np.abs(x).max()) + 1.0)
    return x * lin(-over), round(over, 1)


def make_held(x: np.ndarray) -> tuple[np.ndarray, int, int]:
    """A steady note with its own start and end, and loop points a whole number of periods apart."""
    x = x.mean(1)
    l = levels(x[:, None], 0.005)
    loud = np.flatnonzero(l > l.max() - 40)
    x = x[max(0, loud[0] - 1) * 240 : (loud[-1] + 2) * 240].copy()
    l = levels(x[:, None], 0.005)
    flat = np.flatnonzero(l > l.max() - 1.5)
    a, b = int(flat[0] + 6) * 240, int(flat[-1] - 4) * 240
    n = int(0.04 * SR)
    ref = x[a : a + n]
    starts = np.arange(a + int(0.15 * SR), b - n)
    err = [((x[i : i + n] - ref) ** 2).sum() for i in starts]
    end = int(starts[int(np.argmin(err))])
    # The 20 ms before the loop's end become the 20 ms before its start.
    m = int(0.02 * SR)
    w = np.linspace(0, 1, m)
    x[end - m : end] = x[end - m : end] * (1 - w) + x[a - m : a] * w
    x[: 96] *= np.linspace(0, 1, 96)
    x[-480:] *= np.linspace(1, 0, 480)
    return (x * lin(LOOP_RMS) / rms(x[a:end, None]))[:, None], a, end


def make_shot(x: np.ndarray, s: dict) -> np.ndarray:
    x = x.mean(1, keepdims=True)
    if s.get("onset", True):
        # Start 4 ms before the sound does: anything quieter in front of it would play as a delay.
        l = levels(x, 0.002)
        first = int(np.argmax(l > l.max() - 20))
        x = x[max(0, first - 2) * 96 :]
    n, m = int(s.get("attack", 0.002) * SR), int(min(s.get("fade", 0.15), len(x) / SR / 2) * SR)
    x[:n] *= (0.5 - 0.5 * np.cos(np.linspace(0, np.pi, n)))[:, None]
    x[-m:] *= (0.5 + 0.5 * np.cos(np.linspace(0, np.pi, m)))[:, None]
    return x * lin(SHOT_PEAK) / np.abs(x).max()


def write_opus(name: str, x: np.ndarray) -> None:
    kbps = 128 if x.shape[1] == 2 else 80
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ar", str(SR), "-ac", str(x.shape[1]), "-i", "-", "-map_metadata", "-1",
         "-c:a", "libopus", "-b:a", f"{kbps}k", "-application", "audio", "-fflags", "+bitexact", "-flags:a", "+bitexact", str(OUT / name)],
        input=x.astype(np.float32).tobytes(), check=True,
    )


def place_join(name: str, period: int) -> int:
    """Where to put loopStart in the encoded file. The loop repeats exactly every `period` samples, so both
    points can slide together: to where the decoded sound agrees best and no drop or rattle is sounding."""
    x = decode(OUT / name)
    first, last = MARGIN // 5, 2 * MARGIN - MARGIN // 5
    hi = sosfiltfilt(butter(4, 6000, "high", fs=SR, output="sos"), x.mean(1))
    loud = uniform_filter1d(hi**2, 240)
    around = np.maximum.reduce([np.maximum(np.roll(loud, d), np.roll(loud, d + period)) for d in range(-960, 961, 240)])
    calm = around[first:last] <= np.percentile(around[first:last], 40)
    gap = np.abs(x[first:last] - x[first + period : last + period]).max(1)
    miss = np.maximum(gap, np.roll(gap, 1))
    return first + int(np.argmin(np.where(calm, miss, np.inf)))


def write_wav(name: str, x: np.ndarray) -> None:
    sf.write(OUT / name, np.clip(x, -1, 1), SR, subtype="PCM_16")


# ---- what goes in -----------------------------------------------------------------------------------


def by_hand() -> dict[str, tuple[Path, dict]]:
    """id -> the file the user has supplied for it. Ids of one-shots are given without a number."""
    found = {}
    for spec in json.loads((HERE / "manual.json").read_text("utf-8")):
        for folder in ("manual", "bigsoundbank"):
            for path in sorted((RAW / folder).glob(spec["file"])):
                if path.suffix.lower() in (".wav", ".flac", ".aif", ".aiff", ".ogg", ".mp3", ".m4a"):
                    found.setdefault(spec["id"], (path, spec))
    return found


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    db_ = json.loads((RAW / "sources.json").read_text("utf-8"))
    hand = by_hand()
    files, rows = set(), []
    parts: dict[str, list] = {}
    for s in SOUNDS:
        s = dict(s)
        base = s["id"].rstrip("0123456789").rstrip("_") if s["kind"] == "oneshot" else s["id"]
        if base in hand:
            path, src = hand[base]
            x = tidy(decode(path), s)
            if s["kind"] == "oneshot":
                if base not in parts:
                    parts[base] = events(x, sum(o["id"].startswith(base + "_") for o in SOUNDS), 1.5)
                number = int(s["id"].rsplit("_", 1)[1]) - 1 if s["id"][-1].isdigit() else 0
                if number >= len(parts[base]):
                    print(f"{s['id']}: {path.name} has only {len(parts[base])} separate sounds, left out")
                    continue
                span = parts[base][number]
            else:
                span = steady_part(x, s.get("seconds", 30))
            x = x[int(span[0] * SR) : int(span[1] * SR)]
            s.pop("note", None)
            preview = False
            print(f"{s['id']}: from {path.name}, {span[0]:.2f}-{span[1]:.2f} s")
        else:
            src = db_.get(s["key"])
            if not src:
                print(f"{s['id']}: no recording, left out")
                continue
            path = RAW / src["file"]
            if s["at"] is None:
                x = tidy(decode(path), s)
                span = steady_part(x, s["seconds"])
                x = x[int(span[0] * SR) : int(span[1] * SR)]
                print(f"{s['id']}: steadiest part of {path.name} is {span[0]:.1f}-{span[1]:.1f} s")
            else:
                # Filter with some of the recording on both sides, then cut.
                lead = min(0.5, s["at"][0])
                x = tidy(decode(path, (s["at"][0] - lead, s["at"][1] + 0.5)), s)
                x = x[int(lead * SR) :][: int((s["at"][1] - s["at"][0]) * SR)]
            preview = "freesound.org" in src["source"]

        row = {"id": s["id"], "kind": "loop" if s["kind"] == "held" else s["kind"]}
        changes = ["trimmed"] + (["filtered"] if s.get("hp") or s.get("lp") else [])
        gain = 0.0
        if s["kind"] == "loop":
            x, gain = make_loop(x, s)
            changes += ["level evened out"] if s.get("even") else []
            changes += ["looped"]
            if len(x) > 6 * SR:
                row["file"] = s["id"] + ".ogg"
                write_opus(row["file"], np.concatenate([x[-MARGIN:], x, x[:MARGIN]]))
                start = place_join(row["file"], len(x))
                row |= {"loopStart": start, "loopEnd": start + len(x)}
            else:
                row["file"] = s["id"] + ".wav"
                write_wav(row["file"], x)
                row |= {"loopStart": 0, "loopEnd": len(x)}
        elif s["kind"] == "held":
            x, a, b = make_held(x)
            changes += ["loop points added"]
            row["file"] = s["id"] + ".wav"
            write_wav(row["file"], x)
            row |= {"loopStart": a, "loopEnd": b}
        else:
            x = make_shot(x, s)
            row["file"] = s["id"] + ".wav"
            write_wav(row["file"], x)
        files.add(row["file"])
        row["gainDb"] = gain
        if s["kind"] == "loop":
            row["floorDb"] = floor_of(x)
        row |= {
            "title": src["title"],
            "author": src["author"] or "Not named by the uploader",
            "source": src["source"],
            "licence": "Public domain" if src["licence"].startswith("Public Domain") else src["licence"],
            "changes": ", ".join(changes + ["normalised"]),
            "preview": preview,
        }
        if s.get("note"):
            row["note"] = s["note"]
        rows.append(row)

    for old in OUT.iterdir():
        if old.name not in files and old.name != "manifest.json":
            old.unlink()
    lines = ",\n".join("  " + json.dumps(r, ensure_ascii=False) for r in rows)
    (OUT / "manifest.json").write_text('{ "sampleRate": 48000, "sounds": [\n' + lines + "\n] }\n", "utf-8")
    size = sum(f.stat().st_size for f in OUT.iterdir())
    print(f"{len(rows)} sounds, {size / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
