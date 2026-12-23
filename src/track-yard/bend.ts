/**
 * A bend copied in plan from one of the real maps: a straight lane in, the bend row by row from that map's own
 * centreline, a straight lane out. Distances along it (`u`) count from the point where the bend begins, so the
 * lane in is negative. Conventions as in ../track/course: psi is the compass angle, clockwise from world -Z.
 */
import type { Centreline } from '../track/course';
import { DEG, clamp } from '../track/math';
import type { BendPlan } from './plan';

/** Place along the lane, metres right of the middle of the copied road. */
export interface LanePoint {
  u: number;
  d: number;
}

export interface LaneFrame {
  x: number;
  z: number;
  /** Unit vector along the lane. Right of it is (-tz, tx). */
  tx: number;
  tz: number;
  /** 1/m, + to the right. */
  curvature: number;
}

/** Straight lane before and after the bend, metres. */
export const LANE_IN = 118;
export const LANE_OUT = 55;
/** From here to here the clock runs: from the 100 m board to where the car is straight again. */
export const CLOCK_IN = -100;
export const CLOCK_OUT = 35;

const STEP = 0.5;

export class Bend {
  /** Length of the bend itself. The lane runs from -LANE_IN to `length` + LANE_OUT. */
  readonly length: number;
  readonly from = -LANE_IN;
  readonly to: number;
  /** Where the clock starts and stops. */
  readonly clock: { readonly from: number; readonly to: number };
  private readonly rows: LaneFrame[] = [];
  private readonly box: [number, number, number, number];

  constructor(
    readonly plan: BendPlan,
    source: Centreline,
  ) {
    const placed = source.segments.find((p) => p.seg.name === plan.segment);
    if (!placed) throw new Error(`no bend called ${plan.segment}`);
    const first = Math.round(placed.startS / source.step);
    const count = Math.round((placed.endS - placed.startS) / source.step);
    const psi = plan.at.heading * DEG;
    const tx = Math.sin(psi);
    const tz = -Math.cos(psi);
    // Turn the copy so that its first row points along the lane in.
    const ax = source.tx[first]!;
    const az = source.tz[first]!;
    const cos = ax * tx + az * tz;
    const sin = ax * tz - az * tx;
    const x0 = plan.at.x + tx * LANE_IN;
    const z0 = plan.at.z + tz * LANE_IN;
    for (let u = -LANE_IN; u < 0; u += STEP) this.rows.push({ x: x0 + tx * u, z: z0 + tz * u, tx, tz, curvature: 0 });
    for (let i = 0; i <= count; i++) {
      const k = (first + i) % source.count;
      const dx = source.x[k]! - source.x[first]!;
      const dz = source.z[k]! - source.z[first]!;
      this.rows.push({
        x: x0 + dx * cos - dz * sin,
        z: z0 + dx * sin + dz * cos,
        tx: source.tx[k]! * cos - source.tz[k]! * sin,
        tz: source.tx[k]! * sin + source.tz[k]! * cos,
        curvature: source.curvature[k]!,
      });
    }
    this.length = count * STEP;
    this.to = this.length + LANE_OUT;
    this.clock = { from: CLOCK_IN, to: this.length + CLOCK_OUT };
    const end = this.rows[this.rows.length - 1]!;
    for (let u = STEP; u <= LANE_OUT; u += STEP) this.rows.push({ ...end, x: end.x + end.tx * u, z: end.z + end.tz * u, curvature: 0 });
    const xs = this.rows.map((r) => r.x);
    const zs = this.rows.map((r) => r.z);
    this.box = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  }

  /** The lane at `u`; past its ends it goes straight on. */
  frameAt(u: number, out: LaneFrame): LaneFrame {
    const q = clamp((u + LANE_IN) / STEP, 0, this.rows.length - 1);
    const i = Math.min(this.rows.length - 2, Math.floor(q));
    const f = q - i;
    const a = this.rows[i]!;
    const b = this.rows[i + 1]!;
    out.tx = a.tx + (b.tx - a.tx) * f;
    out.tz = a.tz + (b.tz - a.tz) * f;
    const over = u - (q * STEP - LANE_IN);
    out.x = a.x + (b.x - a.x) * f + out.tx * over;
    out.z = a.z + (b.z - a.z) * f + out.tz * over;
    out.curvature = a.curvature + (b.curvature - a.curvature) * f;
    return out;
  }

  /** Nearest point of the lane, or null when (x, z) is further than `reach` from all of it. */
  project(x: number, z: number, reach: number, out: LanePoint): LanePoint | null {
    const [x0, x1, z0, z1] = this.box;
    if (x < x0 - reach || x > x1 + reach || z < z0 - reach || z > z1 + reach) return null;
    const { rows } = this;
    let best = Infinity;
    let at = 0;
    for (let i = 0; i < rows.length; i += 4) {
      const q = (x - rows[i]!.x) ** 2 + (z - rows[i]!.z) ** 2;
      if (q < best) {
        best = q;
        at = i;
      }
    }
    for (let i = Math.max(0, at - 3); i <= Math.min(rows.length - 1, at + 3); i++) {
      const q = (x - rows[i]!.x) ** 2 + (z - rows[i]!.z) ** 2;
      if (q < best) {
        best = q;
        at = i;
      }
    }
    const r = rows[at]!;
    const ex = x - r.x;
    const ez = z - r.z;
    const d = ez * r.tx - ex * r.tz;
    // Along a curve the same step on the ground is a longer or shorter step of the lane.
    const along = (ex * r.tx + ez * r.tz) / Math.max(0.25, 1 - r.curvature * d);
    const u = at * STEP - LANE_IN + along;
    if (Math.abs(d) > reach || u < this.from || u > this.to) return null;
    out.u = u;
    out.d = d;
    return out;
  }

  /** Where the real barrier stands on one side (-1 left, +1 right), metres from the middle. */
  wall(side: -1 | 1, u: number): number {
    const table = side < 0 ? this.plan.left : this.plan.right;
    const q = clamp((u - this.plan.wallsFrom) / 10, 0, table.length - 1);
    const i = Math.min(table.length - 2, Math.floor(q));
    return table[i]! + (table[i + 1]! - table[i]!) * (q - i);
  }
}
