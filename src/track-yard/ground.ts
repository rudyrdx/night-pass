/**
 * What the car drives on: height, water and polish of the apron, baked on a 2 m grid and read back smoothly. The tyres,
 * the ground mesh and the shader's map all come from this one table: what shines is what is slippery.
 *
 * Grip is that of the two real maps (median 0.75) wherever a station is driven, so that a slide learned here has the
 * same radius and speed there. Standing water lies only off those lines.
 */
import { asphaltGrip, puddleDepth } from '../track/sampler';
import { clamp, fbm2, noise2, smoothstep } from '../track/math';
import type { SurfaceSample } from '../core/types';
import type { Bend, LanePoint } from './bend';
import { BAY, CIRCLES, EDGE, EIGHT, LANE_HALF, PAVED } from './plan';

export const CELL = 2;
/** Nodes along each side of the square table; node (0, 0) is its north-west corner. */
export const NODES = 2 * Math.ceil((EDGE + 9) / CELL) + 1;
export const HALF = ((NODES - 1) / 2) * CELL;

/** Height of the middle over the edge of the concrete: enough for the rain to run off. */
const CROWN = 0.45;
/** Old bays have settled a little, some more than others. */
const SETTLE = 0.02;
/** Metres either side of a joint in which a tyre feels it. */
const JOINT = 0.11;

/** Shortest way from (x, z) to a line somebody practises on, metres; 0 within a marked lane. */
function offTheLines(x: number, z: number, bends: readonly Bend[], p: LanePoint): number {
  const r = Math.hypot(x, z);
  let near = Math.max(0, r - CIRCLES[0].radius);
  const ex = Math.abs(x - EIGHT.x);
  const ez = Math.abs(z - EIGHT.z);
  near = Math.min(near, Math.abs(Math.hypot(ex, ez - EIGHT.apart / 2) - EIGHT.radius));
  if (ez < EIGHT.apart / 2 && ex < EIGHT.radius) near = 0;
  for (const b of bends) if (b.project(x, z, LANE_HALF, p)) near = 0;
  return near;
}

export class Ground {
  /** NODES x NODES x 3: height, water 0..1, polish 0..1. */
  readonly table = new Float32Array(NODES * NODES * 3);

  /** Results of the last evaluate(). */
  y = 0;
  dx = 0;
  dz = 0;
  water = 0;
  polish = 0;

  constructor(bends: readonly Bend[], seed: number, wetness: number) {
    const p: LanePoint = { u: 0, d: 0 };
    const wet = 2 * wetness;
    for (let j = 0; j < NODES; j++) {
      for (let i = 0; i < NODES; i++) {
        const x = i * CELL - HALF;
        const z = j * CELL - HALF;
        const r = Math.hypot(x, z);
        const o = (j * NODES + i) * 3;
        this.table[o] = -CROWN * (Math.min(r, PAVED) / PAVED) ** 2 - 0.02 * Math.max(0, r - PAVED - 4) + SETTLE * fbm2(x / 46, z / 46, seed, 2);
        const film = 0.38 + 0.05 * noise2(x / 21, z / 21, seed + 3);
        const pool = smoothstep(0.34, 0.62, fbm2(x / 19, z / 19, seed + 11, 3)) * smoothstep(5, 12, offTheLines(x, z, bends, p));
        this.table[o + 1] = clamp(wet * (film + 0.5 * pool), 0, 0.95);
        this.table[o + 2] = clamp(0.2 + 0.15 * noise2(x / 33, z / 33, seed + 7), 0, 1);
      }
    }
  }

  /** Quadratic B-spline over nine nodes: heights and slopes have no steps. */
  evaluate(x: number, z: number): void {
    const fi = clamp((x + HALF) / CELL, 1, NODES - 2);
    const fj = clamp((z + HALF) / CELL, 1, NODES - 2);
    const i = Math.round(fi);
    const j = Math.round(fj);
    const a = fi - i;
    const b = fj - j;
    const T = this.table;
    let y = 0;
    let dx = 0;
    let dz = 0;
    let water = 0;
    let polish = 0;
    for (let m = -1; m <= 1; m++) {
      const wz = m === 0 ? 0.75 - b * b : 0.5 * (0.5 + m * b) * (0.5 + m * b);
      const gz = m === 0 ? -2 * b : m * (0.5 + m * b);
      const row = (Math.min(NODES - 1, Math.max(0, j + m)) * NODES) * 3;
      for (let n = -1; n <= 1; n++) {
        const wx = n === 0 ? 0.75 - a * a : 0.5 * (0.5 + n * a) * (0.5 + n * a);
        const gx = n === 0 ? -2 * a : n * (0.5 + n * a);
        const o = row + Math.min(NODES - 1, Math.max(0, i + n)) * 3;
        const h = T[o]!;
        const w = wx * wz;
        y += w * h;
        dx += gx * wz * h;
        dz += wx * gz * h;
        water += w * T[o + 1]!;
        polish += w * T[o + 2]!;
      }
    }
    this.y = y;
    this.dx = dx / CELL;
    this.dz = dz / CELL;
    this.water = water;
    this.polish = polish;
  }

  /** Everything of a surface sample but its place on the course. */
  sample(x: number, z: number, out: SurfaceSample): void {
    this.evaluate(x, z);
    out.height = this.y;
    const n = 1 / Math.sqrt(1 + this.dx * this.dx + this.dz * this.dz);
    out.normal[0] = -this.dx * n;
    out.normal[1] = n;
    out.normal[2] = -this.dz * n;
    const w = this.water;
    out.wetness = w;
    out.onRoad = x * x + z * z < PAVED * PAVED;
    if (!out.onRoad) {
      out.kind = 'grass';
      out.grip = 0.5;
      out.rollingResistance = 0.07;
      out.roughness = 0.6;
      return;
    }
    // Sounds and rolls like the roads of the other maps: tyre noise is part of judging a slide.
    out.kind = 'asphalt';
    out.grip = asphaltGrip(w, this.polish);
    out.rollingResistance = 0.0125 + 0.004 * w + 0.034 * puddleDepth(w);
    out.roughness = Math.min(jointDistance(x), jointDistance(z)) < JOINT ? 0.5 : 0.24 - 0.1 * this.polish;
  }
}

/** Metres to the nearest joint between two bays, along one axis. */
export const jointDistance = (v: number): number => Math.abs(v - Math.round(v / BAY) * BAY);
