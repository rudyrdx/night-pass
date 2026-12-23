/** Drive mode and gear mode in words: what is on, and what the gear readout says about it. */
import type { Assists, DriveMode, GearMode } from '../core/types';
import type { Run } from './chargen';

export const DRIVE_NAMES: Readonly<Record<DriveMode, string>> = { arcade: 'Arcade', realistic: 'Realistic' };
export const GEAR_NAMES: Readonly<Record<GearMode, string>> = { automatic: 'Automatic', manual: 'Manual' };

export const driveOf = (a: Pick<Assists, 'drive'>): DriveMode => a.drive ?? 'realistic';
export const gearModeOf = (a: Pick<Assists, 'autoShift'>): GearMode => (a.autoShift ? 'automatic' : 'manual');

/** For the start screen: "Arcade, automatic gears". */
export const modesText = (a: Assists): string => `${DRIVE_NAMES[driveOf(a)]}, ${GEAR_NAMES[gearModeOf(a)].toLowerCase()} gears`;

/**
 * The letter of the mode and the gear, as cameras mark what they do by themselves: "A 3" keeps in the background,
 * "M 3" is the driver's own business and stands out.
 */
export function gearText(gear: number, mode: GearMode): Run {
  const text = `${mode === 'manual' ? 'M' : 'A'} ${gear < 0 ? 'R' : gear === 0 ? 'N' : gear}`;
  return mode === 'manual' ? text : [text, 'dim'];
}
