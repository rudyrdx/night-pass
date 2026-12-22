import { describe, expect, it } from 'vitest';
import { buildEngineBank, ENGINE_REF, nearestGrain } from '../../src/audio/dsp/bank.ts';
import { Biquad } from '../../src/audio/dsp/biquad.ts';
import { BOOM, engineTone, INTAKE } from '../../src/audio/dsp/cabin.ts';
import { bankWeights, chooseGrain, EngineSynth, maxStretch, stretchNeeded, type EngineInputs } from '../../src/audio/dsp/engine.ts';
import { standInBank } from '../../src/audio/standin.ts';

const SR = 48000;
const RANGE = { idleRpm: 800, limiterRpm: 6500 };
const raw = standInBank(SR);
const bank = buildEngineBank(raw.json, raw.load, raw.overrun, null, RANGE);

const drive: EngineInputs = { rpm: 3000, load: 1, limiter: 0, cut: 0, running: 1, free: 0 };
function render(seconds: number, at: (t: number) => Partial<EngineInputs>, synth = new EngineSynth(bank, SR)): { out: Float32Array; synth: EngineSynth } {
  const n = Math.round(seconds * SR);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 128) {
    const k = Math.min(128, n - i);
    synth.process(out.subarray(i, i + k), k, { ...drive, ...at(i / SR) });
  }
  return { out, synth };
}
const rms = (x: Float32Array, from = 0, to = x.length): number => {
  let s = 0;
  for (let i = from; i < to; i++) s += x[i]! * x[i]!;
  return Math.sqrt(s / (to - from));
};
/** Amplitude of one frequency (Goertzel by direct correlation). */
const line = (x: Float32Array, hz: number, from: number, n: number): number => {
  let re = 0, im = 0;
  for (let i = 0; i < n; i++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
    re += x[from + i]! * w * Math.cos((2 * Math.PI * hz * i) / SR);
    im += x[from + i]! * w * Math.sin((2 * Math.PI * hz * i) / SR);
  }
  return Math.hypot(re, im) / n;
};

describe('grain choice', () => {
  it('finds the nearest grain', () => {
    const rpm = Float32Array.from([1000, 1100, 1300, 2000]);
    expect(nearestGrain(rpm, 900)).toBe(0);
    expect(nearestGrain(rpm, 1049)).toBe(0);
    expect(nearestGrain(rpm, 1051)).toBe(1);
    expect(nearestGrain(rpm, 1700)).toBe(3);
    expect(nearestGrain(rpm, 9000)).toBe(3);
  });

  it('never repeats a recent grain and stays within 4% where the bank is dense', () => {
    const recent = [-1, -1, -1];
    const seen = new Set<number>();
    for (let i = 0; i < 300; i++) {
      const g = chooseGrain(bank.load, 3000, recent, (i * 0.618) % 1);
      expect(recent).not.toContain(g);
      expect(Math.abs(bank.load.rpm[g]! / 3000 - 1)).toBeLessThan(0.04);
      recent.unshift(g);
      recent.length = 3;
      seen.add(g);
    }
    expect(seen.size).toBeGreaterThanOrEqual(4);
  });

  it('stays near the target where the bank is thin, rather than avoiding a repeat', () => {
    const track = { rpm: Float32Array.from([800, 900, 1080, 1200]), weight: Float32Array.from([1, 1, 1, 1]) };
    for (let i = 0; i < 20; i++) expect(chooseGrain(track, 905, [1, 1, 1], i / 20)).toBe(1);
  });

  it('avoids grains with more noise than engine while a clean one is in reach', () => {
    const track = { rpm: Float32Array.from([990, 1000, 1010]), weight: Float32Array.from([1, 1e-4, 1]) };
    const none = [-1, -1, -1];
    let noisy = 0;
    for (let i = 0; i < 500; i++) if (chooseGrain(track, 1000, none, (i + 0.5) / 500) === 1) noisy++;
    expect(noisy).toBeLessThanOrEqual(1);
  });

  it('still answers when every candidate was used', () => {
    const track = { rpm: Float32Array.from([1000, 1010]), weight: Float32Array.from([1, 1]) };
    // The one used longest ago is played again.
    expect(chooseGrain(track, 1000, [0, 1, -1], 0.5)).toBe(1);
  });
});

describe('bank blend', () => {
  it('is equal power and follows the load', () => {
    const w = { load: 0, overrun: 0, free: 0 };
    for (let l = -1; l <= 1; l += 0.05) {
      for (const f of [0, 0.5, 1]) {
        bankWeights(l, f, w);
        expect(w.load ** 2 + w.overrun ** 2 + w.free ** 2).toBeCloseTo(1, 5);
      }
    }
    expect(bankWeights(1, 0, w).load).toBeCloseTo(1);
    expect(bankWeights(-1, 0, w).overrun).toBeCloseTo(1);
    expect(bankWeights(0.3, 1, w).free).toBeCloseTo(1);
  });

  it('knows how far a bank would have to stretch', () => {
    const t = { rpm: Float32Array.from([1000, 5000]) };
    expect(stretchNeeded(t, 3000)).toBe(0);
    expect(stretchNeeded(t, 5500)).toBeCloseTo(0.1);
    expect(stretchNeeded(t, 800)).toBeCloseTo(0.25);
    expect(maxStretch(900)).toBe(0.16);
    expect(maxStretch(3000)).toBe(0.08);
  });
});

describe('engine voice', () => {
  it.each([900, 1500, 3000, 4500, 6200])('at %i rpm fires at rpm / 30', (rpm) => {
    const { out } = render(2, () => ({ rpm }));
    const n = SR;
    const f = rpm / 30;
    const on = line(out, f * 2, SR / 2, n) + line(out, f * 4, SR / 2, n);
    const off = line(out, f * 2.13, SR / 2, n) + line(out, f * 4.13, SR / 2, n);
    expect(on).toBeGreaterThan(8 * off);
  });

  it('counts exactly rpm / 120 engine cycles a second, however the rpm moves', () => {
    const s = new EngineSynth(bank, SR);
    render(2, (t) => ({ rpm: 2000 + 2000 * t }), s);
    // Mean of 2,000 -> 6,000 rpm over 2 s; the ramp is followed one block late.
    expect(s.phase).toBeCloseTo((2 * 4000) / 120, 0);
  });

  it('plays grains close to the asked rpm', () => {
    const s = new EngineSynth(bank, SR);
    for (const rpm of [1000, 2500, 4000, 6000]) {
      render(0.5, () => ({ rpm }), s);
      expect(Math.abs(s.playing.grain / rpm - 1)).toBeLessThan(0.04);
      expect(s.playing.rpm).toBeCloseTo(rpm, 0);
    }
  });

  it('holds its pitch rather than stretching past the recordings', () => {
    const top = Math.max(bank.load.rpm.at(-1)!, bank.overrun.rpm.at(-1)!);
    const s = new EngineSynth(bank, SR);
    render(0.3, () => ({ rpm: 11000 }), s);
    expect(s.playing.rpm).toBeCloseTo(top * 1.08, 0);
  });

  it('has the same level behind the cabin filter at any rpm, so the mix alone sets it', () => {
    for (const load of [1, -1]) {
      for (const rpm of [1200, 2500, 4000, 6000]) {
        const { out } = render(1.5, () => ({ rpm, load }));
        const tone = engineTone(rpm, load, 0, RANGE, { cutoff: 0, boomDb: 0, intakeDb: 0 });
        const wall = [
          new Biquad('lowpass', SR, tone.cutoff, Math.SQRT1_2),
          new Biquad('peak', SR, BOOM.hz, BOOM.q, tone.boomDb),
          new Biquad('peak', SR, INTAKE.hz, INTAKE.q, tone.intakeDb),
        ];
        const heard = Float32Array.from(out, (x) => wall.reduce((y, b) => b.step(y), x));
        expect(Math.abs(20 * Math.log10(rms(heard, SR / 2) / ENGINE_REF))).toBeLessThan(1.5);
      }
    }
  });

  it('adds no jump at grain changes that is not in the recordings', () => {
    const { out } = render(3, (t) => ({ rpm: 1000 + 1800 * t, load: Math.sin(t * 4) }));
    let worst = 0;
    for (let i = 1; i < out.length; i++) worst = Math.max(worst, Math.abs(out[i]! - out[i - 1]!));
    // Largest step inside any grain, at the level it is played.
    const inside = (t: typeof bank.load): number => {
      let m = 0;
      for (let g = 0; g < t.rpm.length; g++) {
        for (let i = t.offset[g]! + 1; i < t.offset[g]! + t.length[g]!; i++) m = Math.max(m, Math.abs(t.samples[i]! - t.samples[i - 1]!) * t.gain[g]!);
      }
      return m;
    };
    expect(worst).toBeLessThan(inside(bank.load) + inside(bank.overrun));
  });

  it('cuts 28 ms out of every 62 ms on the limiter', () => {
    const { out } = render(1.3, (t) => ({ rpm: 6400, limiter: t > 0.3 ? 1 : 0 }));
    const w = Math.round(0.002 * SR);
    let quiet = 0, all = 0;
    const full = rms(out, 0.1 * SR, 0.3 * SR);
    for (let i = Math.round(0.4 * SR); i + w < out.length; i += w, all++) if (rms(out, i, i + w) < 0.25 * full) quiet++;
    expect(quiet / all).toBeGreaterThan(0.33);
    expect(quiet / all).toBeLessThan(0.52);
  });

  it('falls silent when the engine stops', () => {
    const { out } = render(2, (t) => ({ rpm: 900, running: t < 0.5 ? 1 : 0 }));
    expect(rms(out, 1.6 * SR)).toBeLessThan(1e-4);
  });

  it('glides through a fast blip without steps in pitch', () => {
    // 2,000 -> 5,000 rpm in 0.3 s. In crank angle the voice must stay locked: count firings.
    const s = new EngineSynth(bank, SR);
    render(0.5, () => ({ rpm: 2000 }), s);
    const from = s.phase;
    let last = from, worst = 0, expected = 0;
    for (let i = 0; i < 0.3 * SR; i += 128) {
      const rpm = 2000 + (3000 * (i + 128)) / (0.3 * SR);
      s.process(new Float32Array(128), 128, { ...drive, rpm });
      expected = ((rpm - (3000 * 64) / (0.3 * SR)) / 120) * (128 / SR);
      worst = Math.max(worst, Math.abs((s.phase - last) / expected - 1));
      last = s.phase;
    }
    expect(worst).toBeLessThan(0.002);
  });

  it('is repeatable', () => {
    const a = render(0.5, () => ({ rpm: 3200 })).out;
    const b = render(0.5, () => ({ rpm: 3200 })).out;
    expect(a).toEqual(b);
  });
});
