import json, numpy as np, soundfile as sf
from collections import defaultdict
b = json.load(open("public/assets/audio/engine/bank.json", encoding="utf-8"))
g = b["grains"]; SR = b["sampleRate"]
print("example grain:", g[len(g)//2])
segs = defaultdict(list)
for x in g: segs[(x["bank"], str(x["seg"]))].append(x)
print("\nsegments (bank, seg): n grains, source time span, rpm span, big rpm steps between time-neighbours (<0.3 s apart)")
for key in sorted(segs):
    gs = sorted(segs[key], key=lambda x: x["t"])
    t = np.array([x["t"] for x in gs]); r = np.array([x["rpm"] for x in gs])
    bad = [(round(float(t[i]),2), int(r[i]), int(r[i+1])) for i in range(len(gs)-1) if t[i+1]-t[i] < 0.3 and max(r[i+1]/r[i], r[i]/r[i+1]) > 1.12]
    print(f"  {key}: {len(gs):3d} grains, t {t.min():6.1f}..{t.max():6.1f} s, rpm {r.min():5.0f}..{r.max():5.0f}, hnr median {np.median([x['hnr'] for x in gs]):5.1f}, big steps {len(bad)} {bad[:4]}")
print("\ngaps over 4% between rpm-neighbours:")
for bank in ("load","overrun","free"):
    gs = [x for x in g if x["bank"] == bank]; r = np.array([x["rpm"] for x in gs])
    idx = np.where(r[1:]/r[:-1] > 1.04)[0]
    print(f"  {bank}: " + ", ".join(f"{r[i]:.0f}->{r[i+1]:.0f} (x{r[i+1]/r[i]:.2f})" for i in idx))
print("\nlabel against the audio (strongest 20-450 Hz line in each grain / (rpm/30)); 1 = firing line, 2 = its double, 0.5 = crank order")
for bank in ("load","overrun","free"):
    gs = [x for x in g if x["bank"] == bank]
    x, _ = sf.read("public/assets/audio/engine/" + b["files"][bank])
    ratios = []; neg = 0
    for q in gs:
        seg = x[q["offset"]:q["offset"]+q["length"]]
        n = 1 << 16
        S = np.abs(np.fft.rfft(seg*np.hanning(len(seg)), n)); f = np.fft.rfftfreq(n, 1/SR)
        m = (f > 20) & (f < 450)
        fpk = f[m][S[m].argmax()]
        ratios.append(fpk / (q["rpm"]/30))
        neg += q["hnr"] < 0
    ratios = np.array(ratios)
    near = lambda v: int((np.abs(ratios/v - 1) < 0.08).sum())
    other = int(len(ratios) - near(1) - near(2) - near(0.5) - near(1.5) - near(3) - near(4))
    print(f"  {bank}: x1 {near(1)}, x2 {near(2)}, x0.5 {near(0.5)}, x1.5 {near(1.5)}, x3 {near(3)}, x4 {near(4)}, other {other}; grains with hnr < 0 dB: {neg}")
    # per rpm band: share at x1
    r = np.array([q["rpm"] for q in gs])
    print("     share on the firing line by 1000 rpm band: " + ", ".join(f"{lo}-{lo+1000}: {int(100*np.mean(np.abs(ratios[(r>=lo)&(r<lo+1000)]-1)<0.08)) if ((r>=lo)&(r<lo+1000)).any() else -1}%" for lo in range(0,7000,1000)))
