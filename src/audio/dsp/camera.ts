import { Biquad } from './biquad.ts';
import { clamp, dbToGain, onePole } from './math.ts';
import { Rng } from './random.ts';

/**
 * The small camera's microphone, recorder and level control. Everything the
 * player hears goes through here; it is what makes the mix sound filmed.
 *
 *   preamp noise -> band-limit + presence -> automatic gain -> soft clip -> width -> limiter
 *
 * The noise sits before the gain, as in a real recorder. That alone makes the
 * hiss rise when the gain recovers after something loud. Numbers: audio-design.md, section 5.
 */
export interface CameraMicSettings {
  lowCut: number;
  highCut: number;
  presenceHz: number;
  presenceDb: number;
  presenceQ: number;
  /** Automatic gain: a downward compressor followed by fixed make-up. */
  thresholdDb: number;
  ratio: number;
  kneeDb: number;
  attack: number;
  release: number;
  makeupDb: number;
  /**
   * The tyre input is never turned down below this gain, dB. The grip gauge has
   * to survive the seconds after an impact, when everything else is ducked.
   */
  tyreFloorDb: number;
  /** Self-noise before the gain, dBFS RMS. */
  noiseDb: number;
  /** Soft clip: linear below the first, saturated at the second. */
  clipFromDb: number;
  clipAtDb: number;
  /** Side channel gain, linear. */
  width: number;
  ceilingDb: number;
}

/**
 * Departure from audio-design.md, section 5 (8:1, +18 dB, hiss at -58): with
 * those numbers rain on a parked car comes out within 4 dB of full throttle,
 * and the document's own loudness table (section 10) cannot be met. 3:1 with
 * +10 dB meets the table and still ducks the background by about 12 dB. The
 * hiss is raised to keep it at the -40 dBFS the document asks for when parked,
 * and the low cut is steeper so that the crank's own 50 Hz stays out.
 */
export const CAMERA_DEFAULTS: CameraMicSettings = {
  lowCut: 100,
  highCut: 8500,
  presenceHz: 3200,
  presenceDb: 4,
  presenceQ: 0.9,
  thresholdDb: -34,
  ratio: 3,
  kneeDb: 6,
  attack: 0.012,
  release: 1.6,
  makeupDb: 10,
  tyreFloorDb: -6.5,
  noiseDb: -49,
  clipFromDb: -9,
  clipAtDb: -2,
  width: 0.25,
  ceilingDb: -1,
};

/** Linear up to `from`, then bends smoothly and never exceeds `to`. Slope is continuous. */
export function softClip(x: number, from: number, to: number): number {
  const a = Math.abs(x);
  if (a <= from) return x;
  const room = to - from;
  const y = from + room * Math.tanh((a - from) / room);
  return x < 0 ? -y : y;
}

/** Automatic gain in dB (make-up included) for a steady input level. */
export function agcGainDb(levelDb: number, s: CameraMicSettings): number {
  const over = levelDb - s.thresholdDb;
  const slope = 1 - 1 / s.ratio;
  const half = s.kneeDb / 2;
  if (over <= -half) return s.makeupDb;
  if (over >= half) return s.makeupDb - slope * over;
  return s.makeupDb - (slope * (over + half) * (over + half)) / (2 * s.kneeDb);
}

const UP = 4;
const TAPS = 48;
const PHASE = TAPS / UP;

/** Samples handled at once, at most: what an AudioWorklet asks for. */
const CHUNK = 128;

/**
 * Soft clipping at four times the sample rate, so the crunch does not fold back as whistles. Both ears together.
 *
 * Every sum below runs from the newest sample to the oldest, one number after the other. Several sums run side by
 * side, which gives the same bits and lets the processor work while each of them waits for its last addition.
 */
class OversampledClip {
  private static readonly fir = OversampledClip.design();
  // In the order of time: what the filters still need of the past, then this chunk. Single precision, as numbers.
  private readonly inL = new Float64Array(PHASE - 1 + CHUNK);
  private readonly inR = new Float64Array(PHASE - 1 + CHUNK);
  private readonly hiL = new Float64Array(TAPS - 1 + UP * CHUNK);
  private readonly hiR = new Float64Array(TAPS - 1 + UP * CHUNK);

  private static design(): Float64Array {
    // Windowed sinc, cutoff just under the original Nyquist frequency.
    const h = new Float32Array(TAPS);
    let sum = 0;
    for (let i = 0; i < TAPS; i++) {
      const t = i - (TAPS - 1) / 2;
      const x = (Math.PI * t * 0.82) / UP;
      const w = 0.42 + 0.5 * Math.cos((2 * Math.PI * t) / TAPS) + 0.08 * Math.cos((4 * Math.PI * t) / TAPS);
      h[i] = (Math.abs(x) < 1e-9 ? 1 : Math.sin(x) / x) * w;
      sum += h[i]!;
    }
    for (let i = 0; i < TAPS; i++) h[i] = h[i]! / sum;
    return Float64Array.from(h);
  }

  constructor(
    private readonly from: number,
    private readonly to: number,
  ) {}

  /** `l` and `r` in place, `n` samples of them (at most CHUNK). */
  process(l: Float64Array, r: Float64Array, n: number): void {
    const h = OversampledClip.fir;
    const { inL, inR, hiL, hiR, from, to } = this;
    for (let i = 0; i < n; i++) {
      inL[PHASE - 1 + i] = Math.fround(l[i]!);
      inR[PHASE - 1 + i] = Math.fround(r[i]!);
    }

    // Up: four samples out of one, each with its own quarter of the filter.
    for (let i = 0; i < n; i++) {
      let l0 = 0, l1 = 0, l2 = 0, l3 = 0;
      let r0 = 0, r1 = 0, r2 = 0, r3 = 0;
      for (let k = 0, at = PHASE - 1 + i; k < TAPS; k += UP, at--) {
        const x = inL[at]!, y = inR[at]!;
        const h0 = h[k]!, h1 = h[k + 1]!, h2 = h[k + 2]!, h3 = h[k + 3]!;
        l0 += h0 * x;
        l1 += h1 * x;
        l2 += h2 * x;
        l3 += h3 * x;
        r0 += h0 * y;
        r1 += h1 * y;
        r2 += h2 * y;
        r3 += h3 * y;
      }
      const at = TAPS - 1 + UP * i;
      hiL[at] = Math.fround(softClip(l0 * UP, from, to));
      hiL[at + 1] = Math.fround(softClip(l1 * UP, from, to));
      hiL[at + 2] = Math.fround(softClip(l2 * UP, from, to));
      hiL[at + 3] = Math.fround(softClip(l3 * UP, from, to));
      hiR[at] = Math.fround(softClip(r0 * UP, from, to));
      hiR[at + 1] = Math.fround(softClip(r1 * UP, from, to));
      hiR[at + 2] = Math.fround(softClip(r2 * UP, from, to));
      hiR[at + 3] = Math.fround(softClip(r3 * UP, from, to));
    }

    // Down again: three samples of either ear at a time.
    let i = 0;
    for (; i + 3 <= n; i += 3) {
      let l0 = 0, l1 = 0, l2 = 0;
      let r0 = 0, r1 = 0, r2 = 0;
      for (let k = 0, at = TAPS + 2 + UP * i; k < TAPS; k++, at--) {
        const c = h[k]!;
        l0 += c * hiL[at]!;
        l1 += c * hiL[at + UP]!;
        l2 += c * hiL[at + 2 * UP]!;
        r0 += c * hiR[at]!;
        r1 += c * hiR[at + UP]!;
        r2 += c * hiR[at + 2 * UP]!;
      }
      l[i] = l0;
      l[i + 1] = l1;
      l[i + 2] = l2;
      r[i] = r0;
      r[i + 1] = r1;
      r[i + 2] = r2;
    }
    for (; i < n; i++) {
      let l0 = 0, r0 = 0;
      for (let k = 0, at = TAPS + 2 + UP * i; k < TAPS; k++, at--) {
        l0 += h[k]! * hiL[at]!;
        r0 += h[k]! * hiR[at]!;
      }
      l[i] = l0;
      r[i] = r0;
    }

    inL.copyWithin(0, n, n + PHASE - 1);
    inR.copyWithin(0, n, n + PHASE - 1);
    hiL.copyWithin(0, UP * n, UP * n + TAPS - 1);
    hiR.copyWithin(0, UP * n, UP * n + TAPS - 1);
  }
}

const BLOCK = 16;

export class CameraMic {
  /** Current automatic gain, dB, make-up included. */
  gainDb: number;
  /** Detected level in front of the gain, dBFS. */
  levelDb = -60;
  private power = 1e-6;
  private gain: number;
  private gainStep = 0;
  private count = 0;
  private pink = 0;
  private limit = 1;
  private readonly noise: number;
  private readonly ceiling: number;
  private readonly rng = new Rng(77);
  /** One after the other; each has a section for the left and the right of the world, and of the tyres. */
  private readonly pre: Biquad[][];
  private readonly tyreFloor: number;
  private readonly clip: OversampledClip;
  /** World left and right, tyres left and right, and the hiss. */
  private readonly signals = [0, 1, 2, 3].map(() => new Float64Array(CHUNK));
  private readonly white = new Float64Array(CHUNK);
  private readonly kUp: number;
  private readonly kDown: number;
  private readonly kAttack: number;
  private readonly kRelease: number;
  private readonly kLimitDown: number;
  private readonly kLimitUp: number;

  constructor(
    private readonly sampleRate: number,
    readonly settings: CameraMicSettings = CAMERA_DEFAULTS,
  ) {
    const s = settings;
    const chain = (): Biquad[] => [
      new Biquad('highpass', sampleRate, s.lowCut, 0.541),
      new Biquad('highpass', sampleRate, s.lowCut, 1.307),
      new Biquad('lowpass', sampleRate, s.highCut, Math.SQRT1_2),
      new Biquad('peak', sampleRate, s.presenceHz, s.presenceQ, s.presenceDb),
    ];
    const chains = [chain(), chain(), chain(), chain()];
    this.pre = chains[0]!.map((_, k) => chains.map((c) => c[k]!));
    this.tyreFloor = dbToGain(s.tyreFloorDb);
    const from = dbToGain(s.clipFromDb), to = dbToGain(s.clipAtDb);
    this.clip = new OversampledClip(from, to);
    this.noise = dbToGain(s.noiseDb);
    this.ceiling = dbToGain(s.ceilingDb);
    const dt = 1 / sampleRate;
    // Mean-square detector, slow enough not to follow single firing pulses at idle.
    this.kUp = onePole(0.006, dt);
    this.kDown = onePole(0.06, dt);
    this.kAttack = onePole(s.attack, BLOCK * dt);
    this.kRelease = onePole(s.release, BLOCK * dt);
    this.kLimitDown = onePole(0.001, dt);
    this.kLimitUp = onePole(0.08, dt);
    this.gainDb = s.makeupDb;
    this.gain = dbToGain(s.makeupDb);
  }

  private control(): void {
    this.levelDb = 10 * Math.log10(this.power + 1e-12);
    const want = agcGainDb(this.levelDb, this.settings);
    this.gainDb += (want - this.gainDb) * (want < this.gainDb ? this.kAttack : this.kRelease);
    this.gainStep = (dbToGain(this.gainDb) - this.gain) / BLOCK;
  }

  /** `tyreL/R` is the grip gauge, on its own input so that it can keep a minimum gain. */
  process(
    inL: Float32Array, inR: Float32Array, tyreL: Float32Array, tyreR: Float32Array, outL: Float32Array, outR: Float32Array, n: number,
  ): void {
    for (let at = 0; at < n; at += CHUNK) this.chunk(inL, inR, tyreL, tyreR, outL, outR, at, Math.min(CHUNK, n - at));
  }

  /** `n` samples from `at` on. One stage after the other, each for all of them. */
  private chunk(
    inL: Float32Array, inR: Float32Array, tyreL: Float32Array, tyreR: Float32Array, outL: Float32Array, outR: Float32Array, at: number, n: number,
  ): void {
    const { white, signals, noise, tyreFloor, kUp, kDown, kLimitDown, kLimitUp, ceiling } = this;
    const [l, r, gl, gr] = signals as [Float64Array, Float64Array, Float64Array, Float64Array];
    const width = this.settings.width;

    this.rng.fill(white, n);
    let pink = this.pink;
    for (let i = 0; i < n; i++) {
      // Hiss with a low tilt, close to -3 dB per octave over the band that survives.
      const w = white[i]! * 2 - 1;
      pink += (w - pink) * 0.06;
      const hiss = (w * 0.95 + pink * 5) * noise;
      l[i] = inL[at + i]! + hiss;
      r[i] = inR[at + i]! + hiss;
      gl[i] = tyreL[at + i]!;
      gr[i] = tyreR[at + i]!;
    }
    this.pink = pink;

    for (let k = 0; k < this.pre.length; k++) Biquad.four(this.pre[k]!, signals, n);

    let { power, gain, gainStep } = this;
    for (let i = 0; i < n; i++) {
      const mid = 0.5 * (l[i]! + r[i]!);
      const side = 0.5 * (l[i]! - r[i]!) * width;
      const tyreMid = 0.5 * (gl[i]! + gr[i]!);
      const tyreSide = 0.5 * (gl[i]! - gr[i]!) * width;

      const e = (mid + tyreMid) * (mid + tyreMid) + (side + tyreSide) * (side + tyreSide);
      power += (e - power) * (e > power ? kUp : kDown);
      if (this.count === 0) {
        this.power = power;
        this.gain = gain;
        this.control();
        gainStep = this.gainStep;
      }
      this.count = (this.count + 1) % BLOCK;
      gain += gainStep;

      const tyreGain = gain > tyreFloor ? gain : tyreFloor;
      l[i] = (mid + side) * gain + (tyreMid + tyreSide) * tyreGain;
      r[i] = (mid - side) * gain + (tyreMid - tyreSide) * tyreGain;
    }
    this.power = power;
    this.gain = gain;

    this.clip.process(l, r, n);

    let limit = this.limit;
    for (let i = 0; i < n; i++) {
      const x = l[i]!;
      const y = r[i]!;
      const peak = Math.max(Math.abs(x), Math.abs(y));
      const want = peak * limit > ceiling ? ceiling / peak : 1;
      limit += (want - limit) * (want < limit ? kLimitDown : kLimitUp);
      outL[at + i] = clamp(x * limit, -ceiling, ceiling);
      outR[at + i] = clamp(y * limit, -ceiling, ceiling);
    }
    this.limit = limit;
  }
}
