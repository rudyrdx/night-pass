/**
 * Everything about the course that varies along s, baked into tables at 0.5 m
 * spacing, plus a 0.5 m x 0.25 m grid of fine height (ruts, hollows, bumps) and
 * water across the road. The sampler and the mesh builder both read these, so
 * what is drawn and what the car drives on cannot disagree.
 */
import type { BarrierKind, TrackZone } from '../core/types';
import type { Centreline } from './course';
import { TAU, blurPeriodic, clamp, lerp, makeRng, noise2, smoothstep } from './math';

/** Lateral grid of the fine tables. */
export const GRID_D = 0.25;
export const GRID_HALF = 9;
export const GRID_N = (2 * GRID_HALF) / GRID_D + 1;

/** Painted lines in units of u (0 left paved edge .. 1 right paved edge). */
export const ROAD_MARKINGS = {
  /** Solid edge lines: from `edgeInner` to `edgeOuter` of u away from each paved edge. */
  edgeOuter: 0.02,
  edgeInner: 0.036,
  /** Dashed centre line, half width in u. */
  centreHalf: 0.008,
  /** Dash pattern along v: painted while (v mod period) < dash, metres. */
  centrePeriod: 9,
  centreDash: 4,
  /** Start/finish band across the full width: from startS for this many metres. */
  startBand: 0.5,
} as const;

/** Kerb strip width beyond the paved edge and its height, metres. */
export const KERB_WIDTH = 0.6;
export const KERB_HEIGHT = 0.045;
/** Drop from asphalt to gravel, and the gravel's outward fall. */
export const EDGE_DROP = 0.02;
export const SHOULDER_FALL = 0.04;

/** The timing line, and the grid slot 120 m behind it, both on the start straight. */
export const START_S = 180;
export const GRID_S = 60;
/** Launch zone, metres behind and past the grid: level, no standing water, the same grip under both sides of a car. */
const LAUNCH_BEHIND = 10;
const LAUNCH_AHEAD = 210;

/** The car is put back on the road at speed at each split: no standing water this far either side of one. */
const SPLIT_CLEAR = 65;

/** d of the middle of the right-hand lane (negated: left-hand lane). Ruts lie evenly either side of it. */
export const LANE_CENTRE = 1.85;

/** Middle of each wheel rut from the centreline, metres: two per lane. */
export const RUT_OFFSETS = [1.05, 2.65] as const;

export const BARRIERS: readonly BarrierKind[] = ['none', 'guardrail', 'rock', 'wall', 'bank'];
export const enum Barrier {
  None = 0,
  Guardrail = 1,
  Rock = 2,
  Wall = 3,
  Bank = 4,
}

export interface Puddle {
  s: number;
  d: number;
  halfLength: number;
  halfWidth: number;
  depth: number;
}

export interface Patch {
  s0: number;
  s1: number;
  d0: number;
  d1: number;
}

export interface Tables {
  c: Centreline;
  /** Design elevation without bumps. */
  elevation: Float64Array;
  /** Height polynomial across the road, interleaved [A, B, C]: y = A + B d + C d^2. */
  poly: Float64Array;
  halfWidth: Float64Array;
  leftLimit: Float64Array;
  rightLimit: Float64Array;
  leftBarrier: Uint8Array;
  rightBarrier: Uint8Array;
  kerbLeft: Float64Array;
  kerbRight: Float64Array;
  /** Offset d of the band on the line most drivers take, and how strongly it is polished, 0..1. */
  lineD: Float64Array;
  linePolish: Float64Array;
  /** 1 inside a tunnel. */
  tunnel: Uint8Array;
  /**
   * Fine grid, count x GRID_N x 3, interleaved so one lookup touches little memory:
   * [height of ruts, hollows and bumps, water 0..1, polish 0 coarse .. 1 worn smooth].
   */
  grid: Float32Array;
  puddles: Puddle[];
  patches: Patch[];
  zones: TrackZone[];
}

export interface SideDesign {
  leftLimit: Float64Array;
  rightLimit: Float64Array;
  leftBarrier: Uint8Array;
  rightBarrier: Uint8Array;
}

const MAX_BANK = 0.0645; // 3.7 degrees; the roll waves add up to 0.2 more
const CROWN = 0.0058; // y = -CROWN d^2: about 8 cm at the edge

export function designHalfWidth(c: Centreline): Float64Array {
  const w = new Float64Array(c.count);
  for (let i = 0; i < c.count; i++) {
    const k = Math.abs(c.curvature[i]!);
    w[i] = 3.6 + 0.4 * smoothstep(1 / 90, 1 / 25, k);
  }
  return blurPeriodic(w, Math.round(12 / c.step), 2);
}

export function designKerbs(c: Centreline): { left: Float64Array; right: Float64Array } {
  const left = new Float64Array(c.count);
  const right = new Float64Array(c.count);
  for (const p of c.segments) {
    if (p.seg.kind !== 'bend' || p.seg.radius > 70) continue;
    const mid = (p.startS + p.endS) / 2;
    const half = Math.max(7, (p.endS - p.startS) * 0.3);
    const side = p.seg.angle > 0 ? right : left;
    for (let i = Math.floor((mid - half) / c.step); i <= (mid + half) / c.step; i++) {
      const off = Math.abs(i * c.step - mid);
      side[((i % c.count) + c.count) % c.count] = 1 - smoothstep(half - 2.5, half, off);
    }
  }
  return { left, right };
}

export function buildTables(
  c: Centreline,
  elevation: Float64Array,
  zones: TrackZone[],
  sides: SideDesign,
  splits: readonly number[],
  seed: number,
  wetness: number,
): Tables {
  const n = c.count;
  const L = c.length;
  const rng = makeRng(seed);

  const tunnel = new Uint8Array(n);
  for (const z of zones) {
    for (let i = Math.ceil(z.startS / c.step); i * c.step < z.endS; i++) tunnel[i % n] = 1;
  }

  // Banking follows curvature, smoothed so the road rolls into a bend.
  const bankRaw = new Float64Array(n);
  for (let i = 0; i < n; i++) bankRaw[i] = MAX_BANK * Math.tanh(c.curvature[i]! * 55);
  const bank = blurPeriodic(bankRaw, Math.round(5 / c.step), 3);

  // Long gentle waves: whole numbers of waves per lap so the seam is invisible.
  const heave: [number, number, number][] = [];
  const roll: [number, number, number][] = [];
  for (const [wave, amp] of [[58, 0.011], [37, 0.008], [23, 0.005], [13.5, 0.0028], [8.2, 0.0014]] as const) {
    heave.push([Math.round(L / (wave * (0.93 + 0.14 * rng()))), amp, rng() * TAU]);
  }
  for (const [wave, amp] of [[47, 0.0014], [26, 0.0011], [11, 0.0006]] as const) {
    roll.push([Math.round(L / (wave * (0.93 + 0.14 * rng()))), amp, rng() * TAU]);
  }

  const launch = launchZone(c);
  const poly = new Float64Array(n * 3);
  for (let i = 0; i < n; i++) {
    const a = (TAU * i) / n;
    let h = 0;
    for (const [k, amp, ph] of heave) h += amp * Math.sin(k * a + ph);
    let r = 0;
    for (const [k, amp, ph] of roll) r += amp * Math.sin(k * a + ph);
    const b = bank[i]!;
    const level = 1 - 0.85 * launch[i]!;
    poly[i * 3] = elevation[i]! + h;
    poly[i * 3 + 1] = -Math.tan(b) + r * level;
    poly[i * 3 + 2] = -CROWN * (1 - 0.85 * Math.abs(b / MAX_BANK)) * level;
  }

  const kerbs = designKerbs(c);
  const halfWidth = designHalfWidth(c);
  const line = designLine(c, halfWidth);
  const t: Tables = {
    c,
    elevation,
    poly,
    halfWidth,
    ...sides,
    kerbLeft: kerbs.left,
    kerbRight: kerbs.right,
    lineD: line.d,
    linePolish: line.polish,
    tunnel,
    grid: new Float32Array(n * GRID_N * 3),
    puddles: [],
    patches: [],
    zones,
  };
  placePuddles(t, rng, wetness, splits);
  placePatches(t, rng);
  fillFine(t, seed, wetness);
  return t;
}

/** 1 in the launch zone, easing to 0 over 25 m either side. */
function launchZone(c: Centreline): Float64Array {
  const z = new Float64Array(c.count);
  for (let i = 0; i < c.count; i++) {
    const x = wrapDelta(i * c.step, GRID_S, c.length);
    z[i] = smoothstep(-LAUNCH_BEHIND - 25, -LAUNCH_BEHIND, x) * (1 - smoothstep(LAUNCH_AHEAD, LAUNCH_AHEAD + 25, x));
  }
  return z;
}

/** Outside, inside, outside: the band that tyres have polished. Strongest in bends. */
function designLine(c: Centreline, halfWidth: Float64Array): { d: Float64Array; polish: Float64Array } {
  const turn = new Float64Array(c.count);
  const bend = new Float64Array(c.count);
  for (let i = 0; i < c.count; i++) {
    turn[i] = Math.tanh(c.curvature[i]! * 60);
    bend[i] = smoothstep(1 / 400, 1 / 90, Math.abs(c.curvature[i]!));
  }
  const near = blurPeriodic(turn, Math.round(8 / c.step), 2);
  const wide = blurPeriodic(turn, Math.round(38 / c.step), 2);
  const d = new Float64Array(c.count);
  for (let i = 0; i < c.count; i++) {
    const room = halfWidth[i]! - 1.1;
    d[i] = clamp(2.1 * near[i]! - 1.7 * wide[i]!, -1, 1) * room;
  }
  return { d: blurPeriodic(d, Math.round(6 / c.step), 2), polish: blurPeriodic(bend, Math.round(14 / c.step), 2) };
}

function wrapDelta(a: number, b: number, L: number): number {
  let d = a - b;
  if (d > L / 2) d -= L;
  else if (d < -L / 2) d += L;
  return d;
}

/** Signed distance to the nearest portal, + inside the tunnel. */
export function portalDistance(t: { zones: TrackZone[]; c: Centreline }, s: number): number {
  let best = -Infinity;
  for (const z of t.zones) {
    const a = wrapDelta(s, z.startS, t.c.length);
    const b = wrapDelta(z.endS, s, t.c.length);
    best = Math.max(best, Math.min(a, b));
  }
  return best;
}

/** Fast bends (by name) with standing water on the line everyone wants to take. */
const APEX_PUDDLES = ['T1', 'mid sweeper'];
/** The blind crest and the bend behind it are hazard enough: no standing water there. */
const DRY_BEND = 'top sweeper 1';
const DRY_BEFORE = 70;
/** Every puddle leaves a way round it at least this wide on one side, metres (the car is 1.7 m). */
const CLEAR_WAY = 2.5;

/** Hollows that hold water: the low side of banked bends, wheel ruts, dips in the profile. */
function placePuddles(t: Tables, rng: () => number, wetness: number, splits: readonly number[]): void {
  const { c } = t;
  const L = c.length;
  const scale = clamp(wetness * 2, 0, 1) * (1 + 0.35 * clamp(wetness * 2 - 1, 0, 1));
  if (scale <= 0) return;
  const add = (p: Puddle): void => {
    const x = wrapDelta(p.s, GRID_S, L);
    const reach = 1.25 * p.halfLength;
    if (x > -LAUNCH_BEHIND - reach && x < LAUNCH_AHEAD + reach) return;
    if (splits.some((q) => Math.abs(wrapDelta(p.s, q, L)) < SPLIT_CLEAR + reach)) return;
    const dry = c.segments.find((q) => q.seg.name === DRY_BEND);
    if (dry && p.s > dry.startS - DRY_BEFORE - reach && p.s < dry.endS + reach) return;
    if (portalDistance(t, p.s) >= -4 - p.halfLength) return;
    // Together with its neighbours it must leave one open lane past all of them.
    const hw = t.halfWidth[Math.round(p.s / c.step) % c.count]! - 0.15;
    const near = [p, ...t.puddles.filter((o) => Math.abs(wrapDelta(o.s, p.s, L)) < 1.25 * (o.halfLength + p.halfLength) + 16)];
    const blocked = near.map((o) => [o.d - 1.2 * o.halfWidth, o.d + 1.2 * o.halfWidth] as const).sort((m, n) => m[0] - n[0]);
    let from = -hw;
    let widest = 0;
    for (const [lo, hi] of blocked) {
      widest = Math.max(widest, lo - from);
      from = Math.max(from, hi);
    }
    if (Math.max(widest, hw - from) < CLEAR_WAY) return;
    t.puddles.push(p);
  };
  for (const name of APEX_PUDDLES) {
    const seg = c.segments.find((q) => q.seg.name === name);
    if (!seg || seg.seg.kind !== 'bend') continue;
    const s = (seg.startS + seg.endS) / 2 + 4;
    const hw = t.halfWidth[Math.round(s / c.step) % c.count]!;
    const inside = Math.sign(seg.seg.angle);
    add({ s, d: inside * (hw - 1.35), halfLength: 10 * scale, halfWidth: 0.95 * scale, depth: 0.018 });
  }
  let s = 14 + 10 * rng();
  while (s < L - 14) {
    const i = Math.round(s / c.step) % c.count;
    const hw = t.halfWidth[i]!;
    const slope = t.poly[i * 3 + 1]!;
    const flat = 1 - Math.min(1, Math.abs(gradeAt(t, i)) / 0.09);
    const r = rng();
    const depth = 0.007 + 0.012 * rng();
    if (Math.abs(slope) > 0.03 && rng() < 0.7) {
      // Banked: water runs to the inside edge.
      const inside = slope < 0 ? 1 : -1;
      const halfWidth = (0.45 + 0.55 * rng()) * scale;
      add({ s, d: inside * (hw - 0.35 - 0.9 * r), halfLength: (2.5 + 5 * rng()) * scale, halfWidth, depth });
    } else {
      // Standing in a wheel rut: long and narrow.
      const rut = RUT_OFFSETS[r < 0.45 ? 0 : 1]!;
      const d = (rng() < 0.5 ? -1 : 1) * (rut + 0.16 * (rng() - 0.5));
      const long = 2 + 10.5 * rng() * rng() * (0.45 + 0.75 * flat);
      add({ s, d, halfLength: long * scale, halfWidth: (0.38 + 0.3 * rng()) * scale, depth });
      if (rng() < 0.35) {
        const across = d + (rng() < 0.5 ? -1.6 : 1.6);
        if (Math.abs(across) < hw - 0.4) {
          add({ s: s + 3 * (rng() - 0.5), d: across, halfLength: long * 0.7 * scale, halfWidth: 0.4 * scale, depth });
        }
      }
    }
    // More of them where the road is flat enough for water to stand.
    s += (3 + 12 * rng()) * (1.3 - 0.6 * flat);
  }
}

function gradeAt(t: Tables, i: number): number {
  const n = t.c.count;
  return (t.elevation[(i + 1) % n]! - t.elevation[(i - 1 + n) % n]!) / (2 * t.c.step);
}

function placePatches(t: Tables, rng: () => number): void {
  const L = t.c.length;
  let s = 30;
  while (s < L - 40) {
    const len = 2.5 + 14 * rng() * rng();
    const side = rng() < 0.5 ? -1 : 1;
    const inner = 0.2 + 1.2 * rng();
    const outer = inner + 0.9 + 1.4 * rng();
    const a = side * inner;
    const b = side * outer;
    t.patches.push({ s0: s, s1: s + len, d0: Math.min(a, b), d1: Math.max(a, b) });
    s += len + 25 + 110 * rng();
  }
}

/** Shape of the wheel ruts across the road: 1 in the middle of a rut. */
function rutProfile(d: number): number {
  const a = Math.abs(d);
  const p = (a - RUT_OFFSETS[0]) / 0.3;
  const q = (a - RUT_OFFSETS[1]) / 0.3;
  return Math.exp(-p * p) + Math.exp(-q * q);
}

function fillFine(t: Tables, seed: number, wetness: number): void {
  const { c, grid } = t;
  const n = c.count;
  const L = c.length;
  const damp = clamp(0.8 * wetness, 0, 0.8);
  const cellsS = Math.round(L / 2.8);
  const cellsW = Math.round(L / 7);
  const cellsR = Math.round(L / 60);
  const ruts = new Float64Array(GRID_N);
  const launch = launchZone(c);
  for (let j = 0; j < GRID_N; j++) ruts[j] = rutProfile(j * GRID_D - GRID_HALF);
  for (let i = 0; i < n; i++) {
    const s = i * c.step;
    const inside = portalDistance(t, s);
    // Dry inside, with water carried in at each portal.
    const wetIn = inside <= 0 ? 1 : 1 - smoothstep(4, 30, inside + 5 * noise2(s / 4, 1.5, seed + 5));
    const rutDepth = 0.35 + 0.65 * (0.5 + 0.5 * noise2((s / L) * cellsR, 3.7, seed + 11, cellsR));
    const patchy = 1 - launch[i]!;
    for (let j = 0; j < GRID_N; j++) {
      const d = j * GRID_D - GRID_HALF;
      const k = (i * GRID_N + j) * 3;
      const over = Math.abs(d) - t.halfWidth[i]!;
      const rough = noise2((s / L) * cellsS, d / 1.7, seed + 21, cellsS);
      const q = (d - t.lineD[i]!) / 0.85;
      const paved = 1 - smoothstep(0, 0.4, over);
      const wear = clamp(Math.max(rutDepth * ruts[j]!, 0.95 * patchy * t.linePolish[i]! * Math.exp(-q * q)), 0, 1) * paved;
      grid[k + 2] = wear;
      const h = 0.0022 * patchy * rough - 0.007 * rutDepth * ruts[j]! * paved;
      grid[k] = over > 0 ? lerp(h, 0.012 * rough, smoothstep(0, 0.5, over)) : h;
      // Coarse asphalt drains; polished asphalt keeps a film.
      const w = damp * (0.9 + 0.14 * patchy * noise2((s / L) * cellsW, d / 2.4, seed + 31, cellsW) + 0.42 * wear);
      grid[k + 1] = clamp(w, 0, 0.85) * wetIn;
    }
  }
  for (const p of t.puddles) {
    const i0 = Math.floor((p.s - p.halfLength * 1.2) / c.step);
    const i1 = Math.ceil((p.s + p.halfLength * 1.2) / c.step);
    for (let ii = i0; ii <= i1; ii++) {
      const i = ((ii % n) + n) % n;
      const a = (ii * c.step - p.s) / p.halfLength;
      for (let j = 0; j < GRID_N; j++) {
        const d = j * GRID_D - GRID_HALF;
        const b = (d - p.d) / p.halfWidth;
        const wobble = 0.3 * noise2(ii * c.step * 0.7, d * 1.4, seed + 41);
        const q = 1 - (a * a + b * b) * (1 + wobble);
        if (q <= 0) continue;
        const f = q * q * (3 - 2 * q);
        const k = (i * GRID_N + j) * 3;
        grid[k] = grid[k]! - p.depth * f;
        const w = grid[k + 1]!;
        grid[k + 1] = w + (1 - w) * smoothstep(0.02, 0.35, q);
      }
    }
  }
}
