/** What a player chooses about the car: the drive mode, the gear mode and the power of the engine. */
import type { Assists, DriveMode } from '../core/types';

/** What helps the driver of the Realistic car. The Arcade car takes no notice of these: its handling is its own. */
export type Aids = Pick<Assists, 'abs' | 'tractionControl' | 'steeringHelp' | 'driftAssist'>;
export const STANDARD_AIDS: Readonly<Aids> = { abs: true, tractionControl: true, steeringHelp: 0.6, driftAssist: false };

/** Assists from before there were drive modes say nothing about it: that is the Realistic car. */
export const driveOf = (assists: Pick<Assists, 'drive'>): DriveMode => assists.drive ?? 'realistic';

export type DrivingAids = 'full' | 'drift' | 'off';

/**
 * The Realistic car with less help. No setting leads here any more; tools and tests measure with it, and recorded laps
 * may hold it. "Drift" lets the car slide as it does without aids, and catches it before it goes round.
 */
export const AIDS: Readonly<Record<DrivingAids, Aids>> = {
  full: STANDARD_AIDS,
  drift: { abs: true, tractionControl: false, steeringHelp: 0, driftAssist: true },
  off: { abs: false, tractionControl: false, steeringHelp: 0, driftAssist: false },
};

export function aidsOf(a: Assists): DrivingAids {
  if (a.driftAssist) return 'drift';
  return a.abs || a.tractionControl || a.steeringHelp > 0 ? 'full' : 'off';
}

/** Horsepower. The target times, the medals and the saved best lap belong to the standard car. */
export const POWER = { standard: 130, min: 80, max: 400, step: 10 } as const;

/** The nearest power there is to choose; the standard one for anything that is not a number. */
export function powerOf(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return POWER.standard;
  return Math.min(POWER.max, Math.max(POWER.min, Math.round(value / POWER.step) * POWER.step));
}
