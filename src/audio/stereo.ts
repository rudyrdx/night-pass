/**
 * The car stereo: a late-1980s head unit and two door speakers, heard from the
 * driver's head. Stages and numbers: audio-design.md, section 7.
 */
import { softClip } from './dsp/camera.ts';
import { dbToGain } from './dsp/math.ts';
import { musicKnobDb, OFF } from './mix.ts';
import { filterNode, gainNode, type FilterSpec } from './nodes.ts';

export interface CarStereo {
  input: AudioNode;
  output: AudioNode;
  setKnob(v: number): void;
  /** 0 in the cabin .. 1 heard through the bodywork from outside. */
  setOutside(v: number): void;
  /** Fade the music up, `delay` seconds from now. */
  fadeIn(delay: number): void;
  /** A hard impact makes the tape skip and drag. */
  jolt(): void;
}

/** Level of the stereo in the dry sum with the knob at its default, dBFS RMS. */
export const STEREO_DB = -26;
/** Input trim: brings -14 LUFS material to about that, after the small speakers have dropped its bass. */
const TRIM_DB = -8;

export function buildCarStereo(ctx: BaseAudioContext): CarStereo {
  const gain = (v: number): GainNode => gainNode(ctx, v);
  const input = gain(1);
  input.channelCount = 2;
  input.channelCountMode = 'explicit';

  // Tape: wow and flutter as a wandering delay.
  const tape = ctx.createDelay(0.05);
  const BASE = 0.004;
  tape.delayTime.value = BASE;
  for (const [hz, depth] of [[0.7, 0.0012], [9, 0.0005]] as const) {
    const osc = ctx.createOscillator();
    osc.frequency.value = hz;
    osc.connect(gain(depth / (2 * Math.PI * hz))).connect(tape.delayTime);
    osc.start();
  }

  // The knob sits before the little amplifier, so turning it up is what makes it clip.
  const knob = gain(1);
  const amp = ctx.createWaveShaper();
  amp.oversample = '4x';
  const curve = new Float32Array(2049);
  // Input range is +-2 (6 dB of knob above full scale); the output bends from -3 dBFS.
  for (let i = 0; i < curve.length; i++) curve[i] = softClip(((i / (curve.length - 1)) * 2 - 1) * 2, 0.7, 1);
  amp.curve = curve;
  const power = gain(0);
  input.connect(tape).connect(knob).connect(gain(0.5)).connect(amp).connect(power);

  const cones: FilterSpec[] = [
    { kind: 'highpass', hz: 120, q: Math.SQRT1_2 },
    { kind: 'peak', hz: 190, q: 1.6, db: 4 },
    { kind: 'peak', hz: 1300, q: 1, db: 3 },
    { kind: 'lowpass', hz: 7000, q: Math.SQRT1_2 },
  ];
  let node: AudioNode = power.connect(gain(dbToGain(TRIM_DB)));
  for (const f of cones) node = node.connect(filterNode(ctx, f));

  // Left-hand drive: the driver's door is nearer. Then 60% width.
  const split = ctx.createChannelSplitter(2);
  const merge = ctx.createChannelMerger(2);
  node.connect(split);
  const near = gain(dbToGain(1.5));
  const far = gain(dbToGain(-1.5));
  const late = ctx.createDelay(0.01);
  late.delayTime.value = 0.0006;
  split.connect(near, 0);
  split.connect(far, 1);
  far.connect(late);
  near.connect(gain(0.8)).connect(merge, 0, 0);
  near.connect(gain(0.2)).connect(merge, 0, 1);
  late.connect(gain(0.8)).connect(merge, 0, 1);
  late.connect(gain(0.2)).connect(merge, 0, 0);

  // Glass and dashboard a hand's width away: two short reflections, no tail.
  const output = gain(1);
  const body = filterNode(ctx, { kind: 'lowpass', hz: 20000, q: Math.SQRT1_2 });
  const mix = gain(1);
  mix.connect(body).connect(output);
  merge.connect(mix);
  const dull = filterNode(ctx, { kind: 'lowpass', hz: 4000, q: Math.SQRT1_2 });
  merge.connect(dull);
  for (const [ms, db] of [[3.1, -8], [5.3, -10]] as const) {
    const d = ctx.createDelay(0.02);
    d.delayTime.value = ms / 1000;
    dull.connect(d).connect(gain(dbToGain(db))).connect(mix);
  }

  return {
    input,
    output,
    setKnob(v) {
      const db = musicKnobDb(v);
      knob.gain.setTargetAtTime(db <= OFF ? 0 : dbToGain(db), ctx.currentTime, 0.03);
    },
    setOutside(v) {
      output.gain.setTargetAtTime(dbToGain(-18 * v), ctx.currentTime, 0.05);
      body.frequency.setTargetAtTime(v > 0 ? 400 : 20000, ctx.currentTime, 0.05);
    },
    fadeIn(delay) {
      const t = ctx.currentTime + delay;
      power.gain.cancelScheduledValues(ctx.currentTime);
      power.gain.setValueAtTime(0, t);
      power.gain.linearRampToValueAtTime(1, t + 0.3);
    },
    jolt() {
      const t = ctx.currentTime;
      // 40 ms of nothing, then the tape drags 3% slow and catches up.
      power.gain.cancelScheduledValues(t);
      power.gain.setTargetAtTime(0, t, 0.003);
      power.gain.setTargetAtTime(1, t + 0.04, 0.008);
      tape.delayTime.cancelScheduledValues(t);
      tape.delayTime.setTargetAtTime(BASE + 0.00375, t + 0.04, 0.125);
      tape.delayTime.setTargetAtTime(BASE, t + 1.2, 1.5);
    },
  };
}
