/**
 * Stand-ins, used only where a real recording is missing. Same formats as the
 * prepared files, so the rest of the module cannot tell the difference.
 */
import { Rng } from './dsp/random.ts';
import { Biquad } from './dsp/biquad.ts';
import type { EngineBankJson, GrainJson, SfxEntry } from './types.ts';

export interface RawBank {
  json: EngineBankJson;
  load: Float32Array;
  overrun: Float32Array;
}

/** A four-cylinder made of decaying pulses through fixed resonances, swept from idle to the limiter. */
export function standInBank(sampleRate = 48000): RawBank {
  const grains: GrainJson[] = [];
  const make = (bank: 'load' | 'overrun'): Float32Array => {
    const rng = new Rng(bank === 'load' ? 11 : 23);
    const onLoad = bank === 'load';
    const resonances = [
      new Biquad('peak', sampleRate, 180, 2, 12),
      new Biquad('peak', sampleRate, 520, 3, 10),
      new Biquad('peak', sampleRate, 1350, 3, onLoad ? 12 : 4),
      new Biquad('lowpass', sampleRate, onLoad ? 5200 : 1800, 0.7),
    ];
    const chunks: Float32Array[] = [];
    let offset = 0;
    for (let rpm = 780; rpm < 7300; rpm *= 1.012) {
      const cycles = 3;
      const exact = (cycles * 120 * sampleRate) / rpm;
      const length = Math.round(exact);
      // One lead-in cycle lets the resonances settle; it is not part of the grain.
      const lead = Math.round(exact / cycles);
      const x = new Float32Array(length + lead);
      const firing = exact / cycles / 4;
      const uneven = [1, 0.86, 0.94, 0.9];
      for (let k = 0; k * firing < x.length; k++) {
        const at = Math.round(k * firing);
        const a = uneven[k % 4]! * rng.range(0.92, 1.08) * (onLoad ? 1 : 0.35);
        const decay = Math.exp(-1 / (0.0016 * sampleRate));
        let e = a;
        for (let i = at; i < Math.min(x.length, at + 700); i++, e *= decay) x[i] = x[i]! + e * (0.75 + 0.5 * (rng.next() - 0.5));
      }
      const level = 0.12 * Math.pow(rpm / 6000, 0.6);
      for (let i = 0; i < x.length; i++) {
        let y = x[i]!;
        for (const b of resonances) y = b.step(y);
        x[i] = Math.tanh(y * level * 4) * 0.7;
      }
      const g = x.slice(lead);
      let s = 0;
      for (const y of g) s += y * y;
      grains.push({ bank, rpm, offset, length, cycles, rms: Math.sqrt(s / length) });
      chunks.push(g);
      offset += length;
    }
    const all = new Float32Array(offset);
    let o = 0;
    for (const c of chunks) {
      all.set(c, o);
      o += c.length;
    }
    return all;
  };
  const load = make('load');
  const overrun = make('overrun');
  return {
    json: {
      sampleRate,
      cylinders: 4,
      source: [{ title: 'stand-in', licence: 'generated' }],
      files: { load: 'load.wav', overrun: 'overrun.wav' },
      grains,
    },
    load,
    overrun,
  };
}

export const LOOP_ROLES = [
  'roll', 'kerb', 'gravel', 'spray', 'scrubLow', 'scrubHigh', 'squeal', 'wind', 'rainRoof', 'rainGlass', 'rattleBed', 'scrapeMetal', 'scrapeRough',
] as const;
export const SHOT_ROLES = [
  'wiper', 'impactMetal', 'impactHard', 'impactSoft', 'thump', 'shift', 'stonePing', 'ratchet', 'pop', 'starter',
] as const;
export type LoopRole = (typeof LOOP_ROLES)[number];
export type ShotRole = (typeof SHOT_ROLES)[number];
export type Role = LoopRole | ShotRole;

type Filter = [kind: 'lowpass' | 'highpass' | 'peak', hz: number, q?: number, db?: number];

const COLOUR: Record<Role, Filter[]> = {
  roll: [['lowpass', 900], ['peak', 230, 1, 8]],
  kerb: [['lowpass', 1200], ['peak', 180, 1.5, 9]],
  gravel: [['lowpass', 5000], ['peak', 1300, 0.8, 6]],
  spray: [['highpass', 900], ['lowpass', 7000]],
  scrubLow: [['lowpass', 1800], ['peak', 800, 1.5, 8]],
  scrubHigh: [['highpass', 900], ['lowpass', 6000]],
  squeal: [['peak', 1150, 25, 38], ['peak', 2300, 30, 26]],
  wind: [['lowpass', 1500], ['peak', 300, 0.8, 5]],
  rainRoof: [['highpass', 250], ['lowpass', 5000]],
  rainGlass: [['highpass', 1200], ['lowpass', 9000]],
  rattleBed: [['highpass', 700], ['peak', 1900, 4, 12]],
  scrapeMetal: [['highpass', 700], ['peak', 2100, 5, 16], ['peak', 3700, 7, 14]],
  scrapeRough: [['lowpass', 2400], ['peak', 320, 1, 8]],
  wiper: [['lowpass', 900], ['peak', 210, 3, 12]],
  impactMetal: [['lowpass', 5000], ['peak', 240, 2, 12], ['peak', 1700, 6, 14]],
  impactHard: [['lowpass', 1500], ['peak', 130, 2, 16], ['peak', 480, 3, 10]],
  impactSoft: [['lowpass', 500], ['peak', 120, 2, 12]],
  thump: [['lowpass', 450], ['peak', 135, 3, 16]],
  shift: [['lowpass', 2200], ['peak', 160, 3, 14], ['peak', 1100, 5, 10]],
  stonePing: [['highpass', 1500], ['peak', 3100, 12, 22]],
  ratchet: [['highpass', 900], ['peak', 2200, 8, 16]],
  pop: [['highpass', 150], ['lowpass', 1500]],
  starter: [['lowpass', 2500], ['peak', 420, 4, 14]],
};

/** One-shots: length and decay, seconds. */
const DECAY: Record<ShotRole, [length: number, tau: number]> = {
  wiper: [0.7, 0.2], impactMetal: [0.9, 0.16], impactHard: [0.7, 0.11], impactSoft: [0.5, 0.08], thump: [0.35, 0.06],
  shift: [0.25, 0.035], stonePing: [0.1, 0.01], ratchet: [0.3, 0.05], pop: [0.08, 0.012], starter: [0.7, 9],
};

export function standInSfx(role: Role, sampleRate: number): { entry: SfxEntry; samples: Float32Array } {
  let seed = 7;
  for (const c of role) seed = (seed * 31 + c.charCodeAt(0)) >>> 0;
  const rng = new Rng(seed);
  const decay = (DECAY as Partial<Record<Role, [number, number]>>)[role];
  const n = Math.round(sampleRate * (decay ? decay[0] : 3));
  const extra = decay ? 0 : Math.round(sampleRate * 0.25);
  const x = new Float32Array(n + extra);
  const drops = role === 'rainRoof' || role === 'rainGlass' || role === 'gravel' || role === 'rattleBed';
  for (let i = 0, e = 0; i < x.length; i++) {
    const w = rng.next() * 2 - 1;
    if (drops) {
      if (rng.next() < 260 / sampleRate) e = rng.range(0.3, 1);
      e *= 0.985;
      x[i] = w * (0.06 + e);
    } else x[i] = w;
  }
  for (const [kind, hz, q, db] of COLOUR[role]) {
    const b = new Biquad(kind, sampleRate, hz, q ?? 0.7, db ?? 0);
    for (let i = 0; i < x.length; i++) x[i] = b.step(x[i]!);
  }
  let out = x;
  if (decay) {
    for (let i = 0; i < n; i++) out[i] = out[i]! * Math.exp(-i / (decay[1] * sampleRate)) * Math.min(1, i / 40, (n - i) / 200);
    if (role === 'starter') for (let i = 0; i < n; i++) out[i] = out[i]! * (0.55 + 0.45 * Math.sin((2 * Math.PI * 9 * i) / sampleRate));
  } else {
    out = x.slice(extra);
    // Blend what comes before the loop into its end, so the seam is continuous.
    for (let i = 0; i < extra; i++) {
      const t = (i / extra) * (Math.PI / 2);
      const at = n - extra + i;
      out[at] = out[at]! * Math.cos(t) + x[i]! * Math.sin(t);
    }
  }
  let peak = 1e-9;
  for (const y of out) peak = Math.max(peak, Math.abs(y));
  for (let i = 0; i < out.length; i++) out[i] = (out[i]! * 0.7) / peak;
  return {
    entry: {
      id: `standin-${role}`, file: '', kind: decay ? 'oneshot' : 'loop', loopStart: 0, loopEnd: n, gainDb: 0,
      source: 'generated', author: 'generated', licence: 'generated',
    },
    samples: out,
  };
}

/**
 * Two-lane concrete tunnel, heard from inside it: three wall slaps, then a tail
 * that lasts 2.4 s at 500 Hz and 1.2 s at 4 kHz (audio-design.md, section 6).
 */
export function tunnelImpulse(sampleRate: number): Float32Array {
  const n = Math.round(sampleRate * 2.6);
  const rng = new Rng(5);
  const y = new Float32Array(n);
  // Tail: noise split into bands, each with its own decay time (seconds to -60 dB).
  const bands: [lo: number, hi: number, t60: number, level: number][] = [
    [90, 280, 2.6, 0.9], [280, 800, 2.4, 1], [800, 2200, 1.8, 0.75], [2200, 5000, 1.2, 0.5], [5000, 9000, 0.7, 0.25],
  ];
  const start = Math.round(0.018 * sampleRate);
  let energy = 0;
  for (const [lo, hi, t60, level] of bands) {
    // Steep splits: a long low band leaking upwards would keep the highs ringing.
    const split = [0.541, 1.307].flatMap((q) => [new Biquad('highpass', sampleRate, lo, q), new Biquad('lowpass', sampleRate, hi, q)]);
    const k = level / Math.sqrt(hi - lo);
    for (let i = start; i < n; i++) {
      const t = (i - start) / sampleRate;
      let x = rng.next() * 2 - 1;
      for (const b of split) x = b.step(x);
      y[i] = y[i]! + x * k * Math.exp((-6.9078 * t) / t60) * Math.min(1, t / 0.012);
    }
  }
  for (let i = 0; i < n; i++) energy += y[i]! * y[i]!;
  // Whole tail carries half the power that was sent into it.
  const k = Math.SQRT1_2 / Math.sqrt(energy);
  for (let i = 0; i < n; i++) y[i] = y[i]! * k * Math.min(1, (n - i) / (0.1 * sampleRate));
  // Slaps, low-passed at 3 kHz. Rough concrete answers with a burst, not a mirror image: each slap
  // is spread over a few milliseconds, or it would comb-filter the engine's steady lines.
  const taps = new Float32Array(Math.round(0.06 * sampleRate));
  const PARTS = 14;
  for (const [ms, db] of [[12, -6], [23, -9], [37, -12]] as const) {
    for (let k = 0; k < PARTS; k++) {
      const at = Math.round(((ms + rng.range(-4, 5)) / 1000) * sampleRate);
      const sign = rng.next() < 0.5 ? -1 : 1;
      taps[at] = taps[at]! + (sign * rng.range(0.7, 1.3) * Math.pow(10, db / 20)) / Math.sqrt(PARTS);
    }
  }
  const lp = new Biquad('lowpass', sampleRate, 3000, 0.7);
  for (let i = 0; i < taps.length; i++) y[i] = y[i]! + lp.step(taps[i]!);
  return y;
}
