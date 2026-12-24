/**
 * Night Pass audio: the engine, the road, the weather and the car stereo, all
 * heard through a small camera's microphone inside the car.
 */
import { addWorklet } from '../core/net.ts';
import type { FrameContext, GameAudio, SimEvent, VehicleInfo, VehicleState } from '../core/types.ts';
import { CAMERA_DEFAULTS, type CameraMicSettings } from './dsp/camera.ts';
import { encodeWav16 } from './dsp/wav.ts';
import { buildGraph, startIdle, type LayerName } from './graph.ts';
import { computeMix, createTargets, dbToGain, MixMemory, musicKnobDb, OFF, volumeGain } from './mix.ts';
import { loadSounds, type SoundSet } from './sounds.ts';
import { STEREO_DB } from './stereo.ts';
import { LapTones, type Beep, type ToneEvent } from './tones.ts';
import workletUrl from './worklet.ts?worker&url';

export type { LayerName } from './graph.ts';
export type { Beep, ToneEvent } from './tones.ts';

export interface AudioOptions {
  /** The car: idle and limiter rpm are taken from here. Without it, from the range of the recordings. */
  info?: Pick<VehicleInfo, 'idleRpm' | 'limiterRpm'>;
  /** Folder that holds engine/ and sfx/. Default: <site base>/assets/audio/ */
  baseUrl?: string;
  camera?: Partial<CameraMicSettings>;
  /** Ignore the recordings and play the generated stand-ins. */
  forceStandIns?: boolean;
}

/** One step of an offline render: a frame, and the events that happened in it. */
export type OfflineFrame = FrameContext & { events?: readonly SimEvent[] };
export type OfflineFrames = readonly OfflineFrame[] | ((index: number, time: number) => OfflineFrame | null);

export interface OfflineOptions {
  /** Keep only these layers. */
  solo?: readonly LayerName[];
  /** Skip the camera microphone: hear the plain sum. */
  tapDry?: boolean;
  /** Builds the music for the offline context, since nodes cannot move between contexts. */
  music?: (ctx: BaseAudioContext) => AudioNode;
  /** 0..1, default 2/3. */
  musicVolume?: number;
  camera?: Partial<CameraMicSettings>;
}

export interface OfflineRender {
  /** 16-bit stereo WAV. */
  wav: ArrayBuffer;
  sampleRate: number;
  channels: Float32Array[];
}

export interface NightPassAudio extends GameAudio {
  /** Create anything that feeds connectMusic() in this context. */
  readonly context: AudioContext;
  /** Sounds still played by a generated stand-in; empty when every recording is in place. */
  readonly standIns: readonly string[];
  /** Call from a key press or click: browsers keep audio off until then. */
  resume(): Promise<void>;
  /** Once per rendered frame. When calls stop, everything but the stereo falls silent. */
  update(frame: FrameContext): void;
  /** Events drained from the sim since the last frame. */
  events(list: readonly SimEvent[]): void;
  /** Master volume 0..1, default 0.7. */
  setVolume(v: number): void;
  /**
   * Put a node through the car stereo. Replaces the previous one. Nothing in
   * this module ever stops it: it plays on through restarts and pauses.
   */
  connectMusic(node: AudioNode): void;
  /** Stereo volume knob, 0 (off)..1, default 2/3. */
  setMusicVolume(v: number): void;
  /**
   * Pass every game event here (the core GameEvent or the game's own lapEnd).
   * The dash gives one short tone at a split, three rising ones for a lap rated
   * 'best', two level ones for 'close', and nothing for any other.
   * Both axles thump over the timing loop at every split and at the line.
   */
  gameEvent(e: ToneEvent): void;
  /** Fades the car and the world out, leaving the stereo playing in the cabin, and back in. */
  setPaused(paused: boolean): void;
  /** The dash beeper on its own. */
  beep(kind: Beep): void;
  /** Camera microphone: detected level and automatic gain, dB. */
  meter(): { readonly levelDb: number; readonly gainDb: number };
  /**
   * Render frames through the same graph, faster than real time. `frames` is a
   * list or a function of (index, time); each frame lasts its own `dt` and the
   * last one holds until `seconds`. Master volume is not applied.
   */
  renderOffline(frames: OfflineFrames, seconds: number, opts?: OfflineOptions): Promise<OfflineRender>;
  dispose(): Promise<void>;
}

const RATE = 48000;
const DEFAULT_KNOB = 2 / 3;
/** Frames this late mean the game is paused; a restart is far quicker. */
const PAUSED_AFTER_MS = 600;

const stereoLevel = (knob: number): number => (knob <= 0 ? OFF : STEREO_DB + musicKnobDb(knob));

export async function createAudio(opts: AudioOptions = {}): Promise<NightPassAudio> {
  const base = opts.baseUrl ?? `${import.meta.env.BASE_URL}assets/audio/`;
  const camera: CameraMicSettings = { ...CAMERA_DEFAULTS, ...opts.camera };
  const ctx = new AudioContext({ sampleRate: RATE, latencyHint: 'interactive' });
  const [sounds] = await Promise.all([loadSounds(ctx, base, opts.info, opts.forceStandIns), addWorklet(ctx, workletUrl)]);

  const graph = buildGraph(ctx, sounds, { camera, meter: true, separateMusic: true });
  graph.setWorld(false);
  const master = ctx.createGain();
  master.gain.value = volumeGain(0.7);
  /** Music bypasses the camera AGC and game master volume so Volume never changes Music. */
  const musicOut = ctx.createGain();
  musicOut.gain.value = dbToGain(3);
  /** Shut while the tab is hidden. */
  const visible = ctx.createGain();
  graph.output.connect(master).connect(visible);
  graph.musicOutput.connect(musicOut).connect(visible);
  visible.connect(ctx.destination);
  const onVisibility = (): void => {
    visible.gain.setTargetAtTime(document.hidden ? 0 : 1, ctx.currentTime, 0.05);
  };
  document.addEventListener('visibilitychange', onVisibility);

  const meter = { levelDb: -120, gainDb: 0 };
  graph.camera!.port.onmessage = (e: MessageEvent<[number, number]>) => {
    meter.levelDb = e.data[0];
    meter.gainDb = e.data[1];
  };

  const targets = createTargets();
  const memory = new MixMemory(sounds.range, startIdle(sounds.start));
  const tones = new LapTones();
  let vehicle: VehicleState | null = null;
  let lastFrame = 0;
  let driving = false;
  let paused = false;
  const watchdog = window.setInterval(() => {
    if (driving && performance.now() - lastFrame > PAUSED_AFTER_MS) {
      driving = false;
      graph.setWorld(false);
    }
  }, 200);

  let music: AudioNode | null = null;
  let knob = DEFAULT_KNOB;

  return {
    context: ctx,
    standIns: sounds.standIns,
    meter: () => meter,
    resume: () => ctx.resume(),

    update(frame) {
      lastFrame = performance.now();
      vehicle = frame.vehicle;
      if (ctx.state !== 'running') return;
      if (paused) return;
      if (!driving) {
        driving = true;
        graph.setWorld(true);
      }
      graph.apply(computeMix(frame, memory, targets));
      if (tones.takeCrossing()) graph.timingLine(frame.vehicle.speed);
      const tone = tones.take();
      if (tone) graph.beep(tone);
    },

    events(list) {
      if (ctx.state !== 'running') return;
      for (let i = 0; i < list.length; i++) graph.event(list[i]!, vehicle);
    },

    setVolume(v) {
      master.gain.setTargetAtTime(volumeGain(v), ctx.currentTime, 0.03);
    },

    connectMusic(node) {
      if (node.context !== ctx) throw new Error('connectMusic: create the node in audio.context, or bridge it with audio.context.createMediaStreamSource()');
      music?.disconnect(graph.musicInput);
      music = node;
      node.connect(graph.musicInput);
      memory.musicDb = stereoLevel(knob);
      graph.powerOnMusic(0);
    },

    setMusicVolume(v) {
      if (v > 0 !== knob > 0) graph.stereoSwitch();
      knob = v;
      graph.setMusicKnob(v);
      memory.musicDb = music ? stereoLevel(v) : OFF;
    },

    gameEvent: (e) => tones.on(e),
    beep: (kind) => graph.beep(kind),

    setPaused(on) {
      if (on === paused) return;
      paused = on;
      // The next frame opens the world again, already set to where the car now is.
      if (on && driving) {
        driving = false;
        graph.setWorld(false);
      }
    },


    renderOffline: (frames, seconds, o = {}) => renderOffline(sounds, { ...camera, ...o.camera }, frames, seconds, o),

    async dispose() {
      window.clearInterval(watchdog);
      document.removeEventListener('visibilitychange', onVisibility);
      await ctx.close();
    },
  };
}

const QUANTUM = 128;

async function renderOffline(
  sounds: SoundSet, camera: CameraMicSettings, frames: OfflineFrames, seconds: number, opts: OfflineOptions,
): Promise<OfflineRender> {
  const ctx = new OfflineAudioContext(2, Math.ceil(seconds * RATE), RATE);
  await ctx.audioWorklet.addModule(workletUrl);
  const graph = buildGraph(ctx, sounds, { camera, meter: false, solo: opts.solo, tapDry: opts.tapDry });
  graph.output.connect(ctx.destination);
  const targets = createTargets();
  const memory = new MixMemory(sounds.range, startIdle(sounds.start));
  if (opts.music) {
    const knob = opts.musicVolume ?? DEFAULT_KNOB;
    opts.music(ctx).connect(graph.musicInput);
    graph.setMusicKnob(knob);
    memory.musicDb = stereoLevel(knob);
    graph.powerOnMusic(0);
  }

  const at = typeof frames === 'function' ? frames : (i: number): OfflineFrame | null => frames[i] ?? null;
  /** Apply frame `index` and book the next stop. Frames may be one reused object, so each is read only when due. */
  const step = (index: number, time: number): void => {
    const f = at(index, time);
    if (!f) return;
    graph.apply(computeMix(f, memory, targets));
    if (f.events) for (const e of f.events) graph.event(e, f.vehicle);
    const next = time + f.dt;
    // Rendering can only pause between 128-sample blocks, and only once per block.
    const now = Math.round((ctx.currentTime * RATE) / QUANTUM);
    const stop = Math.max(now + 1, Math.round((next * RATE) / QUANTUM));
    if (stop * QUANTUM >= ctx.length) return;
    void ctx.suspend((stop * QUANTUM) / RATE).then(() => {
      step(index + 1, next);
      void ctx.resume();
    });
  };
  step(0, 0);
  const out = await ctx.startRendering();
  const channels = [out.getChannelData(0), out.getChannelData(1)];
  return { wav: encodeWav16(channels, RATE), sampleRate: RATE, channels };
}
