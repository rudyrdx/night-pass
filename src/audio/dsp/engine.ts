import { nearestGrain, type EngineBank, type GrainTrack } from './bank.ts';
import { clamp, onePole, smoothstep } from './math.ts';
import { Rng } from './random.ts';

/**
 * Engine voice: recorded engine cycles played back locked to the crankshaft.
 *
 * `phase` counts engine cycles (two crank turns). Every grain starts on a whole
 * phase and is read at `phase` itself, so whatever the grain's own rpm, its
 * firing pulses land exactly where the simulated engine fires. Two streams run
 * side by side, one from the on-load bank and one from the overrun bank.
 */

/** Grains overlap this many cycles deep, a new one starting every cycle. One at a time, each change would swing the level by a dB or two. */
const SPAN = 3;
/** Look no further than this for grains, as a fraction of the target rpm. */
const MAX_DETUNE = 0.04;
const CANDIDATES = 6;
const RECENT = 3;
const VOICES = 4;
/** How alike neighbouring cycles are: sets how overlapping grains add up. */
const LIKENESS = 0.6;

const WINDOW_STEPS = 512;
const WINDOW = new Float32Array(WINDOW_STEPS + 1);
for (let i = 0; i <= WINDOW_STEPS; i++) WINDOW[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / WINDOW_STEPS);

/** Below this the recordings are sparse: the same few grains come round, so each is started and tuned a little differently. */
const LOW_RPM = 1600;
const MICRO_PITCH = 0.01;

const pool = new Int32Array(CANDIDATES);
const odds = new Float32Array(CANDIDATES);

/**
 * Choose among the few grains nearest the target rpm. `recent` lists the last
 * ones used, newest first; they are left out as long as that leaves a choice.
 * Where the bank is thin, repeating a near grain beats reaching for a far one:
 * a far one has to be resampled, and the engine's tone would jump with it.
 */
export function chooseGrain(track: Pick<GrainTrack, 'rpm' | 'weight'>, target: number, recent: ArrayLike<number>, rnd: number): number {
  const { rpm, weight } = track;
  let lo = nearestGrain(rpm, target);
  let hi = lo + 1;
  let n = 0;
  while (n < CANDIDATES && (lo >= 0 || hi < rpm.length)) {
    const useLo = hi >= rpm.length || (lo >= 0 && target - rpm[lo]! <= rpm[hi]! - target);
    const i = useLo ? lo : hi;
    const off = Math.abs(rpm[i]! / target - 1);
    if (n > 0 && off > MAX_DETUNE) break;
    if (useLo) lo--;
    else hi++;
    pool[n] = i;
    // Near and clean grains are favoured.
    odds[n++] = weight[i]! * Math.exp(-0.5 * (off / 0.03) * (off / 0.03));
  }
  let left = n;
  for (let r = 0; r < recent.length && left > 1; r++) {
    for (let k = 0; k < n; k++) {
      if (pool[k] === recent[r] && odds[k]! > 0) {
        odds[k] = 0;
        left--;
      }
    }
  }
  let total = 0;
  for (let k = 0; k < n; k++) total += odds[k]!;
  let at = rnd * total;
  let last = 0;
  for (let k = 0; k < n; k++) {
    if (odds[k] === 0) continue;
    last = k;
    at -= odds[k]!;
    if (at < 0) break;
  }
  return pool[last]!;
}

/** How far a bank would have to be resampled to reach this rpm: 0 inside its range. */
export function stretchNeeded(track: Pick<GrainTrack, 'rpm'>, rpm: number): number {
  return Math.max(0, rpm / track.rpm[track.rpm.length - 1]! - 1, track.rpm[0]! / rpm - 1);
}

interface Voice {
  active: boolean;
  grain: number;
  /** Of the grain: its level, where it lies in the recording, how long it is, and how many cycles that is. */
  gain: number;
  offset: number;
  length: number;
  cycles: number;
  /** Phase at which the grain starts, whole cycles. */
  start: number;
  /** Cycles it sounds for, and the cycle of the recording it begins at. */
  span: number;
  from: number;
  /** Slight detune, zero in the middle of the grain so that its firings stay in place. */
  bend: number;
}

class Stream {
  private readonly voices: Voice[] = Array.from({ length: VOICES }, () => ({ active: false, grain: 0, gain: 0, offset: 0, length: 0, cycles: 1, start: 0, span: 1, from: 0, bend: 0 }));
  private readonly recent = new Int32Array(RECENT).fill(-1);
  private next = 0;

  constructor(
    private readonly track: GrainTrack,
    private readonly rng: Rng,
  ) {}

  /** Called at every whole cycle: a new grain joins, the oldest is about to end. */
  onCycle(cycle: number, rpm: number): void {
    const t = this.track;
    const g = chooseGrain(t, rpm, this.recent, this.rng.next());
    this.recent.copyWithin(1, 0);
    this.recent[0] = g;
    const v = this.voices[this.next]!;
    this.next = (this.next + 1) % VOICES;
    const cycles = t.cycles[g]!;
    const thin = rpm < LOW_RPM;
    v.active = true;
    v.grain = g;
    v.gain = t.gain[g]!;
    v.offset = t.offset[g]!;
    v.length = t.length[g]!;
    v.cycles = cycles;
    v.start = cycle;
    // Where the bank is thin, two of three cycles are used, beginning at either one.
    v.span = Math.max(1, Math.min(SPAN, thin && cycles > 2 ? cycles - 1 : cycles));
    v.from = Math.floor(this.rng.next() * (cycles - v.span + 1));
    v.bend = thin ? this.rng.range(-MICRO_PITCH, MICRO_PITCH) : 0;
  }

  sample(phase: number): number {
    const { voices } = this;
    const { samples } = this.track;
    let sum = 0, amp = 0, pow = 1e-9;
    for (let k = 0; k < VOICES; k++) {
      const v = voices[k]!;
      if (!v.active) continue;
      const p = phase - v.start;
      if (p >= v.span) {
        v.active = false;
        continue;
      }
      // A one-cycle grain has nothing to overlap with; it runs from edge to edge.
      const w = v.span === 1 ? 1 : WINDOW[((p / v.span) * WINDOW_STEPS) | 0]!;
      const { cycles } = v;
      let local = v.from + p + v.bend * (p - v.span / 2);
      if (local < 0) local += cycles;
      else if (local >= cycles) local -= cycles;
      sum += w * v.gain * readCubic(samples, v.offset + (local * v.length) / cycles);
      amp += w;
      pow += w * w;
    }
    // Alike parts add as amplitudes, the rest as power: this keeps the total level flat.
    return sum / Math.sqrt((1 - LIKENESS) * pow + LIKENESS * amp * amp);
  }

  /** rpm the newest grain was recorded at (0 before the first). */
  get grainRpm(): number {
    const v = this.voices[(this.next + VOICES - 1) % VOICES]!;
    return v.active ? this.track.rpm[v.grain]! : 0;
  }
}

export function readCubic(s: Float32Array, pos: number): number {
  const i = Math.floor(pos);
  const f = pos - i;
  const n = s.length;
  const y0 = i > 0 && i - 1 < n ? s[i - 1]! : 0;
  const y1 = i >= 0 && i < n ? s[i]! : 0;
  const y2 = i + 1 < n ? s[i + 1]! : 0;
  const y3 = i + 2 < n ? s[i + 2]! : 0;
  const c1 = 0.5 * (y2 - y0);
  const c2 = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3;
  const c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
  return ((c3 * f + c2) * f + c1) * f + y1;
}

export interface BankWeights {
  load: number;
  overrun: number;
  free: number;
}

/**
 * Hard limit on resampling, as a fraction. Beyond it the engine holds its
 * pitch. Near idle the recordings are sparse and the ear is forgiving, so more
 * is allowed there than letting the engine jump or stick.
 */
export const maxStretch = (rpm: number): number => (rpm < 1200 ? 0.16 : 0.08);

/**
 * How much of each bank is heard. Equal power between load and overrun by
 * engine load, and `free` (0..1) moves the lot to the standstill recordings.
 */
export function bankWeights(load: number, free: number, out: BankWeights): BankWeights {
  const x = (smoothstep(-0.15, 0.35, load) * Math.PI) / 2;
  const f = (free * Math.PI) / 2;
  out.load = Math.sin(x) * Math.cos(f);
  out.overrun = Math.cos(x) * Math.cos(f);
  out.free = Math.sin(f);
  return out;
}

export interface EngineInputs {
  rpm: number;
  /** -1..1 */
  load: number;
  /** 0 or 1 */
  limiter: number;
  /** 0 or 1: gear-shift torque gap. */
  cut: number;
  /** 0 or 1: engine running. */
  running: number;
  /** 0..1: revving with nothing to push, clutch down or out of gear at a standstill. */
  free: number;
}

/** Limiter pattern: ignition off for LIMIT_CUT out of every LIMIT_PERIOD seconds. */
export const LIMIT_PERIOD = 0.062;
export const LIMIT_CUT = 0.028;
/** Below this the idle lopes: each cycle runs up to 1.5% fast or slow. */
const LOPE_RPM = 1200;

export class EngineSynth {
  /** Engine cycles since the start. */
  phase = 0;
  private cycle = -1;
  private rpm = 0;
  private load = 0;
  private cut = 0;
  private running = 0;
  private lope = 1;
  private fire = 1;
  private limitClock = Infinity;
  private readonly a: Stream;
  private readonly b: Stream;
  private readonly c: Stream | null;
  private readonly rng: Rng;
  private readonly w: BankWeights = { load: 0, overrun: 1, free: 0 };
  private free = 0;
  private readonly lowest: number;
  private readonly highest: number;

  private readonly dt: number;
  private readonly kLoad: number;
  private readonly kCut: number;
  private readonly kFire: number;
  private readonly kRunning: number;

  constructor(
    private readonly bank: EngineBank,
    private readonly sampleRate: number,
    seed = 1234567,
  ) {
    this.rng = new Rng(seed);
    this.a = new Stream(bank.load, this.rng);
    this.b = new Stream(bank.overrun, this.rng);
    this.c = bank.free ? new Stream(bank.free, this.rng) : null;
    const tracks = bank.free ? [bank.load, bank.overrun, bank.free] : [bank.load, bank.overrun];
    const bottom = Math.min(...tracks.map((t) => t.rpm[0]!));
    const top = Math.max(...tracks.map((t) => t.rpm[t.rpm.length - 1]!));
    this.lowest = bottom / (1 + maxStretch(bottom));
    this.highest = top * (1 + maxStretch(top));
    this.dt = 1 / sampleRate;
    this.kLoad = onePole(0.07, this.dt);
    this.kCut = onePole(0.012, this.dt);
    this.kFire = onePole(0.0012, this.dt); // 3 ms edges
    this.kRunning = onePole(0.12, this.dt);
  }

  /** Bank weights for the current state, leaning away from a bank that has nothing near this rpm. */
  private blend(): void {
    const w = bankWeights(this.load, this.c ? this.free : 0, this.w);
    const limit = maxStretch(this.rpm);
    const cover = (t: GrainTrack): number => 1 - smoothstep(limit, 2 * limit, stretchNeeded(t, this.rpm));
    const { load, overrun, free } = this.bank;
    const cl = cover(load), co = cover(overrun);
    const cf = free ? cover(free) : 0;
    const before = w.load * w.load + w.overrun * w.overrun + w.free * w.free;
    // What one bank cannot play, the others take over.
    const lost = (1 - cl) * w.load + (1 - co) * w.overrun + (1 - cf) * w.free;
    w.load = w.load * cl + lost * cl * 0.999;
    w.overrun = w.overrun * co + lost * co * 0.999;
    w.free = w.free * cf;
    const after = w.load * w.load + w.overrun * w.overrun + w.free * w.free;
    if (after > 1e-6) {
      const k = Math.sqrt(before / after);
      w.load *= k;
      w.overrun *= k;
      w.free *= k;
    } else bankWeights(this.load, 0, w);
  }

  /**
   * Render n samples, moving the rpm in a straight line from its last value to
   * `input.rpm`. The playback rate of every grain follows it sample by sample.
   */
  process(out: Float32Array, n: number, input: EngineInputs): void {
    const target = clamp(input.rpm, this.lowest, this.highest);
    if (this.rpm === 0) {
      this.rpm = target;
      this.load = input.load;
      this.free = input.free;
    }
    // Ignition cut pattern. A cut that has begun always completes.
    this.limitClock += n * this.dt;
    if (this.limitClock >= LIMIT_PERIOD && input.limiter > 0.5) this.limitClock = 0;
    const rpmStep = (target - this.rpm) / n;
    const perSample = this.dt / 120;
    // In the shift gap the torque is gone, so the overrun bank takes over completely.
    const loadTarget = input.cut > 0.5 ? -1 : input.load;
    const { a, b, c, w, dt, kFire, kRunning, limitClock } = this;
    const kFree = this.kLoad;
    const kLoad = input.cut > 0.5 ? this.kCut : this.kLoad;
    const { free: freeTarget, running: runningTarget } = input;
    let { rpm, phase, cycle, lope, load, free, running, fire } = this;
    let wLoad = 0, wOverrun = 0, wFree = 0;
    for (let i = 0; i < n; i++) {
      rpm += rpmStep;
      phase += rpm * perSample * lope;
      if (phase >= cycle + 1) {
        cycle = Math.floor(phase);
        a.onCycle(cycle, rpm);
        b.onCycle(cycle, rpm);
        c?.onCycle(cycle, rpm);
        lope = rpm < LOPE_RPM ? 1 + this.rng.range(-0.015, 0.015) : 1;
      }
      load += (loadTarget - load) * kLoad;
      free += (freeTarget - free) * kFree;
      running += (runningTarget - running) * kRunning;
      const cutting = limitClock + i * dt < LIMIT_CUT ? 0 : 1;
      fire += (cutting - fire) * kFire;
      if ((i & 31) === 0) {
        this.rpm = rpm;
        this.load = load;
        this.free = free;
        this.blend();
        wLoad = w.load;
        wOverrun = w.overrun;
        wFree = w.free;
      }
      // Usually one bank is silent; skipping it saves most of the work.
      let x = 0;
      if (wLoad > 1e-3) x += a.sample(phase) * wLoad * fire;
      if (wOverrun > 1e-3) x += b.sample(phase) * wOverrun;
      if (c && wFree > 1e-3) x += c.sample(phase) * wFree * fire;
      out[i] = x * running;
    }
    this.rpm = rpm;
    this.phase = phase;
    this.cycle = cycle;
    this.lope = lope;
    this.load = load;
    this.free = free;
    this.running = running;
    this.fire = fire;
  }

  /** For tests: the rpm being played and the recorded rpm of the loudest bank's grain. */
  get playing(): { rpm: number; grain: number } {
    const { load, overrun, free } = this.w;
    const s = this.c && free > load && free > overrun ? this.c : load > overrun ? this.a : this.b;
    return { rpm: this.rpm, grain: s.grainRpm };
  }
}
