import type { BankName, EngineBankJson } from '../types.ts';
import { Biquad } from './biquad.ts';
import { BOOM, engineTone, INTAKE, type EngineTone, type RevRange } from './cabin.ts';

/** One bank (on-load or overrun) as flat arrays, grains ascending by rpm. */
export interface GrainTrack {
  samples: Float32Array;
  rpm: Float32Array;
  offset: Int32Array;
  length: Int32Array;
  cycles: Int32Array;
  /** Brings every grain to ENGINE_REF as heard behind the cabin filter; the mix then sets the level. */
  gain: Float32Array;
  /** Relative odds of being picked: cleaner recordings are preferred. */
  weight: Float32Array;
}

export interface EngineBank {
  sampleRate: number;
  cylinders: number;
  load: GrainTrack;
  overrun: GrainTrack;
  /** Standstill revs, when the recordings have them. */
  free: GrainTrack | null;
}

/** RMS of the engine voice after the cabin filter, before the mix sets its level. */
export const ENGINE_REF = 0.1;

const tone: EngineTone = { cutoff: 0, boomDb: 0, intakeDb: 0 };

/** Loudness of one grain behind the cabin filter it will be played through. */
function heardRms(s: Float32Array, offset: number, length: number, rpm: number, load: number, sampleRate: number, range: RevRange): number {
  engineTone(rpm, load, 0, range, tone);
  const chain = [
    new Biquad('lowpass', sampleRate, tone.cutoff, Math.SQRT1_2),
    new Biquad('peak', sampleRate, BOOM.hz, BOOM.q, tone.boomDb),
    new Biquad('peak', sampleRate, INTAKE.hz, INTAKE.q, tone.intakeDb),
  ];
  let sum = 0;
  // First pass settles the filters, second one measures.
  for (let pass = 0; pass < 2; pass++) {
    sum = 0;
    for (let i = offset; i < offset + length; i++) {
      let y = s[i]!;
      for (const b of chain) y = b.step(y);
      sum += y * y;
    }
  }
  return Math.sqrt(sum / length);
}

function buildTrack(json: EngineBankJson, bank: BankName, samples: Float32Array, range: RevRange): GrainTrack {
  const g = json.grains
    .filter((x) => x.bank === bank && x.rpm > 0 && x.cycles >= 1 && x.length > 8 && x.offset >= 0 && x.offset + x.length <= samples.length)
    .sort((a, b) => a.rpm - b.rpm);
  if (g.length === 0) throw new Error(`engine bank "${bank}" has no usable grains`);
  // Each bank is levelled through the filter setting it is mostly heard with.
  const load = bank === 'load' ? 1 : bank === 'free' ? 0.4 : 0;
  const hnr = g.map((x) => x.hnr ?? 0);
  const best = Math.max(...hnr);
  return {
    samples,
    rpm: Float32Array.from(g, (x) => x.rpm),
    offset: Int32Array.from(g, (x) => x.offset),
    length: Int32Array.from(g, (x) => x.length),
    cycles: Int32Array.from(g, (x) => x.cycles),
    gain: Float32Array.from(g, (x) => ENGINE_REF / Math.max(heardRms(samples, x.offset, x.length, x.rpm, load, json.sampleRate, range), 1e-5)),
    // 6 dB cleaner is picked about twice as often; grains with more noise than engine only when nothing else is near.
    weight: Float32Array.from(hnr, (h) => (h < 0 ? 1e-3 : 1) * Math.pow(2, (h - best) / 6)),
  };
}

export function buildEngineBank(
  json: EngineBankJson, load: Float32Array, overrun: Float32Array, free: Float32Array | null, range: RevRange,
): EngineBank {
  return {
    sampleRate: json.sampleRate,
    cylinders: json.cylinders,
    load: buildTrack(json, 'load', load, range),
    overrun: buildTrack(json, 'overrun', overrun, range),
    free: free && json.grains.some((g) => g.bank === 'free') ? buildTrack(json, 'free', free, range) : null,
  };
}

/** Index of the grain whose rpm is closest to the target. */
export function nearestGrain(rpm: Float32Array, target: number): number {
  let lo = 0, hi = rpm.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (rpm[mid]! < target) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 && target - rpm[lo - 1]! < rpm[lo]! - target ? lo - 1 : lo;
}
