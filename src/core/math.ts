/**
 * Small tuple maths for core (stand-ins, the loop, headlights). Modules are
 * free to use it but are not required to. Conventions as in types.ts.
 */
import type { Quat, Vec3 } from './types';

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const smoothstep = (a: number, b: number, x: number): number => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
/** Move `current` toward `target` by at most `maxStep`. */
export const approach = (current: number, target: number, maxStep: number): number =>
  current < target ? Math.min(current + maxStep, target) : Math.max(current - maxStep, target);

/**
 * `Math.hypot` of two finite numbers, the same to the last bit as Chrome's. That one is made for any count of them: it
 * takes them as objects on the heap and costs several times as much, which shows where it is asked for at every drop
 * of rain.
 */
export function hypot2(x: number, y: number): number {
  const a = Math.abs(x);
  const b = Math.abs(y);
  const most = a > b ? a : b;
  if (most === 0) return 0;
  const p = a / most;
  const q = b / most;
  return Math.sqrt(p * p + q * q) * most;
}

export function v3set(out: Vec3, x: number, y: number, z: number): Vec3 {
  out[0] = x;
  out[1] = y;
  out[2] = z;
  return out;
}
export function v3copy(out: Vec3, a: Vec3): Vec3 {
  out[0] = a[0];
  out[1] = a[1];
  out[2] = a[2];
  return out;
}
export function v3lerp(out: Vec3, a: Vec3, b: Vec3, t: number): Vec3 {
  out[0] = a[0] + (b[0] - a[0]) * t;
  out[1] = a[1] + (b[1] - a[1]) * t;
  out[2] = a[2] + (b[2] - a[2]) * t;
  return out;
}
export const v3dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const v3len = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);

export function qcopy(out: Quat, a: Quat): Quat {
  out[0] = a[0];
  out[1] = a[1];
  out[2] = a[2];
  out[3] = a[3];
  return out;
}

/** out = a * b (apply b first, then a). */
export function qmul(out: Quat, a: Quat, b: Quat): Quat {
  const ax = a[0], ay = a[1], az = a[2], aw = a[3];
  const bx = b[0], by = b[1], bz = b[2], bw = b[3];
  out[0] = aw * bx + ax * bw + ay * bz - az * by;
  out[1] = aw * by - ax * bz + ay * bw + az * bx;
  out[2] = aw * bz + ax * by - ay * bx + az * bw;
  out[3] = aw * bw - ax * bx - ay * by - az * bz;
  return out;
}

/** Rotate v by q. */
export function qrotate(out: Vec3, q: Quat, v: Vec3): Vec3 {
  const x = v[0], y = v[1], z = v[2];
  const qx = q[0], qy = q[1], qz = q[2], qw = q[3];
  const tx = 2 * (qy * z - qz * y);
  const ty = 2 * (qz * x - qx * z);
  const tz = 2 * (qx * y - qy * x);
  out[0] = x + qw * tx + (qy * tz - qz * ty);
  out[1] = y + qw * ty + (qz * tx - qx * tz);
  out[2] = z + qw * tz + (qx * ty - qy * tx);
  return out;
}

/** Normalised linear interpolation along the shorter arc. Good enough between two sim steps. */
export function qnlerp(out: Quat, a: Quat, b: Quat, t: number): Quat {
  const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  const s = dot < 0 ? -1 : 1;
  const x = a[0] + (s * b[0] - a[0]) * t;
  const y = a[1] + (s * b[1] - a[1]) * t;
  const z = a[2] + (s * b[2] - a[2]) * t;
  const w = a[3] + (s * b[3] - a[3]) * t;
  const n = 1 / Math.hypot(x, y, z, w);
  out[0] = x * n;
  out[1] = y * n;
  out[2] = z * n;
  out[3] = w * n;
  return out;
}

/**
 * Orientation from heading, pitch and roll, in the body frame of types.ts
 * (+X right, +Y up, -Z forward). Heading: + turns left. Pitch: + nose up.
 * Roll: + right side up (leaning left).
 */
export function qFromHeadingPitchRoll(out: Quat, heading: number, pitch: number, roll: number): Quat {
  const cy = Math.cos(heading / 2), sy = Math.sin(heading / 2);
  const cp = Math.cos(pitch / 2), sp = Math.sin(pitch / 2);
  const cr = Math.cos(roll / 2), sr = Math.sin(roll / 2);
  // q = qY(heading) * qX(pitch) * qZ(roll)
  const ax = cy * sp, ay = sy * cp, az = -sy * sp, aw = cy * cp; // qY * qX
  out[0] = ax * cr + ay * sr;
  out[1] = ay * cr - ax * sr;
  out[2] = az * cr + aw * sr;
  out[3] = aw * cr - az * sr;
  return out;
}

/** Heading (rotation about +Y) of an orientation: 0 faces -Z, + turns left. */
export function headingOf(q: Quat): number {
  // forward = q * (0, 0, -1)
  const fx = -2 * (q[0] * q[2] + q[3] * q[1]);
  const fz = -(1 - 2 * (q[0] * q[0] + q[1] * q[1]));
  return Math.atan2(-fx, -fz);
}
