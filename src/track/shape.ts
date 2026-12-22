/** Where the solid things beside the road are: barriers, rock faces, terrain. Shared by meshes and props. */
import type { Vec3 } from '../core/types';
import { clamp, lerp, noise2, smoothstep } from './math';
import type { Sampler } from './sampler';
import { Barrier, type Tables } from './tables';
import type { Side, Terrain } from './terrain';

/** Tunnel cross-section, metres above the road: side walls stand to SPRING, the vault peaks at CROWN_Y. */
export const SPRING = 3;
export const CROWN_Y = 5.9;
/** Ground over a tunnel starts this high above the road. */
const COVER = 7.4;
const COVER_HALF = 6.6;

export const WALL_THICKNESS = 0.35;
/** The foot of a rock face stands this far behind the solid limit; marker posts fit in the gap. */
export const ROCK_GAP = 0.24;
/** The top of a rock face folds back into the hill by this much, and down by this much. */
export const LIP_BACK = 0.9;
export const LIP_DROP = 0.5;

export class Shape {
  private readonly p: Vec3 = [0, 0, 0];

  constructor(
    readonly t: Tables,
    readonly q: Sampler,
    readonly left: Side,
    readonly right: Side,
    readonly terrain: Terrain,
    readonly seed: number,
  ) {}

  /** Row index of any s, wrapped. */
  row(s: number): number {
    return this.q.rowOf(this.q.wrap(s));
  }

  at(table: Float64Array, s: number): number {
    return this.q.at(table, this.q.wrap(s));
  }

  /** Height of the drivable surface (or its extension) at (s, d). */
  surfaceY(s: number, d: number): number {
    return this.q.toWorld(s, d, this.p)[1];
  }

  /** World point at (s, d) with a given height. */
  place(s: number, d: number, y: number, out: Vec3): Vec3 {
    this.q.toWorld(s, 0, this.p);
    out[0] = this.p[0] - d * this.q.tz;
    out[1] = y;
    out[2] = this.p[2] + d * this.q.tx;
    return out;
  }

  /** Height of the point last returned by `rock`. */
  rockY = 0;
  /** Rock face, t = 0 foot .. 1 top. Returns the distance behind the limit. */
  rock(side: Side, s: number, t: number): number {
    const h = this.at(side.faceHeight, s);
    const foot = this.surfaceY(s, side.sign * this.at(side.limit, s));
    const L = this.t.c.length;
    const w = this.q.wrap(s);
    const c1 = Math.round(L / 5.2);
    const c2 = Math.round(L / 1.9);
    const seed = this.seed + 91 + side.sign;
    const v = t * h;
    // Broken strata: steps along tilted beds, plus lumps.
    const bed = v * 0.8 + 0.9 * noise2((w / L) * c1, 4.5, seed, c1);
    const step = bed - Math.floor(bed);
    const lumps = 0.5 + 0.5 * noise2((w / L) * c1, v / 2.1, seed + 1, c1);
    const chips = 0.5 + 0.5 * noise2((w / L) * c2, v / 0.8, seed + 2, c2);
    const env = smoothstep(0, 0.22, t);
    this.rockY = foot - 0.3 + (h + 0.3) * t;
    return ROCK_GAP + 0.2 * h * t + env * (0.75 * lumps + 0.28 * chips + 0.3 * smoothstep(0, 0.7, step));
  }

  /** Height of the point last returned by `inner`. */
  innerY = 0;
  /** Where the terrain begins beside the road: distance behind the limit. */
  inner(side: Side, s: number): number {
    const i = this.row(s);
    const lim = this.at(side.limit, s);
    const kind = side.barrier[i]!;
    if (kind === Barrier.Rock) {
      // Under the lip that the rock mesh folds back into the hill, and behind the face where it is hollow below the top.
      const h = Math.max(1, this.at(side.faceHeight, s));
      let off = 0;
      for (const down of [0.6, 0.45, 0.3, 0.15, 0]) off = Math.max(off, this.rock(side, s, 1 - down / h));
      this.innerY = this.rockY - 0.42;
      return Math.min(off, this.rock(side, s, 1) + 0.6) + 0.1;
    }
    if (kind === Barrier.Wall && side.fill[i] === 1) {
      this.innerY = this.surfaceY(s, side.sign * lim) + this.at(side.faceHeight, s) - 0.12;
      return WALL_THICKNESS - 0.05;
    }
    const off = kind === Barrier.Wall ? WALL_THICKNESS - 0.05 : 0.5;
    this.innerY = this.surfaceY(s, side.sign * (lim + off)) - 0.03;
    return off;
  }

  /** How far out terrain is drawn: a little past half way to the next road. */
  outer(side: Side, s: number): number {
    return Math.max(this.at(side.drawn, s), this.at(side.limit, s) + 1.6);
  }

  /** Terrain at distance `dist` from the centreline (at or beyond the inner edge). */
  terrainPoint(side: Side, s: number, dist: number, out: Vec3): Vec3 {
    const lim = this.at(side.limit, s);
    const reach = Math.max(this.at(side.reach, s), lim + 1.6);
    const start = lim + this.inner(side, s);
    const y0 = this.innerY;
    this.place(s, side.sign * dist, 0, out);
    const far = this.terrain.ground(out[0], out[2]);
    const room = Math.max(1, reach - start);
    const b = clamp((dist - start) / Math.min(16, room), 0, 1);
    const bulge = Math.sin(Math.PI * b) * Math.min(1, room / 30) * lerp(-4, 3, this.at(side.slope, s));
    out[1] = lerp(y0, far, smoothstep(0, 1, b)) + bulge;
    return out;
  }

  /** Ground over a tunnel, valid from the centreline outwards. */
  coverPoint(side: Side, s: number, dist: number, out: Vec3): Vec3 {
    const reach = Math.max(this.at(side.reach, s), COVER_HALF + 2);
    const y0 = this.surfaceY(s, 0) + COVER;
    this.place(s, side.sign * dist, 0, out);
    const far = this.terrain.ground(out[0], out[2]);
    const b = clamp((dist - COVER_HALF) / Math.min(20, reach - COVER_HALF), 0, 1);
    out[1] = lerp(y0, far, smoothstep(0, 1, b));
    return out;
  }

  /** Underside of the tunnel vault above the road at offset d, relative to the centreline height. */
  vault(s: number, d: number): number {
    const a = this.at(this.t.leftLimit, s);
    const b = this.at(this.t.rightLimit, s);
    const x = clamp((d - (a + b) / 2) / ((b - a) / 2), -1, 1);
    return SPRING + (CROWN_Y - SPRING) * Math.sqrt(1 - x * x);
  }
}
