/** The two choices a player has about the car: how much the driving aids do, and the power of the engine. */
import type { Assists } from '../core/types';

export type DrivingAids = 'full' | 'drift' | 'off';

/**
 * What each position of the setting switches. "Drift" lets the car slide as it does without aids, and catches it
 * before it goes round. The gearbox is not a driving aid: pressing a shift key takes over from the automatic.
 */
export const AIDS: Readonly<Record<DrivingAids, Pick<Assists, 'abs' | 'tractionControl' | 'steeringHelp' | 'driftAssist'>>> = {
  full: { abs: true, tractionControl: true, steeringHelp: 0.6, driftAssist: false },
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
