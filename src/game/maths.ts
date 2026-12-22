import { qcopy, qnlerp, v3copy, v3lerp } from '../core/math';
import type { Pose, Quat, TrackFrame, Vec3, VehicleState } from '../core/types';

/** Always in [0, m). */
export const mod = (v: number, m: number): number => {
  const r = v % m;
  return r < 0 ? r + m : r;
};

export const newPose = (): Pose => ({ position: [0, 0, 0], orientation: [0, 0, 0, 1] });

export const newTrackFrame = (): TrackFrame => ({
  s: 0,
  position: [0, 0, 0],
  tangent: [0, 0, -1],
  right: [1, 0, 0],
  up: [0, 1, 0],
  halfWidth: 0,
  leftLimit: 0,
  rightLimit: 0,
  leftBarrier: 'none',
  rightBarrier: 'none',
  curvature: 0,
  grade: 0,
  bank: 0,
});

export function copyPose(from: { position: Vec3; orientation: Quat }, out: Pose): Pose {
  v3copy(out.position, from.position);
  qcopy(out.orientation, from.orientation);
  return out;
}

export function lerpPose(a: Pose, b: Pose, t: number, out: Pose): Pose {
  v3lerp(out.position, a.position, b.position, t);
  qnlerp(out.orientation, a.orientation, b.orientation, t);
  return out;
}

const HASHED = 31;
const f64 = new Float64Array(HASHED);
const u32 = new Uint32Array(f64.buffer);

/** Fingerprint of the exact bits of a vehicle state. */
export function hashState(v: VehicleState): string {
  let n = 0;
  for (let i = 0; i < 3; i++) {
    f64[n++] = v.position[i]!;
    f64[n++] = v.velocity[i]!;
    f64[n++] = v.angularVelocity[i]!;
  }
  for (let i = 0; i < 4; i++) f64[n++] = v.orientation[i]!;
  for (const w of v.wheels) {
    f64[n++] = w.angularVelocity;
    f64[n++] = w.compression;
    f64[n++] = w.steerAngle;
  }
  f64[n++] = v.engine.rpm;
  f64[n++] = v.gear;
  f64[n++] = v.clutch;
  f64[n++] = v.steeringWheelAngle;
  f64[n++] = v.s;
  f64[n++] = v.d;
  return hashWords(u32);
}

export function hashNumbers(values: readonly number[]): string {
  return hashWords(new Uint32Array(new Float64Array(values).buffer));
}

function hashWords(words: Uint32Array): string {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    a = Math.imul(a ^ w, 0x01000193);
    a ^= a >>> 15;
    b = Math.imul(b ^ (w + i), 0x85ebca6b);
    b ^= b >>> 13;
  }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}
