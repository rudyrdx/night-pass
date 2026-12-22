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
import { ATLAS_HEIGHT, ATLAS_WIDTH, type GlassSpec, type PaneRect } from './glass';

const MAX_STAMPS = 1536;
const FLOATS = 8;
const MAX_RUNNERS = 110;
const SOAK_BEADS = 9000;
const CELL = 0.02;
/** Impacts that leave a bead, as a multiple of the drops big enough to count as rain: most are fine specks. */
const BEADS = 18;
/** Water a cell of the glass can hold as separate beads before it starts to run, in units of a 1 mm bead. */
const FULL = 26;

/**
 * The glass is half a metre from a lens focused on the road, so drops are out of
 * focus. Every outline is widened by this much (metres) and fades over it.
 */
const SOFT = 0.0009;

const enum Kind {
  Fade = 0,
  Wedge = 1,
  Erase = 2,
  Bead = 3,
  Runner = 4,
  Mist = 5,
}

/** Bins of "seconds since the blade passed" per wiper, across its sweep. */
export const AGE_BINS = 256;
/** Stored instead of an age where no blade has passed yet. */
export const NEVER = 1000;

/** Small fast generator; the water never needs to be reproducible, only cheap. */
let seedState = 0x2545f491;
function rnd(): number {
  seedState ^= seedState << 13;
  seedState ^= seedState >>> 17;
  seedState ^= seedState << 5;
  return (seedState >>> 0) / 4294967296;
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
  /** Water lying in each cell, in units of "a 1 mm radius bead" (radius cubed). */
  mass: Float32Array;
  /** How well beads hold on each cell, 0..1: old wax and grease make water gather in patches. */
  hold: Float32Array;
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

export class GlassWater {
  readonly target: RenderTarget;
  readonly age: DataTexture;
  private readonly ageSeconds = new Float32Array(AGE_BINS * 2).fill(NEVER);
  private readonly panes: [PaneState, PaneState, PaneState];
  private readonly data = new Float32Array(MAX_STAMPS * FLOATS);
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
  /** Water the blades are pushing ahead of them, per wiper. */
  private readonly pushed = [0, 0];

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
      return { rect, cols, rows, mass: new Float32Array(cols * rows), hold: patches(cols, rows) };
    };
    this.panes = [make(rects[0]), make(rects[1]), make(rects[2])];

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

  private bead(paneIndex: number, a: number, b: number, radiusMm: number, stretch = 0): void {
    const p = this.panes[paneIndex]!;
    const i = this.cell(p, a, b);
    if (i < 0) return;
    p.mass[i]! += radiusMm * radiusMm * radiusMm;
    this.push(Kind.Bead, paneIndex, a, b, stretch, 0, radiusMm * 1e-3, 1);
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
    const rain = Math.max(0, Math.min(1, input.rain));
    const v = Math.max(0, input.speed);
    this.wind(v, input);

    this.dry(dt, rain, v);
    this.puddles(dt, v, input);
    this.wipe(dt, input.wiper);
    this.runners(dt, v);
    this.layDown(v, dt);
    this.impacts(dt, rain, v);
    if (input.closeA === input.closeA) {
      // Too few drops hit so small a patch between two strokes to look like rain: let more of them land there.
      const extra = poisson(rain * (80 + 3.6 * v) * dt);
      for (let k = 0; k < extra; k++) this.bead(0, input.closeA + gaussian() * 0.055, input.closeB - 0.03 + gaussian() * 0.04, 0.6 + 1.7 * rnd() * rnd());
    }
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
    const level = Math.min(1, t / 0.045) * tear * tear * (3 - 2 * tear);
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

  private wipe(dt: number, wiper: number): void {
    const age = this.ageSeconds;
    for (let i = 0; i < age.length; i++) if (age[i] !== NEVER) age[i] = Math.min(60, age[i]! + dt);
    const from = this.lastWiper;
    const to = Math.max(0, Math.min(1, wiper));
    this.lastWiper = to;
    if (Math.abs(to - from) < 1e-5) return;
    const p = this.panes[0];
    // A jump (first frame, respawn) must not wipe the whole screen in one go.
    const jump = Math.abs(to - from) > 0.5;
    for (let j = 0; j < 2; j++) {
      if (jump) break;
      const w = this.spec.wipers[j]!;
      const span = w.endAngle - w.parkAngle;
      const t0 = w.parkAngle + span * from;
      const t1 = w.parkAngle + span * to;
      const lo = Math.min(t0, t1) - 0.004;
      const hi = Math.max(t0, t1) + 0.004;
      this.push(Kind.Wedge, 0, w.pivot[0], w.pivot[1], lo, hi, w.outer, w.inner);

      const b0 = Math.max(0, Math.floor(Math.min(from, to) * AGE_BINS));
      const b1 = Math.min(AGE_BINS - 1, Math.floor(Math.max(from, to) * AGE_BINS));
      for (let b = b0; b <= b1; b++) age[j * AGE_BINS + b] = 0;

      // Take the water out of the simulation and carry it along the blade.
      let taken = 0;
      for (let r = 0; r < p.rows; r++) {
        for (let c = 0; c < p.cols; c++) {
          const k = r * p.cols + c;
          if (p.mass[k]! <= 0) continue;
          const x = p.rect.a0 + (c + 0.5) * CELL - w.pivot[0];
          const y = p.rect.b0 + (r + 0.5) * CELL - w.pivot[1];
          const d2 = x * x + y * y;
          if (d2 < w.inner * w.inner || d2 > w.outer * w.outer) continue;
          const th = Math.atan2(y, x);
          if (th < lo - 0.02 || th > hi + 0.02) continue;
          taken += p.mass[k]!;
          p.mass[k] = 0;
        }
      }
      for (let i = this.n - 1; i >= 0; i--) {
        if (this.rp[i] !== 0) continue;
        const x = this.rx[i]! - w.pivot[0];
        const y = this.ry[i]! - w.pivot[1];
        const d2 = x * x + y * y;
        const th = Math.atan2(y, x);
        if (d2 > w.inner * w.inner && d2 < w.outer * w.outer && th > lo - 0.02 && th < hi + 0.02) {
          taken += this.rr[i]! ** 3;
          this.killRunner(i);
        }
      }
      this.pushed[j]! += taken;

      const cos = Math.cos(t1);
      const sin = Math.sin(t1);
      // Water squeezed out past the tip of the blade: a broken line of drops along the outer arc.
      let spill = this.pushed[j]! * 0.05;
      this.pushed[j]! -= spill;
      while (spill > 0.8 && rnd() < 0.9) {
        const r = Math.min(1.5, 0.5 + rnd() * rnd() * Math.cbrt(spill));
        const away = 0.002 + 0.034 * rnd() * rnd();
        const back = t1 + (rnd() - 0.5) * Math.abs(t1 - t0);
        const x = w.pivot[0] + Math.cos(back) * (w.outer + away);
        const y = w.pivot[1] + Math.sin(back) * (w.outer + away);
        // Uneven, with gaps: a string of equal drops along the arc looks like fairy lights. The rest runs off.
        const c = this.cell(p, x, y);
        if (c >= 0 && p.mass[c]! < FULL * 0.5 && rnd() < p.hold[c]!) this.bead(0, x, y, r);
        spill -= 1.5;
      }
      // The rubber never cleans perfectly: a few specks are left behind.
      if (rnd() < 0.5) {
        const at = w.inner + rnd() * (w.outer - w.inner);
        this.bead(0, w.pivot[0] + Math.cos(t0) * at, w.pivot[1] + Math.sin(t0) * at, 0.45 + rnd() * 0.3);
      }
      // End of the stroke: the ridge of water stays where the blade turned round.
      const turned = to >= 0.985 || to <= 0.015;
      if (turned && this.pushed[j]! > 1) {
        let left = this.pushed[j]!;
        this.pushed[j] = 0;
        const beyond = to > 0.5 ? 0.012 : -0.012;
        for (let k = 0; k < 90 && left > 0; k++) {
          const at = w.inner + rnd() * (w.outer - w.inner);
          const r = Math.min(2.3, 0.7 + 0.9 * rnd() + Math.cbrt(left / 90) * 0.5);
          // The same bow as in the shader, so the ridge lies along the edge that is drawn.
          const u = (at - w.inner) / (w.outer - w.inner);
          const o = to > 0.5 ? -(u * (1 - u) * 0.07) + beyond * (rnd() - 0.2) : beyond * (0.3 + rnd());
          const x = w.pivot[0] + cos * at - sin * o;
          const y = w.pivot[1] + sin * at + cos * o;
          if (r > 1.7 && rnd() < 0.5) this.spawnRunner(0, x, y, r);
          else this.bead(0, x, y, r);
          left -= r * r * r;
        }
      }
    }
  }

  /** Force per mass on a bead in the middle of the windscreen, m/s^2: to the right and up the glass. */
  private pushA = 0;
  private pushB = 0;
  /** The part of the up-glass push that the pillars turn outwards. */
  private spread = 0;

  private wind(v: number, input: WaterInput): void {
    const weight = 9.81 * Math.sin(this.spec.rake);
    const through = Math.hypot(v, input.sideways);
    // Drag on a bead relative to its weight: equal at about 16 m/s, growing with the square.
    const drag = (weight * through) / (16 * 16);
    // Sliding right means the air comes from the right and drives the water left; so does a right-hand bend.
    this.pushA = -drag * input.sideways * 1.5 - input.lateral * 0.9;
    this.pushB = drag * v - weight;
    this.spread = drag * v * 0.55;
  }

  private runners(dt: number, v: number): void {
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
      const f = Math.hypot(fa, fb) + 1e-6;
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
      const k = 1 - Math.exp(-dt * 14);
      this.rvx[i]! += (ta - this.rvx[i]!) * k;
      this.rvy[i]! += (tb - this.rvy[i]!) * k;
      const x0 = this.rx[i]!;
      const y0 = this.ry[i]!;
      const x1 = x0 + this.rvx[i]! * dt;
      const y1 = y0 + this.rvy[i]! * dt;
      const step = Math.hypot(x1 - x0, y1 - y0);

      // Swallow what lies in the way.
      const ci = this.cell(p, x1, y1);
      if (ci >= 0 && step > 0) {
        const gain = p.mass[ci]! * Math.min(1, (step * r * 2.4e-3) / (CELL * CELL));
        p.mass[ci]! -= gain;
        r = Math.cbrt(r * r * r + gain);
      }
      // Leave some behind.
      r = Math.cbrt(Math.max(0.05, r * r * r - step * 55 * (0.4 + r * r * 0.25)));
      r = Math.min(r, 3.1);

      // Erase the previous outline, then the ground covered since.
      const pad = r * 1.18e-3 + SOFT;
      this.push(Kind.Erase, pi, x1, y1, x0 - x1 + this.rtx[i]!, y0 - y1 + this.rty[i]!, pad, 1);

      this.rleft[i]! -= step;
      if (this.rleft[i]! <= 0 && step > 0) {
        this.rleft[i] = 0.003 + rnd() * rnd() * 0.022;
        const inv = 1 / step;
        const tx = (x0 - x1) * inv;
        const ty = (y0 - y1) * inv;
        const back = r * 1e-3 * (1.6 + rnd()) + Math.hypot(this.rtx[i]!, this.rty[i]!);
        this.bead(pi, x1 + tx * back + gaussian() * 2e-4, y1 + ty * back + gaussian() * 2e-4, Math.max(0.35, r * (0.16 + 0.26 * rnd())));
      }

      this.rx[i] = x1;
      this.ry[i] = y1;
      this.rr[i] = r;
      if (ci < 0) {
        this.killRunner(i);
        continue;
      }
      const vNow = Math.hypot(this.rvx[i]!, this.rvy[i]!);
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
        if (full > 1 && rnd() < 0.15 / BEADS) {
          this.spawnRunner(pi, a, b, Math.min(2.8, 1.5 + r * 0.6));
          p.mass[c]! *= 0.6;
        } else if (full < 1.3) {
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

  /** Resting water that has become too heavy, or that the wind now pushes hard enough, starts to run. */
  private release(dt: number): void {
    const net = Math.hypot(this.pushA, this.pushB);
    for (let pi = 0; pi < 3; pi++) {
      const p = this.panes[pi]!;
      const force = pi === 0 ? net : 9.81;
      const tries = poisson(p.mass.length * dt * (pi === 0 ? 0.14 : 0.1));
      for (let k = 0; k < tries; k++) {
        const i = Math.floor(rnd() * p.mass.length);
        const m = p.mass[i]!;
        const r = Math.cbrt(m * 0.45);
        if (r < 1.1 || force * r * r < 11 + rnd() * 12) continue;
        const a = p.rect.a0 + ((i % p.cols) + rnd()) * CELL;
        const b = p.rect.b0 + (Math.floor(i / p.cols) + rnd()) * CELL;
        this.spawnRunner(pi, a, b, Math.min(2.6, r));
        p.mass[i] = m * 0.5;
      }
    }
  }

  private upload(): void {
    // Beads must land on top of what was erased this frame, so sort by kind (stable, few hundred items).
    const a = this.buffer0.array as Float32Array;
    const b = this.buffer1.array as Float32Array;
    const d = this.data;
    let o = 0;
    for (let kind = 0; kind <= Kind.Mist; kind++) {
      const k = kind === Kind.Bead ? Kind.Mist : kind === Kind.Runner ? Kind.Bead : kind === Kind.Mist ? Kind.Runner : kind;
      for (let i = 0; i < this.count; i++) {
        const s = i * FLOATS;
        if (d[s + 5]! % 10 !== k) continue;
        const q = o++ * 4;
        a[q] = d[s]!;
        a[q + 1] = d[s + 1]!;
        a[q + 2] = d[s + 2]!;
        a[q + 3] = d[s + 3]!;
        b[q] = d[s + 4]!;
        b[q + 1] = d[s + 5]!;
        b[q + 2] = d[s + 6]!;
        b[q + 3] = d[s + 7]!;
      }
    }
    this.geometry.instanceCount = this.count;
    if (this.count > 0) {
      this.buffer0.clearUpdateRanges();
      this.buffer0.addUpdateRange(0, this.count * 4);
      this.buffer0.needsUpdate = true;
      this.buffer1.clearUpdateRanges();
      this.buffer1.addUpdateRange(0, this.count * 4);
      this.buffer1.needsUpdate = true;
    }
    const half = this.age.image.data as Uint16Array;
    for (let i = 0; i < half.length; i++) half[i] = DataUtils.toHalfFloat(this.ageSeconds[i]!);
    this.age.needsUpdate = true;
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
    for (const p of this.panes) p.mass.fill(0);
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

  dispose(): void {
    this.target.dispose();
    this.age.dispose();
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
