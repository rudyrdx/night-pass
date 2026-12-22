import json, numpy as np, soundfile as sf, sys
b = json.load(open("public/assets/audio/engine/bank.json", encoding="utf-8"))
print("top-level keys:", list(b.keys()))
for k in b:
    if k != "grains":
        s = json.dumps(b[k], ensure_ascii=False)
        print(f"  {k}: {s[:600]}")
g = b["grains"]
print("grain keys:", list(g[0].keys()), "| total grains:", len(g))
SR = b["sampleRate"]
for bank in sorted(set(x["bank"] for x in g)):
    gs = [x for x in g if x["bank"] == bank]
    rpm = np.array([x["rpm"] for x in gs]); ln = np.array([x["length"] for x in gs]); cy = np.array([x["cycles"] for x in gs])
    info = sf.info("public/assets/audio/engine/" + b["files"][bank])
    exp = cy * 120.0 / rpm * SR
    err = (ln - exp) / exp * 100
    srt = bool(np.all(np.diff(rpm) >= 0))
    ratio = rpm[1:] / np.maximum(rpm[:-1], 1)
    hist, edges = np.histogram(rpm, bins=np.arange(500, 8001, 500))
    print(f"\n[{bank}] {len(gs)} grains, file {info.frames/SR:.1f}s {info.channels}ch {info.samplerate}Hz {info.subtype}; rpm {rpm.min():.0f}..{rpm.max():.0f}; sorted {srt}; cycles {sorted(set(cy.tolist()))}")
    print(f"   length vs cycles*120/rpm: mean {err.mean():+.2f}%  p5 {np.percentile(err,5):+.2f}%  p95 {np.percentile(err,95):+.2f}%  worst {err[np.abs(err).argmax()]:+.1f}%")
    print(f"   largest step between neighbouring grains: x{ratio.max():.3f} at {rpm[ratio.argmax()]:.0f} rpm; steps over 4%: {(ratio>1.04).sum()}")
    print("   grains per 500 rpm from 500: " + " ".join(str(h) for h in hist))
    end = max(x["offset"] + x["length"] for x in gs)
    print(f"   grains cover samples up to {end} of {info.frames}; rms range {min(x['rms'] for x in gs):.4f}..{max(x['rms'] for x in gs):.4f}" + (f"; hnr {min(x['hnr'] for x in gs):.1f}..{max(x['hnr'] for x in gs):.1f}" if "hnr" in gs[0] else ""))
