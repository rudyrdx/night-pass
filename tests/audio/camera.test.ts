import { describe, expect, it } from 'vitest';
import { Biquad } from '../../src/audio/dsp/biquad.ts';
import { agcGainDb, CAMERA_DEFAULTS, CameraMic, softClip } from '../../src/audio/dsp/camera.ts';
import { clamp, dbToGain, onePole } from '../../src/audio/dsp/math.ts';
import { Rng } from '../../src/audio/dsp/random.ts';
import { encodeWav16, parseWav } from '../../src/audio/dsp/wav.ts';
import { tunnelImpulse } from '../../src/audio/standin.ts';

const SR = 48000;
const db = (g: number): number => 20 * Math.log10(g + 1e-12);

/** Push mono signals through a microphone; `tyre` goes to the protected input. */
function film(seconds: number, main: (t: number) => number, tyre: (t: number) => number = () => 0, mic = new CameraMic(SR)): { out: Float32Array; gain: number[] } {
  const n = Math.round(seconds * SR);
  const out = new Float32Array(n);
  const gain: number[] = [];
  const m = new Float32Array(128), t = new Float32Array(128), r = new Float32Array(128);
  for (let i = 0; i + 128 <= n; i += 128) {
    for (let k = 0; k < 128; k++) {
      m[k] = main((i + k) / SR);
      t[k] = tyre((i + k) / SR);
    }
    mic.process(m, m, t, t, out.subarray(i, i + 128), r, 128);
    gain.push(mic.gainDb);
  }
  return { out, gain };
}
const sine = (hz: number, levelDb: number) => (t: number): number => Math.SQRT2 * 10 ** (levelDb / 20) * Math.sin(2 * Math.PI * hz * t);
const level = (x: Float32Array, from: number, to: number): number => {
  let s = 0;
  const a = Math.round(from * SR), b = Math.round(to * SR);
  for (let i = a; i < b; i++) s += x[i]! * x[i]!;
  return 10 * Math.log10(s / (b - a) + 1e-12);
};
/** Level of one frequency, dB RMS. */
const tone = (x: Float32Array, hz: number, from: number, to: number): number => {
  let re = 0, im = 0;
  const a = Math.round(from * SR), n = Math.round((to - from) * SR);
  for (let i = 0; i < n; i++) {
    const w = 1 - Math.cos((2 * Math.PI * i) / n);
    re += x[a + i]! * w * Math.cos((2 * Math.PI * hz * i) / SR);
    im += x[a + i]! * w * Math.sin((2 * Math.PI * hz * i) / SR);
  }
  return db((Math.hypot(re, im) / n) * Math.SQRT2);
};
const at = (g: number[], t: number): number => g[Math.round((t * SR) / 128)]!;

describe('soft clip', () => {
  it('is linear below the knee, never passes the ceiling, never turns back', () => {
    let last = -2;
    for (let x = -4; x <= 4; x += 0.01) {
      const y = softClip(x, 0.35, 0.8);
      expect(Math.abs(y)).toBeLessThanOrEqual(0.8);
      expect(y).toBeGreaterThanOrEqual(last);
      last = y;
    }
    expect(softClip(0.3, 0.35, 0.8)).toBe(0.3);
    expect(softClip(-0.3, 0.35, 0.8)).toBe(-0.3);
  });
});

describe('automatic gain', () => {
  const s = CAMERA_DEFAULTS;
  it('lifts quiet scenes and holds loud ones', () => {
    expect(agcGainDb(-60, s)).toBe(s.makeupDb);
    for (let l = -60; l < 0; l++) expect(agcGainDb(l + 1, s)).toBeLessThanOrEqual(agcGainDb(l, s) + 1e-9);
    // Parked, cruising and at full load the output has to land near -24, -19 and -15.
    expect(Math.abs(-30 + agcGainDb(-30, s) + 24)).toBeLessThan(2);
    expect(Math.abs(-20.5 + agcGainDb(-20.5, s) + 19)).toBeLessThan(2);
    expect(Math.abs(-10.5 + agcGainDb(-10.5, s) + 15)).toBeLessThan(2);
  });

  it('ducks within tens of milliseconds and takes seconds to come back', () => {
    const loud = (t: number): number => (t > 1 && t < 2 ? sine(500, -10)(t) : sine(500, -45)(t));
    const { gain } = film(6, loud);
    const before = at(gain, 0.99), down = at(gain, 1.08), after = at(gain, 2.2), later = at(gain, 5.5);
    expect(before - down).toBeGreaterThan(9);
    expect(after).toBeLessThan(before - 7);
    // 1.6 s time constant: about 85% of the duck is gone 3.5 s later.
    expect((later - down) / (before - down)).toBeGreaterThan(0.8);
  });

  it('makes the hiss rise again after something loud', () => {
    const { out } = film(6, (t) => (t < 1.5 ? sine(300, -8)(t) : 0));
    expect(level(out, 5, 5.8) - level(out, 1.7, 1.8)).toBeGreaterThan(5);
    // Audible, but only just: about -40 dBFS with nothing else going on.
    expect(level(out, 5, 5.8)).toBeGreaterThan(-46);
    expect(level(out, 5, 5.8)).toBeLessThan(-36);
  });

  it('never pushes the tyres below their floor', () => {
    const mic = (): CameraMic => new CameraMic(SR);
    const crash = (t: number): number => (t > 1 && t < 1.1 ? sine(300, 0)(t) : 0);
    const gauge = film(2, crash, sine(1000, -30), mic()).out;
    const other = film(2, (t) => crash(t) + sine(1000, -30)(t), () => 0, mic()).out;
    const kept = tone(gauge, 1000, 1.15, 1.45);
    expect(kept).toBeGreaterThan(tone(other, 1000, 1.15, 1.45) + 3);
    expect(kept).toBeGreaterThan(tone(gauge, 1000, 0.6, 0.9) - 14);
  });
});

describe('what the camera hears', () => {
  const heard = (hz: number): number => tone(film(1.2, sine(hz, -50)).out, hz, 0.6, 1.1);
  it('is a narrow band with a bump in the upper mids', () => {
    const mid = heard(1000);
    expect(heard(50)).toBeLessThan(mid - 12);
    expect(heard(15000)).toBeLessThan(mid - 9);
    expect(heard(3200)).toBeGreaterThan(mid + 2);
  });

  it('never exceeds -1 dBFS, however hard it is hit', () => {
    const { out } = film(1, (t) => 8 * Math.sin(2 * Math.PI * 700 * t) * (t % 0.2 < 0.05 ? 1 : 0));
    let peak = 0;
    for (const x of out) peak = Math.max(peak, Math.abs(x));
    expect(db(peak)).toBeLessThanOrEqual(-1 + 1e-6);
    expect(db(peak)).toBeGreaterThan(-4);
  });

  it('is silent-safe: no NaN from silence', () => {
    const { out } = film(0.5, () => 0);
    expect(out.every(Number.isFinite)).toBe(true);
  });
});

describe('helpers', () => {
  it('builds filters whose response matches their name', () => {
    expect(db(new Biquad('lowpass', SR, 1000, Math.SQRT1_2).magnitude(1000, SR))).toBeCloseTo(-3, 1);
    expect(db(new Biquad('highpass', SR, 1000, Math.SQRT1_2).magnitude(100, SR))).toBeCloseTo(-40, 0);
    expect(db(new Biquad('peak', SR, 1000, 1, 6).magnitude(1000, SR))).toBeCloseTo(6, 3);
    expect(db(new Biquad('bandpass', SR, 1000, 1).magnitude(1000, SR))).toBeCloseTo(0, 3);
  });

  it('round-trips a WAV', () => {
    const a = Float32Array.from({ length: 500 }, (_, i) => Math.sin(i * 0.1) * 0.8);
    const b = Float32Array.from({ length: 500 }, (_, i) => Math.cos(i * 0.07) * 0.5);
    const w = parseWav(encodeWav16([a, b], 48000));
    expect(w.sampleRate).toBe(48000);
    expect(w.channels).toHaveLength(2);
    for (let i = 0; i < 500; i++) {
      expect(w.channels[0]![i]).toBeCloseTo(a[i]!, 3);
      expect(w.channels[1]![i]).toBeCloseTo(b[i]!, 3);
    }
    expect(() => parseWav(new ArrayBuffer(100))).toThrow();
  });

  it('gives the tunnel a tail of 2.0 to 2.8 s at 500 Hz, and a shorter one up high', () => {
    const ir = tunnelImpulse(SR);
    const t60 = (hz: number): number => {
      // Steep, like a standard octave filter: the longer tail of the band below must not leak in.
      const f = [1, 2, 3, 4].map(() => new Biquad('bandpass', SR, hz, 2.5));
      const e: number[] = [];
      let sum = 0;
      const y = Float32Array.from(ir, (x) => f.reduce((v, b) => b.step(v), x));
      // Energy still to come (Schroeder), fitted between -5 and -30 dB.
      for (let i = y.length - 1; i >= 0; i--) e[i] = sum += y[i]! * y[i]!;
      const start = e[Math.round(0.05 * SR)]!;
      const when = (d: number): number => e.findIndex((v, i) => i > 0.05 * SR && 10 * Math.log10(v / start) < d) / SR;
      return ((when(-30) - when(-5)) * 60) / 25;
    };
    expect(t60(500)).toBeGreaterThan(2);
    expect(t60(500)).toBeLessThan(2.8);
    expect(t60(4000)).toBeLessThan(1.5);
  });
});

/** The microphone written the plain way: every sample goes through everything before the next one comes. */
function plainMic(): (l: number, r: number, tyreL: number, tyreR: number) => [number, number] {
  const s = CAMERA_DEFAULTS;
  const dt = 1 / SR;
  const chain = () => [
    new Biquad('highpass', SR, s.lowCut, 0.541), new Biquad('highpass', SR, s.lowCut, 1.307),
    new Biquad('lowpass', SR, s.highCut, Math.SQRT1_2), new Biquad('peak', SR, s.presenceHz, s.presenceQ, s.presenceDb),
  ];
  const through = (c: Biquad[]) => (x: number) => c.reduce((y, b) => b.step(y), x);
  const clean = [0, 1, 2, 3].map(() => through(chain()));

  const h = new Float32Array(48);
  let total = 0;
  for (let i = 0; i < 48; i++) {
    const t = i - 23.5;
    const x = (Math.PI * t * 0.82) / 4;
    h[i] = (Math.sin(x) / x) * (0.42 + 0.5 * Math.cos((2 * Math.PI * t) / 48) + 0.08 * Math.cos((4 * Math.PI * t) / 48));
    total += h[i]!;
  }
  for (let i = 0; i < 48; i++) h[i] = h[i]! / total;
  const clip = () => {
    const low = new Array<number>(12).fill(0);
    const high = new Array<number>(48).fill(0);
    return (x: number): number => {
      low.unshift(Math.fround(x));
      low.pop();
      for (let p = 0; p < 4; p++) {
        const y = low.reduce((sum, v, k) => sum + h[p + 4 * k]! * v, 0);
        high.unshift(Math.fround(softClip(y * 4, dbToGain(s.clipFromDb), dbToGain(s.clipAtDb))));
        high.pop();
      }
      return high.reduce((sum, v, k) => sum + h[k]! * v, 0);
    };
  };
  const [clipL, clipR] = [clip(), clip()];

  const rng = new Rng(77);
  const ceiling = dbToGain(s.ceilingDb);
  let pink = 0, power = 1e-6, gainDb = s.makeupDb, gain = dbToGain(gainDb), step = 0, count = 0, limit = 1;
  return (inL, inR, tyreL, tyreR) => {
    const white = rng.next() * 2 - 1;
    pink += (white - pink) * 0.06;
    const hiss = (white * 0.95 + pink * 5) * dbToGain(s.noiseDb);
    const [l, r, gl, gr] = [inL + hiss, inR + hiss, tyreL, tyreR].map((x, i) => clean[i]!(x)) as [number, number, number, number];
    const mid = 0.5 * (l + r), side = 0.5 * (l - r) * s.width;
    const tyreMid = 0.5 * (gl + gr), tyreSide = 0.5 * (gl - gr) * s.width;
    const e = (mid + tyreMid) * (mid + tyreMid) + (side + tyreSide) * (side + tyreSide);
    power += (e - power) * (e > power ? onePole(0.006, dt) : onePole(0.06, dt));
    if (count === 0) {
      const want = agcGainDb(10 * Math.log10(power + 1e-12), s);
      gainDb += (want - gainDb) * (want < gainDb ? onePole(s.attack, 16 * dt) : onePole(s.release, 16 * dt));
      step = (dbToGain(gainDb) - gain) / 16;
    }
    count = (count + 1) % 16;
    gain += step;
    const tyreGain = Math.max(gain, dbToGain(s.tyreFloorDb));
    const x = clipL((mid + side) * gain + (tyreMid + tyreSide) * tyreGain);
    const y = clipR((mid - side) * gain + (tyreMid - tyreSide) * tyreGain);
    const peak = Math.max(Math.abs(x), Math.abs(y));
    const want = peak * limit > ceiling ? ceiling / peak : 1;
    limit += (want - limit) * (want < limit ? onePole(0.001, dt) : onePole(0.08, dt));
    return [Math.fround(clamp(x * limit, -ceiling, ceiling)), Math.fround(clamp(y * limit, -ceiling, ceiling))];
  };
}

describe('the microphone in blocks', () => {
  it('gives to the bit what one sample after the other gives, for blocks of any length', () => {
    const mic = new CameraMic(SR);
    const plain = plainMic();
    const rng = new Rng(5);
    const lengths = [128, 128, 1, 17, 128, 300, 3, 64];
    let wrong = 0;
    for (let block = 0; block < 120; block++) {
      const n = lengths[block % lengths.length]!;
      // From silence to far beyond the ceiling, and no two inputs alike.
      const loud = block % 40 < 10 ? 0 : 3 * rng.next() ** 3;
      const [l, r, tl, tr] = [0, 1, 2, 3].map(() => Float32Array.from({ length: n }, () => loud * (rng.next() * 2 - 1))) as [Float32Array, Float32Array, Float32Array, Float32Array];
      const [outL, outR] = [new Float32Array(n), new Float32Array(n)];
      mic.process(l, r, tl, tr, outL, outR, n);
      for (let i = 0; i < n; i++) {
        const [x, y] = plain(l[i]!, r[i]!, tl[i]!, tr[i]!);
        if (!Object.is(x, outL[i]) || !Object.is(y, outR[i])) wrong++;
      }
    }
    expect(wrong).toBe(0);
  });
});
