/**
 * The mountain around the road.
 *
 * `ground(x, z)` is one smooth height field for the whole area: a hillside
 * pulled towards the road's elevation wherever a road runs. Strips of terrain
 * on either side of the road blend from the road's edge into that field and
 * stop half way to the next stretch of road, so neighbouring strips meet at the
 * same height and never cover another part of the circuit.
 */
import type { TrackZone } from '../core/types';
import type { Centreline } from './course';
import { blurPeriodic, clamp, fbm2, lerp, noise2, smoothstep } from './math';
import { Barrier, type SideDesign, designHalfWidth } from './tables';

const COARSE = 16; // rows, = 8 m
/** Terrain ends this far from the centreline where nothing else is in the way. */
const REACH = 66;
/** Neighbouring strips overlap by this much where they meet. */
const OVERLAP = 0.8;

/** Hillside rises towards world -Z by this much per metre. */
const HILL = 0.2;

/** One side of the road, per 0.5 m row. */
export interface Side {
  /** +1 for the right side, -1 for the left: d = sign * distance. */
  sign: 1 | -1;
  barrier: Uint8Array;
  /** Distance of the solid limit from the centreline, metres. */
  limit: Float64Array;
  /** Height of the wall or rock above the road's edge; 0 for a rail. */
  faceHeight: Float64Array;
  /** 1 where the ground behind the barrier is filled up to its top (hillside), 0 where it falls away. */
  fill: Uint8Array;
  /** `fill` smoothed along the road, so the slope eases from bank to drop. */
  slope: Float64Array;
  /** Half the distance to the next stretch of road on this side, capped, metres from the centreline. */
  reach: Float64Array;
  /** How far terrain is drawn: a little past `reach`, but never past the middle of the bend it lies in. */
  drawn: Float64Array;
}

export class Terrain {
  private readonly cx: Float64Array;
  private readonly cz: Float64Array;
  private readonly cy: Float64Array;
  /** Distance from the last `ground` point to the nearest road, metres. */
  nearest = 0;

  constructor(
    c: Centreline,
    elevation: Float64Array,
    private readonly seed: number,
  ) {
    const n = Math.floor(c.count / COARSE);
    this.cx = new Float64Array(n);
    this.cz = new Float64Array(n);
    this.cy = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      this.cx[i] = c.x[i * COARSE]!;
      this.cz[i] = c.z[i * COARSE]!;
      this.cy[i] = elevation[i * COARSE]! + HILL * this.cz[i]!;
    }
  }

  ground(x: number, z: number): number {
    let sum = 0;
    let weight = 0;
    let near = Infinity;
    for (let i = 0; i < this.cx.length; i++) {
      const dx = x - this.cx[i]!;
      const dz = z - this.cz[i]!;
      const q = dx * dx + dz * dz;
      if (q < near) near = q;
      const w = 1 / (q * Math.sqrt(q) + 300);
      sum += w * this.cy[i]!;
      weight += w;
    }
    this.nearest = Math.sqrt(near);
    const rough = smoothstep(7, 34, this.nearest);
    const big = fbm2(x / 46, z / 46, this.seed + 61, 3);
    const small = noise2(x / 7.5, z / 7.5, this.seed + 71);
    return sum / weight - HILL * z + rough * (5.5 * big + 0.7 * small);
  }
}

export function designSides(
  c: Centreline,
  terrain: Terrain,
  zones: TrackZone[],
  seed: number,
): { left: Side; right: Side; limits: SideDesign } {
  const n = c.count;
  const L = c.length;
  const hw = designHalfWidth(c);
  /** 0 at a tunnel mouth, growing outwards; 0 inside. */
  const toMouth = (s: number): number => {
    let best = Infinity;
    for (const z of zones) {
      const a = (((z.startS - s) % L) + L) % L;
      const b = (((s - z.endS) % L) + L) % L;
      best = Math.min(best, inZone(s, 0) ? 0 : Math.min(a, b));
    }
    return best;
  };
  const inZone = (s: number, pad: number): boolean =>
    zones.some((z) => {
      const a = (((s - (z.startS - pad)) % L) + L) % L;
      return a <= z.endS - z.startS + 2 * pad;
    });

  // Which side is uphill?
  const tilt = new Float64Array(n);
  for (let i = 0; i < n; i += 8) {
    const rx = -c.tz[i]!;
    const rz = c.tx[i]!;
    const v = terrain.ground(c.x[i]! + 16 * rx, c.z[i]! + 16 * rz) - terrain.ground(c.x[i]! - 16 * rx, c.z[i]! - 16 * rz);
    for (let k = i; k < Math.min(n, i + 8); k++) tilt[k] = v;
  }
  const smooth = blurPeriodic(tilt, 40, 2);

  const bend = new Float64Array(n); // signed 1/R of the bend a row belongs to, 0 on straights
  for (const p of c.segments) {
    if (p.seg.kind !== 'bend') continue;
    for (let i = Math.floor(p.startS / c.step); i < p.endS / c.step; i++) bend[i % n] = Math.sign(p.seg.angle) / p.seg.radius;
  }

  const make = (sign: 1 | -1): Side => {
    const barrier = new Uint8Array(n);
    const margin = new Float64Array(n);
    const height = new Float64Array(n);
    const fill = new Uint8Array(n);
    const cells = Math.round(L / 90);
    let uphill = false;
    for (let i = 0; i < n; i++) {
      const s = i * c.step;
      const up = sign * smooth[i]!;
      const k = bend[i]!;
      const outside = k * sign < 0;
      const tight = Math.abs(k) > 1 / 62;
      const wobble = noise2((s / L) * cells, 2.5 + sign, seed + 81, cells);
      if (up > 1.2) uphill = true;
      else if (up < 0.2) uphill = false;
      const tunnel = inZone(s, 0);
      const mouth = inZone(s, 34);
      const hillside = uphill || mouth;
      fill[i] = hillside ? 1 : 0;
      if (!hillside) barrier[i] = Barrier.Guardrail;
      else if (mouth || (outside && tight) || wobble > 0.12 || s < 330) barrier[i] = Barrier.Wall;
      else barrier[i] = Barrier.Rock;

      let m = 1.15 + 0.2 * noise2((s / L) * cells * 3, 7.5 + sign, seed + 83, cells * 3);
      if (outside && tight) m = Math.abs(k) > 1 / 25 ? 1.85 : 1.6;
      else if (outside) m = 1.45;
      else if (tight) m = 1.05;
      if (tunnel) m = 0.8;
      margin[i] = m;

      const tall = 0.5 + 0.5 * noise2((s / L) * cells * 2, 12.5 + sign, seed + 87, cells * 2);
      height[i] =
        barrier[i] === Barrier.Rock ? 2.6 + 4.2 * tall : mouth ? lerp(3.8, 1.1, smoothstep(3, 30, toMouth(s))) : outside && tight ? 1.1 : 1.1 + 1.9 * tall * tall;
    }
    dropShortRuns(barrier, fill, 28 / c.step, (s) => inZone(s, 40), c.step);
    const m = blurPeriodic(margin, Math.round(5 / c.step), 2);
    const limit = m.map((v, i) => clamp(v, 0.62, 1.98) + hw[i]!);
    // Walls and rock run down towards the rail next to them; rails carry no height.
    for (let i = 0; i < n; i++) if (barrier[i] === Barrier.Guardrail) height[i] = 0;
    const faceHeight = blurPeriodic(height, Math.round(5 / c.step), 2).map((v, i) =>
      barrier[i] === Barrier.Guardrail ? 0 : Math.max(0.95, v),
    );
    // Tables are read between rows: carry the height one row past the end of a run so walls end at full height.
    for (let i = 0; i < n; i++) {
      const before = (i + n - 1) % n;
      if (barrier[i] === Barrier.Guardrail && barrier[before] !== Barrier.Guardrail) faceHeight[i] = faceHeight[before]!;
    }
    const slope = blurPeriodic(Float64Array.from(fill), Math.round(9 / c.step), 2);
    return { sign, barrier, limit, faceHeight, fill, slope, ...reachOf(c, sign) };
  };
  const left = make(-1);
  const right = make(1);
  return {
    left,
    right,
    limits: {
      leftLimit: left.limit.map((v) => -v),
      rightLimit: right.limit,
      leftBarrier: left.barrier,
      rightBarrier: right.barrier,
    },
  };
}

/** Absorb runs shorter than `min` rows into the run before them. */
function dropShortRuns(
  barrier: Uint8Array,
  fill: Uint8Array,
  min: number,
  keep: (s: number) => boolean,
  step: number,
): void {
  const n = barrier.length;
  const key = (i: number): number => barrier[i % n]! * 2 + fill[i % n]!;
  let start = 0;
  while (start < n && key(start) === key(start + n - 1)) start++;
  for (let pass = 0; pass < 3; pass++) {
    let i = start;
    while (i < start + n) {
      let j = i;
      while (j < start + n && key(j) === key(i)) j++;
      if (j - i < min && !keep((i % n) * step)) {
        const b = barrier[(i + n - 1) % n]!;
        const f = fill[(i + n - 1) % n]!;
        for (let k = i; k < j; k++) {
          barrier[k % n] = b;
          fill[k % n] = f;
        }
      }
      i = j;
    }
  }
}

/**
 * How far out from the centreline a strip may go before some other part of the
 * road is nearer: for a point Q of the road seen from C, the circle through C
 * and Q centred on the normal has radius |v|^2 / (2 v.R).
 */
function reachOf(c: Centreline, sign: number): { reach: Float64Array; drawn: Float64Array } {
  const n = c.count;
  const out = new Float64Array(n);
  const drawn = new Float64Array(n);
  const stride = 4;
  for (let i = 0; i < n; i += stride) {
    const rx = -c.tz[i]! * sign;
    const rz = c.tx[i]! * sign;
    let best = REACH;
    let own = REACH + OVERLAP; // set by this same bend: its rows all meet at the centre
    for (let j = 0; j < n; j += stride) {
      if (j === i) continue;
      const vx = c.x[j]! - c.x[i]!;
      const vz = c.z[j]! - c.z[i]!;
      const a = vx * rx + vz * rz;
      if (a <= 1e-6) continue;
      const r = (vx * vx + vz * vz) / (2 * a);
      if (r < best) best = r;
      const gap = Math.abs(i - j);
      if (r < own && Math.min(gap, n - gap) * c.step < 70) own = r;
    }
    out[i] = best;
    drawn[i] = Math.min(own + 0.3, best + OVERLAP);
  }
  for (let i = 0; i < n; i++) {
    const a = i - (i % stride);
    out[i] = lerp(out[a]!, out[(a + stride) % n]!, (i % stride) / stride);
    drawn[i] = lerp(drawn[a]!, drawn[(a + stride) % n]!, (i % stride) / stride);
  }
  return { reach: out, drawn };
}
