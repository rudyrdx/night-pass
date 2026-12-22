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

/** Soft clipping at four times the sample rate, so the crunch does not fold back as whistles. */
class OversampledClip {
  private static readonly fir = OversampledClip.design();
  // Ring buffers written twice, so every convolution reads one straight run.
  private readonly inBuf = new Float32Array(2 * PHASE);
  private readonly hiBuf = new Float32Array(2 * TAPS);
  private inAt = 0;
  private hiAt = 0;

  private static design(): Float32Array {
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
    return h;
  }

  constructor(
    private readonly from: number,
    private readonly to: number,
  ) {}

  step(x: number): number {
    const h = OversampledClip.fir;
    const { inBuf, hiBuf } = this;
    this.inAt = this.inAt === 0 ? PHASE - 1 : this.inAt - 1;
    const i0 = this.inAt;
    inBuf[i0] = inBuf[i0 + PHASE] = x;
    for (let p = 0; p < UP; p++) {
      let y = 0;
      for (let k = 0; k < PHASE; k++) y += h[p + k * UP]! * inBuf[i0 + k]!;
      this.hiAt = this.hiAt === 0 ? TAPS - 1 : this.hiAt - 1;
      hiBuf[this.hiAt] = hiBuf[this.hiAt + TAPS] = softClip(y * UP, this.from, this.to);
    }
    let out = 0;
    for (let k = 0, j = this.hiAt; k < TAPS; k++, j++) out += h[k]! * hiBuf[j]!;
    return out;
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
  private readonly pre: [Biquad[], Biquad[]];
  private readonly preTyre: [Biquad[], Biquad[]];
  private readonly tyreFloor: number;
  private readonly clip: [OversampledClip, OversampledClip];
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
    this.pre = [chain(), chain()];
    this.preTyre = [chain(), chain()];
    this.tyreFloor = dbToGain(s.tyreFloorDb);
    const from = dbToGain(s.clipFromDb), to = dbToGain(s.clipAtDb);
    this.clip = [new OversampledClip(from, to), new OversampledClip(from, to)];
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
    const [pl, pr] = this.pre;
    const [tl, tr] = this.preTyre;
    const width = this.settings.width;
    for (let i = 0; i < n; i++) {
      // Hiss with a low tilt, close to -3 dB per octave over the band that survives.
      const white = this.rng.next() * 2 - 1;
      this.pink += (white - this.pink) * 0.06;
      const hiss = (white * 0.95 + this.pink * 5) * this.noise;
      let l = inL[i]! + hiss;
      let r = inR[i]! + hiss;
      for (let k = 0; k < pl.length; k++) {
        l = pl[k]!.step(l);
        r = pr[k]!.step(r);
      }
      let gl = tyreL[i]!;
      let gr = tyreR[i]!;
      for (let k = 0; k < tl.length; k++) {
        gl = tl[k]!.step(gl);
        gr = tr[k]!.step(gr);
      }
      const mid = 0.5 * (l + r);
      const side = 0.5 * (l - r) * width;
      const tyreMid = 0.5 * (gl + gr);
      const tyreSide = 0.5 * (gl - gr) * width;

      const e = (mid + tyreMid) * (mid + tyreMid) + (side + tyreSide) * (side + tyreSide);
      this.power += (e - this.power) * (e > this.power ? this.kUp : this.kDown);
      if (this.count === 0) this.control();
      this.count = (this.count + 1) % BLOCK;
      this.gain += this.gainStep;

      const tyreGain = this.gain > this.tyreFloor ? this.gain : this.tyreFloor;
      l = this.clip[0].step((mid + side) * this.gain + (tyreMid + tyreSide) * tyreGain);
      r = this.clip[1].step((mid - side) * this.gain + (tyreMid - tyreSide) * tyreGain);

      const peak = Math.max(Math.abs(l), Math.abs(r));
      const want = peak * this.limit > this.ceiling ? this.ceiling / peak : 1;
      this.limit += (want - this.limit) * (want < this.limit ? this.kLimitDown : this.kLimitUp);
      outL[i] = clamp(l * this.limit, -this.ceiling, this.ceiling);
      outR[i] = clamp(r * this.limit, -this.ceiling, this.ceiling);
    }
  }
}
