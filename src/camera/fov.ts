/**
 * The field of view setting, in degrees of the driver's view: across a 16:9 picture, at rest. The other views are
 * scaled by the same factor, so they keep their differences. A picture setting: only the lens hears of it.
 */
import type { CameraMount } from '../core/types';
import { CAMERA } from './params';

export const FOV = CAMERA.fieldOfView;

/** The nearest whole degree there is to choose; the standard one for anything that is not a number. */
export function fovOf(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return FOV.standard;
  return Math.min(FOV.max, Math.max(FOV.min, Math.round(value)));
}

/** What the lens of every view is multiplied by. Exactly 1 at the standard setting. */
export const fovScale = (setting: number): number => setting / FOV.standard;

/** Degrees across the picture of this view at that setting. */
export const degreesAcross = (setting: number, mount: CameraMount): number =>
  (fovScale(setting) * CAMERA.mounts[mount].fovX * 180) / Math.PI;
