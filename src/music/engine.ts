/**
 * The synth: plays one baked `Song` at a time and writes finished stereo audio.
 * Plain typed-array code with no Web Audio in it, so the same class runs in the
 * AudioWorklet and in Node (tests, WAV renders). Nothing is allocated while playing.
 *
 * Voices -> six orbits (each can be ducked by the kick) -> dry + chorus + echo + reverb
 *        -> speed filter -> look-ahead limiter -> volume.
 */
import {
  ATTACK, BEAT, CHORUS, CUTOFF, DECAY, DELAY, DETUNE, DRIVE, DRUM_BASE, DRUMS, DUCKATTACK, DUCKDEPTH, DUCKMASK, DUR, FMH, FMI,
  FREQ, GAIN, HCUT, LPATTACK, LPDECAY, LPENV, ORBIT, ORBITS, OSC, PAN, RELEASE, RES, ROOM, SOUND, STRIDE, SUSTAIN, UNISON, VIB, VIBMOD,
  type DrumKit, type Song,
} from './song.ts';

/** Largest block handled at once; also the limiter's look-ahead. */
const BLOCK = 128;
const MAX_UNISON = 7;
export const MAX_SYNTH_VOICES = 40;
export const MAX_DRUM_VOICES = 20;
/** Output ceiling, -2.4 dBFS: leaves room for peaks between samples to stay under -1. */
const CEILING = 0.76;
const TAU = Math.PI * 2;

export class Voice {
  on = false;
  type = 0;
  orbit = 0;
  /** Samples until the note starts, inside the current block. */
  wait = 0;
  /** Samples until the note is let go. */
  gate = 0;
  age = 0;
  freq = 0;
  target = 0;
  osc = 1;
  readonly ph = new Float64Array(MAX_UNISON);
  readonly ratio = new Float64Array(MAX_UNISON);
  readonly gl = new Float64Array(MAX_UNISON);
  readonly gr = new Float64Array(MAX_UNISON);
  // loudness envelope
  env = 0;
  attacking = true;
  aInc = 0;
  dCoef = 0;
  sus = 0;
  rCoef = 0;
  // filter
  cut = 0;
  k = 1.4;
  lpenv = 0;
  fe = 0;
  fAttacking = false;
  fInc = 0;
  fDec = 0;
  hcut = 0;
  /** [low-pass L, R, second low-pass, (spare), high-pass L, R], two states each. */
  readonly z = new Float64Array(12);
  drive = 0;
  fmi = 0;
  fmh = 0;
  fmPh = 0;
  /** Vibrato: radians a sample, and depth in octaves. */
  vib = 0;
  vibDepth = 0;
  gainL = 0;
  gainR = 0;
  echo = 0;
  room = 0;
  chorus = 0;
}

class Hit {
  on = false;
  l!: Float32Array;
  r!: Float32Array;
  pos = 0;
  rate = 1;
  orbit = 0;
  wait = 0;
  gainL = 0;
  gainR = 0;
  echo = 0;
  room = 0;
  age = 0;
}

/** Adds one of the detuned saws of a voice to both sides. */
export function saw(v: Voice, j: number, freq: number, sr: number, tl: Float32Array, tr: Float32Array, from: number, n: number): void {
  const inc = (freq * v.ratio[j]) / sr;
  const edge = 1 - inc;
  const gl = v.gl[j];
  const gr = v.gr[j];
  let ph = v.ph[j];
  for (let i = from; i < n; i++) {
    ph += inc;
    if (ph >= 1) ph -= 1;
    let y = 2 * ph - 1;
    // Smooth the jump over two samples (polyBLEP), which keeps aliasing down.
    if (ph < inc) {
      const t = ph / inc;
      y -= t + t - t * t - 1;
    } else if (ph > edge) {
      const t = (ph - 1) / inc;
      y -= t * t + t + t + 1;
    }
    tl[i] += y * gl;
    tr[i] += y * gr;
  }
  v.ph[j] = ph;
}

/** The same for two of them at once. They are added one after the other, in single precision, as `saw` would. */
export function saws(v: Voice, j: number, freq: number, sr: number, tl: Float32Array, tr: Float32Array, from: number, n: number): void {
  const incA = (freq * v.ratio[j]) / sr;
  const incB = (freq * v.ratio[j + 1]) / sr;
  const edgeA = 1 - incA;
  const edgeB = 1 - incB;
  const lA = v.gl[j];
  const rA = v.gr[j];
  const lB = v.gl[j + 1];
  const rB = v.gr[j + 1];
  let a = v.ph[j];
  let b = v.ph[j + 1];
  for (let i = from; i < n; i++) {
    a += incA;
    if (a >= 1) a -= 1;
    b += incB;
    if (b >= 1) b -= 1;
    let y = 2 * a - 1;
    let z = 2 * b - 1;
    if (a < incA) {
      const t = a / incA;
      y -= t + t - t * t - 1;
    } else if (a > edgeA) {
      const t = (a - 1) / incA;
      y -= t * t + t + t + 1;
    }
    if (b < incB) {
      const t = b / incB;
      z -= t + t - t * t - 1;
    } else if (b > edgeB) {
      const t = (b - 1) / incB;
      z -= t * t + t + t + 1;
    }
    tl[i] = Math.fround(tl[i] + y * lA) + z * lB;
    tr[i] = Math.fround(tr[i] + y * rA) + z * rB;
  }
  v.ph[j] = a;
  v.ph[j + 1] = b;
}

/** Low-pass a stretch of a buffer in place, two poles. */
export function lowpass(x: Float32Array, a: number, b: number, z: Float64Array, o: number, g: number, k: number): void {
  const a1 = 1 / (1 + g * (g + k));
  const a2 = g * a1;
  const a3 = g * a2;
  let s1 = z[o];
  let s2 = z[o + 1];
  for (let i = a; i < b; i++) {
    const v3 = x[i] - s2;
    const v1 = a1 * s1 + a2 * v3;
    const v2 = s2 + a2 * s1 + a3 * v3;
    s1 = 2 * v1 - s1;
    s2 = 2 * v2 - s2;
    x[i] = v2;
  }
  z[o] = s1;
  z[o + 1] = s2;
}

/** The same for the left and the right side of one voice, together. */
export function lowpass2(l: Float32Array, r: Float32Array, a: number, b: number, z: Float64Array, o: number, p: number, g: number, k: number): void {
  const a1 = 1 / (1 + g * (g + k));
  const a2 = g * a1;
  const a3 = g * a2;
  let s1 = z[o];
  let s2 = z[o + 1];
  let t1 = z[p];
  let t2 = z[p + 1];
  for (let i = a; i < b; i++) {
    const v3 = l[i] - s2;
    const w3 = r[i] - t2;
    const v1 = a1 * s1 + a2 * v3;
    const w1 = a1 * t1 + a2 * w3;
    const v2 = s2 + a2 * s1 + a3 * v3;
    const w2 = t2 + a2 * t1 + a3 * w3;
    s1 = 2 * v1 - s1;
    t1 = 2 * w1 - t1;
    s2 = 2 * v2 - s2;
    t2 = 2 * w2 - t2;
    l[i] = v2;
    r[i] = w2;
  }
  z[o] = s1;
  z[o + 1] = s2;
  z[p] = t1;
  z[p + 1] = t2;
}

export function highpass(x: Float32Array, a: number, b: number, z: Float64Array, o: number, g: number, k: number): void {
  const a1 = 1 / (1 + g * (g + k));
  const a2 = g * a1;
  const a3 = g * a2;
  let s1 = z[o];
  let s2 = z[o + 1];
  for (let i = a; i < b; i++) {
    const x0 = x[i];
    const v3 = x0 - s2;
    const v1 = a1 * s1 + a2 * v3;
    const v2 = s2 + a2 * s1 + a3 * v3;
    s1 = 2 * v1 - s1;
    s2 = 2 * v2 - s2;
    x[i] = x0 - k * v1 - v2;
  }
  z[o] = s1;
  z[o + 1] = s2;
}

/** The same for the left and the right side of one voice, together. */
export function highpass2(l: Float32Array, r: Float32Array, a: number, b: number, z: Float64Array, o: number, p: number, g: number, k: number): void {
  const a1 = 1 / (1 + g * (g + k));
  const a2 = g * a1;
  const a3 = g * a2;
  let s1 = z[o];
  let s2 = z[o + 1];
  let t1 = z[p];
  let t2 = z[p + 1];
  for (let i = a; i < b; i++) {
    const x0 = l[i];
    const y0 = r[i];
    const v3 = x0 - s2;
    const w3 = y0 - t2;
    const v1 = a1 * s1 + a2 * v3;
    const w1 = a1 * t1 + a2 * w3;
    const v2 = s2 + a2 * s1 + a3 * v3;
    const w2 = t2 + a2 * t1 + a3 * w3;
    s1 = 2 * v1 - s1;
    t1 = 2 * w1 - t1;
    s2 = 2 * v2 - s2;
    t2 = 2 * w2 - t2;
    l[i] = x0 - k * v1 - v2;
    r[i] = y0 - k * w1 - w2;
  }
  z[o] = s1;
  z[o + 1] = s2;
  z[p] = t1;
  z[p + 1] = t2;
}

function send(l: Float64Array, r: Float64Array, amount: number, outL: Float32Array, outR: Float32Array, from: number, n: number): void {
  for (let i = from; i < n; i++) {
    outL[i] += l[i] * amount;
    outR[i] += r[i] * amount;
  }
}

/** Eight delay lines feeding each other through a Hadamard matrix. */
export class Reverb {
  private readonly lines: Float32Array[] = [];
  private readonly len: number[] = [];
  private readonly at = new Int32Array(8);
  private readonly damp = new Float64Array(8);
  private readonly fb = new Float64Array(8);
  private readonly pre: Float32Array;
  private preAt = 0;
  private hpL = 0;
  private quiet = 0;

  constructor(private readonly sr: number) {
    for (const ms of [29.7, 34.1, 38.9, 43.3, 47.9, 53.7, 59.3, 66.1]) {
      const n = Math.round((ms / 1000) * sr);
      this.len.push(n);
      this.lines.push(new Float32Array(n));
    }
    this.pre = new Float32Array(Math.round(0.018 * sr));
  }

  setTime(seconds: number): void {
    for (let i = 0; i < 8; i++) this.fb[i] = Math.pow(10, (-3 * this.len[i]) / (this.sr * seconds)) / Math.sqrt(8);
  }

  clear(): void {
    for (const l of this.lines) l.fill(0);
    this.damp.fill(0);
    this.pre.fill(0);
    this.hpL = 0;
    this.quiet = 0;
  }

  process(inL: Float32Array, inR: Float32Array, outL: Float32Array, outR: Float32Array, n: number): void {
    let peak = 0;
    for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(inL[i]) + Math.abs(inR[i]));
    if (peak < 1e-6) {
      if (this.quiet > this.sr * 6) return;
      this.quiet += n;
    } else this.quiet = 0;
    // Written out for the eight lines, all of it in plain variables: this runs for every sample of the music.
    const { len, at, damp, fb, pre } = this;
    const [m0, m1, m2, m3, m4, m5, m6, m7] = this.lines;
    let { preAt, hpL } = this;
    let i0 = at[0], i1 = at[1], i2 = at[2], i3 = at[3], i4 = at[4], i5 = at[5], i6 = at[6], i7 = at[7];
    let d0 = damp[0], d1 = damp[1], d2 = damp[2], d3 = damp[3], d4 = damp[4], d5 = damp[5], d6 = damp[6], d7 = damp[7];
    const f0 = fb[0], f1 = fb[1], f2 = fb[2], f3 = fb[3], f4 = fb[4], f5 = fb[5], f6 = fb[6], f7 = fb[7];
    const n0 = len[0], n1 = len[1], n2 = len[2], n3 = len[3], n4 = len[4], n5 = len[5], n6 = len[6], n7 = len[7];
    const turn = pre.length;
    for (let i = 0; i < n; i++) {
      const dry = (inL[i] + inR[i]) * 0.5;
      const x0 = pre[preAt];
      pre[preAt] = dry;
      if (++preAt >= turn) preAt = 0;
      // Keep the low end out of the tail.
      hpL += (x0 - hpL) * 0.035;
      const x = x0 - hpL + 1e-18;
      d0 += (m0[i0] - d0) * 0.42;
      d1 += (m1[i1] - d1) * 0.42;
      d2 += (m2[i2] - d2) * 0.42;
      d3 += (m3[i3] - d3) * 0.42;
      d4 += (m4[i4] - d4) * 0.42;
      d5 += (m5[i5] - d5) * 0.42;
      d6 += (m6[i6] - d6) * 0.42;
      d7 += (m7[i7] - d7) * 0.42;
      const v0 = d0 * f0, v1 = d1 * f1, v2 = d2 * f2, v3 = d3 * f3, v4 = d4 * f4, v5 = d5 * f5, v6 = d6 * f6, v7 = d7 * f7;
      outL[i] += v0 + v2 - v4 + v6;
      outR[i] += v1 - v3 + v5 + v7;
      // Hadamard butterflies: neighbours, then two apart, then four.
      const a0 = v0 + v1, a1 = v0 - v1, a2 = v2 + v3, a3 = v2 - v3, a4 = v4 + v5, a5 = v4 - v5, a6 = v6 + v7, a7 = v6 - v7;
      const b0 = a0 + a2, b1 = a1 + a3, b2 = a0 - a2, b3 = a1 - a3, b4 = a4 + a6, b5 = a5 + a7, b6 = a4 - a6, b7 = a5 - a7;
      m0[i0] = b0 + b4 + x;
      m1[i1] = b1 + b5 + -x;
      m2[i2] = b2 + b6 + x;
      m3[i3] = b3 + b7 + -x;
      m4[i4] = b0 - b4 + x;
      m5[i5] = b1 - b5 + -x;
      m6[i6] = b2 - b6 + x;
      m7[i7] = b3 - b7 + -x;
      if (++i0 >= n0) i0 = 0;
      if (++i1 >= n1) i1 = 0;
      if (++i2 >= n2) i2 = 0;
      if (++i3 >= n3) i3 = 0;
      if (++i4 >= n4) i4 = 0;
      if (++i5 >= n5) i5 = 0;
      if (++i6 >= n6) i6 = 0;
      if (++i7 >= n7) i7 = 0;
    }
    this.preAt = preAt;
    this.hpL = hpL;
    at[0] = i0; at[1] = i1; at[2] = i2; at[3] = i3; at[4] = i4; at[5] = i5; at[6] = i6; at[7] = i7;
    damp[0] = d0; damp[1] = d1; damp[2] = d2; damp[3] = d3; damp[4] = d4; damp[5] = d5; damp[6] = d6; damp[7] = d7;
  }
}

/**
 * The slow shimmer of an old string machine: the same sound again from two
 * short delays, one per side, whose lengths drift in opposite directions.
 */
class Chorus {
  private readonly line = new Float32Array(4096);
  private at = 0;
  private phase = 0;
  private quiet = 1e9;

  constructor(private readonly sr: number) {}

  clear(): void {
    this.line.fill(0);
    this.phase = 0;
    this.quiet = 1e9;
  }

  /** Delay in samples for the left side at LFO phase `p`; the right side is half a turn away. */
  private delay(p: number): number {
    return (0.0072 + 0.0021 * Math.sin(TAU * p)) * this.sr;
  }

  process(x: Float32Array, outL: Float32Array, outR: Float32Array, n: number): void {
    let peak = 0;
    for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(x[i]));
    this.quiet = peak < 1e-6 ? this.quiet + n : 0;
    // Nothing has gone in for longer than the line is deep: nothing can come out.
    if (this.quiet > this.line.length) return;
    const { line } = this;
    const mask = line.length - 1;
    const next = (this.phase + (0.55 * n) / this.sr) % 1;
    let a = this.delay(this.phase);
    let b = this.delay(this.phase + 0.5);
    const da = (this.delay(next) - a) / n;
    const db = (this.delay(next + 0.5) - b) / n;
    for (let i = 0; i < n; i++) {
      const at = this.at;
      line[at] = x[i];
      const pa = at - a + line.length;
      const pb = at - b + line.length;
      const ia = pa | 0;
      const ib = pb | 0;
      const la = line[ia & mask];
      const lb = line[ib & mask];
      outL[i] += la + (line[(ia + 1) & mask] - la) * (pa - ia);
      outR[i] += lb + (line[(ib + 1) & mask] - lb) * (pb - ib);
      a += da;
      b += db;
      this.at = (at + 1) & mask;
    }
    this.phase = next;
  }
}

export class MusicEngine {
  /** Highest number of voices heard at once since the last load. */
  peakSynth = 0;
  peakDrums = 0;
  /** True once the last event and its tail are over. */
  ended = false;

  private song: Song | null = null;
  private pos = 0;
  private next = 0;
  private samplesPerBeat = 1;
  private readonly voices = Array.from({ length: MAX_SYNTH_VOICES }, () => new Voice());
  private readonly hits = Array.from({ length: MAX_DRUM_VOICES }, () => new Hit());
  private readonly tl = new Float32Array(BLOCK);
  private readonly tr = new Float32Array(BLOCK);
  private readonly mixL = new Float32Array(BLOCK);
  private readonly mixR = new Float32Array(BLOCK);
  private readonly echoL = new Float32Array(BLOCK);
  private readonly echoR = new Float32Array(BLOCK);
  private readonly roomL = new Float32Array(BLOCK);
  private readonly roomR = new Float32Array(BLOCK);
  private readonly chorusIn = new Float32Array(BLOCK);
  /** One voice as it goes into the mix, for its sends. Not rounded. */
  private readonly sentL = new Float64Array(BLOCK);
  private readonly sentR = new Float64Array(BLOCK);
  // ducking, per orbit
  private readonly duck: Float32Array[] = Array.from({ length: ORBITS }, () => new Float32Array(BLOCK));
  private readonly duckT = new Float64Array(ORBITS).fill(1e9);
  private readonly duckLen = new Float64Array(ORBITS).fill(1);
  private readonly duckDepth = new Float64Array(ORBITS);
  private readonly duckNow = new Float64Array(ORBITS).fill(1);
  // echo
  private readonly dl = new Float32Array(1 << 17);
  private readonly dr = new Float32Array(1 << 17);
  private dAt = 0;
  private dLen = 1;
  private dLpL = 0;
  private dLpR = 0;
  private dHpL = 0;
  private dHpR = 0;
  private readonly reverb: Reverb;
  private readonly chorus: Chorus;
  // speed filter
  private readonly z = new Float64Array(4);
  private open = 1;
  // limiter
  private readonly holdL = new Float32Array(BLOCK);
  private readonly holdR = new Float32Array(BLOCK);
  private holdNeed = 1;
  private limit = 1;
  private readonly limitRelease: number;
  private seed = 12345;

  constructor(readonly sr: number, private readonly kit: DrumKit) {
    this.reverb = new Reverb(sr);
    this.chorus = new Chorus(sr);
    this.limitRelease = 1 - Math.exp(-BLOCK / (sr * 0.12));
  }

  load(song: Song): void {
    this.song = song;
    this.pos = 0;
    this.next = 0;
    this.ended = false;
    this.peakSynth = 0;
    this.peakDrums = 0;
    this.samplesPerBeat = (this.sr * 60) / song.bpm;
    for (const v of this.voices) v.on = false;
    for (const h of this.hits) h.on = false;
    this.duckT.fill(1e9);
    this.duckNow.fill(1);
    this.dl.fill(0);
    this.dr.fill(0);
    this.dLen = Math.min(this.dl.length - 1, Math.round(song.echoBeats * this.samplesPerBeat));
    this.dLpL = this.dLpR = this.dHpL = this.dHpR = 0;
    this.reverb.clear();
    this.chorus.clear();
    this.reverb.setTime(song.roomSeconds);
    this.holdL.fill(0);
    this.holdR.fill(0);
    this.holdNeed = this.limit = 1;
    this.seed = 12345;
  }

  /** Position in bars. */
  get bar(): number {
    return this.pos / (this.samplesPerBeat * 4);
  }

  /** Jump to a bar without playing what lies between (tests and renders). */
  seek(bar: number): void {
    const song = this.song;
    if (!song) return;
    this.pos = Math.round(bar * 4 * this.samplesPerBeat);
    this.next = 0;
    while (this.next < song.events.length && song.events[this.next + BEAT] < bar * 4) this.next += STRIDE;
  }

  /**
   * Play a second of the busiest part into nothing, so the code is compiled
   * before the first note is due. Cold, one block can take several times longer.
   */
  warmUp(song: Song): void {
    const l = new Float32Array(BLOCK);
    const r = new Float32Array(BLOCK);
    this.load(song);
    this.seek(Math.floor(song.bars * 0.5));
    for (let i = 0; i < this.sr; i += BLOCK) this.process(l, r, BLOCK, 1);
    this.load(song);
  }

  /** Write `n` (at most 128) samples. `open` is the speed filter, 0..1. */
  process(outL: Float32Array, outR: Float32Array, n: number, open: number): void {
    const song = this.song;
    if (!song) {
      outL.fill(0, 0, n);
      outR.fill(0, 0, n);
      return;
    }
    const { mixL, mixR, echoL, echoR, roomL, roomR } = this;
    mixL.fill(0);
    mixR.fill(0);
    echoL.fill(0);
    echoR.fill(0);
    roomL.fill(0);
    roomR.fill(0);
    this.chorusIn.fill(0);

    const end = this.pos + n;
    const ev = song.events;
    while (this.next < ev.length) {
      const at = Math.round(ev[this.next + BEAT] * this.samplesPerBeat);
      if (at >= end) break;
      this.trigger(ev, this.next, Math.max(0, at - this.pos));
      this.next += STRIDE;
    }
    this.renderDuck(n);

    let synths = 0;
    for (const v of this.voices) {
      if (!v.on) continue;
      synths++;
      this.renderVoice(v, n);
    }
    let drums = 0;
    for (const h of this.hits) {
      if (!h.on) continue;
      drums++;
      this.renderHit(h, n);
    }
    if (synths > this.peakSynth) this.peakSynth = synths;
    if (drums > this.peakDrums) this.peakDrums = drums;

    this.chorus.process(this.chorusIn, mixL, mixR, n);
    this.renderEcho(n, song.echoFeedback);
    this.reverb.process(roomL, roomR, mixL, mixR, n);
    this.master(outL, outR, n, song.trim, open);

    this.pos = end;
    // Leave the echo and reverb time to die away.
    if (end > song.bars * 4 * this.samplesPerBeat + this.sr * 3) this.ended = true;
  }

  private random(): number {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) | 0;
    return (this.seed >>> 0) / 4294967296;
  }

  private trigger(ev: Float32Array, e: number, wait: number): void {
    const mask = ev[e + DUCKMASK];
    if (mask > 0) {
      for (let o = 0; o < ORBITS; o++) {
        if (!((mask >> o) & 1)) continue;
        this.duckT[o] = -wait;
        this.duckLen[o] = Math.max(0.02, ev[e + DUCKATTACK]) * this.sr;
        this.duckDepth[o] = ev[e + DUCKDEPTH];
      }
    }
    const gain = ev[e + GAIN];
    if (gain <= 0) return;
    // Equal-power panning.
    const p = ((ev[e + PAN] + 1) * Math.PI) / 4;
    const gl = Math.cos(p) * Math.SQRT2 * gain;
    const gr = Math.sin(p) * Math.SQRT2 * gain;

    const type = ev[e + SOUND];
    if (type >= DRUM_BASE) {
      let h = this.hits[0];
      for (const c of this.hits) {
        if (!c.on) {
          h = c;
          break;
        }
        if (c.age > h.age) h = c;
      }
      const b = this.kit[DRUMS[type - DRUM_BASE]];
      h.on = true;
      h.age = 0;
      h.l = b.l;
      h.r = b.r;
      h.pos = 0;
      h.rate = ev[e + FREQ];
      h.orbit = ev[e + ORBIT];
      h.wait = wait;
      h.gainL = gl;
      h.gainR = gr;
      h.echo = ev[e + DELAY];
      h.room = ev[e + ROOM];
      return;
    }

    const sr = this.sr;
    const freq = ev[e + FREQ];
    const gate = Math.max(1, Math.round(ev[e + DUR] * sr));
    let v: Voice | null = null;
    if (type === OSC.acid) {
      // One voice, like the hardware: an overlapping note slides instead of starting again.
      for (const c of this.voices) if (c.on && c.type === OSC.acid) v = c;
      if (v && v.gate > 0) {
        v.target = freq;
        v.gate = wait + gate;
        v.cut = ev[e + CUTOFF];
        v.gainL = gl;
        v.gainR = gr;
        return;
      }
    }
    if (!v) {
      v = this.voices[0];
      for (const c of this.voices) {
        if (!c.on) {
          v = c;
          break;
        }
        // Steal the one that has been fading longest.
        if (c.age - (c.gate > 0 ? 1e7 : 0) > v.age - (v.gate > 0 ? 1e7 : 0)) v = c;
      }
    }

    v.on = true;
    v.age = 0;
    v.type = type;
    v.orbit = ev[e + ORBIT];
    v.wait = wait;
    v.gate = gate;
    v.freq = v.target = freq;
    v.env = 0;
    v.attacking = true;
    v.aInc = 1 / Math.max(1, ev[e + ATTACK] * sr);
    v.dCoef = Math.exp(-3 / Math.max(1, ev[e + DECAY] * sr));
    v.sus = ev[e + SUSTAIN];
    v.rCoef = Math.exp(-4.6 / Math.max(48, ev[e + RELEASE] * sr));
    v.cut = ev[e + CUTOFF];
    v.k = 2 - 1.86 * Math.min(1, ev[e + RES]);
    v.lpenv = ev[e + LPENV];
    v.fAttacking = ev[e + LPATTACK] > 0;
    v.fe = v.fAttacking ? 0 : 1;
    v.fInc = 32 / Math.max(32, ev[e + LPATTACK] * sr);
    v.fDec = Math.exp((-3 * 32) / Math.max(32, ev[e + LPDECAY] * sr));
    v.hcut = ev[e + HCUT];
    v.drive = ev[e + DRIVE];
    v.fmi = ev[e + FMI];
    v.fmh = ev[e + FMH];
    v.fmPh = 0;
    v.vib = (TAU * ev[e + VIB]) / sr;
    v.vibDepth = ev[e + VIBMOD] / 12;
    v.z.fill(0);
    v.echo = ev[e + DELAY];
    v.room = ev[e + ROOM];
    v.chorus = ev[e + CHORUS] * 0.5;

    const count = type === OSC.supersaw ? Math.max(1, Math.min(MAX_UNISON, Math.round(ev[e + UNISON]))) : 1;
    v.osc = count;
    v.gainL = gl * 0.32;
    v.gainR = gr * 0.32;
    const spread = ev[e + DETUNE];
    const norm = 1 / Math.sqrt(count);
    for (let j = 0; j < count; j++) {
      const x = count > 1 ? (j / (count - 1)) * 2 - 1 : 0;
      v.ph[j] = count > 1 ? this.random() : 0;
      // Slightly uneven spacing, so the beating never lines up.
      v.ratio[j] = Math.pow(2, (x * spread * (0.5 + 0.04 * j)) / 12);
      // Alternate the detuned pairs left and right.
      const side = count > 1 ? 0.75 * x * (j & 1 ? -1 : 1) : 0;
      v.gl[j] = norm * Math.sqrt(1 - side);
      v.gr[j] = norm * Math.sqrt(1 + side);
    }
  }

  private renderDuck(n: number): void {
    const attack = 1 - Math.exp(-1 / (this.sr * 0.0012));
    for (let o = 0; o < ORBITS; o++) {
      const d = this.duck[o];
      let t = this.duckT[o];
      let now = this.duckNow[o];
      const len = this.duckLen[o];
      if (t >= len && now > 0.9999) {
        d.fill(1, 0, n);
        continue;
      }
      const depth = this.duckDepth[o];
      for (let i = 0; i < n; i++, t++) {
        let want = 1;
        if (t >= 0 && t < len) {
          const p = t / len;
          want = 1 - depth * (1 - p * p * (3 - 2 * p));
        }
        now += (want - now) * (want < now ? attack : 1);
        d[i] = now;
      }
      this.duckT[o] = t;
      this.duckNow[o] = now;
    }
  }

  private renderVoice(v: Voice, n: number): void {
    const { tl, tr, mixL, mixR, echoL, echoR, roomL, roomR, sr } = this;
    const from = v.wait;
    v.wait = 0;
    v.age += n;
    const stereo = v.osc > 1;
    if (v.target !== v.freq) v.freq += (v.target - v.freq) * (1 - Math.exp(-n / (sr * 0.022)));
    let freq = v.freq;
    // Vibrato comes in late, the way a player leans into a held note.
    const lean = v.vibDepth > 0 ? Math.min(1, (v.age / sr - 0.22) / 0.4) : 0;
    if (lean > 0) freq *= Math.pow(2, v.vibDepth * lean * Math.sin(v.vib * v.age));

    // Oscillators
    switch (v.type) {
      case OSC.supersaw: {
        tl.fill(0, from, n);
        tr.fill(0, from, n);
        let j = 0;
        for (; j + 2 <= v.osc; j += 2) saws(v, j, freq, sr, tl, tr, from, n);
        if (j < v.osc) saw(v, j, freq, sr, tl, tr, from, n);
        break;
      }
      case OSC.square:
      case OSC.sawtooth:
      case OSC.acid: {
        const inc = freq / sr;
        const square = v.type === OSC.square;
        let ph = v.ph[0];
        for (let i = from; i < n; i++) {
          ph += inc;
          if (ph >= 1) ph -= 1;
          let y = square ? (ph < 0.5 ? 1 : -1) : 2 * ph - 1;
          const s = square ? -1 : 1;
          if (ph < inc) {
            const t = ph / inc;
            y -= s * (t + t - t * t - 1);
          } else if (ph > 1 - inc) {
            const t = (ph - 1) / inc;
            y -= s * (t * t + t + t + 1);
          }
          if (square) {
            let q = ph + 0.5;
            if (q >= 1) q -= 1;
            if (q < inc) {
              const t = q / inc;
              y += t + t - t * t - 1;
            } else if (q > 1 - inc) {
              const t = (q - 1) / inc;
              y += t * t + t + t + 1;
            }
          }
          tl[i] = y;
        }
        v.ph[0] = ph;
        break;
      }
      case OSC.triangle: {
        const inc = freq / sr;
        let ph = v.ph[0];
        for (let i = from; i < n; i++) {
          ph += inc;
          if (ph >= 1) ph -= 1;
          tl[i] = 4 * Math.abs(ph - 0.5) - 1;
        }
        v.ph[0] = ph;
        break;
      }
      case OSC.white:
        for (let i = from; i < n; i++) tl[i] = this.random() * 2 - 1;
        break;
      default: {
        // Sine, with frequency modulation when asked for (bells).
        const inc = freq / sr;
        const mInc = inc * v.fmh;
        let ph = v.ph[0];
        let m = v.fmPh;
        const index = v.fmi * v.env * v.env;
        for (let i = from; i < n; i++) {
          ph += inc;
          if (ph >= 1) ph -= 1;
          m += mInc;
          if (m >= 1) m -= 1;
          tl[i] = Math.sin(TAU * ph + (index > 0 ? index * Math.sin(TAU * m) : 0));
        }
        v.ph[0] = ph;
        v.fmPh = m;
      }
    }

    if (v.drive > 0) {
      const pre = 1 + v.drive * 4;
      const post = 1 / Math.sqrt(pre);
      for (let i = from; i < n; i++) {
        const x = tl[i] * pre;
        tl[i] = (x / (1 + Math.abs(x))) * post * 1.6;
      }
      if (stereo) {
        for (let i = from; i < n; i++) {
          const x = tr[i] * pre;
          tr[i] = (x / (1 + Math.abs(x))) * post * 1.6;
        }
      }
    }

    // Filters: coefficients every 32 samples.
    const z = v.z;
    if (v.hcut > 0) {
      const g = Math.tan((Math.PI * Math.min(v.hcut, sr * 0.45)) / sr);
      if (stereo) highpass2(tl, tr, from, n, z, 8, 10, g, 1.414);
      else highpass(tl, from, n, z, 8, g, 1.414);
    }
    if (v.cut > 0) {
      for (let a = from; a < n; a += 32) {
        const b = Math.min(n, a + 32);
        if (v.fAttacking) {
          v.fe += v.fInc;
          if (v.fe >= 1) {
            v.fe = 1;
            v.fAttacking = false;
          }
        } else v.fe *= v.fDec;
        const hz = Math.max(30, Math.min(sr * 0.44, v.cut * Math.pow(2, v.lpenv * v.fe)));
        const g = Math.tan((Math.PI * hz) / sr);
        if (stereo) lowpass2(tl, tr, a, b, z, 0, 2, g, v.k);
        else lowpass(tl, a, b, z, 0, g, v.k);
        // 12 dB per octave like Strudel's default; the acid voice gets the steep 24.
        if (v.type === OSC.acid) lowpass(tl, a, b, z, 4, g, 1.3);
      }
    }

    // Loudness envelope, then into the mix and the two sends.
    const duck = this.duck[v.orbit];
    const right = stereo ? tr : tl;
    const { gainL, gainR, echo, room, chorus, aInc, dCoef, sus, rCoef } = v;
    const { chorusIn, sentL, sentR } = this;
    let env = v.env;
    let gate = v.gate;
    let attacking = v.attacking;
    for (let i = from; i < n; i++) {
      if (gate > 0) {
        gate--;
        if (attacking) {
          env += aInc;
          if (env >= 1) {
            env = 1;
            attacking = false;
          }
        } else env = sus + (env - sus) * dCoef;
      } else env *= rCoef;
      const e = env * duck[i];
      const l = tl[i] * e * gainL;
      const r = right[i] * e * gainR;
      mixL[i] += l;
      mixR[i] += r;
      sentL[i] = l;
      sentR[i] = r;
    }
    // Nothing is added where a voice sends nothing.
    if (echo !== 0) send(sentL, sentR, echo, echoL, echoR, from, n);
    if (room !== 0) send(sentL, sentR, room, roomL, roomR, from, n);
    if (chorus !== 0) for (let i = from; i < n; i++) chorusIn[i] += (sentL[i] + sentR[i]) * chorus;
    v.env = env;
    v.gate = gate;
    v.attacking = attacking;
    if (env < 2e-4 && !attacking) v.on = false;
    else if (gate <= 0 && env < 2e-4) v.on = false;
  }

  private renderHit(h: Hit, n: number): void {
    const { mixL, mixR, echoL, echoR, roomL, roomR } = this;
    const duck = this.duck[h.orbit];
    const { l, r, rate, gainL, gainR, echo, room } = h;
    const last = l.length - 2;
    let pos = h.pos;
    h.age += n;
    for (let i = h.wait; i < n; i++) {
      const k = pos | 0;
      if (k > last) {
        h.on = false;
        break;
      }
      const f = pos - k;
      const a = (l[k] + (l[k + 1] - l[k]) * f) * gainL * duck[i];
      const b = (r[k] + (r[k + 1] - r[k]) * f) * gainR * duck[i];
      mixL[i] += a;
      mixR[i] += b;
      echoL[i] += a * echo;
      echoR[i] += b * echo;
      roomL[i] += a * room;
      roomR[i] += b * room;
      pos += rate;
    }
    h.pos = pos;
    h.wait = 0;
  }

  /** Echo that bounces between left and right, thinner on every pass. */
  private renderEcho(n: number, feedback: number): void {
    const { dl, dr, mixL, mixR, echoL, echoR, roomL, roomR } = this;
    const mask = dl.length - 1;
    const { dLen } = this;
    let { dAt: at, dLpL, dLpR, dHpL, dHpR } = this;
    for (let i = 0; i < n; i++) {
      const from = (at - dLen) & mask;
      const l = dl[from];
      const r = dr[from];
      mixL[i] += l;
      mixR[i] += r;
      roomL[i] += l * 0.2;
      roomR[i] += r * 0.2;
      dLpL += (r * feedback - dLpL) * 0.42;
      dLpR += (l * feedback - dLpR) * 0.42;
      dHpL += (dLpL - dHpL) * 0.03;
      dHpR += (dLpR - dHpR) * 0.03;
      dl[at] = (echoL[i] + echoR[i]) * 0.6 + dLpL - dHpL + 1e-18;
      dr[at] = echoR[i] * 0.25 + dLpR - dHpR + 1e-18;
      at = (at + 1) & mask;
    }
    this.dAt = at;
    this.dLpL = dLpL;
    this.dLpR = dLpR;
    this.dHpL = dHpL;
    this.dHpR = dHpR;
  }

  private master(outL: Float32Array, outR: Float32Array, n: number, trim: number, open: number): void {
    const { mixL, mixR, holdL, holdR } = this;
    for (let i = 0; i < n; i++) {
      mixL[i] *= trim;
      mixR[i] *= trim;
    }
    // Speed filter. Fully open it is skipped and costs nothing.
    this.open += (open - this.open) * 0.02;
    if (this.open < 0.995) {
      const g = Math.tan((Math.PI * Math.min(19000, 4200 * Math.pow(4.6, this.open))) / this.sr);
      lowpass2(mixL, mixR, 0, n, this.z, 0, 2, g, 1.414);
    }
    // Look-ahead limiter: what comes out now was measured one block ago, so the
    // gain is already down when a peak arrives and the ceiling is never crossed.
    let peak = 0;
    for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(mixL[i]), Math.abs(mixR[i]));
    const need = peak > CEILING ? CEILING / peak : 1;
    const start = this.limit;
    const stop = Math.min(need, this.holdNeed, start + (1 - start) * this.limitRelease);
    const step = (stop - start) / n;
    for (let i = 0; i < n; i++) {
      const g = start + step * (i + 1);
      outL[i] = holdL[i] * g;
      outR[i] = holdR[i] * g;
      holdL[i] = mixL[i];
      holdR[i] = mixR[i];
    }
    this.limit = stop;
    this.holdNeed = need;
  }

  /** Current limiter gain, 1 = not working. */
  get limiting(): number {
    return this.limit;
  }
}
