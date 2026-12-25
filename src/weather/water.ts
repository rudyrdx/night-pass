/**
 * Water on the glass: a small simulation on the CPU that decides where drops
 * land, stick, run and get wiped, and a persistent "water map" on the GPU that
 * remembers the result.
 *
 * The map is never cleared. Each frame only what changed is stamped into it:
 * new beads, running drops (erase the old outline, draw the new one), the
 * sector the wiper blades crossed. So thousands of resting beads cost nothing,
 * and every bead stays exactly where it fell until something touches it.
 *
 * Beads from 2 mm across are also remembered one by one: when two touch they
 * become one bigger bead, a bead that has grown too heavy starts to run, and a
 * running drop takes along the beads in its path. Finer specks only count
 * towards the water in their cell of the glass. The water the wipers push in
 * front of them, and leave where they turn, is in blades.ts.
 *
 * Map contents: RG = surface slope (0.5 = flat), B = water present.
 */
import {
  AddEquation,
  CustomBlending,
  DataTexture,
  DataUtils,
  DoubleSide,
  DynamicDrawUsage,
  HalfFloatType,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  LinearFilter,
  Mesh,
  NodeMaterial,
  OneFactor,
  OneMinusSrcAlphaFactor,
  RedFormat,
  RenderTarget,
  Float32BufferAttribute,
  UnsignedByteType,
  type Node,
  type WebGPURenderer,
} from 'three/webgpu';
import { Discard, Fn, If, attribute, float, hash, varying, vec2, vec4 } from 'three/tsl';
import { hypot2 } from '../core/math';
import { BladeWater, type Push } from './blades';
import { ATLAS_HEIGHT, ATLAS_WIDTH, type GlassSpec, type PaneRect } from './glass';

const MAX_STAMPS = 3072;
const FLOATS = 8;
/** Drops that beads turn into by themselves, and room on top of that for those that leave the wipers. */
const MAX_LOOSE = 110;
const MAX_RUNNERS = 170;
/** Beads remembered one by one, and the smallest of them, mm. */
const MAX_BEADS = 4000;
const TRACKED = 1;
/** No bead or drop gets bigger than this, mm. */
const LARGEST = 3.4;
const SOAK_BEADS = 9000;
const CELL = 0.02;
/** Impacts that leave a bead, as a multiple of the drops big enough to count as rain: most are fine specks. */
const BEADS = 18;
/** mm^3 of water pushed along by a blade for every unit of bead it meets (a unit is a bead of 1 mm radius). */
const GATHER = 5;
/** Water a cell of the glass can hold as separate beads before it starts to run, in units of a 1 mm bead. */
const FULL = 26;

/**
 * The glass is half a metre from a lens focused on the road, so drops are out of
 * focus. Every outline is widened by this much (metres) and fades over it.
 */
const SOFT = 0.0009;

/** A stamp that was taken back. */
const NOTHING = 9;

const enum Kind {
  Fade = 0,
  Wedge = 1,
  Erase = 2,
  Bead = 3,
  Runner = 4,
  Mist = 5,
}
/** In which order the kinds are drawn: a bead must land on top of what was erased in the same frame. By kind. */
const LAYER = [0, 1, 2, 4, 5, 3];
const LAYERS = LAYER.length;

/** Writes numbers into a texture of half floats. True if the texture holds something new now. */
function putHalves(texels: Uint16Array, numbers: Float32Array): boolean {
  let changed = false;
  for (let i = 0; i < texels.length; i++) {
    const half = DataUtils.toHalfFloat(numbers[i]!);
    if (texels[i] === half) continue;
    texels[i] = half;
    changed = true;
  }
  return changed;
}

/** Bins of "seconds since the blade passed" per wiper, across its sweep. */
export const AGE_BINS = 256;
/** Stored instead of an age where no blade has passed yet. */
export const NEVER = 1000;

/** Small fast generator; the water never needs to be reproducible, only cheap. */
const seedState = new Int32Array([0x2545f491]); // In a plain variable, Chrome makes a new object of every such large number.
function rnd(): number {
  let x = seedState[0]!;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  seedState[0] = x;
  return (x >>> 0) / 4294967296;
}

function gaussian(): number {
  return (rnd() + rnd() + rnd() + rnd() - 2) * 0.8660254 * 2;
}

/** Number of events this frame for a rate that is not a whole number. */
function poisson(expected: number): number {
  const whole = Math.floor(expected);
  return whole + (rnd() < expected - whole ? 1 : 0);
}

interface PaneState {
  rect: PaneRect;
  cols: number;
  rows: number;
  /** Water lying in each cell as specks too small to be remembered, in units of "a 1 mm radius bead" (radius cubed). */
  mass: Float32Array;
  /** How well beads hold on each cell, 0..1: old wax and grease make water gather in patches. */
  hold: Float32Array;
  /** First remembered bead of each cell, -1 = none; the rest follow through `bnext`. */
  first: Int32Array;
}

/** Smooth random patches of a few centimetres, spread over 0..1. */
function patches(cols: number, rows: number): Float32Array {
  const out = new Float32Array(cols * rows);
  for (const [step, share] of [[5, 0.6], [2, 0.4]] as const) {
    const w = Math.ceil(cols / step) + 2;
    const knots = Float32Array.from({ length: w * (Math.ceil(rows / step) + 2) }, rnd);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const x = c / step;
        const y = r / step;
        const i = Math.floor(y) * w + Math.floor(x);
        const u = x % 1;
        const v = y % 1;
        const top = knots[i]! * (1 - u) + knots[i + 1]! * u;
        const bottom = knots[i + w]! * (1 - u) + knots[i + w + 1]! * u;
        out[r * cols + c]! += (top * (1 - v) + bottom * v) * share;
      }
    }
  }
  for (let i = 0; i < out.length; i++) out[i] = Math.max(0, Math.min(1, (out[i]! - 0.5) * 2.2 + 0.5));
  return out;
}

export interface WaterInput {
  dt: number;
  /** 0..1, rain hitting the car right now. */
  rain: number;
  /** The car's motion through the air, body frame, m/s: forward and to the right. Differs from the heading in a slide. */
  speed: number;
  sideways: number;
  /** m/s^2, + when the car accelerates to the right (a right-hand bend): water is flung to the left. */
  lateral: number;
  /** env.wiper. */
  wiper: number;
  /** Wetness under the left and the right front wheel, 0..1 (0 when the wheel is in the air). */
  wetLeft: number;
  wetRight: number;
  /**
   * A dashcam looks through a patch of glass the size of a hand: its middle in windscreen coordinates,
   * metres. NaN when the camera is not close to the glass.
   */
  closeA: number;
  closeB: number;
}

/**
 * A sheet over the glass is an event, a few times a lap at most: only real standing water, only when
 * the wheel ploughs through several metres of it, and never twice in quick succession. The damp ruts
 * reach 0.85 to 0.95 every few metres; with a lower threshold the glass is under water all lap long
 * (measured on the circuit: 0.85 gives 50 to 120 sheets a lap, these values 0 to 6).
 */
const DEEP = 0.98;
const PLOUGH = 5;
const PAUSE = 6;
/** From this speed on, m/s: 70 km/h, where the tyres start to float. */
const SHEET_SPEED = 19.4;
/** The sheet is whole for a moment, then tears and streams off, seconds. */
const SHEET_HOLD = 0.24;
const SHEET_END = 0.55;
/** What does not stream off at once stays as a thin, uneven film until a blade takes it, or for about this long. */
const SHEET_REST = 0.5;
const SHEET_DRAIN = 0.9;
/** Thickness of the sheet that a blade meets, mm. */
const SHEET_DEPTH = 0.3;

/** The shares of a blade's length where its rubber is nicked: it leaves a line of water there on every stroke. */
export const NICKS: readonly [readonly number[], readonly number[]] = [[0.34, 0.735], [0.58]];
/** Radii, as shares of the blade, where the film it leaves is thickest and beads up first. */
const STREAKS = [0.06, 0.17, 0.25, 0.43, 0.49, 0.62, 0.68, 0.81, 0.9, 0.96];

export class GlassWater {
  readonly target: RenderTarget;
  readonly age: DataTexture;
  private readonly ageSeconds = new Float32Array(AGE_BINS * 2).fill(NEVER);
  private readonly panes: [PaneState, PaneState, PaneState];
  private readonly data = new Float32Array(MAX_STAMPS * FLOATS);
  /** Where the next stamp of each layer goes, and behind the last one how many there are. */
  private readonly next = new Int32Array(LAYERS + 1);
  private readonly buffer0: InstancedBufferAttribute;
  private readonly buffer1: InstancedBufferAttribute;
  private readonly geometry: InstancedBufferGeometry;
  private readonly mesh: Mesh;
  private count = 0;
  private cleared = false;
  private lastWiper = 0;
  /**
   * The car has been standing in the rain: fresh beads still to be laid down.
   * They go on over the first few frames, before anything is on screen.
   */
  private toSoak = 0;
  /**
   * 1 = glass no blade has crossed since the start is one continuous mess of
   * water; fades as the wind clears it. The shader blurs it, see windscreen.ts.
   */
  soaked = 0;
  private fadeClock = 0;
  /** Puddle hits: strength per side (left, right), seconds since the last one, and whether the wheel is still in it. */
  private readonly hit = [0, 0];
  private hitAge = 60;
  /** Metres each front wheel has been in deep water without a break. */
  private readonly ploughed = [0, 0];
  /** Sheet of water on the glass right now, left and right half, 0..1. Read by the shader. */
  readonly sheet = { left: 0, right: 0, age: 60 };
  /** Water the blades push in front of them and leave behind. */
  readonly blades: BladeWater;

  // Beads remembered one by one. Radius 0 = free place.
  private beads = 0;
  private readonly free = new Int32Array(MAX_BEADS);
  private freeCount = 0;
  private readonly bp = new Uint8Array(MAX_BEADS);
  private readonly bx = new Float32Array(MAX_BEADS);
  private readonly by = new Float32Array(MAX_BEADS);
  private readonly br = new Float32Array(MAX_BEADS);
  private readonly bseed = new Float32Array(MAX_BEADS);
  private readonly bnext = new Int32Array(MAX_BEADS);
  /** The stamp that drew the bead, if that was in this very frame; else -1. */
  private readonly bstamp = new Int32Array(MAX_BEADS).fill(-1);
  private turn = 0;
  /** Beads the tip of a blade has just cut: place and radius of what is left of each. */
  private readonly trimmed = new Float32Array(192);
  private trims = 0;
  /** Beads that went into the one being laid: place and radius of each. */
  private readonly joins = new Float32Array(15);

  // Running drops.
  private n = 0;
  private readonly rp = new Uint8Array(MAX_RUNNERS);
  private readonly rx = new Float32Array(MAX_RUNNERS);
  private readonly ry = new Float32Array(MAX_RUNNERS);
  private readonly rvx = new Float32Array(MAX_RUNNERS);
  private readonly rvy = new Float32Array(MAX_RUNNERS);
  /** Radius, millimetres. */
  private readonly rr = new Float32Array(MAX_RUNNERS);
  private readonly rseed = new Float32Array(MAX_RUNNERS);
  /** Tail drawn last frame, so that it can be erased. */
  private readonly rtx = new Float32Array(MAX_RUNNERS);
  private readonly rty = new Float32Array(MAX_RUNNERS);
  private readonly rleft = new Float32Array(MAX_RUNNERS);

  constructor(
    private readonly spec: GlassSpec,
    rects: [PaneRect, PaneRect, PaneRect],
  ) {
    const make = (rect: PaneRect): PaneState => {
      const cols = Math.ceil((rect.a1 - rect.a0) / CELL);
      const rows = Math.ceil((rect.b1 - rect.b0) / CELL);
      return { rect, cols, rows, mass: new Float32Array(cols * rows), hold: patches(cols, rows), first: new Int32Array(cols * rows).fill(-1) };
    };
    this.panes = [make(rects[0]), make(rects[1]), make(rects[2])];
    this.blades = new BladeWater(spec, rnd);

    this.target = new RenderTarget(ATLAS_WIDTH, ATLAS_HEIGHT, { depthBuffer: false, type: UnsignedByteType });
    this.target.texture.name = 'glass water';
    this.target.texture.generateMipmaps = false;
    this.target.texture.minFilter = LinearFilter;
    this.target.texture.magFilter = LinearFilter;

    this.age = new DataTexture(new Uint16Array(AGE_BINS * 2), AGE_BINS, 2, RedFormat, HalfFloatType);
    this.age.name = 'wiper age';
    this.age.minFilter = LinearFilter;
    this.age.magFilter = LinearFilter;

    // One buffer split into two vec4 attributes per stamp.
    const g = new InstancedBufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    this.buffer0 = new InstancedBufferAttribute(new Float32Array(MAX_STAMPS * 4), 4);
    this.buffer1 = new InstancedBufferAttribute(new Float32Array(MAX_STAMPS * 4), 4);
    this.buffer0.setUsage(DynamicDrawUsage);
    this.buffer1.setUsage(DynamicDrawUsage);
    g.setAttribute('stampA', this.buffer0);
    g.setAttribute('stampB', this.buffer1);
    g.instanceCount = 0;
    this.geometry = g;
    this.mesh = new Mesh(g, createStampMaterial(rects));
    this.mesh.frustumCulled = false;
    this.mesh.name = 'water stamps';
  }

  // -------------------------------------------------------------------------
  // Simulation
  // -------------------------------------------------------------------------

  private push(kind: Kind, paneIndex: number, x: number, y: number, dx: number, dy: number, radius: number, strength: number, seed = rnd()): void {
    if (this.count >= MAX_STAMPS) return;
    const o = this.count++ * FLOATS;
    const d = this.data;
    d[o] = x;
    d[o + 1] = y;
    d[o + 2] = dx;
    d[o + 3] = dy;
    d[o + 4] = radius;
    d[o + 5] = kind + paneIndex * 10;
    d[o + 6] = seed;
    d[o + 7] = strength;
  }

  private cell(p: PaneState, a: number, b: number): number {
    const c = Math.floor((a - p.rect.a0) / CELL);
    const r = Math.floor((b - p.rect.b0) / CELL);
    return c < 0 || r < 0 || c >= p.cols || r >= p.rows ? -1 : r * p.cols + c;
  }

  /** Lays a bead on the glass. Whatever it touches becomes part of it; too heavy, it starts to run. */
  private bead(paneIndex: number, a: number, b: number, radiusMm: number): void {
    const p = this.panes[paneIndex]!;
    if (this.cell(p, a, b) < 0) return;
    let seed = rnd();
    let biggest = 0;
    let volume = radiusMm * radiusMm * radiusMm;
    let r = radiusMm;
    let joined = 0;
    const { joins } = this;
    for (let round = 0; round < 5; round++) {
      const k = this.touching(paneIndex, a, b, r);
      if (k < 0) break;
      const v = this.br[k]! ** 3;
      if (this.bstamp[k]! < 0) {
        joins[joined++] = this.bx[k]!;
        joins[joined++] = this.by[k]!;
        joins[joined++] = this.br[k]!;
      }
      a = (a * volume + this.bx[k]! * v) / (volume + v);
      b = (b * volume + this.by[k]! * v) / (volume + v);
      // The joined bead keeps the outline of the bigger one, so a bead that takes in a speck does not jump.
      if (v > biggest) {
        biggest = v;
        seed = this.bseed[k]!;
      }
      volume += v;
      r = Math.cbrt(volume);
      this.lift(k, true);
    }
    const i = this.cell(p, a, b);
    const runs = this.tooHeavy(paneIndex, r, seed) && this.n < MAX_LOOSE;
    for (let q = 0; q < joined; q += 3) {
      // The new bead hides an old one that it covers; erasing that would also nibble at the neighbours.
      const covered = hypot2(joins[q]! - a, joins[q + 1]! - b) * 1e3 + joins[q + 2]! < r + 0.25;
      if (runs || i < 0 || !covered) this.push(Kind.Erase, paneIndex, joins[q]!, joins[q + 1]!, 0, 0, joins[q + 2]! * 1.18e-3 + SOFT, 1);
    }
    if (i < 0) return;
    if (runs) {
      this.spawnRunner(paneIndex, a, b, Math.min(LARGEST, r));
      return;
    }
    r = Math.min(LARGEST, r);
    const stamp = this.count < MAX_STAMPS ? this.count : -1;
    this.push(Kind.Bead, paneIndex, a, b, 0, 0, r * 1e-3, 1, seed);
    const k = r < TRACKED || stamp < 0 ? -1 : this.freeCount > 0 ? this.free[--this.freeCount]! : this.beads < MAX_BEADS ? this.beads++ : -1;
    if (k < 0) {
      p.mass[i]! += r * r * r;
      return;
    }
    this.bp[k] = paneIndex;
    this.bx[k] = a;
    this.by[k] = b;
    this.br[k] = r;
    this.bseed[k] = seed;
    this.bstamp[k] = stamp;
    this.bnext[k] = p.first[i]!;
    p.first[i] = k;
  }

  /** Small drops hang on; the seed says how well this one does. */
  private tooHeavy(paneIndex: number, r: number, seed: number): boolean {
    const force = paneIndex === 0 ? hypot2(this.pushA, this.pushB) : 9.81;
    return r > 1.1 && force * r * r > 11 + 12 * seed;
  }

  /** A remembered bead that a drop of `r` mm at this place touches, or -1. */
  private touching(paneIndex: number, a: number, b: number, r: number): number {
    const p = this.panes[paneIndex]!;
    const reach = (r + LARGEST) * 1e-3;
    const c0 = Math.max(0, Math.floor((a - reach - p.rect.a0) / CELL));
    const c1 = Math.min(p.cols - 1, Math.floor((a + reach - p.rect.a0) / CELL));
    const r0 = Math.max(0, Math.floor((b - reach - p.rect.b0) / CELL));
    const r1 = Math.min(p.rows - 1, Math.floor((b + reach - p.rect.b0) / CELL));
    for (let row = r0; row <= r1; row++) {
      for (let c = c0; c <= c1; c++) {
        for (let k = p.first[row * p.cols + c]!; k >= 0; k = this.bnext[k]!) {
          const x = this.bx[k]! - a;
          const y = this.by[k]! - b;
          const d = (r + this.br[k]!) * 0.95e-3;
          if (x * x + y * y < d * d) return k;
        }
      }
    }
    return -1;
  }

  /** Takes a remembered bead off the glass. `wiped` = its place on the map is being cleared anyway. */
  private lift(k: number, wiped = false): void {
    const pi = this.bp[k]!;
    const p = this.panes[pi]!;
    const r = this.br[k]!;
    const i = this.cell(p, this.bx[k]!, this.by[k]!);
    if (p.first[i] === k) p.first[i] = this.bnext[k]!;
    else for (let q = p.first[i]!; q >= 0; q = this.bnext[q]!) {
      if (this.bnext[q] !== k) continue;
      this.bnext[q] = this.bnext[k]!;
      break;
    }
    // Drawn this very frame: take the stamp back. Erasing would not help, erasers are drawn first.
    if (this.bstamp[k]! >= 0) this.data[this.bstamp[k]! * FLOATS + 5] = NOTHING;
    else if (!wiped) this.push(Kind.Erase, pi, this.bx[k]!, this.by[k]!, 0, 0, r * 1.18e-3 + SOFT, 1);
    this.br[k] = 0;
    this.bstamp[k] = -1;
    this.free[this.freeCount++] = k;
  }

  private spawnRunner(paneIndex: number, a: number, b: number, radiusMm: number): void {
    if (this.n >= MAX_RUNNERS) return;
    const i = this.n++;
    this.rp[i] = paneIndex;
    this.rx[i] = a;
    this.ry[i] = b;
    this.rvx[i] = 0;
    this.rvy[i] = 0;
    this.rr[i] = radiusMm;
    this.rseed[i] = rnd();
    this.rtx[i] = 0;
    this.rty[i] = 0;
    this.rleft[i] = 0.004 + rnd() * 0.01;
  }

  private killRunner(i: number): void {
    const j = --this.n;
    if (i === j) return;
    this.rp[i] = this.rp[j]!;
    this.rx[i] = this.rx[j]!;
    this.ry[i] = this.ry[j]!;
    this.rvx[i] = this.rvx[j]!;
    this.rvy[i] = this.rvy[j]!;
    this.rr[i] = this.rr[j]!;
    this.rseed[i] = this.rseed[j]!;
    this.rtx[i] = this.rtx[j]!;
    this.rty[i] = this.rty[j]!;
    this.rleft[i] = this.rleft[j]!;
  }

  /** Radius of an impact bead, millimetres: mostly specks, some beads, a few fat ones. */
  private impactRadius(): number {
    const r = rnd();
    const s = rnd();
    return 0.44 + 0.65 * s * s * s + 1.9 * r ** 9;
  }

  update(input: WaterInput): void {
    const dt = Math.min(input.dt, 0.05);
    this.count = 0;
    this.bstamp.fill(-1, 0, this.beads);
    const rain = Math.max(0, Math.min(1, input.rain));
    const v = Math.max(0, input.speed);
    this.wind(v, input);

    this.dry(dt, rain, v);
    this.puddles(dt, v, input);
    this.wipe(dt, rain, v, input.wiper);
    this.runners(dt, v);
    this.layDown(v, dt);
    this.impacts(dt, rain, v);
    if (input.closeA === input.closeA) {
      // Too few drops hit so small a patch between two strokes to look like rain: let more of them land there.
      const extra = poisson(rain * (80 + 3.6 * v) * dt);
      for (let k = 0; k < extra; k++) this.bead(0, input.closeA + gaussian() * 0.055, input.closeB - 0.03 + gaussian() * 0.04, 0.6 + 1.7 * rnd() * rnd());
    }
    this.film(dt, rain);
    this.release(dt);
    this.upload();
  }

  /** Beads shrink slowly in the air stream; only noticeable once the rain has stopped (tunnels). */
  private dry(dt: number, rain: number, v: number): void {
    const rate = (0.03 + 0.012 * v) * Math.max(0, 1 - rain * 12);
    if (rate <= 0) return;
    this.fadeClock += rate * dt;
    if (this.fadeClock < 0.03) return;
    const w = this.fadeClock;
    this.fadeClock = 0;
    this.push(Kind.Fade, 0, 0, 0, 0, 0, 0, w);
    for (const p of this.panes) for (let i = 0; i < p.mass.length; i++) p.mass[i]! *= 1 - w;
    const shrink = Math.cbrt(1 - w);
    for (let k = 0; k < this.beads; k++) this.br[k]! *= shrink;
  }

  /**
   * A front wheel ploughing into standing water at speed throws it over the
   * bonnet: one pulse per wheel per puddle, heavier on the side that hit.
   */
  private puddles(dt: number, v: number, input: WaterInput): void {
    this.hitAge = Math.min(60, this.hitAge + dt);
    for (let i = 0; i < 2; i++) {
      const wet = i === 0 ? input.wetLeft : input.wetRight;
      if (wet < DEEP) {
        this.ploughed[i] = 0;
        continue;
      }
      const before = this.ploughed[i]!;
      this.ploughed[i] = before + v * dt;
      if (before >= PLOUGH || this.ploughed[i]! < PLOUGH || v < SHEET_SPEED) continue;
      // The second wheel of the same puddle may join in; a new puddle has to wait.
      const same = this.hitAge < 0.3;
      if (!same && this.hitAge < PAUSE) continue;
      const strength = Math.min(1, 0.6 + (v - SHEET_SPEED) / 28);
      if (!same) this.hit[0] = this.hit[1] = 0;
      this.hit[i] = Math.max(this.hit[i]!, strength);
      this.hit[1 - i] = Math.max(this.hit[1 - i]!, strength * 0.4);
      if (!same) this.hitAge = 0;
    }
    const t = this.hitAge;
    const tear = Math.min(1, Math.max(0, (SHEET_END - t) / (SHEET_END - SHEET_HOLD)));
    const rest = t < 3.5 ? SHEET_REST * Math.exp(-Math.max(0, t - SHEET_HOLD) / SHEET_DRAIN) : 0;
    const level = Math.min(1, t / 0.045) * Math.max(tear * tear * (3 - 2 * tear), rest);
    this.sheet.left = this.hit[0]! * level;
    this.sheet.right = this.hit[1]! * level;
    this.sheet.age = t;
    // What the sheet leaves behind: fat drops, many already running.
    if (t < 0.3) {
      const p = this.panes[0];
      const drops = poisson((this.hit[0]! + this.hit[1]!) * 420 * dt);
      for (let k = 0; k < drops; k++) {
        const right = rnd() * (this.hit[0]! + this.hit[1]!) > this.hit[0]!;
        const a = (right ? p.rect.a1 : p.rect.a0) * rnd();
        const b = p.rect.b0 + rnd() * (p.rect.b1 - p.rect.b0);
        const r = 1 + 1.5 * rnd();
        if (r > 1.9) this.spawnRunner(0, a, b, r);
        else this.bead(0, a, b, r);
      }
    }
  }

  private wipe(dt: number, rain: number, v: number, wiper: number): void {
    const age = this.ageSeconds;
    for (let i = 0; i < age.length; i++) if (age[i] !== NEVER) age[i] = Math.min(60, age[i]! + dt);
    const { blades } = this;
    const from = this.lastWiper;
    const to = Math.max(0, Math.min(1, wiper));
    this.lastWiper = to;
    // A jump (first frame, respawn) must not wipe the whole screen in one go.
    if (Math.abs(to - from) > 0.5) blades.drop(to);
    else {
      blades.move(from, to, dt);
      if (Math.abs(to - from) >= 1e-5) for (let j = 0; j < 2; j++) this.stroke(j, from, to, rain, v);
    }
    this.force.a = this.pushA;
    this.force.b = this.pushB;
    this.force.spread = this.spread;
    blades.update(dt, this.force, this.leaveBlade);
  }

  private readonly force: Push = { a: 0, b: 0, spread: 0 };
  private readonly leaveBlade = (a: number, b: number, r: number, run: boolean): void => {
    if (run) {
      this.spawnRunner(0, a, b, r);
      return;
    }
    const p = this.panes[0];
    const c = this.cell(p, a, b);
    if (c >= 0 && p.mass[c]! < FULL) this.bead(0, a, b, r);
  };

  /** One blade crossed the glass from `from` to `to`: all water there is now in front of it. */
  private stroke(j: number, from: number, to: number, rain: number, v: number): void {
    const p = this.panes[0];
    const { blades, ageSeconds: age } = this;
    const w = this.spec.wipers[j]!;
    const span = w.endAngle - w.parkAngle;
    const lo = w.parkAngle + span * Math.min(from, to) - 0.004;
    const hi = w.parkAngle + span * Math.max(from, to) + 0.004;
    this.push(Kind.Wedge, 0, w.pivot[0], w.pivot[1], lo, hi, w.outer, w.inner);

    // The film of rain too fine to show, and a sheet from a puddle that no blade has met yet.
    const b0 = Math.max(0, Math.floor(Math.min(from, to) * AGE_BINS));
    const b1 = Math.min(AGE_BINS - 1, Math.floor(Math.max(from, to) * AGE_BINS));
    let since = 0;
    for (let b = b0; b <= b1; b++) {
      since = Math.max(since, age[j * AGE_BINS + b]!);
      age[j * AGE_BINS + b] = 0;
    }
    const area = Math.abs(to - from) * span * (w.outer - w.inner);
    const depth = Math.min(1.5, since) * rain * (0.02 + 0.0009 * v);
    const parts = 16;
    for (let i = 0; i < parts; i++) {
      const r = w.inner + ((w.outer - w.inner) * (i + 0.5)) / parts;
      let mm = depth;
      if (since > this.hitAge) {
        const a = w.pivot[0] + Math.cos(lo) * r;
        mm += SHEET_DEPTH * (a < 0 ? this.sheet.left : this.sheet.right);
      }
      blades.collect(j, r, (mm * 1e6 * area * r) / parts);
    }

    // Beads and running drops. `inside` gives the distance from the pivot, 0 outside the sector.
    const loX = Math.cos(lo);
    const loY = Math.sin(lo);
    const hiX = Math.cos(hi);
    const hiY = Math.sin(hi);
    const inside = (a: number, b: number): number => {
      const x = a - w.pivot[0];
      const y = b - w.pivot[1];
      if (loX * y - loY * x < 0 || hiX * y - hiY * x > 0) return 0;
      const d = Math.sqrt(x * x + y * y);
      return d > w.inner && d < w.outer ? d : 0;
    };
    // Only the cells round the sector: the box round its four corners, and its outer arc where that bulges past them.
    let a0 = Infinity;
    let a1 = -Infinity;
    let c0 = Infinity;
    let c1 = -Infinity;
    for (let q = 0; q < 6; q++) {
      const angle = lo + ((hi - lo) * (q >> 1)) / 2;
      const r = q & 1 ? w.inner : w.outer + 0.004;
      a0 = Math.min(a0, w.pivot[0] + Math.cos(angle) * r);
      a1 = Math.max(a1, w.pivot[0] + Math.cos(angle) * r);
      c0 = Math.min(c0, w.pivot[1] + Math.sin(angle) * r);
      c1 = Math.max(c1, w.pivot[1] + Math.sin(angle) * r);
    }
    const colFrom = Math.max(0, Math.floor((a0 - p.rect.a0) / CELL) - 1);
    const colTo = Math.min(p.cols - 1, Math.floor((a1 - p.rect.a0) / CELL) + 1);
    const rowFrom = Math.max(0, Math.floor((c0 - p.rect.b0) / CELL) - 1);
    const rowTo = Math.min(p.rows - 1, Math.floor((c1 - p.rect.b0) / CELL) + 1);
    for (let row = rowFrom; row <= rowTo; row++) {
      for (let c = colFrom; c <= colTo; c++) {
        const cell = row * p.cols + c;
        if (p.mass[cell]! <= 0 && p.first[cell]! < 0) continue;
        for (let k = p.first[cell]!, next = -1; k >= 0; k = next) {
          next = this.bnext[k]!;
          const r = this.br[k]!;
          const x = this.bx[k]!;
          const y = this.by[k]!;
          const d = inside(x, y);
          if (d > 0) {
            blades.collect(j, d, r * r * r * GATHER);
            this.lift(k, true);
            continue;
          }
          // The tip of the blade cuts into a bead on the edge: what is left of it pulls itself together outside.
          const dx = x - w.pivot[0];
          const dy = y - w.pivot[1];
          const far = hypot2(dx, dy);
          if (far < w.outer || far > w.outer + r * 1e-3 || loX * dy - loY * dx < 0 || hiX * dy - hiY * dx > 0) continue;
          this.lift(k);
          this.trimmed[this.trims++] = w.pivot[0] + (dx * (w.outer + r * 0.95e-3)) / far;
          this.trimmed[this.trims++] = w.pivot[1] + (dy * (w.outer + r * 0.95e-3)) / far;
          this.trimmed[this.trims++] = r * 0.85;
          if (this.trims >= this.trimmed.length) this.trims = 0;
        }
        const d = inside(p.rect.a0 + (c + 0.5) * CELL, p.rect.b0 + (row + 0.5) * CELL);
        if (d <= 0) continue;
        blades.collect(j, d, p.mass[cell]! * GATHER);
        p.mass[cell] = 0;
      }
    }
    for (let q = 0; q < this.trims; q += 3) this.bead(0, this.trimmed[q]!, this.trimmed[q + 1]!, this.trimmed[q + 2]!);
    this.trims = 0;
    for (let i = this.n - 1; i >= 0; i--) {
      if (this.rp[i] !== 0) continue;
      const d = inside(this.rx[i]!, this.ry[i]!);
      if (d <= 0) continue;
      blades.collect(j, d, this.rr[i]! ** 3 * GATHER);
      this.killRunner(i);
    }
    blades.crossed(j, inside);
  }

  /**
   * The glass behind a blade is not dry. The film it leaves lies in arcs and breaks up into small beads, sooner
   * and more of them the harder it rains; most where the rubber is nicked.
   */
  private film(dt: number, rain: number): void {
    const tries = poisson((250 + 1500 * rain) * dt);
    const from = 0.32 - 0.2 * rain;
    for (let i = 0; i < tries; i++) {
      const j = rnd() < 0.5 ? 0 : 1;
      const share = rnd();
      const age = this.ageSeconds[j * AGE_BINS + Math.min(AGE_BINS - 1, Math.floor(share * AGE_BINS))]!;
      if (age < from || age > from + 0.8) continue;
      const w = this.spec.wipers[j]!;
      const nick = rnd() < 0.42;
      const lines = nick ? NICKS[j]! : STREAKS;
      const at = lines[Math.floor(rnd() * lines.length)]! + gaussian() * (nick ? 0.0015 : 0.008);
      const r = w.inner + (w.outer - w.inner) * at;
      const angle = w.parkAngle + (w.endAngle - w.parkAngle) * share;
      this.bead(0, w.pivot[0] + Math.cos(angle) * r, w.pivot[1] + Math.sin(angle) * r, nick ? 0.5 + 0.45 * rnd() : 0.4 + 0.35 * rnd());
    }
  }

  /** Force per mass on a bead in the middle of the windscreen, m/s^2: to the right and up the glass. */
  private pushA = 0;
  private pushB = 0;
  /** The part of the up-glass push that the pillars turn outwards. */
  private spread = 0;

  private wind(v: number, input: WaterInput): void {
    const weight = 9.81 * Math.sin(this.spec.rake);
    const through = hypot2(v, input.sideways);
    // Drag on a bead relative to its weight: equal at about 16 m/s, growing with the square.
    const drag = (weight * through) / (16 * 16);
    // Sliding right means the air comes from the right and drives the water left; so does a right-hand bend.
    this.pushA = -drag * input.sideways * 1.5 - input.lateral * 0.9;
    this.pushB = drag * v - weight;
    this.spread = drag * v * 0.55;
  }

  private runners(dt: number, v: number): void {
    const k = 1 - Math.exp(-dt * 14);
    for (let i = this.n - 1; i >= 0; i--) {
      const pi = this.rp[i]!;
      const p = this.panes[pi]!;
      let r = this.rr[i]!;
      let fa: number;
      let fb: number;
      if (pi === 0) {
        // Up the slope and outwards from the middle; gravity down the slope.
        fa = this.pushA + this.spread * (this.rx[i]! / 0.7);
        fb = this.pushB;
      } else {
        fa = 9.81 * (v / 21) * (v / 21);
        fb = -9.81 * 0.95;
      }
      const f = hypot2(fa, fb) + 1e-6;
      // Mobility grows quickly with size: small drops hang on, big ones run.
      const hold = 7.5 / (r * r);
      const drive = Math.max(0, f - hold);
      // The path is never smooth: the contact line sticks and slips.
      const s = this.rseed[i]!;
      const along = this.rx[i]! * 190 + this.ry[i]! * 230 + s * 97;
      const stick = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(along) * Math.sin(along * 0.37 + s * 31));
      const mobility = 0.011 * r * r * (pi === 0 ? 1 : 0.6);
      const sway = Math.sin(this.ry[i]! * 95 + s * 50) * 0.35 + Math.sin(this.rx[i]! * 140 + this.ry[i]! * 210 + s * 80) * 0.25;
      const dirA = fa / f;
      const dirB = fb / f;
      const speed = Math.min(1.1, drive * mobility * stick);
      const ta = (dirA - dirB * sway) * speed;
      const tb = (dirB + dirA * sway) * speed;
      this.rvx[i]! += (ta - this.rvx[i]!) * k;
      this.rvy[i]! += (tb - this.rvy[i]!) * k;
      const x0 = this.rx[i]!;
      const y0 = this.ry[i]!;
      const x1 = x0 + this.rvx[i]! * dt;
      const y1 = y0 + this.rvy[i]! * dt;
      const step = hypot2(x1 - x0, y1 - y0);

      // Swallow what lies in the way.
      const ci = this.cell(p, x1, y1);
      if (ci >= 0 && step > 0) {
        const gain = p.mass[ci]! * Math.min(1, (step * r * 2.4e-3) / (CELL * CELL));
        p.mass[ci]! -= gain;
        r = Math.cbrt(r * r * r + gain);
      }
      // Beads it touches become part of it.
      for (let hits = 0; hits < 4; hits++) {
        const k = this.touching(pi, x1, y1, r);
        if (k < 0) break;
        r = Math.cbrt(r * r * r + this.br[k]! ** 3 * 0.85);
        this.lift(k);
      }
      // Leave some behind.
      r = Math.cbrt(Math.max(0.05, r * r * r - step * 55 * (0.4 + r * r * 0.25)));
      r = Math.min(r, LARGEST);

      // Erase the previous outline, then the ground covered since.
      const pad = r * 1.18e-3 + SOFT;
      this.push(Kind.Erase, pi, x1, y1, x0 - x1 + this.rtx[i]!, y0 - y1 + this.rty[i]!, pad, 1);

      this.rleft[i]! -= step;
      if (this.rleft[i]! <= 0 && step > 0) {
        this.rleft[i] = 0.003 + rnd() * rnd() * 0.022;
        const inv = 1 / step;
        const tx = (x0 - x1) * inv;
        const ty = (y0 - y1) * inv;
        const back = r * 1e-3 * (1.6 + rnd()) + hypot2(this.rtx[i]!, this.rty[i]!);
        this.bead(pi, x1 + tx * back + gaussian() * 2e-4, y1 + ty * back + gaussian() * 2e-4, Math.max(0.35, r * (0.16 + 0.26 * rnd())));
      }

      this.rx[i] = x1;
      this.ry[i] = y1;
      this.rr[i] = r;
      if (ci < 0) {
        this.killRunner(i);
        continue;
      }
      const vNow = hypot2(this.rvx[i]!, this.rvy[i]!);
      if (r < 0.95 || (drive <= 0 && vNow < 0.002)) {
        this.bead(pi, x1, y1, r);
        this.killRunner(i);
        continue;
      }
      // Longer tails when moving fast.
      const tail = Math.min(0.016, r * 1e-3 * (1.4 + vNow * 12));
      const inv = vNow > 1e-4 ? tail / vNow : 0;
      this.rtx[i] = -this.rvx[i]! * inv;
      this.rty[i] = -this.rvy[i]! * inv;
      this.push(Kind.Runner, pi, x1, y1, this.rtx[i]!, this.rty[i]!, r * 1e-3, 1, s);
    }
  }

  private impacts(dt: number, rain: number, v: number): void {
    if (rain <= 0.001) return;
    const perArea = rain * (240 + 22 * v) * BEADS;
    for (let pi = 0; pi < 3; pi++) {
      const p = this.panes[pi]!;
      const w = p.rect.a1 - p.rect.a0;
      const h = p.rect.b1 - p.rect.b0;
      const share = pi === 0 ? 1 : 0.3 / (1 + v * 0.05);
      const hits = poisson(perArea * w * h * share * dt);
      for (let k = 0; k < hits; k++) {
        const a = p.rect.a0 + rnd() * w;
        const b = p.rect.b0 + rnd() * h;
        const c = this.cell(p, a, b);
        // On clean patches the water spreads out flat and leaves no bead.
        if (rnd() > 0.15 + 1.1 * p.hold[c]!) continue;
        const r = this.impactRadius();
        // A cell that is full lets go of its water instead of filling up with overlapping circles.
        const full = p.mass[c]! / FULL;
        if (full > 1 && rnd() < 0.15 / BEADS) this.loosen(pi, c);
        else if (full < 1.3) {
          this.bead(pi, a, b, r);
          // A big drop bursts: a loose family of specks round it, thrown up the glass by the wind.
          if (r > 1.05) {
            for (let n = 2 + Math.floor(rnd() * 5); n > 0; n--) {
              const turn = rnd() * 6.2832;
              const far = (2.5 + 9 * rnd()) * 1e-3;
              this.bead(pi, a + Math.cos(turn) * far, b + Math.sin(turn) * far + 0.002, 0.4 + 0.35 * rnd());
            }
          }
        }
      }
      // Fine spray: many specks at once, stamped as one patch.
      const spray = poisson((perArea / BEADS) * w * h * share * dt * 0.22);
      for (let k = 0; k < spray; k++) {
        this.push(Kind.Mist, pi, p.rect.a0 + rnd() * w, p.rect.b0 + rnd() * h, 0, 0, 0.035, 0.02);
      }
    }
  }

  /** Resting beads that have become too heavy, or that the wind now pushes hard enough, start to run. */
  private release(dt: number): void {
    const tries = Math.min(this.beads, Math.ceil(this.beads * dt * 4));
    for (let i = 0; i < tries && this.n < MAX_LOOSE; i++) {
      const k = this.turn++ % this.beads;
      if (this.br[k]! > 0 && this.tooHeavy(this.bp[k]!, this.br[k]!, this.bseed[k]!)) this.letGo(k);
    }
  }

  /** The biggest bead in a cell that is full of water starts to run. */
  private loosen(paneIndex: number, cell: number): void {
    const p = this.panes[paneIndex]!;
    let most = -1;
    for (let k = p.first[cell]!; k >= 0; k = this.bnext[k]!) if (most < 0 || this.br[k]! > this.br[most]!) most = k;
    if (most < 0 || this.n >= MAX_LOOSE) return;
    this.br[most] = Math.max(this.br[most]!, 1.6);
    this.letGo(most);
    p.mass[cell]! *= 0.6;
  }

  private letGo(k: number): void {
    const r = this.br[k]!;
    const x = this.bx[k]!;
    const y = this.by[k]!;
    const pi = this.bp[k]!;
    this.lift(k);
    this.spawnRunner(pi, x, y, r);
  }

  private upload(): void {
    // Sorted by layer; within one they stay in the order they came.
    const a = this.buffer0.array as Float32Array;
    const b = this.buffer1.array as Float32Array;
    const { data: d, next, count } = this;
    next.fill(0);
    for (let i = 0; i < count; i++) {
      const kind = d[i * FLOATS + 5]! % 10;
      if (kind !== NOTHING) next[LAYER[kind]! + 1]!++;
    }
    for (let layer = 0; layer < LAYERS; layer++) next[layer + 1]! += next[layer]!;
    for (let i = 0; i < count; i++) {
      const s = i * FLOATS;
      const kind = d[s + 5]! % 10;
      if (kind === NOTHING) continue;
      const q = next[LAYER[kind]!]!++ * 4;
      a[q] = d[s]!;
      a[q + 1] = d[s + 1]!;
      a[q + 2] = d[s + 2]!;
      a[q + 3] = d[s + 3]!;
      b[q] = d[s + 4]!;
      b[q + 1] = d[s + 5]!;
      b[q + 2] = d[s + 6]!;
      b[q + 3] = d[s + 7]!;
    }
    this.geometry.instanceCount = next[LAYERS]!;
    if (this.count > 0) {
      this.buffer0.clearUpdateRanges();
      this.buffer0.addUpdateRange(0, this.count * 4);
      this.buffer0.needsUpdate = true;
      this.buffer1.clearUpdateRanges();
      this.buffer1.addUpdateRange(0, this.count * 4);
      this.buffer1.needsUpdate = true;
    }
    if (putHalves(this.age.image.data as Uint16Array, this.ageSeconds) || this.age.version === 0) this.age.needsUpdate = true;
    this.blades.upload();
  }

  /** Glass that has stood in the rain with the wipers off: every part of it covered. */
  soak(): void {
    this.reset();
    this.toSoak = SOAK_BEADS;
    this.soaked = 1;
  }

  private layDown(v: number, dt: number): void {
    // The air stream dries what the blades never reach; a parked car stays drowned.
    this.soaked *= Math.exp(-dt * v * 0.006);
    if (this.toSoak <= 0) return;
    const n = Math.min(this.toSoak, 1100);
    this.toSoak -= n;
    for (let k = 0; k < n; k++) {
      const pi = k % 8 === 0 ? 1 : k % 8 === 1 ? 2 : 0;
      const { rect } = this.panes[pi]!;
      const a = rect.a0 + rnd() * (rect.a1 - rect.a0);
      const b = rect.b0 + rnd() * (rect.b1 - rect.b0);
      // Beads that have had minutes to grow and join are bigger than fresh ones.
      this.bead(pi, a, b, this.impactRadius() + 0.9 * rnd() * rnd());
      if (k % 12 === 0) this.push(Kind.Mist, pi, a, b, 0, 0, 0.035, 0.12);
    }
  }

  /**
   * A cut in the footage (restart, respawn, other camera): the normal driving state. The beads stay
   * where they are; a puddle hit does not carry over, nor does the parked, soaked look, which belongs
   * to the opening alone. Before the first stroke of the wipers this is still the opening.
   */
  cut(): void {
    this.hitAge = 60;
    this.hit.fill(0);
    this.ploughed.fill(0);
    if (this.ageSeconds.some((a) => a !== NEVER)) this.soaked = 0;
  }

  /** Dry glass, no history. */
  reset(): void {
    this.n = 0;
    this.toSoak = 0;
    this.soaked = 0;
    this.hitAge = 60;
    this.hit.fill(0);
    this.cleared = false;
    this.ageSeconds.fill(NEVER);
    for (const p of this.panes) {
      p.mass.fill(0);
      p.first.fill(-1);
    }
    this.beads = this.freeCount = 0;
    this.br.fill(0);
    this.blades.clear();
  }

  /** Throws a sheet of water over the glass, as if the front wheels had hit a puddle; strength per side, 0..1. */
  splash(left: number, right: number): void {
    this.hitAge = 0;
    this.hit[0] = left;
    this.hit[1] = right;
  }

  // -------------------------------------------------------------------------
  // Drawing the changes into the map
  // -------------------------------------------------------------------------

  /** Expects renderer state to be saved and restored by the caller. */
  render(renderer: WebGPURenderer, camera: Parameters<WebGPURenderer['render']>[1]): void {
    if (this.count === 0 && this.cleared) return;
    renderer.setRenderTarget(this.target);
    if (!this.cleared) {
      renderer.setClearColor(0x808000, 1);
      renderer.autoClear = true;
      this.cleared = true;
    } else {
      renderer.autoClear = false;
    }
    renderer.render(this.mesh, camera);
  }

  get stamps(): number {
    return this.count;
  }

  get running(): number {
    return this.n;
  }

  /** Beads remembered one by one. */
  get resting(): number {
    return this.beads - this.freeCount;
  }

  dispose(): void {
    this.target.dispose();
    this.age.dispose();
    this.blades.dispose();
    this.geometry.dispose();
    (this.mesh.material as NodeMaterial).dispose();
  }
}

/**
 * One material for every kind of stamp. Premultiplied "over" blending: the
 * alpha is how much of the old content is replaced, so erasing is stamping
 * flat, dry glass.
 */
function createStampMaterial(rects: [PaneRect, PaneRect, PaneRect]): NodeMaterial {
  const m = new NodeMaterial();
  m.name = 'water stamps';
  m.transparent = true;
  m.side = DoubleSide;
  // Every stamp is flat and seen from one side or the other: one draw, not one for each side.
  m.forceSinglePass = true;
  m.depthTest = false;
  m.depthWrite = false;
  m.fog = false;
  m.blending = CustomBlending;
  m.blendEquation = AddEquation;
  m.blendSrc = OneFactor;
  m.blendDst = OneMinusSrcAlphaFactor;

  const a = attribute<'vec4'>('stampA', 'vec4');
  const b = attribute<'vec4'>('stampB', 'vec4');
  const corner = attribute<'vec3'>('position', 'vec3').xy;
  const paneIndex = b.y.div(10).floor();
  const kind = b.y.sub(paneIndex.mul(10)).round();

  const pick = (f: (r: PaneRect) => [number, number]): Node<'vec2'> =>
    paneIndex.lessThan(0.5).select(vec2(...f(rects[0])), paneIndex.lessThan(1.5).select(vec2(...f(rects[1])), vec2(...f(rects[2])))) as unknown as Node<'vec2'>;
  const off = pick((r) => [r.offU, r.offV]);
  const scale = pick((r) => [r.scaleU, r.scaleV]);

  /** Local coordinates in metres: x along the stamp's axis (0 at the head), y across it. */
  const localV = varying(vec2(0), 'vWaterLocal');
  const paneV = varying(vec2(0), 'vWaterPane');

  m.vertexNode = Fn(() => {
    const ab = vec2(0).toVar();
    const local = vec2(0).toVar();
    const len = a.zw.length().toVar();
    const dir = len.greaterThan(1e-6).select(a.zw.div(len.max(1e-6)), vec2(1, 0)).toVar();
    const pad = b.x.mul(1.35).add(SOFT * 1.3);
    If(kind.equal(Kind.Wedge), () => {
      const th = corner.x.greaterThan(0).select(a.w, a.z);
      const r = corner.y.greaterThan(0).select(b.x, b.w);
      ab.assign(a.xy.add(vec2(th.cos(), th.sin()).mul(r)));
    })
      .ElseIf(kind.equal(Kind.Bead).or(kind.equal(Kind.Mist)), () => {
        local.assign(corner.mul(pad));
        ab.assign(a.xy.add(local));
      })
      .Else(() => {
        const x = corner.x.greaterThan(0).select(len.add(pad), pad.negate());
        const y = corner.y.mul(pad);
        local.assign(vec2(x, y));
        ab.assign(a.xy.add(dir.mul(x)).add(vec2(dir.y.negate(), dir.x).mul(y)));
      });
    localV.assign(local);
    paneV.assign(ab);
    const uv = off.add(ab.mul(scale));
    const clip = vec2(uv.x.mul(2).sub(1), uv.y.mul(-2).add(1));
    return kind.equal(Kind.Fade).select(vec4(corner, 0, 1), vec4(clip, 0, 1));
  })();

  const info = varying(b, 'vWaterInfo');
  const kindV = varying(kind, 'vWaterKind');
  const lenV = varying(a.zw.length(), 'vWaterLen');
  const dirV = varying(a.zw, 'vWaterDir');
  const lo = varying(pick((r) => [r.a0, r.b0]), 'vWaterLo');
  const hi = varying(pick((r) => [r.a1, r.b1]), 'vWaterHi');

  m.fragmentNode = Fn(() => {
    const seed = info.z;
    const radius = info.x;
    const slope = vec2(0).toVar();
    const amount = float(0).toVar();
    const w = float(0).toVar();
    const k = kindV.round().toVar();

    // Do not draw into the neighbouring pane.
    const fade = k.lessThan(0.5);
    Discard(fade.not().and(paneV.x.lessThan(lo.x).or(paneV.x.greaterThan(hi.x)).or(paneV.y.lessThan(lo.y)).or(paneV.y.greaterThan(hi.y))));

    If(fade, () => {
      w.assign(info.w);
    })
      .ElseIf(k.lessThan(1.5), () => {
        w.assign(1);
      })
      .ElseIf(k.lessThan(2.5), () => {
        // Capsule from the head (0) back to lenV.
        const x = localV.x.sub(localV.x.clamp(0, lenV));
        const d = vec2(x, localV.y).length();
        w.assign(d.smoothstep(radius.add(0.0007), radius).mul(info.w));
      })
      .ElseIf(k.lessThan(3.5), () => {
        // Resting bead: a flattened, slightly irregular cap.
        const q = localV.div(radius).toVar();
        const rr = q.length().toVar();
        const e = q.div(rr.max(1e-3)).toVar();
        const c2 = e.x.mul(e.x).sub(e.y.mul(e.y));
        const s2 = e.x.mul(e.y).mul(2);
        const c3 = e.x.mul(e.x.mul(e.x).mul(4).sub(3));
        const s3 = e.y.mul(float(3).sub(e.y.mul(e.y).mul(4)));
        const big = radius.mul(1e3).smoothstep(0.7, 2.2).toVar();
        const ph = seed.mul(6.2831);
        const ph2 = seed.mul(417.3);
        const edge = float(1)
          .add(c2.mul(ph.cos()).add(s2.mul(ph.sin())).mul(big.mul(0.13).add(0.03)))
          .add(c3.mul(ph2.cos()).add(s3.mul(ph2.sin())).mul(big.mul(0.1).add(0.015)));
        const rho = rr.div(edge).toVar();
        const wide = float(SOFT).div(radius).toVar();
        const peak = radius.div(radius.add(SOFT * 0.45)).toVar();
        w.assign(rho.smoothstep(wide.add(1), wide.negate().add(1).max(0.1)).mul(peak.mul(peak)));
        // Big beads are flat in the middle and steep at the rim; small ones are round.
        const s = rho.mul(rho.mul(rho).mul(big.mul(0.6)).add(big.mul(-0.6).add(1)));
        slope.assign(e.mul(s.min(1)));
        // Beads differ in how steep they stand, and so in how much of a lamp's light they send this way.
        amount.assign(rho.mul(rho).oneMinus().max(0).mul(0.5).add(0.5).mul(seed.mul(91.7).fract().mul(0.6).add(0.4)));
      })
      .ElseIf(k.lessThan(4.5), () => {
        // Running drop: round head, tapering wavy tail.
        const along = localV.x.div(lenV.max(1e-5)).clamp(0, 1).toVar();
        const wave = localV.x.mul(1500).add(seed.mul(60)).sin().mul(0.12).add(localV.x.mul(640).add(seed.mul(20)).sin().mul(0.14));
        const width = radius.mul(along.oneMinus().pow(1.6).mul(0.8).add(0.2)).mul(wave.mul(along).add(1)).toVar();
        const x = localV.x.min(0);
        const q = vec2(x.div(radius), localV.y.div(width)).toVar();
        const rho = q.length().toVar();
        const wide = float(SOFT).div(width.max(SOFT)).toVar();
        const peak = width.div(width.add(SOFT * 0.45)).toVar();
        w.assign(rho.smoothstep(wide.add(1), wide.negate().add(1).max(0.1)).mul(along.smoothstep(1, 0.25)).mul(peak));
        const d = dirV.div(lenV.max(1e-6)).toVar();
        const s = rho.mul(rho.mul(rho).mul(0.4).add(0.6)).min(1);
        const e = q.div(rho.max(1e-3)).mul(s).toVar();
        slope.assign(d.mul(e.x).add(vec2(d.y.negate(), d.x).mul(e.y)));
        amount.assign(rho.mul(rho).oneMinus().max(0).mul(0.5).add(0.5));
      })
      .Else(() => {
        // Fine spray: a grid of 2.1 mm cells, a few of which hold a speck.
        const g = localV.div(0.0021).toVar();
        const id = g.floor().toVar();
        const h = id.x.add(200).add(id.y.add(200).mul(400)).add(seed.mul(9973).floor().mul(7)).toVar();
        const r0 = hash(h).toVar();
        const r1 = hash(h.add(177013));
        const r2 = hash(h.add(500009));
        const size = r2.mul(0.2).add(0.17).toVar();
        const q = g.sub(id).sub(vec2(r1, r2).mul(0.5).add(0.25)).div(size).toVar();
        const rho = q.length().toVar();
        const round = localV.length().smoothstep(radius, radius.mul(0.5));
        w.assign(rho.smoothstep(1.5, 0).mul(0.6).mul(r0.lessThan(info.w.mul(round)).select(1, 0)));
        slope.assign(q.mul(0.8).clamp(-1, 1));
        amount.assign(0.6);
      });

    Discard(w.lessThan(0.004));
    const n = slope.mul(127).add(128).div(255);
    return vec4(vec4(n, amount, 1).mul(w).xyz, w);
  })();
  return m;
}
