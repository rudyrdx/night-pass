/** Small helpers around Web Audio nodes. */
import { Biquad, type BiquadKind } from './dsp/biquad.ts';
import { dbToGain } from './dsp/math.ts';
import { OFF } from './mix.ts';
import type { Sound } from './sounds.ts';

/** One automated parameter. Skips writes that change nothing. */
export class Knob {
  private last = NaN;
  constructor(
    private readonly ctx: BaseAudioContext,
    private readonly param: AudioParam,
    private readonly eps: number,
  ) {}
  set(value: number, tau: number): void {
    if (Math.abs(value - this.last) <= this.eps) return;
    if (Number.isNaN(this.last)) this.param.setValueAtTime(value, this.ctx.currentTime);
    else this.param.setTargetAtTime(value, this.ctx.currentTime, tau);
    this.last = value;
  }
}

/** A level in dB driving a gain, with its own rise and fall times. */
export class Level {
  private readonly knob: Knob;
  private last = 0;
  constructor(
    ctx: BaseAudioContext,
    param: AudioParam,
    private readonly up: number,
    private readonly down = up,
  ) {
    this.knob = new Knob(ctx, param, 1e-5);
  }
  set(db: number, scale = 1): void {
    const v = db <= OFF ? 0 : dbToGain(db) * scale;
    this.knob.set(v, v > this.last ? this.up : this.down);
    this.last = v;
  }
}

/** `q` is the plain quality factor for every kind. */
export interface FilterSpec {
  kind: BiquadKind;
  hz: number;
  q: number;
  db?: number;
}

export function filterNode(ctx: BaseAudioContext, f: FilterSpec): BiquadFilterNode {
  const n = ctx.createBiquadFilter();
  n.type = f.kind === 'peak' ? 'peaking' : f.kind;
  n.frequency.value = f.hz;
  // Web Audio takes Q in dB for low- and high-pass, and as a factor for the rest.
  n.Q.value = f.kind === 'lowpass' || f.kind === 'highpass' ? 20 * Math.log10(f.q) : f.q;
  n.gain.value = f.db ?? 0;
  return n;
}

export function gainNode(ctx: BaseAudioContext, value: number): GainNode {
  const g = ctx.createGain();
  g.gain.value = value;
  return g;
}

const CHUNKS = 12;

/**
 * RMS of a sound after a chain of filters, played at `rate`. Real recordings
 * are uneven, so pieces from the whole length are measured, not just the start.
 */
export function heardLevel(sound: Sound, filters: readonly FilterSpec[], rate = 1, chunkSeconds = 2.2): number {
  const b = sound.buffer;
  const from = Math.floor(sound.loopStart * b.sampleRate);
  const total = Math.floor((sound.loopEnd - sound.loopStart) * b.sampleRate);
  const chunk = Math.min(Math.floor(total / CHUNKS), Math.floor(chunkSeconds * b.sampleRate));
  const settle = Math.min(1000, chunk >> 2);
  let sum = 0, count = 0;
  // Both sides count: some stereo recordings are several dB louder in one ear.
  for (let ch = 0; ch < b.numberOfChannels; ch++) {
    const x = b.getChannelData(ch);
    // Playing faster by `rate` moves the spectrum up; the same as moving the filters down.
    const chain = filters.map((f) => new Biquad(f.kind, b.sampleRate, f.hz / rate, f.q, f.db ?? 0));
    for (let c = 0; c < CHUNKS; c++) {
      const at = from + Math.floor((c * total) / CHUNKS);
      for (let i = 0; i < chunk; i++) {
        let y = x[at + i]!;
        for (let k = 0; k < chain.length; k++) y = chain[k]!.step(y);
        if (i < settle) continue;
        sum += y * y;
        count++;
      }
    }
  }
  return Math.max(Math.sqrt(sum / Math.max(1, count)), 1e-5);
}

const SWEEP_POINTS = 7;

export interface LoopSpec {
  filters: FilterSpec[];
  /** Rise and fall time constants, seconds. */
  up: number;
  down: number;
  /** The filter whose frequency follows the car, and its range. */
  sweep?: { index: number; lo: number; hi: number; /** Playback rate at either end, when it moves with the filter. */ rate?: readonly [number, number] };
}

/** A looping recording whose level after its filters is known, so "-26 dB" means -26 dB. */
export class Loop {
  readonly out: GainNode;
  private readonly level: Level;
  private sweepKnob: Knob | null = null;
  private readonly rateKnob: Knob;
  /** 1 / RMS after the filters, at log-spaced sweep frequencies. */
  private readonly cal = new Float32Array(SWEEP_POINTS);

  constructor(
    ctx: BaseAudioContext,
    sound: Sound,
    private readonly spec: LoopSpec,
    /** Where in the loop to begin, 0..1, so layers from one file do not run in step. */
    startAt: number,
  ) {
    const src = ctx.createBufferSource();
    src.buffer = sound.buffer;
    src.loop = true;
    src.loopStart = sound.loopStart;
    src.loopEnd = sound.loopEnd;
    this.rateKnob = new Knob(ctx, src.playbackRate, 0.002);
    let node: AudioNode = src;
    spec.filters.forEach((f, i) => {
      const n = filterNode(ctx, f);
      node = node.connect(n);
      if (spec.sweep?.index === i) this.sweepKnob = new Knob(ctx, n.frequency, 1);
    });
    this.out = gainNode(ctx, 0);
    node.connect(this.out);
    this.level = new Level(ctx, this.out.gain, spec.up, spec.down);
    src.start(0, sound.loopStart + startAt * (sound.loopEnd - sound.loopStart));

    for (let p = 0; p < SWEEP_POINTS; p++) {
      if (p > 0 && !spec.sweep) this.cal[p] = this.cal[0]!;
      else this.cal[p] = 1 / heardLevel(sound, spec.filters.map((f, i) => (spec.sweep?.index === i ? { ...f, hz: this.sweepHz(p) } : f)), this.sweepRate(p), spec.sweep ? 0.6 : 2.2);
    }
  }

  private sweepHz(p: number): number {
    const s = this.spec.sweep!;
    return s.lo * Math.pow(s.hi / s.lo, p / (SWEEP_POINTS - 1));
  }

  private sweepRate(p: number): number {
    const r = this.spec.sweep?.rate;
    return r ? r[0] + ((r[1] - r[0]) * p) / (SWEEP_POINTS - 1) : 1;
  }

  set(db: number, hz = 0, rate = 1): void {
    let k = this.cal[0]!;
    const s = this.spec.sweep;
    if (s && this.sweepKnob) {
      const at = Math.min(1, Math.max(0, Math.log(Math.max(hz, 1) / s.lo) / Math.log(s.hi / s.lo))) * (SWEEP_POINTS - 1);
      const i = Math.min(SWEEP_POINTS - 2, Math.floor(at));
      k = this.cal[i]! + (this.cal[i + 1]! - this.cal[i]!) * (at - i);
      this.sweepKnob.set(hz, 0.06);
    }
    this.rateKnob.set(rate, 0.06);
    this.level.set(db, k);
  }
}
