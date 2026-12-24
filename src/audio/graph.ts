/**
 * The Web Audio graph. Built the same way on a live and on an offline context.
 *
 *   engine worklet -> cabin filter ─┐
 *   recorded loops -> filters ──────┼─> world ─┬─> dry sum -> stun filter ─┐
 *   one-shots, tunnel reverb ───────┘          │                           ├─> camera worklet
 *   car stereo ────────────────────────────────┘   tyre scrub and squeal ──┘
 */
import type { SimEvent, VehicleState } from '../core/types.ts';
import { ENGINE_REF } from './dsp/bank.ts';
import { BOOM, INTAKE } from './dsp/cabin.ts';
import type { CameraMicSettings } from './dsp/camera.ts';
import { dbToGain } from './dsp/math.ts';
import { Rng } from './dsp/random.ts';
import { HANDOVER, HANDOVER_FAST } from './ignition.ts';
import { eventLevelDb, FRONT, HARD_IMPACT, OFF, REAR, type AxleTargets, type AxleVoice, type MixTargets } from './mix.ts';
import { filterNode, gainNode, heardLevel, Knob, Level, Loop, type FilterSpec, type LoopSpec } from './nodes.ts';
import type { SoundSet, StartSound } from './sounds.ts';
import { tunnelImpulse, type LoopRole, type ShotRole } from './standin.ts';
import { buildCarStereo } from './stereo.ts';
import type { Beep } from './tones.ts';

const FLAT = Math.SQRT1_2;

interface Layer extends LoopSpec {
  sound: LoopRole;
  /** Tunnel reverb send, dB. */
  send?: number;
}

const scrub = (v: AxleVoice, rest: FilterSpec[]): Omit<Layer, 'sound'> => ({
  filters: [{ kind: 'bandpass', hz: v.hz[0], q: 1.1 }, ...rest], up: 0.035, down: 0.12, send: -12,
  sweep: { index: 0, lo: v.hz[0], hi: v.hz[1], rate: v.scrubRate },
});

const LAYERS = {
  roll: { sound: 'roll', filters: [{ kind: 'lowpass', hz: 600, q: FLAT }], up: 0.12, down: 0.12, sweep: { index: 0, lo: 230, hi: 1200 }, send: -12 },
  kerb: { sound: 'kerb', filters: [{ kind: 'lowpass', hz: 1400, q: FLAT }], up: 0.02, down: 0.05, send: -12 },
  gravel: { sound: 'gravel', filters: [{ kind: 'lowpass', hz: 5000, q: FLAT }], up: 0.03, down: 0.08, send: -12 },
  spray: { sound: 'spray', filters: [{ kind: 'highpass', hz: 1200, q: FLAT }, { kind: 'lowpass', hz: 5000, q: FLAT }], up: 0.15, down: 0.15, send: -12 },
  scrubFront: { sound: 'scrubLow', ...scrub(FRONT, [{ kind: 'highpass', hz: 380, q: FLAT }, { kind: 'lowpass', hz: 1600, q: FLAT }]) },
  scrubRear: { sound: 'scrubHigh', ...scrub(REAR, [{ kind: 'highpass', hz: 1100, q: FLAT }]) },
  squealFront: { sound: 'squeal', filters: [{ kind: 'highpass', hz: 350, q: FLAT }, { kind: 'lowpass', hz: 2200, q: FLAT }], up: 0.04, down: 0.16, send: -12 },
  squealRear: { sound: 'squeal', filters: [{ kind: 'highpass', hz: 700, q: FLAT }], up: 0.04, down: 0.16, send: -12 },
  wind: { sound: 'wind', filters: [{ kind: 'bandpass', hz: 700, q: 0.7 }], up: 0.25, down: 0.25, sweep: { index: 0, lo: 300, hi: 1200 } },
  // Quicker than the design's 180 ms, which cannot reach its own -70 dB in 0.4 s at a tunnel mouth.
  rainRoof: { sound: 'rainRoof', filters: [{ kind: 'highpass', hz: 150, q: FLAT }], up: 0.08, down: 0.09 },
  rainGlass: { sound: 'rainGlass', filters: [{ kind: 'highpass', hz: 700, q: FLAT }], up: 0.08, down: 0.09 },
  rattleBed: { sound: 'rattleBed', filters: [{ kind: 'highpass', hz: 500, q: FLAT }], up: 0.1, down: 0.15 },
  scrapeMetal: { sound: 'scrapeMetal', filters: [{ kind: 'highpass', hz: 800, q: FLAT }, { kind: 'lowpass', hz: 4000, q: FLAT }], up: 0.03, down: 0.15, send: -4 },
  scrapeRough: { sound: 'scrapeRough', filters: [{ kind: 'lowpass', hz: 2500, q: FLAT }], up: 0.03, down: 0.15, send: -4 },
} satisfies Record<string, Layer>;

type LoopLayer = keyof typeof LAYERS;
/** Layers that can be heard on their own in an offline render. */
export type LayerName = LoopLayer | 'horn' | 'engine' | 'shots' | 'music' | 'tunnel';
const TYRE_LAYERS: readonly LoopLayer[] = ['scrubFront', 'scrubRear', 'squealFront', 'squealRear'];

/** Metres between the axles: sets the gap between the two thumps over a joint in the road. */
const WHEELBASE = 2.55;
/** Engine level at idle in the dry sum, dBFS (engineLevelDb at rest). */
const IDLE_DB = -33;
/** The game cranks for about this long before the engine catches. */
const CRANK_SECONDS = 0.7;
const START_BOOST = dbToGain(7);
/** Skip into a recording that cranks for longer than the game does. */
const startOffset = (s: StartSound): number => Math.max(0, s.catches - CRANK_SECONDS);
/** Seconds from the first crank until the recording idles, 0 without one. */
export const startIdle = (s: StartSound | null): number => (s ? s.idle - startOffset(s) : 0);

export interface GraphOptions {
  camera: CameraMicSettings;
  meter: boolean;
  /** Offline checks: keep only these layers. */
  solo?: readonly LayerName[];
  /** Offline checks: skip the camera microphone and hear the dry sum. */
  tapDry?: boolean;
  /** Route the car stereo to `musicOutput` instead of mixing it into the camera/master path. */
  separateMusic?: boolean;
}

export interface Graph {
  readonly output: AudioNode;
  readonly camera: AudioWorkletNode | null;
  readonly musicInput: AudioNode;
  readonly musicOutput: AudioNode;
  apply(t: MixTargets): void;
  event(e: SimEvent, vehicle: VehicleState | null): void;
  setMusicKnob(v: number): void;
  powerOnMusic(delay: number): void;
  /** The click of the head unit's switch. */
  stereoSwitch(): void;
  /** Everything outside the car stereo: closed while the game is paused. */
  setWorld(on: boolean): void;
  beep(kind: Beep): void;
  /** Both axles running over the timing loop in the road. */
  timingLine(speed: number): void;
}

export function buildGraph(ctx: BaseAudioContext, sounds: SoundSet, opts: GraphOptions): Graph {
  const rng = new Rng(99);
  const keep = (name: LayerName): boolean => !opts.solo || opts.solo.includes(name);
  const gain = (value: number): GainNode => gainNode(ctx, value);

  // Sums ----------------------------------------------------------------------
  const world = gain(1);
  const tyres = gain(1);
  const dry = gain(1);
  world.connect(dry);
  /** Closes for a moment after a hard impact, as if the microphone were stunned. */
  const stun = filterNode(ctx, { kind: 'lowpass', hz: 20000, q: FLAT });
  dry.connect(stun);
  let output: AudioNode;
  let camera: AudioWorkletNode | null = null;
  if (opts.tapDry) {
    output = gain(1);
    stun.connect(output);
    tyres.connect(output);
  } else {
    camera = new AudioWorkletNode(ctx, 'np-camera', {
      numberOfInputs: 2, numberOfOutputs: 1, outputChannelCount: [2],
      channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers',
      processorOptions: { settings: opts.camera, meter: opts.meter },
    });
    stun.connect(camera, 0, 0);
    tyres.connect(camera, 0, 1);
    output = camera;
  }

  // Tunnel --------------------------------------------------------------------
  const tunnelIn = gain(0);
  const tunnelKnob = new Knob(ctx, tunnelIn.gain, 0.002);
  tunnelIn.channelCount = 1;
  tunnelIn.channelCountMode = 'explicit';
  const reverb = ctx.createConvolver();
  reverb.normalize = false;
  const ir = tunnelImpulse(ctx.sampleRate);
  // Mono: the camera keeps a quarter of the width anyway, and it halves the cost.
  const irBuffer = ctx.createBuffer(1, ir.length, ctx.sampleRate);
  irBuffer.copyToChannel(ir as Float32Array<ArrayBuffer>, 0);
  reverb.buffer = irBuffer;
  // Without the engine's deepest lines: against a moving pure tone they only beat with the echo.
  tunnelIn.connect(filterNode(ctx, { kind: 'highpass', hz: 220, q: FLAT })).connect(reverb);
  if (keep('tunnel')) reverb.connect(world);
  const send = (node: AudioNode, db: number): void => {
    node.connect(gain(dbToGain(db))).connect(tunnelIn);
  };

  // Engine --------------------------------------------------------------------
  const engine = new AudioWorkletNode(ctx, 'np-engine', {
    numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1],
    processorOptions: { bank: sounds.bank },
  });
  const param = (name: string, eps: number): Knob => new Knob(ctx, engine.parameters.get(name)!, eps);
  const rpm = param('rpm', 0.05);
  const load = param('load', 0.001);
  const limiter = param('limiter', 0);
  const cut = param('cut', 0);
  const running = param('running', 0);
  const free = param('free', 0.002);
  const tone = filterNode(ctx, { kind: 'lowpass', hz: 1600, q: FLAT });
  const boom = filterNode(ctx, { kind: 'peak', hz: BOOM.hz, q: BOOM.q });
  const intake = filterNode(ctx, { kind: 'peak', hz: INTAKE.hz, q: INTAKE.q });
  const toneKnob = new Knob(ctx, tone.frequency, 5);
  const boomKnob = new Knob(ctx, boom.gain, 0.02);
  const intakeKnob = new Knob(ctx, intake.gain, 0.02);
  const engineOut = gain(0);
  const engineLevel = new Level(ctx, engineOut.gain, 0.04);
  engine.connect(tone);
  tone.connect(boom).connect(intake).connect(engineOut);
  if (keep('engine')) engineOut.connect(world);
  send(engineOut, -8);

  // Loops ---------------------------------------------------------------------
  const loops = {} as Record<LoopLayer, Loop>;
  const pans = {} as Record<LoopLayer, Knob>;
  for (const name of Object.keys(LAYERS) as LoopLayer[]) {
    const layer: Layer = LAYERS[name];
    const loop = (loops[name] = new Loop(ctx, sounds.loops[layer.sound], layer, rng.next()));
    let out: AudioNode = loop.out;
    if (name === 'kerb' || name === 'wind') continue; // modulated below
    if (TYRE_LAYERS.includes(name) || name === 'scrapeMetal' || name === 'scrapeRough') {
      const pan = ctx.createStereoPanner();
      pans[name] = new Knob(ctx, pan.pan, 0.01);
      out = out.connect(pan);
    }
    if (keep(name)) out.connect(TYRE_LAYERS.includes(name) ? tyres : world);
    if (layer.send !== undefined) send(out, layer.send);
  }
  // Kerbs and ribbed edge lines: the loop is chopped at the rate the ribs go by, 80% deep.
  const ribs = gain(0.6 / 0.663);
  const ribClock = ctx.createOscillator();
  ribClock.frequency.value = 20;
  ribClock.connect(gain(0.4 / 0.663)).connect(ribs.gain);
  ribClock.start();
  const ribSide = ctx.createStereoPanner();
  loops.kerb.out.connect(ribs).connect(ribSide);
  if (keep('kerb')) ribSide.connect(world);
  send(ribSide, LAYERS.kerb.send);
  const ribRate = new Knob(ctx, ribClock.frequency, 0.5);
  const ribPan = new Knob(ctx, ribSide.pan, 0.01);
  const gusts = gain(1);
  const gustKnob = new Knob(ctx, gusts.gain, 0.005);
  loops.wind.out.connect(gusts);
  if (keep('wind')) gusts.connect(world);

  // Horn: held as long as the key, then left to ring out as recorded.
  const horn = sounds.horn;
  const hornOut = gain(0);
  if (horn) {
    const wall: FilterSpec[] = [{ kind: 'lowpass', hz: 1500, q: FLAT }];
    hornOut.gain.value = dbToGain(-18) / heardLevel(horn, wall);
    const muffled = hornOut.connect(filterNode(ctx, wall[0]!));
    if (keep('horn')) muffled.connect(world);
    send(muffled, -6);
  }
  let hornKey: { src: AudioBufferSourceNode; level: GainNode } | null = null;
  const setHorn = (on: boolean): void => {
    if (!horn || on === (hornKey !== null)) return;
    const t = ctx.currentTime;
    if (hornKey) {
      hornKey.src.loop = false;
      hornKey.level.gain.setTargetAtTime(0, t + 0.02, 0.06);
      hornKey.src.stop(t + 0.5);
      hornKey = null;
      return;
    }
    const src = ctx.createBufferSource();
    src.buffer = horn.buffer;
    src.loop = true;
    src.loopStart = horn.loopStart;
    src.loopEnd = horn.loopEnd;
    const level = gain(0);
    level.gain.setTargetAtTime(1, t, 0.005);
    src.connect(level).connect(hornOut);
    src.start(t);
    hornKey = { src, level };
  };

  // One-shots -----------------------------------------------------------------
  const shotBus = gain(1);
  if (keep('shots')) shotBus.connect(world);
  const shotSend = gain(dbToGain(-4));
  shotSend.connect(tunnelIn);
  const lastVariant: Partial<Record<ShotRole, number>> = {};
  const shot = (role: ShotRole, db: number, o: { pan?: number; outside?: boolean; rate?: number; delay?: number; length?: number; dull?: number } = {}): void => {
    if (db <= OFF) return;
    const list = sounds.shots[role];
    let k = Math.floor(rng.next() * list.length);
    if (k === lastVariant[role] && list.length > 1) k = (k + 1) % list.length;
    lastVariant[role] = k;
    const s = list[k]!;
    const t = ctx.currentTime + (o.delay ?? 0);
    const src = ctx.createBufferSource();
    src.buffer = s.buffer;
    src.playbackRate.value = (o.rate ?? 1) * rng.range(0.95, 1.05);
    const g = gain(dbToGain(db) / Math.max(s.level, 1e-4));
    if (o.length !== undefined) g.gain.setTargetAtTime(0, t + o.length, 0.04);
    const pan = ctx.createStereoPanner();
    pan.pan.value = o.pan ?? 0;
    let node: AudioNode = src.connect(g);
    if (o.dull !== undefined) node = node.connect(filterNode(ctx, { kind: 'lowpass', hz: o.dull, q: FLAT }));
    node.connect(pan).connect(shotBus);
    if (o.outside) pan.connect(shotSend);
    src.start(t);
  };
  /** A short piece cut out of a loop at a random place: splashes, the thump at a tunnel mouth, rattles. */
  const makeSlice = (sound: LoopRole, band: FilterSpec, seconds: number, attack: number) => {
    const s = sounds.loops[sound];
    const level = heardLevel(s, [band]);
    return (db: number, pan = 0, delay = 0): void => {
      if (db <= OFF) return;
      const t = ctx.currentTime + delay;
      const src = ctx.createBufferSource();
      src.buffer = s.buffer;
      src.loop = true;
      src.loopStart = s.loopStart;
      src.loopEnd = s.loopEnd;
      const g = gain(0);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(dbToGain(db) / level, t + attack);
      g.gain.setTargetAtTime(0, t + attack + seconds * 0.13, seconds * 0.22);
      const panner = ctx.createStereoPanner();
      panner.pan.value = pan;
      src.connect(filterNode(ctx, band)).connect(g).connect(panner).connect(shotBus);
      src.start(t, s.loopStart + rng.next() * (s.loopEnd - s.loopStart));
      src.stop(t + attack + seconds * 2);
    };
  };
  const splash = makeSlice('spray', { kind: 'bandpass', hz: 2400, q: 0.8 }, 0.35, 0.08);
  const rattle = makeSlice('rattleBed', { kind: 'highpass', hz: 500, q: FLAT }, 0.12, 0.003);
  const mouthThump = makeSlice('wind', { kind: 'bandpass', hz: 150, q: 0.8 }, 0.3, 0.06);

  /** Starter and catch: the recording if there is one, else a stand-in starter that stops when the engine fires. */
  const start = sounds.start;
  let startBuffer: AudioBuffer | null = null;
  const startOut = gain(0);
  if (start) {
    startBuffer = ctx.createBuffer(1, start.samples.length, start.sampleRate);
    startBuffer.copyToChannel(start.samples as Float32Array<ArrayBuffer>, 0);
    // Same firewall as the engine at idle; levelled so that its tail meets the idle grains.
    const wall: FilterSpec[] = [{ kind: 'lowpass', hz: 1600, q: FLAT }, { kind: 'peak', hz: BOOM.hz, q: BOOM.q, db: 1.6 }];
    const tail = heardLevel({ id: 'start', buffer: startBuffer, loopStart: start.idle, loopEnd: Math.min(start.idle + 1, startBuffer.duration), level: 1 }, wall);
    startOut.gain.value = dbToGain(IDLE_DB) / tail;
    let node: AudioNode = startOut;
    for (const f of wall) node = node.connect(filterNode(ctx, f));
    if (keep('engine')) node.connect(world);
  }
  let startFade: GainNode | null = null;
  const crank = (): void => {
    if (!start || !startBuffer) {
      shot('starter', -24, { length: 0.62 });
      return;
    }
    const src = ctx.createBufferSource();
    src.buffer = startBuffer;
    const t = ctx.currentTime;
    // The starter and the first firing are the loud part; the boost is gone by the time it idles.
    const g = (startFade = gain(START_BOOST));
    g.gain.setTargetAtTime(1, t + CRANK_SECONDS + 0.4, 0.35);
    g.gain.setTargetAtTime(0, t + startIdle(start) + 0.12, HANDOVER / 3);
    src.connect(g).connect(startOut);
    src.start(t, startOffset(start));
    src.stop(t + startIdle(start) + HANDOVER * 2);
  };
  const startOver = (): void => {
    if (!startFade) return;
    startFade.gain.cancelScheduledValues(ctx.currentTime);
    startFade.gain.setTargetAtTime(0, ctx.currentTime, HANDOVER_FAST / 3);
  };

  // Car stereo ----------------------------------------------------------------
  const stereo = buildCarStereo(ctx);
  if (keep('music') && !opts.separateMusic) stereo.output.connect(dry);
  let outside = 0;
  const stereoOutside = {
    set(v: number): void {
      if (v !== outside) stereo.setOutside((outside = v));
    },
  };

  const applyAxle = (t: AxleTargets, scrubLayer: LoopLayer, squealLayer: LoopLayer): void => {
    loops[scrubLayer].set(t.scrub, t.scrubHz, t.scrubRate);
    loops[squealLayer].set(t.squeal, 0, t.squealRate);
    pans[scrubLayer].set(t.pan, 0.06);
    pans[squealLayer].set(t.pan, 0.06);
  };

  return {
    output,
    camera,
    musicInput: stereo.input,
    musicOutput: stereo.output,

    apply(t) {
      rpm.set(t.engineRpm, 0.012);
      load.set(t.engineLoad, 0.005);
      limiter.set(t.engineLimiter, 0.001);
      cut.set(t.engineCut, 0.001);
      running.set(t.engineRunning, 0.001);
      free.set(t.engineFree, 0.02);
      toneKnob.set(t.engineTone.cutoff, 0.05);
      boomKnob.set(t.engineTone.boomDb, 0.05);
      intakeKnob.set(t.engineTone.intakeDb, 0.05);
      engineLevel.set(t.engine, 1 / ENGINE_REF);

      applyAxle(t.front, 'scrubFront', 'squealFront');
      applyAxle(t.rear, 'scrubRear', 'squealRear');
      loops.roll.set(t.roll, t.rollCutoff);
      loops.kerb.set(t.kerb);
      ribRate.set(t.kerbHz, 0.05);
      ribPan.set(t.kerbPan, 0.04);
      loops.gravel.set(t.gravel);
      loops.spray.set(t.spray);
      loops.wind.set(t.wind, t.windCentre);
      gustKnob.set(t.buffet, 0.02);
      loops.rainRoof.set(t.rainRoof);
      loops.rainGlass.set(t.rainGlass);
      loops.rattleBed.set(t.rattleBed);
      loops.scrapeMetal.set(t.scrapeMetal, 0, t.scrapeRate);
      loops.scrapeRough.set(t.scrapeRough, 0, t.scrapeRate);
      pans.scrapeMetal.set(t.scrapePan, 0.05);
      pans.scrapeRough.set(t.scrapePan, 0.05);
      tunnelKnob.set(t.tunnel, 0.05);

      stereoOutside.set(t.stereoOutside);
      setHorn(t.horn);

      if (t.wiper > OFF) shot('wiper', t.wiper, { pan: 0.1, dull: 3500 }); // the recordings have drops ticking behind them
      for (let k = 0, at = 0.02; k < t.pops; k++, at += rng.range(0.06, 0.14)) shot('pop', t.popLevel - 2 * k, { delay: at, outside: true, length: 0.06 });
      rattle(t.rattle);
      if (t.stonePing > OFF) shot('stonePing', t.stonePing, { pan: rng.range(-0.8, 0.8), rate: rng.range(0.7, 1.4) });
      if (t.handbrake > OFF) shot('ratchet', t.handbrake, { pan: 0.2 });
      rattle(t.cabinTick);
      if (t.crank) crank();
      if (t.startOver) startOver();
      mouthThump(t.portal);
      splash(t.puddleLeft, -0.7);
      splash(t.puddleRight, 0.7);
    },

    event(e, vehicle) {
      const db = eventLevelDb(e);
      switch (e.type) {
        case 'shift':
          shot('shift', db, { pan: 0.25, rate: e.to < e.from ? 0.94 : 1 });
          break;
        case 'impact': {
          const pan = vehicle ? (vehicle.d > 0 ? 0.6 : -0.6) : 0;
          const role: ShotRole = e.barrier === 'guardrail' ? 'impactMetal' : e.barrier === 'bank' ? 'impactSoft' : 'impactHard';
          shot(role, db, { pan, outside: true, rate: e.speed > 8 ? 0.88 : 1 });
          rattle(db - 10, 0, 0.03);
          if (e.speed > HARD_IMPACT) {
            const now = ctx.currentTime;
            // The first 12 ms get through and clip; then the microphone goes dull and recovers.
            stun.frequency.cancelScheduledValues(now);
            stun.frequency.setValueAtTime(20000, now + 0.012);
            stun.frequency.exponentialRampToValueAtTime(1800, now + 0.03);
            stun.frequency.exponentialRampToValueAtTime(20000, now + 0.53);
            stereo.jolt();
          }
          break;
        }
        case 'bottomOut':
          shot('thump', db, { pan: e.wheel % 2 === 0 ? -0.3 : 0.3 });
          rattle(db - 12, 0, 0.015);
          break;
        case 'landing':
          shot('thump', db, { rate: 0.85 });
          rattle(db - 8, 0, 0.02);
          rattle(db - 14, 0, 0.11);
          break;
      }
    },

    setMusicKnob: (v) => stereo.setKnob(v),
    powerOnMusic(delay) {
      shot('thump', -34, { delay, rate: 1.3 });
      stereo.fadeIn(delay);
    },
    stereoSwitch: () => shot('ratchet', -32, { pan: 0.15, rate: 1.5, length: 0.03 }),
    setWorld(on) {
      for (const bus of [world, tyres]) {
        bus.gain.cancelScheduledValues(ctx.currentTime);
        bus.gain.setTargetAtTime(on ? 1 : 0, ctx.currentTime, 0.05);
      }
    },

    timingLine(speed) {
      const v = Math.max(3, Math.abs(speed));
      shot('thump', -29, { rate: 1.35, length: 0.05 });
      shot('thump', -31, { rate: 1.25, length: 0.05, delay: Math.min(0.5, WHEELBASE / v) });
    },

    /**
     * A piezo buzzer in the dash: thin, cheap, slightly to the left. The one
     * generated sound in the game, because a dashboard beeper is a tone generator.
     */
    beep(kind) {
      const tones = kind === 'best' ? [2100, 2500, 2970] : kind === 'close' ? [2100, 2100] : [2100];
      const length = kind === 'split' ? 0.06 : 0.09;
      const out = gain(dbToGain(-30));
      const pan = ctx.createStereoPanner();
      pan.pan.value = -0.2;
      out.connect(filterNode(ctx, { kind: 'bandpass', hz: 2500, q: 1.2 })).connect(pan).connect(shotBus);
      tones.forEach((hz, i) => {
        const t = ctx.currentTime + i * 0.14;
        const osc = ctx.createOscillator();
        osc.type = 'square';
        osc.frequency.value = hz;
        const env = gain(0);
        env.gain.setValueAtTime(0, t);
        env.gain.linearRampToValueAtTime(1, t + 0.004);
        env.gain.setValueAtTime(1, t + length);
        env.gain.linearRampToValueAtTime(0, t + length + 0.012);
        osc.connect(env).connect(out);
        osc.start(t);
        osc.stop(t + length + 0.02);
      });
    },
  };
}
