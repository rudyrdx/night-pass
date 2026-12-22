import { clamp01 } from './math.ts';

/**
 * How the engine sounds from inside the cabin. The recordings were made under
 * the bonnet; the firewall and carpets take the top off, the cabin adds a boom,
 * and an open throttle lets the intake through. Values: audio-design.md, section 4.
 */

/** Comes from VehicleInfo, never from here. */
export interface RevRange {
  idleRpm: number;
  limiterRpm: number;
}

export interface EngineTone {
  cutoff: number;
  boomDb: number;
  intakeDb: number;
}
export const BOOM = { hz: 150, q: 1.4 };
export const INTAKE = { hz: 420, q: 1 };

export const revFraction = (rpm: number, r: RevRange): number => clamp01((rpm - r.idleRpm) / (r.limiterRpm - r.idleRpm));

export function engineTone(rpm: number, load: number, enclosed: number, range: RevRange, out: EngineTone): EngineTone {
  const l = clamp01(load);
  out.cutoff = 1600 + 2400 * l + 400 * clamp01(enclosed);
  out.boomDb = 4 * (0.4 + 0.6 * revFraction(rpm, range));
  out.intakeDb = 3 * l;
  return out;
}

/** Engine level in the dry sum, dBFS RMS. */
export function engineLevelDb(rpm: number, load: number, range: RevRange): number {
  return -33 + 13 * revFraction(rpm, range) + 10 * Math.pow(clamp01(load), 0.7) - 3 * clamp01(-load);
}
