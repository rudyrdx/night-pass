"""Measure the renders made by tests/audio/render.mjs against audio-design.md, section 10.

    python tests/audio/analyse.py <renderDir> [--out <dir for spectrograms and WAV copies>]

Prints one line per check: PASS or FAIL, the number, and the pass mark. Exit code 1 if any fails.
"""
import argparse, json, shutil, sys
from pathlib import Path
import numpy as np
import scipy.signal as sig
import soundfile as sf

ap = argparse.ArgumentParser()
ap.add_argument('dir')
ap.add_argument('--out')
a = ap.parse_args()
D = Path(a.dir)
fails = 0


def check(name, ok, value, target):
    global fails
    fails += not ok
    print(f"{'PASS' if ok else 'FAIL'}  {name:<46} {value:<34} {target}")


def load(name):
    p = D / f'{name}.wav'
    if not p.exists():
        return None, 48000
    x, sr = sf.read(p, always_2d=True)
    return x, sr


db = lambda p: 10 * np.log10(np.maximum(p, 1e-12))
rms_db = lambda x: db(np.mean(np.square(x)))


def k_weight(x, sr):
    """BS.1770 weighting, coefficients for 48 kHz."""
    assert sr == 48000
    y = sig.lfilter([1.53512485958697, -2.69169618940638, 1.19839281085285], [1, -1.69065929318241, 0.73248077421585], x, axis=0)
    return sig.lfilter([1, -2, 1], [1, -1.99004745483398, 0.99007225036621], y, axis=0)


def lufs(x, sr):
    y = k_weight(x, sr)
    w, h = int(0.4 * sr), int(0.1 * sr)
    p = np.array([np.sum(np.mean(np.square(y[i:i + w]), axis=0)) for i in range(0, len(y) - w + 1, h)])
    l = -0.691 + db(p)
    g = p[l > -70]
    if len(g) == 0:
        return -120.0
    g2 = p[(l > -70) & (l > -0.691 + db(g.mean()) - 10)]
    return float(-0.691 + db(g2.mean()))


def band(x, sr, lo, hi):
    return sig.sosfiltfilt(sig.butter(4, [lo, min(hi, sr * 0.49)], 'bandpass', fs=sr, output='sos'), x, axis=0)


def envelope(x, sr, ms):
    w = max(1, int(sr * ms / 1000))
    n = len(x) // w
    return np.sqrt(np.mean(np.square(x[:n * w]).reshape(n, w), axis=1) + 1e-14)


def clicks(x, sr, ignore=()):
    """5 ms envelope above 6 kHz: spikes over 12 dB above the local 200 ms median."""
    y = sig.sosfilt(sig.butter(6, 6000, 'highpass', fs=sr, output='sos'), x.mean(axis=1))
    e = 20 * np.log10(envelope(y, sr, 5))
    med = sig.medfilt(e, 41)
    t = (np.arange(len(e)) + 0.5) * 0.005
    over = e - med
    keep = (e > -75) & (t > 0.1)
    for lo, hi in ignore:
        keep &= (t < lo) | (t > hi)
    over = np.where(keep, over, -99)
    i = int(np.argmax(over))
    return int(np.sum(over > 12)), float(over[i]), float(t[i])


def track(x, sr, trace, start=0.3, span=0.12, cycles=12):
    """
    Order tracking. The sound is resampled to the commanded crank angle, so a correct engine has its
    lines on whole numbers of cycles however fast the rpm moves; the scale factor that best puts lines
    there (searched +-12%) is the pitch error. Wider than that, a comb fits its neighbours (4 lines on 5).
    """
    y = sig.sosfiltfilt(sig.butter(6, 1800, 'lowpass', fs=sr, output='sos'), x.mean(axis=1))
    tr = np.array(trace)
    ts = np.arange(len(y)) / sr
    phase = np.cumsum(np.interp(ts, tr[:, 0], tr[:, 1]) / 120) / sr
    per = 1024
    grid = np.arange(np.ceil(phase[0]), phase[-1], 1 / per)
    at = np.interp(grid, phase, ts)
    w = np.interp(at, ts, y)
    n, N = cycles * per, 8 * cycles * per
    ratios = np.exp(np.linspace(np.log(1 - span), np.log(1 + span), 161))
    k = np.arange(2, 33)
    out = []
    for i in range(0, len(w) - n, 2 * per):
        mid = at[i + n // 2]
        if at[i] < start:
            continue
        rpm = np.interp(mid, tr[:, 0], tr[:, 1])
        S = np.abs(np.fft.rfft(w[i:i + n] * np.hanning(n), N))
        L = np.log(S + 1e-5 * S.max() + 1e-12)
        weight = np.where(k % 4 == 0, 3.0, 1.0) * (k * rpm / 120 < 1500)
        pick = lambda q: L[np.clip(np.rint(q * N / per).astype(int), 0, len(L) - 1)]
        r = ratios[:, None]
        s = np.sum(weight * (pick(r * k) - pick(r * (k + 0.5))), axis=1) / np.sum(weight)
        out.append((mid, rpm, rpm * ratios[np.argmax(s)]))
    return np.array(out)


def spectrogram(x, sr, path, title, trace=None, phases=None, top=9000):
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    y = x.mean(axis=1)
    f, t, S = sig.spectrogram(y, sr, 'hann', 4096, 4096 - 512, mode='psd')
    fig, ax = plt.subplots(2, 1, figsize=(17, 9), dpi=100, height_ratios=[4, 1], sharex=True, constrained_layout=True)
    m = f <= top
    d = db(S[m])
    hi = np.percentile(d, 99.7)
    ax[0].pcolormesh(t, f[m], d, vmin=hi - 75, vmax=hi, cmap='magma', shading='nearest', rasterized=True)
    ax[0].set_yscale('symlog', linthresh=400, linscale=1.2)
    ax[0].set_yticks([50, 100, 200, 400, 1000, 2000, 4000, 8000], ['50', '100', '200', '400', '1k', '2k', '4k', '8k'])
    ax[0].set_ylim(20, top)
    ax[0].set_ylabel('Hz')
    ax[0].set_title(title, loc='left')
    if trace is not None:
        q = np.array(trace)
        ax[0].plot(q[:, 0], q[:, 1] / 30, color='#7fe0ff', lw=0.8, ls=(0, (6, 6)))
        ax[0].text(0.005, 0.97, 'dashed: commanded firing frequency (rpm / 30)', color='#7fe0ff', transform=ax[0].transAxes, va='top')
    e = 20 * np.log10(envelope(y, sr, 20))
    ax[1].plot((np.arange(len(e)) + 0.5) * 0.02, e, color='#444', lw=0.8)
    ax[1].set_ylim(-60, 0)
    ax[1].set_ylabel('dBFS')
    ax[1].set_xlabel('seconds')
    ax[1].grid(alpha=0.3)
    for p in phases or []:
        ax[1].axvline(p['from'], color='#c33', lw=0.8)
        ax[1].text(p['from'] + 0.05, -4, p['name'], color='#c33', va='top', fontsize=9)
    fig.savefig(path, pil_kwargs={'quality': 82})
    plt.close(fig)


def meta(name):
    p = D / f'{name}.json'
    return json.loads(p.read_text()) if p.exists() else {}


# --- engine pitch -----------------------------------------------------------
x, sr = load('steady3000')
if x is not None:
    y = x[sr:, 0]
    S = np.abs(np.fft.rfft(y * np.hanning(len(y))))
    f = np.fft.rfftfreq(len(y), 1 / sr)
    m = (f > 60) & (f < 160)
    pk = f[m][np.argmax(S[m])]
    check('steady 3,000 rpm: firing line', abs(pk / 100 - 1) < 0.02, f'{pk:.2f} Hz', '100 Hz within 2%')
    m = (f > 60) & (f < 450)
    top = f[m][np.argmax(S[m])]
    d = 20 * np.log10(S[(f > 98) & (f < 102)].max() / S[m].max())
    check('steady 3,000 rpm: strongest low line', abs(top / 100 - round(top / 100)) < 0.02 and d >= -8, f'{top:.1f} Hz, firing line {d:.1f} dB', 'a multiple of 100 Hz, firing line within 8 dB')
    w = y[:sr]
    ac = sig.correlate(w, w, 'full', 'fft')[len(w) - 1:]
    lag = int(sr * 120 / 3000)
    c = ac[lag - 40:lag + 41].max() / ac[0]
    check('steady 3,000 rpm: repeat after one cycle', c > 0.6, f'{c:.2f}', 'autocorrelation > 0.6')
for name in ('sweep-engine', 'run-engine'):
    x, sr = load(name)
    if x is None:
        continue
    phases = {p['name']: p['from'] for p in meta(name).get('phases', [])}
    # The start-up recording has its own revs; track from where the grains have taken over.
    T = track(x, sr, meta(name)['rpmTrace'], phases['idle'] + 3 if 'idle' in phases else 0.3)
    e = np.abs(T[:, 2] / T[:, 1] - 1)
    i = int(np.argmax(e))
    check(f'{name}: pitch follows rpm', np.percentile(e, 95) < 0.03, f'median {np.median(e):.2%}, 95th {np.percentile(e, 95):.2%}', 'within 3%')
    print(f'      worst {e[i]:.1%} at {T[i, 0]:.2f} s, commanded {T[i, 1]:.0f} rpm')

x, sr = load('parked-engine')
if x is not None:
    y = x[sr:, 0]
    c = int(sr * 120 / 800)
    e = 20 * np.log10(envelope(y, sr, 150))
    S = np.array([np.sqrt(np.mean(np.abs(np.fft.rfft(y[i:i + 2 * c] * np.hanning(2 * c)))[None, :] ** 2, axis=0)) for i in range(0, len(y) - 2 * c, c)])
    f = np.fft.rfftfreq(2 * c, 1 / sr)
    edges = [60, 120, 240, 480, 960, 1920]
    B = np.array([[10 * np.log10(np.sum(s[(f >= lo) & (f < hi)] ** 2)) for lo, hi in zip(edges, edges[1:])] for s in S])
    check('idle: loudness from cycle to cycle', e.std() < 1.5, f'{e.std():.2f} dB deviation', 'below 1.5 dB')
    check('idle: tone from cycle to cycle', B.std(axis=0).max() < 3, 'octaves ' + ' '.join(f'{v:.1f}' for v in B.std(axis=0)) + ' dB', 'below 3 dB in every octave')

# --- every render: clicks, clipping -----------------------------------------
# Moments with a deliberate sharp sound in them, by file; None = the test music, whose hats are clicks.
WITH_TICKS = {'run', 'sweep', 'parked', 'cruise', 'full', 'swellback', 'swellback-dry', 'swellback-rain', 'tunnel', 'tunnel-rain', 'gauge', 'gauge-rest', 'impact', 'ignition', 'edgeLine', 'limiter'}
SHOTS = {'run': [(3, 4.2), (37.9, 38.8)], 'run-splices': [(3, 4.2), (37.9, 38.8)], 'run-engine': [(2.9, 4.2), (37.9, 38.8)], 'ignition-dry': [(2.4, 5)], 'ignition-splices': [(2.4, 5)], 'impact': [(1.9, 2.6)], 'ignition': [(2.4, 5)], 'music-parked': None, 'music-full': None, 'music-parked-dry': None}
print()
for p in sorted(D.glob('*.wav')):
    n = p.stem
    x, sr = load(n)
    ignore = SHOTS.get(n, ())
    if ignore is not None:
        c, worst, at = clicks(x, sr, ignore)
        # Drops on the glass and loose trim tick in the recordings themselves: count them, but judge splices without those layers.
        if n in WITH_TICKS:
            print(f'      {n}: {c} ticks in the rain and rattle recordings, largest +{worst:.1f} dB at {at:.2f} s')
        else:
            check(f'{n}: clicks', c == 0, f'{c}, largest +{worst:.1f} dB at {at:.2f} s', 'none over 12 dB')
    if '-' not in n and n != 'steady3000' or n in ('music-parked', 'music-full'):
        tp = 20 * np.log10(np.abs(sig.resample_poly(x, 4, 1, axis=0)).max())
        check(f'{n}: true peak', tp <= -0.95, f'{tp:.2f} dBFS', '-1 dBFS or less')

# --- loudness after the chain -----------------------------------------------
print()
for n, want in (('parked', -24), ('cruise', -19), ('full', -15), ('music-parked', -18)):
    x, sr = load(n)
    if x is not None:
        l = lufs(x[2 * sr:], sr)
        check(f'{n}: loudness', abs(l - want) <= 3, f'{l:.1f} LUFS', f'{want} +- 3')
x, sr = load('full')
if x is not None:
    f, P = sig.welch(x.mean(axis=1), sr, nperseg=8192)
    # Third-octave levels, so single engine lines do not decide it.
    at = lambda c: db(np.mean(P[(f > c / 1.12) & (f < c * 1.12)]))
    for c in (55, 14000):
        check(f'full: level at {c} Hz against 1 kHz', at(c) - at(1000) <= -12, f'{at(c) - at(1000):.1f} dB', '-12 dB or lower')

# --- automatic gain, tunnel --------------------------------------------------
x, sr = load('swellback')
dry, _ = load('swellback-dry')
rain, _ = load('swellback-rain')
if dry is not None:
    # The camera's gain at each moment is what it did to the whole mix; the rain went through the same gain.
    f = lambda q: envelope(band(q.mean(axis=1), sr, 400, 2500), sr, 100)
    gain = 20 * np.log10(f(x) / f(dry))
    r = 20 * np.log10(envelope(rain.mean(axis=1), sr, 100)) + gain
    at = lambda t: float(np.median(r[int(t * 10) - 1:int(t * 10) + 2]))
    print(f'      rain after the chain: parked {at(2.7):.1f}, end of full load {at(4.8):.1f}, 0.2 s after the cut {at(5.2):.1f}, 2 s later {at(7.2):.1f} dBFS')
    check('swell back: rain in the 2 s after the cut', at(7.2) - at(5.2) >= 8, f'+{at(7.2) - at(5.2):.1f} dB', '+8 dB or more')
x, sr = load('tunnel-rain')
if x is not None:
    e = 20 * np.log10(envelope(x[:, 0], sr, 20))
    k = np.where(e[int(3 / .02):int(7 / .02)] < -70)[0]
    check('tunnel: rain below -70 dBFS', len(k) > 0 and k[0] * .02 <= 0.4, f'after {k[0] * .02:.2f} s' if len(k) else 'never', 'within 0.4 s')

x, sr = load('tunnel-engine')
if x is not None:
    e = 20 * np.log10(envelope(x.mean(axis=1), sr, 100))
    check('tunnel: engine does not wobble', e[40:78].std() < 1.5, f'{e[40:78].std():.2f} dB deviation', 'below 1.5 dB')
x, sr = load('limiter')
if x is not None:
    y = x.mean(axis=1)
    d = rms_db(y[int(2 * sr):]) - rms_db(y[int(0.5 * sr):sr])
    check('limiter: stays loud', d > -5, f'{d:+.1f} dB against full load', 'above -5 dB')
x, sr = load('ignition-dry')
if x is not None:
    lv = lambda t0, t1: rms_db(x[int(t0 * sr):int(t1 * sr)])
    check('ignition: starter in the dry sum', abs(lv(2.55, 3.1) + 24) <= 3, f'{lv(2.55, 3.1):.1f} dBFS', '-24 +- 3')
    check('ignition: the catch stands out', lv(3.2, 3.6) - lv(2.55, 3.1) > 2, f'{lv(3.2, 3.6) - lv(2.55, 3.1):+.1f} dB on the starter', 'above +2 dB')
    idle = [lv(t, t + 0.25) for t in np.arange(5.6, 8.5, 0.25)]
    check('ignition: smooth handover to idle', max(idle) - min(idle) < 4, f'{max(idle) - min(idle):.1f} dB range', 'below 4 dB')

# --- layer levels -----------------------------------------------------------
p = D / 'levels.json'
if p.exists():
    print()
    want = {
        'parked': dict(engine=-33, music=-26, rainRoof=-36, rainGlass=-40),
        'cruise': dict(engine=-25, music=-26, roll=-26, spray=-31, wind=-30, rainRoof=-36, rainGlass=-34, rattleBed=-44),
        'full': dict(engine=-12, music=-26, roll=-22, spray=-27, wind=-23, rainRoof=-36, rainGlass=-32, rattleBed=-36),
    }
    got = json.loads(p.read_text())
    for s, layers in want.items():
        for l, w in layers.items():
            g = got[s][l]
            check(f'{s}: {l} in the dry sum', abs(g - w) <= 2, f'{g:.1f} dBFS', f'{w} +- 2')

# --- grip gauge -------------------------------------------------------------
fr, sr = load('gauge-front')
if fr is not None:
    print()
    re, _ = load('gauge-rear')
    rest, _ = load('gauge-rest')
    for label, x, t0, lo, hi in (('front', fr, 1.0, 500, 1400), ('rear', re, 7.5, 1500, 3800)):
        b, r = band(x.mean(axis=1), sr, lo, hi), band(rest.mean(axis=1), sr, lo, hi)
        row = []
        for s in (0.6, 0.72, 0.8, 0.9, 1.0, 1.2, 1.4):
            t = t0 + (s - 0.4) * 6 / 1.1
            i, j = int((t - 0.1) * sr), int((t + 0.1) * sr)
            row.append((s, rms_db(b[i:j]) - rms_db(r[i:j])))
        print(f'      {label} tyres against everything else at full load, {lo}-{hi} Hz: ' + ', '.join(f'{s:g}: {v:+.0f}' for s, v in row))
        d = dict(row)
        check(f'gauge {label}: silent at 60% of the limit', d[0.6] < -30, f'{d[0.6]:+.1f} dB', 'below -30')
        check(f'gauge {label}: heard at 80%', d[0.8] > -12, f'{d[0.8]:+.1f} dB', 'above -12')
        check(f'gauge {label}: clear at the limit', d[1.0] > -5, f'{d[1.0]:+.1f} dB', 'above -5')
        v = [d[s] for s in (0.72, 0.8, 0.9, 1.0, 1.2, 1.4)]
        check(f'gauge {label}: rises all the way', all(q > p - 1 for p, q in zip(v, v[1:])), '', 'no dip over 1 dB')
    c = []
    for x, t0 in ((fr, 1.0), (re, 7.5)):
        i = int((t0 + 0.6 * 6 / 1.1) * sr)
        f, P = sig.welch(x[i - sr // 5:i + sr // 5].mean(axis=1), sr, nperseg=4096)
        c.append(np.exp(np.sum(P * np.log(f + 1)) / np.sum(P)))
    check('gauge: front and rear differ in pitch', c[1] / c[0] > 1.8, f'{c[0]:.0f} Hz and {c[1]:.0f} Hz', 'an octave or so apart')
x, sr = load('impact-tyres')
if x is not None:
    e = lambda t0, t1: rms_db(x[int(t0 * sr):int(t1 * sr)])
    d = e(2.2, 2.7) - e(1.2, 1.9)
    check('gauge after a hard impact', d > -8, f'{d:+.1f} dB against before', 'above -8 dB')

# --- files to keep ----------------------------------------------------------
if a.out:
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    for n, title in (
        ('run', 'Scripted run, whole chain, as the player hears it'), ('sweep', '1,000 - 6,500 - 1,000 rpm, whole chain'), ('steady3000', 'Steady 3,000 rpm, engine alone'),
        ('swellback', 'Parked, 2 s of full load, parked: the microphone recovering'), ('tunnel', 'Into a tunnel and out, 100 km/h'),
        ('gauge', 'Grip gauge at full load: front tyres 1-7 s, rear tyres 7.5-13.5 s'), ('ignition', 'Standby, starter, catch, idle'),
        ('edgeLine', 'Ribbed edge line under the right wheels, 1-4 s'), ('music-parked', 'Parked with the stereo on (test pattern)')):
        x, sr = load(n)
        if x is None:
            continue
        m = meta(n)
        spectrogram(x, sr, out / f'{n}.jpg', title, m.get('rpmTrace'), m.get('phases'))
        shutil.copy(D / f'{n}.wav', out / f'{n}.wav')
    print(f'\nSpectrograms and WAVs in {out}')
print(f'\n{fails} failed')
sys.exit(1 if fails else 0)
