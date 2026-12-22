/**
 * One place that says where the headlights are. The loop calls
 * computeHeadlights() once per frame and stores the result in
 * FrameContext.headlights before any module updates.
 */
import { qrotate } from './math';
import type { HeadlightState, IgnitionState, Pose, Vec3, VehicleInfo } from './types';

/** Height of the lamp centres above the centre of mass, metres. */
export const HEADLIGHT_HEIGHT_ABOVE_CG = 0.12;
/** How far the lamps sit in from the body sides and back from the nose, metres. */
export const HEADLIGHT_INSET_SIDE = 0.2;
export const HEADLIGHT_INSET_NOSE = 0.06;
/** Dipped-beam peak intensity of one halogen lamp, candela, and main beam. */
export const HEADLIGHT_DIPPED_CD = 18000;
export const HEADLIGHT_MAIN_CD = 60000;

export function createHeadlightState(): HeadlightState {
  return {
    on: true,
    highBeam: 0,
    left: [0, 0, 0],
    right: [0, 0, 0],
    direction: [0, 0, -1],
    up: [0, 1, 0],
    // Halogen, roughly 3200 K, linear RGB.
    color: [1, 0.84, 0.62],
    intensity: HEADLIGHT_DIPPED_CD,
    supply: 1,
  };
}

const local: Vec3 = [0, 0, 0];
const FORWARD: Vec3 = [0, 0, -1];
const UP: Vec3 = [0, 1, 0];

/** Lamp position in the body frame. side: -1 left, +1 right. */
export function headlightLocalPosition(info: VehicleInfo, side: -1 | 1, out: Vec3): Vec3 {
  out[0] = side * (info.bodyHalfExtents[0] - HEADLIGHT_INSET_SIDE);
  out[1] = HEADLIGHT_HEIGHT_ABOVE_CG;
  out[2] = -(info.bodyHalfExtents[2] - HEADLIGHT_INSET_NOSE);
  return out;
}

/** How bright the lamps are for the electrical supply. Kept as the one place to change it. */
export function supplyLevel(_ignition: IgnitionState | undefined): number {
  // The starter dimming the lamps and dials was dropped to keep the build simple
  // (reference\ideas.md, "If the build had to be simpler"). The level is always 1.
  return 1;
}

export function computeHeadlights(pose: Pose, info: VehicleInfo, out: HeadlightState, ignition?: IgnitionState): HeadlightState {
  const p = pose.position;
  const q = pose.orientation;
  qrotate(out.left, q, headlightLocalPosition(info, -1, local));
  out.left[0] += p[0];
  out.left[1] += p[1];
  out.left[2] += p[2];
  qrotate(out.right, q, headlightLocalPosition(info, 1, local));
  out.right[0] += p[0];
  out.right[1] += p[1];
  out.right[2] += p[2];
  qrotate(out.direction, q, FORWARD);
  qrotate(out.up, q, UP);
  out.supply = supplyLevel(ignition);
  out.intensity = out.on ? (HEADLIGHT_DIPPED_CD + (HEADLIGHT_MAIN_CD - HEADLIGHT_DIPPED_CD) * out.highBeam) * out.supply : 0;
  return out;
}
