/**
 * The city's surface, baked at 0.5 m along x 0.25 m across: height, water and
 * polish. The sampler, the road's vertex colours and the mesh builder all read
 * these tables, so what shines is what is slippery and what is drawn is what
 * the car drives on.
 *
 * Paint and metal are also kept as exact outlines (`hazards`): the tyres feel
 * their sharp edges, the decal meshes draw them, and their coverage is baked
 * into the polish channel.
 */
import type { RoadStyle, SurfaceKind, TrackZone } from '../core/types';
import { TAU, blurPeriodic, clamp, lerp, makeRng, noise2, smoothstep } from '../track/math';
import { Area, segment, type CityCourse, type Centreline } from './course';

/** Lateral grid of the fine tables. */
export const GRID_D = 0.25;
export const GRID_HALF = 9;
export const GRID_N = (2 * GRID_HALF) / GRID_D + 1;

/** Painted lines in units of u. Must stay equal to the mountain track's: src/road draws them for both. */
export const ROAD_MARKINGS = {
  edgeOuter: 0.02,
  edgeInner: 0.036,
  centreHalf: 0.008,
  centrePeriod: 9,
  centreDash: 4,
  startBand: 0.5,
} as const;

/** One-way streets: every line between lanes is dashed. Three lanes where they fit, else two. */
export const ROAD_STYLE: RoadStyle = { lanes: 3, edgeLines: 'solid', centreLine: 'dashed', laneLines: 'dashed' };
/** Width of a line between two lanes as src/road draws it, metres. */
export const LANE_LINE = 0.12;
/** Narrowest lane src/road will draw, metres; it decides the lane count from the paved width. */
const LANE_MIN = 2.9;

export function lanesAt(halfWidth: number): number {
  return halfWidth * 2 >= 3 * LANE_MIN - 2e-6 ? 3 : 2;
}

/** Kerb: a bevel this wide up to this height; the pavement lies behind it. */
export const KERB_WIDTH = 0.3;
export const KERB_HEIGHT = 0.09;
/** Rise of the pavement outwards per metre: cancels the fall of the road's crown and a little more. */
export const PAVEMENT_RISE = 0.05;

export const GRID_S = 60;
export const START_S = 180;
/** Level, clean and dry from this far behind the grid to this far past it. */
const LAUNCH_BEHIND = 10;
const LAUNCH_AHEAD = 210;
/** The car is put back at speed at each split: nothing slippery and no kerb this far either side. */
const SPLIT_CLEAR = 66;
/** Every puddle leaves a way round it at least this wide on one side, metres (the car is 1.7 m). */
const CLEAR_WAY = 2.5;

const CROWN = 0.0045;
const MAX_BANK = 0.05;

/** Paved half width, and the pavement or gutter between it and the solid limit, by Area. */
const HALF_WIDTH = [4.65, 4.1, 3.75, 3.75, 4.75, 4];
const MARGIN = [0.7, 0.7, 1.9, 0.9, 2.7, 1.6];
const KERBED = [0, 0, 1, 0, 1, 1];

export type HazardKind = 'zebra' | 'hatch' | 'cover' | 'grate' | 'rail' | 'joint';

export interface HazardType {
  /** Friction once a film of water covers it; 0.9 when dry. */
  grip: number;
  roughness: number;
  kind: SurfaceKind;
  /** Which decal material draws it. */
  slot: 'marking' | 'metal';
}

/** The wet-line table of the city map document. */
export const HAZARDS: Readonly<Record<HazardKind, HazardType>> = {
  zebra: { grip: 0.55, roughness: 0.2, kind: 'paint', slot: 'marking' },
  hatch: { grip: 0.55, roughness: 0.2, kind: 'paint', slot: 'marking' },
  cover: { grip: 0.42, roughness: 0.1, kind: 'paint', slot: 'metal' },
  grate: { grip: 0.45, roughness: 0.6, kind: 'paint', slot: 'metal' },
  rail: { grip: 0.4, roughness: 0.1, kind: 'paint', slot: 'metal' },
  joint: { grip: 0.45, roughness: 0.8, kind: 'concrete', slot: 'metal' },
};

/** A strip between s0 and s1 whose edges run straight from [a0, b0] to [a1, b1] in d. `round`: a disc in that box. */
export interface Hazard {
  kind: HazardKind;
  s0: number;
  s1: number;
  a0: number;
  b0: number;
  a1: number;
  b1: number;
  round: boolean;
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

export interface CityTables {
  c: Centreline;
  area: Uint8Array;
  elevation: Float64Array;
  /** y = A + B d + C d^2, interleaved. */
  poly: Float64Array;
  halfWidth: Float64Array;
  leftLimit: Float64Array;
  rightLimit: Float64Array;
  /** 0 flush .. 1 full kerb; the same on both sides. */
  kerb: Float64Array;
  /** 0 open sky .. 1 under a roof. */
  cover: Float64Array;
  /** count x GRID_N x 3: height detail, water 0..1, polish 0..1. */
  grid: Float32Array;
  puddles: Puddle[];
  patches: Patch[];
  hazards: Hazard[];
  zones: TrackZone[];
}

/** Named places other files need. */
export interface CityMarks {
  sectorS: [number, number];
  tunnel: TrackZone;
  gallery: TrackZone;
  bridge: TrackZone;
}

export function wrapDelta(a: number, b: number, L: number): number {
  let d = (a - b) % L;
  if (d > L / 2) d -= L;
  else if (d < -L / 2) d += L;
  return d;
}

export function placeMarks(q: CityCourse): CityMarks {
  const { c, elevation } = q;
  // The roof goes on where the road is deep enough for a 4.9 m ceiling under a low deck.
  const from = segment(c, 'underpass approach').startS;
  const to = segment(c, 'underpass exit').endS;
  let a = 0;
  let b = 0;
  for (let i = Math.round(from / c.step); i * c.step < to; i++) {
    if (elevation[i]! > -4.4) continue;
    if (!a) a = i * c.step;
    b = i * c.step;
  }
  const h = segment(c, 'flyover hairpin');
  const mid = (h.startS + h.endS) / 2;
  const split1 = segment(c, 'sign street');
  const split2 = segment(c, 'depot street');
  return {
    // Clear of the bends either side, and of the braking for the hairpin.
    sectorS: [Math.round((split1.startS + split1.endS) / 2), Math.round((split2.startS + split2.endS) / 2 - 20)],
    tunnel: { kind: 'tunnel', startS: Math.round(a), endS: Math.round(b) },
    gallery: { kind: 'gallery', startS: Math.round(mid - 30), endS: Math.round(mid + 30) },
    bridge: { kind: 'bridge', startS: 0, endS: Math.round(segment(c, 'ramp down').startS) },
  };
}

export function buildTables(q: CityCourse, marks: CityMarks, seed: number, wetness: number): CityTables {
  const { c, elevation, area } = q;
  const n = c.count;
  const L = c.length;
  const rng = makeRng(seed);
  const perRow = (table: readonly number[], blurMetres: number): Float64Array => {
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) out[i] = table[area[i]!]!;
    return blurPeriodic(out, Math.round(blurMetres / c.step), 2);
  };

  const halfWidth = perRow(HALF_WIDTH, 12);
  const wide = new Float64Array(n);
  for (let i = 0; i < n; i++) wide[i] = 0.25 * smoothstep(1 / 60, 1 / 20, Math.abs(c.curvature[i]!));
  const extra = blurPeriodic(wide, Math.round(8 / c.step), 2);
  for (let i = 0; i < n; i++) halfWidth[i]! += extra[i]!;
  const margin = perRow(MARGIN, 7);
  const kerb = perRow(KERBED, 3);
  for (let i = 0; i < n; i++) {
    for (const s of marks.sectorS) {
      kerb[i]! *= smoothstep(SPLIT_CLEAR - 3, SPLIT_CLEAR + 5, Math.abs(wrapDelta(i * c.step, s, L)));
    }
  }

  const bankRaw = new Float64Array(n);
  for (let i = 0; i < n; i++) bankRaw[i] = MAX_BANK * Math.tanh(c.curvature[i]! * 55);
  const bank = blurPeriodic(bankRaw, Math.round(5 / c.step), 3);

  // Long gentle waves, a whole number per lap so the seam is invisible. City slabs settle less than a mountain road.
  const heave: [number, number, number][] = [];
  const roll: [number, number, number][] = [];
  for (const [wave, amp] of [[52, 0.008], [31, 0.006], [19, 0.004], [11.5, 0.0024], [7.3, 0.0012]] as const) {
    heave.push([Math.round(L / (wave * (0.93 + 0.14 * rng()))), amp, rng() * TAU]);
  }
  for (const [wave, amp] of [[43, 0.0012], [23, 0.001], [10, 0.0005]] as const) {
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

  const zones = [marks.bridge, marks.tunnel, marks.gallery].sort((a, b) => a.startS - b.startS);
  const cover = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const s = i * c.step;
    const edge = 5 * noise2(s / 4, 1.5, seed + 5);
    const inTube = zoneDepth(marks.tunnel, s, L);
    const under = zoneDepth(marks.gallery, s, L);
    // Tyres carry water into the tube; wind blows it under the flyover.
    cover[i] = Math.max(inTube <= 0 ? 0 : smoothstep(4, 30, inTube + edge), under <= 0 ? 0 : 0.45 * smoothstep(0, 14, under + edge));
  }

  const t: CityTables = {
    c,
    area,
    elevation,
    poly,
    halfWidth,
    leftLimit: halfWidth.map((w, i) => -(w + margin[i]!)),
    rightLimit: halfWidth.map((w, i) => w + margin[i]!),
    kerb,
    cover,
    grid: new Float32Array(n * GRID_N * 3),
    puddles: [],
    patches: [],
    hazards: [],
    zones,
  };
  placeHazards(t, marks);
  placePuddles(t, marks, rng, wetness);
  placePatches(t, marks, rng);
  fillFine(t, seed, wetness);
  return t;
}

/** Metres inside a zone, negative outside. */
export function zoneDepth(z: TrackZone, s: number, L: number): number {
  return Math.min(wrapDelta(s, z.startS, L), wrapDelta(z.endS, s, L));
}

function launchZone(c: Centreline): Float64Array {
  const z = new Float64Array(c.count);
  for (let i = 0; i < c.count; i++) {
    const x = wrapDelta(i * c.step, GRID_S, c.length);
    z[i] = smoothstep(-LAUNCH_BEHIND - 25, -LAUNCH_BEHIND, x) * (1 - smoothstep(LAUNCH_AHEAD, LAUNCH_AHEAD + 25, x));
  }
  return z;
}

/** Outside, inside, outside: the band that tyres have polished, and how strongly. */
function designLine(t: CityTables): { d: Float64Array; polish: Float64Array } {
  const { c, halfWidth } = t;
  const turn = new Float64Array(c.count);
  const bend = new Float64Array(c.count);
  for (let i = 0; i < c.count; i++) {
    turn[i] = Math.tanh(c.curvature[i]! * 60);
    bend[i] = smoothstep(1 / 400, 1 / 90, Math.abs(c.curvature[i]!));
  }
  // Braking zones shine as well: tyres scrub there.
  for (const [name, reach] of [['market corner', 60], ['depot corner', 95], ['flyover hairpin', 70], ['canyon 1', 60]] as const) {
    const p = segment(c, name);
    for (let s = p.startS - reach; s < p.startS; s += c.step) {
      const i = Math.round(s / c.step);
      bend[i] = Math.max(bend[i]!, 0.85 * smoothstep(p.startS - reach, p.startS - reach * 0.6, s));
    }
  }
  const near = blurPeriodic(turn, Math.round(8 / c.step), 2);
  const wide = blurPeriodic(turn, Math.round(38 / c.step), 2);
  const d = new Float64Array(c.count);
  for (let i = 0; i < c.count; i++) d[i] = clamp(2.1 * near[i]! - 1.7 * wide[i]!, -1, 1) * (halfWidth[i]! - 1.1);
  return { d: blurPeriodic(d, Math.round(6 / c.step), 2), polish: blurPeriodic(bend, Math.round(10 / c.step), 2) };
}

/**
 * Stripes of a zebra crossing are as far apart as the car's wheels (1.42 m), so
 * a car that lines up with the gaps rolls through without touching paint.
 */
const ZEBRA_PITCH = 1.42;
const ZEBRA_STRIPE = 0.5;
const ZEBRA_DEPTH = 4;
/** Tram gauge, measured between the middles of the rails, and the width of one. */
const RAIL_GAUGE = 1.44;
const RAIL_WIDTH = 0.12;
const COVER_SIZE = 0.7;
const JOINT_SPACING = 30;

function placeHazards(t: CityTables, marks: CityMarks): void {
  const { c, halfWidth, hazards } = t;
  const hw = (s: number): number => halfWidth[Math.round(s / c.step) % c.count]!;
  const add = (kind: HazardKind, s0: number, s1: number, a0: number, b0: number, a1 = a0, b1 = b0, round = false): void => {
    hazards.push({ kind, s0, s1, a0, b0, a1, b1, round });
  };
  const zebra = (s: number): void => {
    const w = hw(s) - 0.25;
    for (let a = (ZEBRA_PITCH - ZEBRA_STRIPE) / 2; a + ZEBRA_STRIPE < w; a += ZEBRA_PITCH) {
      add('zebra', s, s + ZEBRA_DEPTH, a, a + ZEBRA_STRIPE);
      add('zebra', s, s + ZEBRA_DEPTH, -a - ZEBRA_STRIPE, -a);
    }
  };
  const cover = (s: number, d: number): void => {
    const r = COVER_SIZE / 2;
    add('cover', s - r, s + r, d - r, d + r, d - r, d + r, true);
  };
  const sideOf = (name: string): number => {
    const { seg } = segment(c, name);
    return seg.kind === 'bend' ? Math.sign(seg.angle) : 1;
  };
  /** Middle of a bend, and the d a clean line touches there. */
  const apex = (name: string, inset: number): { s: number; d: number } => {
    const p = segment(c, name);
    const s = (p.startS + p.endS) / 2;
    return { s, d: sideOf(name) * (hw(s) - inset) };
  };

  // The crossing: the biggest stop of the lap, with paint across the way in and out and iron at the apex.
  const depot = segment(c, 'depot corner');
  zebra(depot.startS - 9);
  zebra(depot.endS + 4);
  const depotApex = apex('depot corner', 1.15);
  cover(depotApex.s, depotApex.d);
  zebra(segment(c, 'market corner').endS + 4);
  zebra(segment(c, 'gate corner').endS + 5);
  const gate = apex('gate corner', 1.2);
  cover(gate.s + 5, gate.d);

  // The line through the three linked canyon bends runs over three covers.
  for (const name of ['canyon 1', 'canyon 2', 'canyon 3']) {
    const p = apex(name, 1.3);
    cover(p.s + 3, p.d);
  }

  // Hatched wedges on the insides of two corners.
  for (const [name, lead, before, after, wide] of [['canyon 1', 10, 13, 8, 1.5], ['gate corner', 6, 9, 6, 1.2]] as const) {
    const p = segment(c, name);
    const mid = p.startS + lead;
    const edge = hw(mid) * (1 - 2 * ROAD_MARKINGS.edgeInner);
    const wedge = (s0: number, s1: number, w0: number, w1: number): void => {
      if (sideOf(name) > 0) add('hatch', s0, s1, edge - w0, edge, edge - w1, edge);
      else add('hatch', s0, s1, -edge, -edge + w0, -edge, -edge + w1);
    };
    wedge(mid - before, mid, 0, wide);
    wedge(mid, mid + after, wide, 0);
  }

  // Drain grates along the left gutter of the canyon, except where the car is put back on the road.
  const from = segment(c, 'canyon 1').startS + 22;
  const to = segment(c, 'market corner').startS - 4;
  for (let s = from; s + 2 <= to; s += 2) {
    if (Math.abs(s + 1 - marks.sectorS[0]) < SPLIT_CLEAR) continue;
    const a = -hw(s) + 0.03;
    const b = -hw(s + 2) + 0.03;
    add('grate', s, s + 2, a, a + 0.35, b, b + 0.35);
  }

  // Tram rails: in from the left at the start of the boulevard, along the left lane, and off left before the crossing.
  const bv = segment(c, 'boulevard');
  const track = (s: number): number => {
    const swing = Math.max(1 - smoothstep(bv.startS + 6, bv.startS + 60, s), smoothstep(bv.endS - 95, bv.endS - 40, s));
    return -hw(s) * (2 / 3) - swing * (hw(s) / 3 + 2.2);
  };
  for (let s = bv.startS + 6; s < bv.endS - 40; s += 2) {
    const e = s + 2;
    for (const side of [-1, 1]) {
      const a = track(s) + (side * RAIL_GAUGE) / 2;
      const b = track(e) + (side * RAIL_GAUGE) / 2;
      // Beyond the kerb the rails run on in the pavement and are not the road's business.
      if (a < -hw(s) + 0.1 || b < -hw(e) + 0.1) continue;
      add('rail', s, e, a - RAIL_WIDTH / 2, a + RAIL_WIDTH / 2, b - RAIL_WIDTH / 2, b + RAIL_WIDTH / 2);
    }
  }

  // Steel joints between the deck's spans, none where the car starts.
  for (let s = JOINT_SPACING / 2; s < marks.bridge.endS - 4; s += JOINT_SPACING) {
    if (s > GRID_S - LAUNCH_BEHIND - 5 && s < GRID_S + LAUNCH_AHEAD) continue;
    add('joint', s, s + 0.3, -hw(s), hw(s));
  }
  hazards.sort((a, b) => a.s0 - b.s0);
}

/** Hollows that hold water, each with a way round it. */
function placePuddles(t: CityTables, marks: CityMarks, rng: () => number, wetness: number): void {
  const { c } = t;
  const L = c.length;
  const scale = clamp(wetness * 2, 0, 1) * (1 + 0.35 * clamp(wetness * 2 - 1, 0, 1));
  if (scale <= 0) return;
  const widthAt = (s: number): number => t.halfWidth[((Math.round(s / c.step) % c.count) + c.count) % c.count]!;
  const add = (p: Puddle): void => {
    const x = wrapDelta(p.s, GRID_S, L);
    const reach = 1.25 * p.halfLength;
    if (x > -LAUNCH_BEHIND - reach && x < LAUNCH_AHEAD + reach) return;
    if (marks.sectorS.some((q) => Math.abs(wrapDelta(p.s, q, L)) < SPLIT_CLEAR + reach)) return;
    if (zoneDepth(marks.tunnel, p.s, L) > -4 - p.halfLength) return;
    // Paint across the road is enough to think about on its own.
    if (t.hazards.some((h) => h.kind === 'zebra' && h.s0 < p.s + reach + 12 && h.s1 > p.s - reach - 12)) return;
    const hw = widthAt(p.s) - 0.15;
    const blocked: [number, number][] = [p, ...t.puddles.filter((o) => Math.abs(wrapDelta(o.s, p.s, L)) < 1.25 * (o.halfLength + p.halfLength) + 16)]
      .map((o) => [o.d - 1.2 * o.halfWidth, o.d + 1.2 * o.halfWidth]);
    for (const h of t.hazards) {
      if (h.kind === 'joint' || h.s0 > p.s + reach + 10 || h.s1 < p.s - reach - 10) continue;
      blocked.push([Math.min(h.a0, h.a1), Math.max(h.b0, h.b1)]);
    }
    blocked.sort((m, n) => m[0] - n[0]);
    let from = -hw;
    let widest = 0;
    for (const [lo, hi] of blocked) {
      widest = Math.max(widest, lo - from);
      from = Math.max(from, hi);
    }
    if (Math.max(widest, hw - from) < CLEAR_WAY) return;
    t.puddles.push(p);
  };

  // Standing water that belongs to a place: inside the hairpin, and on the outside of two bends.
  const h = segment(c, 'flyover hairpin');
  const hairpin = (h.startS + h.endS) / 2;
  add({ s: hairpin - 3, d: -(widthAt(hairpin) - 1.25), halfLength: 9 * scale, halfWidth: 1.05 * scale, depth: 0.018 });
  const kink = segment(c, 'tower kink 2');
  add({ s: (kink.startS + kink.endS) / 2 + 8, d: widthAt(kink.startS) - 1.2, halfLength: 9 * scale, halfWidth: 0.85 * scale, depth: 0.014 });
  const climb = segment(c, 'climb loop');
  add({ s: climb.startS + 62, d: widthAt(climb.startS) - 1.2, halfLength: 8 * scale, halfWidth: 0.9 * scale, depth: 0.015 });

  let s = 14 + 8 * rng();
  while (s < L - 14) {
    const i = Math.round(s / c.step) % c.count;
    const hw = t.halfWidth[i]!;
    const slope = t.poly[i * 3 + 1]!;
    const r = rng();
    const depth = 0.007 + 0.011 * rng();
    if (t.kerb[i]! > 0.5 && rng() < 0.7) {
      // Backed up along a kerb: long and narrow. The boulevard's right-hand kerb is the worst.
      const side =
        Math.abs(slope) > 0.02 ? (slope < 0 ? 1 : -1) : t.area[i] === Area.Boulevard ? (rng() < 0.8 ? 1 : -1) : rng() < 0.55 ? 1 : -1;
      const halfWidth = (0.45 + 0.45 * rng()) * scale;
      add({ s, d: side * (hw - 0.1 - 0.5 * halfWidth), halfLength: (3 + 7 * rng()) * scale, halfWidth, depth });
    } else {
      // Standing in a wheel track.
      const lanes = lanesAt(hw);
      const lane = (Math.floor(rng() * lanes) + 0.5) * ((2 * hw) / lanes) - hw;
      const d = lane + (r < 0.5 ? -1 : 1) * 0.71 + 0.16 * (rng() - 0.5);
      add({ s, d, halfLength: (2 + 7 * rng() * rng()) * scale, halfWidth: (0.38 + 0.3 * rng()) * scale, depth });
    }
    s += 5 + 13 * rng();
  }
}

/** Trenches dug for cables and pipes and filled again. The deck has none: it is one slab. */
function placePatches(t: CityTables, marks: CityMarks, rng: () => number): void {
  const L = t.c.length;
  let s = marks.bridge.endS + 30;
  while (s < L - 40) {
    const len = 3 + 22 * rng() * rng();
    const side = rng() < 0.5 ? -1 : 1;
    const inner = 0.2 + 1.4 * rng();
    const outer = inner + 0.8 + 1.3 * rng();
    const a = side * inner;
    const b = side * outer;
    t.patches.push({ s0: s, s1: s + len, d0: Math.min(a, b), d1: Math.max(a, b) });
    s += len + 16 + 60 * rng();
  }
}

/** Is (s, d) on this hazard? */
export function touches(h: Hazard, s: number, d: number): boolean {
  if (s < h.s0 || s > h.s1) return false;
  if (h.round) {
    const r = (h.s1 - h.s0) / 2;
    const x = s - h.s0 - r;
    const y = d - (h.a0 + h.b0) / 2;
    return x * x + y * y <= r * r;
  }
  const f = (s - h.s0) / (h.s1 - h.s0);
  return d >= h.a0 + (h.a1 - h.a0) * f && d <= h.b0 + (h.b1 - h.b0) * f;
}

function fillFine(t: CityTables, seed: number, wetness: number): void {
  const { c, grid } = t;
  const n = c.count;
  const L = c.length;
  const damp = clamp(0.8 * wetness, 0, 0.8);
  const cellsS = Math.round(L / 2.8);
  const cellsW = Math.round(L / 7);
  const cellsR = Math.round(L / 60);
  const launch = launchZone(c);
  const line = designLine(t);
  for (let i = 0; i < n; i++) {
    const s = i * c.step;
    const hw = t.halfWidth[i]!;
    const lanes = lanesAt(hw);
    const laneWidth = (2 * hw) / lanes;
    const open = 1 - t.cover[i]!;
    const rutDepth = 0.35 + 0.5 * (0.5 + 0.5 * noise2((s / L) * cellsR, 3.7, seed + 11, cellsR));
    const patchy = 1 - launch[i]!;
    // Water runs off a crest and stays in a hollow.
    const bend = (t.elevation[(i - 24 + n) % n]! + t.elevation[(i + 24) % n]! - 2 * t.elevation[i]!) / 144;
    const sag = clamp(bend * 60, -1, 1);
    for (let j = 0; j < GRID_N; j++) {
      const d = j * GRID_D - GRID_HALF;
      const k = (i * GRID_N + j) * 3;
      const over = Math.abs(d) - hw;
      const paved = 1 - smoothstep(0, 0.4, over);
      const rough = noise2((s / L) * cellsS, d / 1.7, seed + 21, cellsS);
      // Two wheel tracks in the middle of each lane.
      const lane = clamp(Math.floor((d + hw) / laneWidth), 0, lanes - 1);
      const off = Math.abs(d + hw - (lane + 0.5) * laneWidth) - 0.71;
      const rut = Math.exp(-(off * off) / 0.1);
      const q = (d - line.d[i]!) / 0.85;
      const wear = clamp(Math.max(rutDepth * rut, 0.95 * patchy * line.polish[i]! * Math.exp(-q * q)), 0, 1) * paved;
      grid[k + 2] = wear;
      const h = 0.0018 * patchy * rough - 0.005 * rutDepth * rut * paved;
      grid[k] = over > 0 ? lerp(h, 0.003 * rough, smoothstep(0, 0.5, over)) : h;
      const gutter = t.kerb[i]! * smoothstep(-1.1, -0.1, over) * paved * patchy;
      const w = damp * (0.9 + 0.14 * patchy * noise2((s / L) * cellsW, d / 2.4, seed + 31, cellsW) + 0.42 * wear + 0.22 * gutter + 0.12 * patchy * sag);
      grid[k + 1] = clamp(w, 0, 0.85) * open;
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
        // Standing water ends at the kerb.
        if (Math.abs(d) > t.halfWidth[i]! + 0.12) continue;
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
  // Paint and metal shine: how much of each cell they cover goes into the polish channel.
  for (const h of t.hazards) {
    const i0 = Math.floor(h.s0 / c.step);
    const i1 = Math.ceil(h.s1 / c.step);
    const j0 = Math.max(0, Math.floor((Math.min(h.a0, h.a1) + GRID_HALF) / GRID_D));
    const j1 = Math.min(GRID_N - 1, Math.ceil((Math.max(h.b0, h.b1) + GRID_HALF) / GRID_D));
    for (let ii = i0; ii <= i1; ii++) {
      const i = ((ii % n) + n) % n;
      for (let j = j0; j <= j1; j++) {
        let hit = 0;
        for (let a = 0; a < 4; a++) {
          for (let b = 0; b < 4; b++) {
            if (touches(h, (ii + (a - 1.5) / 4) * c.step, (j + (b - 1.5) / 4) * GRID_D - GRID_HALF)) hit++;
          }
        }
        const k = (i * GRID_N + j) * 3 + 2;
        grid[k] = Math.max(grid[k]!, Math.min(1, (hit / 16) * 1.3));
      }
    }
  }
}
