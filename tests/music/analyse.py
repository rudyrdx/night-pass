"""Measure the renders made by render.ts and draw their spectrograms.
   tools/.venv/Scripts/python tests/music/analyse.py <render folder> <output folder>"""
import json, re, subprocess, sys, warnings
from pathlib import Path
warnings.filterwarnings('ignore')
import numpy as np
from scipy.io import wavfile
from scipy import signal
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from PIL import Image

src, out = Path(sys.argv[1]), Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)
BANDS = [(20, 120, 'sub'), (120, 600, 'low-mid'), (600, 2500, 'mid'), (2500, 7000, 'high'), (7000, 16000, 'air')]
db = lambda x: 20 * np.log10(np.maximum(x, 1e-9))

def loudness(path):
    e = subprocess.run(['ffmpeg', '-hide_banner', '-nostats', '-i', str(path), '-af', 'ebur128=peak=true', '-f', 'null', '-'], capture_output=True, text=True).stderr
    tail = e[e.rfind('Summary:'):]
    g = lambda k: float(re.search(k + r':\s+(-?[\d.]+)', tail).group(1))
    return g('I'), g('LRA'), g('Peak')

def peaking(f, q, gain, sr):
    A, w = 10 ** (gain / 40), 2 * np.pi * f / sr
    al = np.sin(w) / (2 * q)
    a0 = 1 + al / A
    return np.array([[(1 + al * A) / a0, -2 * np.cos(w) / a0, (1 - al * A) / a0, 1, -2 * np.cos(w) / a0, (1 - al / A) / a0]])

def door(x, sr):
    """The car's door speaker and the camera microphone, from audio-design.md section 7."""
    hp = signal.butter(2, 120, 'highpass', fs=sr, output='sos')
    lp = signal.butter(2, 7000, 'lowpass', fs=sr, output='sos')
    return signal.sosfilt(np.vstack([hp, peaking(190, 1.6, 4, sr), peaking(1300, 1.0, 3, sr), lp, hp]), x, axis=0)

def ear(x, sr):
    """The loudness weighting of BS.1770 (coefficients are for 48 kHz)."""
    assert sr == 48000
    k = np.array([[1.53512485958697, -2.69169618940638, 1.19839281085285, 1, -1.69065929318241, 0.73248077421585], [1, -2, 1, 1, -1.99004745483398, 0.99007225036621]])
    return signal.sosfilt(k, x, axis=0)

def tempo(x, sr, near):
    """Tempo from onset strength, looked for within 15% of what the track says."""
    f, t, S = signal.stft(x, sr, nperseg=1024, noverlap=1024 - 240, padded=False)
    S = np.log1p(200 * np.abs(S))
    on = np.maximum(0, np.diff(S, axis=1)).sum(0)
    on = on - signal.medfilt(on, 201)
    fps = sr / 240
    ac = np.correlate(on, on, 'full')[len(on) - 1:]
    # Use a long lag (32 beats) for precision.
    best = max(np.arange(near * 0.85, near * 1.15, 0.05), key=lambda b: sum(np.interp(k * 60 / b * fps, np.arange(len(ac)), ac) for k in (1, 2, 4, 8, 16, 32)))
    return best

def spec(ax, x, sr, t0=0):
    f, t, S = signal.stft(x, sr, nperseg=4096, noverlap=2048, padded=False)
    D = db(np.abs(S))
    fl = np.geomspace(30, 18000, 260)
    G = np.array([np.interp(fl, f, D[:, i]) for i in range(0, D.shape[1], max(1, D.shape[1] // 1800))]).T
    tt = t[::max(1, D.shape[1] // 1800)] + t0
    ax.pcolormesh(tt, fl, G, vmin=-95, vmax=-22, cmap='magma', shading='auto', rasterized=True)
    ax.set_yscale('log'); ax.set_ylim(30, 18000); ax.set_ylabel('Hz')
    ax.set_yticks([50, 100, 200, 500, 1000, 2000, 5000, 10000]); ax.set_yticklabels(['50', '100', '200', '500', '1k', '2k', '5k', '10k'])

rows = []
for r in json.loads((src / 'render.json').read_text()):
    p = src / f"{r['name']}-full.wav"
    sr, a = wavfile.read(p)
    a = a.astype(np.float32) / 32767
    m = a.mean(1)
    I, LRA, TP = loudness(p)
    ex = src / f"{r['name']}-60s.wav"
    I60, _, TP60 = loudness(ex)
    flat = int((np.abs(a) >= 0.9999).sum())
    side = np.sqrt(((a[:, 0] - a[:, 1]) ** 2).mean()) / (np.sqrt(((a[:, 0] + a[:, 1]) ** 2).mean()) + 1e-9)
    secs = []
    for name, t0, d in r['sections']:
        x = m[int(t0 * sr):int((t0 + d) * sr)]
        f, P = signal.welch(x, sr, nperseg=8192)
        tot = P.sum()
        secs.append(dict(name=name, at=round(t0, 1), rms=round(float(db(np.sqrt((x ** 2).mean()))), 1), centroid=int((f * P).sum() / tot),
                         bands={n: round(float(10 * np.log10(P[(f >= lo) & (f < hi)].sum() * (f[1] - f[0]) + 1e-12)), 1) for lo, hi, n in BANDS}))
    drop = next(s for s in r['sections'] if s[0] in ('drop', 'release', 'sunrise', 'chorus'))
    seg = m[int(drop[1] * sr):int((drop[1] + min(drop[2], 60)) * sr)]
    # Does the chorus land after the build, clean and in the car? Four bars either side of the join.
    bar = 240 / r['bpm']
    car = door(a, sr)
    carL, cleanL = ear(car, sr), ear(a, sr)
    lvl = lambda x, t0, t1: -0.691 + 10 * np.log10((x[int(t0 * sr):int(t1 * sr)] ** 2).mean(0).sum() + 1e-12)
    joins = []
    for (n0, _, _), (n1, t, d) in zip(r['sections'], r['sections'][1:]):
        if n0 != 'build': continue
        f, P = signal.welch(m[int(t * sr):int((t + d) * sr)], sr, nperseg=8192)
        e = lambda lo, hi: 10 * np.log10(P[(f >= lo) & (f < hi)].sum())
        joins.append(dict(into=n1, clean=round(float(lvl(cleanL, t, t + 4 * bar) - lvl(cleanL, t - 4 * bar, t)), 1), car=round(float(lvl(carL, t, t + 4 * bar) - lvl(carL, t - 4 * bar, t)), 1), mid_minus_low=round(float(e(150, 600) - e(40, 120)), 1)))
    row = dict(name=r['name'], lufs=I, lra=LRA, truepeak=TP, samplepeak=round(float(db(np.abs(a).max())), 2), at_full_scale=flat, lufs60=I60, truepeak60=TP60,
               bpm_set=r['bpm'], bpm_found=round(float(tempo(seg, sr, r['bpm'])), 2), width=round(float(side), 2), car_lufs_loss=round(float(lvl(carL, 0, len(a) / sr) - lvl(cleanL, 0, len(a) / sr)), 1), joins=joins, sections=secs)
    rows.append(row)
    fig, ax = plt.subplots(2, 1, figsize=(17, 9), constrained_layout=True)
    spec(ax[0], m, sr); ax[0].set_title(f"{r['name']}  whole track  {r['bpm']} bpm  {I} LUFS  true peak {TP} dBTP")
    for name, t0, d in r['sections']:
        ax[0].axvline(t0, color='w', lw=0.7, alpha=0.7); ax[0].text(t0 + 1, 14500, name, color='w', fontsize=9, va='top')
    sr, b = wavfile.read(ex)
    spec(ax[1], b.astype(np.float32).mean(1) / 32767, sr, r['excerptFrom']); ax[1].set_title('60 s render: the build and the first chorus'); ax[1].set_xlabel('seconds')
    fig.savefig(out / f"{r['name']}.png", dpi=75); plt.close(fig)
    Image.open(out / f"{r['name']}.png").convert('RGB').quantize(96).save(out / f"{r['name']}.png", optimize=True)
# Keep the rows of tracks that were not rendered this time.
old = json.loads((out / 'analysis.json').read_text()) if (out / 'analysis.json').exists() else []
(out / 'analysis.json').write_text(json.dumps(sorted([o for o in old if o['name'] not in {w['name'] for w in rows}] + rows, key=lambda w: w['name']), indent=1))
for w in rows:
    print({k: v for k, v in w.items() if k != 'sections'})
    for s in w['sections']: print('   ', f"{s['name']:<10} {s['at']:>6}s rms {s['rms']:>6} centroid {s['centroid']:>5}", s['bands'])
