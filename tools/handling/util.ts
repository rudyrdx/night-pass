// Shared helpers for the handling tests. Owner: handling director (T4).
import type { Controls, Quat, Track, Vec3, VehicleSim, VehicleState } from '../../src/core/types';
import { SIM_DT } from '../../src/core/types';

export const G = 9.81;
export const KMH = 1 / 3.6;
export const DEG = Math.PI / 180;
export const DT = SIM_DT;

export function controls(analog = false): Controls {
  return { steer: 0, throttle: 0, brake: 0, handbrake: 0, shiftUp: false, shiftDown: false, analog };
}

export function rot(q: Quat, v: Vec3): Vec3 {
  const [x, y, z, w] = q;
  const [vx, vy, vz] = v;
  const tx = 2 * (y * vz - z * vy);
  const ty = 2 * (z * vx - x * vz);
  const tz = 2 * (x * vy - y * vx);
  return [vx + w * tx + (y * tz - z * ty), vy + w * ty + (z * tx - x * tz), vz + w * tz + (x * ty - y * tx)];
}

/** Heading per the contract: 0 faces -Z, positive turns left. Radians. */
export function heading(st: VehicleState): number {
  const f = rot(st.orientation, [0, 0, -1]);
  return Math.atan2(-f[0], -f[2]);
}
/** Nose-up pitch, radians. */
export function pitch(st: VehicleState): number {
  const f = rot(st.orientation, [0, 0, -1]);
  return Math.asin(Math.max(-1, Math.min(1, f[1])));
}
/** Roll, radians, + when the right side is lower. */
export function roll(st: VehicleState): number {
  const r = rot(st.orientation, [1, 0, 0]);
  return Math.asin(Math.max(-1, Math.min(1, -r[1])));
}
/** Body slip angle, radians, + when the car is moving to its right. */
export function bodySlip(st: VehicleState): number {
  const fwd = -st.localVelocity[2];
  if (Math.abs(fwd) < 0.5 && Math.abs(st.localVelocity[0]) < 0.5) return 0;
  return Math.atan2(st.localVelocity[0], Math.abs(fwd));
}
/** Yaw rate, rad/s, + = turning RIGHT (so it has the sign of steering). */
export function yawRateRight(st: VehicleState): number {
  return -st.angularVelocity[1];
}
export function groundSpeed(st: VehicleState): number {
  return Math.hypot(st.velocity[0], st.velocity[2]);
}
export function wrap(a: number): number {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
}
export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
export function finite(st: VehicleState): boolean {
  return (
    Number.isFinite(st.position[0]) &&
    Number.isFinite(st.position[1]) &&
    Number.isFinite(st.position[2]) &&
    Number.isFinite(st.speed) &&
    Number.isFinite(st.engine.rpm)
  );
}

/** Turns a wanted fraction -1..1 into key presses, the way a person taps a key. */
export class KeyTapper {
  private acc = 0;
  private held = 0;
  private left = 0;
  /** @param periodSteps how many sim steps one decision lasts (a beginner ~18 = 150 ms, a quick tapper ~4). */
  constructor(private periodSteps: number, private deadband = 0.08) {}
  next(u: number): number {
    if (this.left > 0) {
      this.left--;
      return this.held;
    }
    u = clamp(u, -1, 1);
    if (Math.abs(u) < this.deadband) {
      this.acc *= 0.5;
      this.held = 0;
    } else {
      this.acc += u;
      if (this.acc >= 0.5) {
        this.acc -= 1;
        this.held = 1;
      } else if (this.acc <= -0.5) {
        this.acc += 1;
        this.held = -1;
      } else this.held = 0;
    }
    this.left = this.periodSteps - 1;
    return this.held;
  }
  reset(): void {
    this.acc = 0;
    this.held = 0;
    this.left = 0;
  }
}

export interface Sample {
  t: number;
  x: number;
  z: number;
  v: number;
  heading: number;
  yawRate: number;
  beta: number;
  latG: number;
  lonG: number;
  rpm: number;
  gear: number;
  steer: number;
  thr: number;
  brk: number;
}
export function sampleOf(st: VehicleState): Sample {
  return {
    t: st.time,
    x: st.position[0],
    z: st.position[2],
    v: groundSpeed(st),
    heading: heading(st),
    yawRate: yawRateRight(st),
    beta: bodySlip(st),
    latG: st.localAcceleration[0] / G,
    lonG: -st.localAcceleration[2] / G,
    rpm: st.engine.rpm,
    gear: st.gear,
    steer: st.steerInput,
    thr: st.engine.throttle,
    brk: st.brake,
  };
}

/** Shift by hand until the wanted gear is in. Returns false if it never got there. */
export function forceGear(sim: VehicleSim, want: number, base: Controls): boolean {
  const c = { ...base };
  for (let guard = 0; guard < 12 && sim.state.gear !== want; guard++) {
    c.shiftUp = sim.state.gear < want;
    c.shiftDown = sim.state.gear > want;
    sim.step(c);
    c.shiftUp = false;
    c.shiftDown = false;
    for (let i = 0; i < 60; i++) sim.step(c);
  }
  return sim.state.gear === want;
}

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

export interface Path {
  x: Float64Array;
  z: Float64Array;
  /** Cumulative length. */
  s: Float64Array;
  /** Signed curvature, + = right-hand bend. */
  k: Float64Array;
  closed: boolean;
  length: number;
}

export function pathFromPoints(px: number[], pz: number[], closed = false): Path {
  const n = px.length;
  const x = Float64Array.from(px);
  const z = Float64Array.from(pz);
  const s = new Float64Array(n);
  for (let i = 1; i < n; i++) s[i] = s[i - 1] + Math.hypot(x[i] - x[i - 1], z[i] - z[i - 1]);
  const length = closed ? s[n - 1] + Math.hypot(x[0] - x[n - 1], z[0] - z[n - 1]) : s[n - 1];
  const k = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = closed ? (i - 1 + n) % n : Math.max(0, i - 1);
    const b = closed ? (i + 1) % n : Math.min(n - 1, i + 1);
    if (a === i || b === i) continue;
    // Heading per contract: h = atan2(-dx, -dz); a right-hand bend makes h decrease.
    const h1 = Math.atan2(-(x[i] - x[a]), -(z[i] - z[a]));
    const h2 = Math.atan2(-(x[b] - x[i]), -(z[b] - z[i]));
    const ds = 0.5 * (Math.hypot(x[i] - x[a], z[i] - z[a]) + Math.hypot(x[b] - x[i], z[b] - z[i]));
    k[i] = ds > 1e-9 ? -wrap(h2 - h1) / ds : 0;
  }
  return { x, z, s, k, closed, length };
}

/** Straight along -Z for `lead` metres, then an arc to the right, then straight for `tail` metres. */
export function cornerPath(lead: number, radius: number, angleDeg: number, tail: number, step = 0.5, right = true): Path {
  const px: number[] = [];
  const pz: number[] = [];
  for (let d = 0; d < lead; d += step) {
    px.push(0);
    pz.push(-d);
  }
  const sign = right ? 1 : -1;
  const cx = sign * radius;
  const cz = -lead;
  const ang = angleDeg * DEG;
  const nArc = Math.ceil((radius * ang) / step);
  for (let i = 0; i <= nArc; i++) {
    const a = (ang * i) / nArc;
    px.push(cx - sign * radius * Math.cos(a));
    pz.push(cz - radius * Math.sin(a));
  }
  // exit direction: heading rotated by -ang (right) or +ang (left)
  const h = -sign * ang;
  const dx = -Math.sin(h);
  const dz = -Math.cos(h);
  const ex = px[px.length - 1];
  const ez = pz[pz.length - 1];
  for (let d = step; d <= tail; d += step) {
    px.push(ex + dx * d);
    pz.push(ez + dz * d);
  }
  return pathFromPoints(px, pz, false);
}

export function trackCentrePath(track: Track, step = 1, offset: (s: number) => number = () => 0): Path {
  const px: number[] = [];
  const pz: number[] = [];
  const out: Vec3 = [0, 0, 0];
  for (let s = 0; s < track.length; s += step) {
    track.toWorld(s, offset(s), out);
    px.push(out[0]);
    pz.push(out[2]);
  }
  return pathFromPoints(px, pz, track.closed);
}

export class PathCursor {
  i = 0;
  constructor(public path: Path) {}
  /** Advance to the nearest point at or after the current one. Returns the index. */
  locate(x: number, z: number): number {
    const p = this.path;
    const n = p.x.length;
    let best = this.i;
    let bd = Infinity;
    for (let j = 0; j < 80; j++) {
      const idx = p.closed ? (this.i + j) % n : Math.min(n - 1, this.i + j);
      const d = (p.x[idx] - x) ** 2 + (p.z[idx] - z) ** 2;
      if (d < bd) {
        bd = d;
        best = idx;
      }
    }
    this.i = best;
    return best;
  }
  /** Index `dist` metres ahead of index i. */
  ahead(i: number, dist: number): number {
    const p = this.path;
    const n = p.x.length;
    const step = p.length / n;
    const jump = Math.max(1, Math.round(dist / step));
    return p.closed ? (i + jump) % n : Math.min(n - 1, i + jump);
  }
  /** Signed lateral error of the point from the path at index i, + = right of the path. */
  lateral(i: number, x: number, z: number): number {
    const p = this.path;
    const n = p.x.length;
    const j = p.closed ? (i + 1) % n : Math.min(n - 1, i + 1);
    const a = j === i ? i - 1 : i;
    const b = j === i ? i : j;
    const tx = p.x[b] - p.x[a];
    const tz = p.z[b] - p.z[a];
    const l = Math.hypot(tx, tz) || 1;
    // right of travel direction (tx, tz) in a Y-up right-handed frame is (-tz, tx)
    return ((x - p.x[i]) * -tz + (z - p.z[i]) * tx) / l;
  }
}

/**
 * Speed limit along a path from lateral grip, then limited by braking going
 * backward and by acceleration going forward.
 */
export function speedProfile(path: Path, aLat: number, aBrake: number, aAccel: number, vMax: number): Float64Array {
  const n = path.x.length;
  const v = new Float64Array(n);
  // smooth the curvature a little: a car cannot follow a step
  const win = 6;
  for (let i = 0; i < n; i++) {
    let m = 0;
    for (let j = -win; j <= win; j++) {
      const idx = path.closed ? (i + j + n) % n : clamp(i + j, 0, n - 1);
      m = Math.max(m, Math.abs(path.k[idx]));
    }
    v[i] = Math.min(vMax, m > 1e-5 ? Math.sqrt(aLat / m) : vMax);
  }
  const ds = path.length / n;
  const passes = path.closed ? 2 : 1;
  for (let p = 0; p < passes; p++) {
    for (let i = n - 2; i >= (path.closed ? -n : 0); i--) {
      const a = (i + 2 * n) % n;
      const b = (i + 1 + 2 * n) % n;
      if (!path.closed && i < 0) break;
      v[a] = Math.min(v[a], Math.sqrt(v[b] * v[b] + 2 * aBrake * ds));
    }
    for (let i = 1; i < (path.closed ? 2 * n : n); i++) {
      const a = i % n;
      const b = (i - 1) % n;
      v[a] = Math.min(v[a], Math.sqrt(v[b] * v[b] + 2 * aAccel * ds));
    }
  }
  return v;
}

export function fmt(v: number, digits = 2): string {
  return Number.isFinite(v) ? v.toFixed(digits) : String(v);
}
