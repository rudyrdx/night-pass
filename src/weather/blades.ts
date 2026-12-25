/**
 * The water a wiper blade moves. A blade does not make water vanish: it pushes it.
 *
 * All of it lies in narrow strands along known lines, so it is kept as amounts of water in a row of
 * bins per strand, and the windscreen shader draws the strands from a tiny texture (windscreen.ts).
 * Per wiper there are four:
 *
 *   ridge  rides along the front of the moving blade; flows outwards with the swing, spills past the tip
 *   end    what the blade leaves where it turns round at the far end: sags, gathers into drops, runs
 *   park   the same where the blade comes to rest, along the foot of the glass
 *   rim    what spilled past the tip: lies along the outer arc and runs down it, or up it at speed
 *
 * Bins of the first three count from the inner to the outer end of the rubber, those of the rim from
 * the parked to the far end of the stroke. Amounts are cubic millimetres.
 */
import { DataTexture, DataUtils, HalfFloatType, LinearFilter, RGFormat } from 'three/webgpu';
import type { GlassSpec, WiperSpec } from './glass';

export const LINE_BINS = 64;
export const LINE_ROWS = 8;
/** First row of each strand in the texture; add the number of the wiper. */
export const ROW = { ridge: 0, end: 2, park: 4, rim: 6 } as const;

/** Most water a strand can hold, as its cross-section in mm^2. A strand is about 2 * sqrt(section) mm wide. */
const RIDGE_FULL = 110;
const SHELF_FULL = 42;
const RIM_FULL = 15;

/** Force on the water per mass, m/s^2: to the right, up the glass, and the part that turns outwards from the middle. */
export interface Push {
  a: number;
  b: number;
  spread: number;
}

/** A drop leaves a strand: windscreen coordinates in metres, radius in millimetres; `run` = it is heavy enough to run. */
export type Emit = (a: number, b: number, radius: number, run: boolean) => void;

const toHalf = DataUtils.toHalfFloat;
const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);
const widthOf = (section: number): number => 2 * Math.sqrt(Math.max(0, section));

/** Cosine and sine of `n` angles across a sweep, a bin apart; the first is `from` bins past the parked blade. */
interface Directions {
  readonly cos: Float64Array;
  readonly sin: Float64Array;
}
function directions(w: WiperSpec, n: number, from: number): Directions {
  const angles = Float64Array.from({ length: n }, (_, i) => w.parkAngle + ((w.endAngle - w.parkAngle) * (i + from)) / LINE_BINS);
  return { cos: angles.map(Math.cos), sin: angles.map(Math.sin) };
}

export class BladeWater {
  /** R = width in mm, G = where the strand lies: mm beyond its line, for the ridge metres it has flowed outwards. */
  readonly map: DataTexture;
  /** The blades: 0 parked .. 1 end of the stroke, the way they move (+1 out, -1 back, 0 parked), strokes per second. */
  position = 0;
  direction = 0;
  rate = 0;

  private readonly water = new Float32Array(LINE_ROWS * LINE_BINS);
  private readonly shift = new Float32Array(LINE_ROWS * LINE_BINS);
  /** Seconds since each strand last got water. */
  private readonly age = new Float32Array(LINE_ROWS).fill(9);
  /** Where a line that breaks up gathers: per bin the way to the nearest gathering point, and the delay there. */
  private readonly pull = new Int8Array(LINE_ROWS * LINE_BINS);
  private readonly delay = new Float32Array(LINE_ROWS * LINE_BINS);
  /** Uneven edge of a line, mm. */
  private readonly jag = new Float32Array(LINE_ROWS * LINE_BINS);
  private readonly speed = new Float32Array(LINE_BINS + 1);
  private readonly flux = new Float32Array(LINE_BINS + 1);
  private lostLow = 0;
  private lostHigh = 0;
  private readonly outward = [0, 0];
  /** Length of a bin of each strand, mm. */
  private readonly bin: readonly number[];
  /** Direction from the pivot, for each wiper: at the edges of the bins of its rim, and at their middles. */
  private readonly edges: readonly Directions[];
  private readonly middles: readonly Directions[];

  constructor(
    private readonly spec: GlassSpec,
    private readonly random: () => number,
  ) {
    this.map = new DataTexture(new Uint16Array(LINE_ROWS * LINE_BINS * 2), LINE_BINS, LINE_ROWS, RGFormat, HalfFloatType);
    this.map.name = 'blade water';
    this.map.minFilter = LinearFilter;
    this.map.magFilter = LinearFilter;
    this.bin = Array.from({ length: LINE_ROWS }, (_, row) => {
      const w = spec.wipers[row & 1]!;
      return (row >= ROW.rim ? (w.outer * (w.endAngle - w.parkAngle)) / LINE_BINS : this.step(w)) * 1e3;
    });
    this.edges = spec.wipers.map((w) => directions(w, LINE_BINS + 1, 0));
    this.middles = spec.wipers.map((w) => directions(w, LINE_BINS, 0.5));
  }

  private step(w: WiperSpec): number {
    return (w.outer - w.inner) / LINE_BINS;
  }

  /** Water the blade has run into at `radius` metres from its pivot. */
  collect(j: number, radius: number, amount: number): void {
    const w = this.spec.wipers[j]!;
    const i = clamp(Math.floor((radius - w.inner) / this.step(w)), 0, LINE_BINS - 1);
    this.water[j * LINE_BINS + i]! += amount;
  }

  /** Total water in a strand, mm^3. */
  total(row: number): number {
    let sum = 0;
    for (let i = 0; i < LINE_BINS; i++) sum += this.water[row * LINE_BINS + i]!;
    return sum;
  }

  /** Water in the part of a strand from share `from` to share `to` of its length. */
  part(row: number, from: number, to: number): number {
    let sum = 0;
    for (let i = Math.floor(from * LINE_BINS); i < Math.floor(to * LINE_BINS); i++) sum += this.water[row * LINE_BINS + i]!;
    return sum;
  }

  /** Widest point of a strand, mm. */
  widest(row: number): number {
    let most = 0;
    for (let i = 0; i < LINE_BINS; i++) most = Math.max(most, this.widthAt(row, i));
    return most;
  }

  private widthAt(row: number, i: number): number {
    return widthOf(this.water[row * LINE_BINS + i]! / this.bin[row]!);
  }

  /**
   * The blades moved from `from` to `to`. Call before collecting: a blade that turns round leaves its
   * ridge behind and starts with a clean edge.
   */
  move(from: number, to: number, dt: number): void {
    const way = Math.sign(to - from);
    const parked = to < 0.002 && way <= 0;
    if ((way !== 0 && way !== this.direction) || parked) {
      if (this.direction !== 0) for (let j = 0; j < 2; j++) this.leave(j, this.direction > 0 ? ROW.end : ROW.park);
      this.direction = parked ? 0 : way;
    }
    this.position = to;
    // Frames drawn while the game is paused are a millisecond long: the blade has not stopped.
    if (dt > 2e-3) this.rate = Math.abs(to - from) / dt;
  }

  private leave(j: number, strand: number): void {
    const row = strand + j;
    const from = j * LINE_BINS;
    const at = row * LINE_BINS;
    let moved = 0;
    for (let i = 0; i < LINE_BINS; i++) {
      moved += this.water[from + i]!;
      this.water[at + i]! += this.water[from + i]!;
      this.water[from + i] = 0;
    }
    this.outward[j] = this.random() * 0.5;
    if (moved < 20) return;
    this.age[row] = 0;
    // Surface tension pulls a line of water into drops a few centimetres apart.
    const { pull, delay, jag } = this;
    let last = -9;
    let next = 1 + Math.floor(this.random() * 4);
    let bend = 0;
    for (let i = 0; i < LINE_BINS; i++) {
      if (i > next) {
        last = next;
        next += 3 + Math.floor(this.random() * this.random() * 7);
      }
      pull[at + i] = i === next ? 0 : i - last < next - i ? -1 : 1;
      delay[at + i] = i === next ? 0.1 + 0.5 * this.random() : 99;
      bend = bend * 0.82 + (this.random() - 0.5) * 1.6;
      jag[at + i] = bend;
      this.shift[at + i] = 0;
    }
  }

  /** The other blade crosses the lines this one has left: it takes that water along. */
  crossed(j: number, inside: (a: number, b: number) => number): void {
    const other = 1 - j;
    const w = this.spec.wipers[other]!;
    for (const strand of [ROW.end, ROW.park, ROW.rim]) {
      const at = (strand + other) * LINE_BINS;
      for (let i = 0; i < LINE_BINS; i++) {
        const amount = this.water[at + i]!;
        if (amount < 0.5) continue;
        const share = (i + 0.5) / LINE_BINS;
        const angle = strand === ROW.rim ? w.parkAngle + (w.endAngle - w.parkAngle) * share : strand === ROW.end ? w.endAngle : w.parkAngle;
        const r = strand === ROW.rim ? w.outer : w.inner + (w.outer - w.inner) * share;
        const radius = inside(w.pivot[0] + Math.cos(angle) * r, w.pivot[1] + Math.sin(angle) * r);
        if (radius <= 0) continue;
        this.collect(j, radius, amount);
        this.water[at + i] = 0;
      }
    }
  }

  /** Moves the water in one strand along it with `speed` (at the edges of the bins, m/s). */
  private flow(row: number, length: number, dt: number): void {
    const { water, speed, flux } = this;
    const at = row * LINE_BINS;
    this.lostLow = this.lostHigh = 0;
    let fastest = 0;
    for (let i = 0; i <= LINE_BINS; i++) fastest = Math.max(fastest, Math.abs(speed[i]!));
    const steps = Math.min(16, Math.ceil((fastest * dt) / (length * 0.8)));
    for (let s = 0; s < steps; s++) {
      const k = Math.min(0.9 / Math.max(fastest, 1e-6), dt / steps / length);
      for (let i = 0; i <= LINE_BINS; i++) {
        const u = speed[i]!;
        flux[i] = (u > 0 ? (i > 0 ? water[at + i - 1]! : 0) : i < LINE_BINS ? water[at + i]! : 0) * u * k;
      }
      for (let i = 0; i < LINE_BINS; i++) water[at + i] = Math.max(0, water[at + i]! + flux[i]! - flux[i + 1]!);
      this.lostLow -= flux[0]!;
      this.lostHigh += flux[LINE_BINS]!;
    }
  }

  update(dt: number, push: Push, emit: Emit): void {
    if (dt <= 0) return;
    for (let j = 0; j < 2; j++) {
      this.ridge(j, dt, push, emit);
      this.shelf(j, ROW.end, dt, push, emit);
      this.shelf(j, ROW.park, dt, push, emit);
      this.rim(j, dt, push, emit);
    }
  }

  private ridge(j: number, dt: number, push: Push, emit: Emit): void {
    const w = this.spec.wipers[j]!;
    const span = w.endAngle - w.parkAngle;
    const length = this.step(w);
    const angle = w.parkAngle + span * this.position;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const swing = this.direction === 0 ? 0 : this.rate * span;
    for (let i = 0; i <= LINE_BINS; i++) {
      const r = w.inner + i * length;
      const fa = push.a + (push.spread * (w.pivot[0] + cos * r)) / 0.7;
      this.speed[i] = clamp(0.05 * (swing * swing * r + fa * cos + push.b * sin), -0.5, 0.9);
    }
    this.outward[j] = (this.outward[j]! + this.speed[LINE_BINS >> 1]! * dt) % 2;
    this.flow(j, length, dt);
    // More than the blade can hold back runs along it to the tip.
    const full = RIDGE_FULL * length * 1e3;
    let over = 0;
    const at = j * LINE_BINS;
    for (let i = 0; i < LINE_BINS; i++) {
      const sum = this.water[at + i]! + over;
      this.water[at + i] = Math.min(full, sum);
      over = Math.max(0, sum - full);
    }
    this.shift.fill(this.outward[j]!, at, at + LINE_BINS);

    const spilled = this.lostHigh + over;
    if (spilled <= 0) return;
    const bin = clamp(Math.floor(this.position * LINE_BINS), 0, LINE_BINS - 1);
    // A fast blade crosses several bins in a frame.
    const reach = clamp(Math.ceil(this.rate * dt * LINE_BINS), 1, 12);
    for (let k = 0; k < reach; k++) {
      const i = clamp(bin - k * (this.direction || 1), 0, LINE_BINS - 1);
      this.water[(ROW.rim + j) * LINE_BINS + i]! += (spilled * 0.7) / reach;
    }
    this.age[ROW.rim + j] = 0;
    // Part of it is flung clear of the tip. Uneven, with gaps: equal drops along the arc look like fairy lights.
    const expected = Math.min(5, spilled * 0.012 * Math.min(1.5, swing / 2.5));
    let flung = Math.floor(expected) + (this.random() < expected % 1 ? 1 : 0);
    for (; flung > 0; flung--) {
      const back = angle - this.direction * this.random() * this.rate * dt * span;
      const r = w.outer + 0.003 + 0.05 * this.random() * this.random();
      emit(w.pivot[0] + Math.cos(back) * r, w.pivot[1] + Math.sin(back) * r, 0.55 + 1.2 * this.random() * this.random(), false);
    }
  }

  private shelf(j: number, strand: number, dt: number, push: Push, emit: Emit): void {
    const row = strand + j;
    const age = (this.age[row] = Math.min(9, this.age[row]! + dt));
    const at = row * LINE_BINS;
    if (age >= 4) {
      this.water.fill(0, at, at + LINE_BINS);
      return;
    }
    const w = this.spec.wipers[j]!;
    const length = this.step(w);
    const angle = strand === ROW.end ? w.endAngle : w.parkAngle;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    /** Away from the swept glass. */
    const side = strand === ROW.end ? 1 : -1;
    const gather = 0.08 * clamp((age - 0.06) * 5, 0, 1);
    const { water, pull, shift, jag, delay } = this;
    for (let i = 0; i <= LINE_BINS; i++) {
      const l = Math.max(0, i - 1);
      const h = Math.min(LINE_BINS - 1, i);
      const r = w.inner + i * length;
      const fa = push.a + (push.spread * (w.pivot[0] + cos * r)) / 0.7;
      const heavy = Math.min(1.5, (this.widthAt(row, l) + this.widthAt(row, h)) / 12);
      this.speed[i] = clamp(0.022 * (fa * cos + push.b * sin) * heavy, -0.3, 0.3) + (gather * (pull[at + l]! + pull[at + h]!)) / 2;
    }
    this.flow(row, length, dt);
    const keep = Math.exp(-dt * (age > 0.25 ? 1.3 : 0.3));
    const full = SHELF_FULL * length * 1e3;
    const fray = Math.exp(-age * 3);
    for (let i = 0; i < LINE_BINS; i++) {
      const k = at + i;
      water[k] = Math.min(full * 1.6, water[k]! * keep);
      const r = w.inner + (i + 0.5) * length;
      const a = w.pivot[0] + cos * r;
      const fa = push.a + (push.spread * a) / 0.7;
      const outwards = side * (push.b * cos - fa * sin);
      const width = this.widthAt(row, i);
      // It sags, thick parts first, and its edge frays.
      const sag = clamp(outwards * 5 * Math.min(1.5, width / 6), -18, 40) + jag[k]! * 3 * fray;
      shift[k] = clamp(shift[k]! + sag * dt, -7, 16);
      const out = (shift[k]! + width * 0.5) * 1e-3 * side;
      const x = a - sin * out;
      const y = w.pivot[1] + sin * r + cos * out;
      if (age > delay[k]! && water[k]! > 30) {
        // A drop has gathered enough to let go.
        const taken = Math.min(water[k]!, 60 + 120 * this.random());
        water[k]! -= taken;
        delay[k] = age + 0.25 + 0.4 * this.random();
        emit(x, y, clamp(Math.cbrt(taken) * 0.62, 1.8, 3.3), true);
      } else if (age > 0.6 && water[k]! > 1.5 && this.random() < dt * 5) {
        // The rest stays as a few beads of every size; most of it drains to a neighbour or away.
        const roll = this.random();
        const stray = 2e-3 * (this.random() + this.random() - 1) * (1 + width);
        if (roll < 0.4) emit(x + cos * stray - sin * stray * side, y + sin * stray + cos * stray * side, clamp(Math.cbrt(water[k]!) * (0.25 + 1.6 * roll), 0.5, 2.1), false);
        water[k] = 0;
      }
    }
  }

  private rim(j: number, dt: number, push: Push, emit: Emit): void {
    const row = ROW.rim + j;
    this.age[row] = Math.min(9, this.age[row]! + dt);
    const at = row * LINE_BINS;
    const { water, shift } = this;
    if (this.age[row]! >= 6) {
      water.fill(0, at, at + LINE_BINS);
      return;
    }
    const w = this.spec.wipers[j]!;
    const span = w.endAngle - w.parkAngle;
    const length = (w.outer * span) / LINE_BINS;
    const edge = this.edges[j]!;
    for (let i = 0; i <= LINE_BINS; i++) {
      const cos = edge.cos[i]!;
      const fa = push.a + (push.spread * (w.pivot[0] + cos * w.outer)) / 0.7;
      const heavy = 0.35 + (this.widthAt(row, Math.max(0, i - 1)) + this.widthAt(row, Math.min(LINE_BINS - 1, i))) / 12;
      this.speed[i] = clamp(0.03 * (push.b * cos - fa * edge.sin[i]!) * heavy, -0.4, 0.4);
    }
    this.flow(row, length, dt);
    const keep = Math.exp(-dt * 0.7);
    const full = RIM_FULL * length * 1e3;
    const middle = this.middles[j]!;
    for (let i = 0; i < LINE_BINS; i++) {
      const k = at + i;
      const cos = middle.cos[i]!;
      const sin = middle.sin[i]!;
      const amount = water[k]! * keep;
      const fa = push.a + (push.spread * (w.pivot[0] + cos * w.outer)) / 0.7;
      const outwards = fa * cos + push.b * sin;
      shift[k]! += (clamp(outwards * 0.5, -1.5, 5) - shift[k]!) * Math.min(1, dt * 4);
      water[k] = Math.min(full, amount);
      if (amount > full * 0.45 && this.random() < dt * 0.9 * (amount > full ? 2.5 : 1)) {
        water[k]! *= 0.35;
        const r = w.outer + (shift[k]! + this.widthAt(row, i) * 0.5 + 1) * 1e-3;
        emit(w.pivot[0] + cos * r, w.pivot[1] + sin * r, 1.7 + 1.2 * this.random(), true);
      }
    }
  }

  /** Rows of the texture, from the amounts. */
  upload(): void {
    const half = this.map.image.data as Uint16Array;
    // Most strands are dry, and the ridge of a blade is shifted as one: the same numbers come many times in a row.
    let width = NaN;
    let shift = NaN;
    let halfWidth = 0;
    let halfShift = 0;
    for (let row = 0; row < LINE_ROWS; row++) {
      for (let i = 0; i < LINE_BINS; i++) {
        const k = row * LINE_BINS + i;
        const w = this.widthAt(row, i);
        const s = this.shift[k]!;
        if (w !== width) halfWidth = toHalf((width = w));
        if (s !== shift || s === 0) halfShift = toHalf((shift = s)); // 0 and -0 are not the same bits.
        half[k * 2] = halfWidth;
        half[k * 2 + 1] = halfShift;
      }
    }
    this.map.needsUpdate = true;
  }

  /** The blades are somewhere else all of a sudden: nothing is being pushed any more. */
  drop(position: number): void {
    this.water.fill(0, 0, 2 * LINE_BINS);
    this.position = position;
    this.direction = 0;
    this.rate = 0;
  }

  clear(): void {
    this.water.fill(0);
    this.shift.fill(0);
    this.age.fill(9);
    this.drop(0);
  }

  dispose(): void {
    this.map.dispose();
  }
}
