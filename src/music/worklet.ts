/** The audio-thread side: a small transport (play, stop, change track) around MusicEngine. */
import { MusicEngine } from './engine.ts';
import type { DrumKit, Song } from './song.ts';

// The worklet globals are not in TypeScript's DOM library.
declare const sampleRate: number;
declare const currentFrame: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: unknown): void;

export type ToWorklet =
  | { type: 'kit'; kit: DrumKit }
  | { type: 'song'; id: number; song: Song }
  | { type: 'play' }
  | { type: 'stop' }
  /** Track ids are places in TRACKS; `order` is the tape the track is on. */
  | { type: 'select'; id: number; order: number[] };
export type FromWorklet = { type: 'song'; id: number } | { type: 'position'; id: number; bar: number };

/** Seconds to fade when the stereo is switched, and of silence between tracks. */
const FADE = 0.08;
const GAP = 1;

class MusicProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'volume', defaultValue: 1, minValue: 0, maxValue: 2, automationRate: 'k-rate' },
      { name: 'open', defaultValue: 1, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
    ];
  }

  private engine: MusicEngine | null = null;
  private readonly songs: (Song | undefined)[] = [];
  private order: number[] = [0];
  private id = 0;
  private loaded = -1;
  private playing = false;
  private fade = 0;
  private gap = 0;
  private volume = -1;
  private bar = -1;
  private readonly mono = new Float32Array(128);

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<ToWorklet>) => {
      const m = e.data;
      if (m.type === 'kit') {
        this.engine = new MusicEngine(sampleRate, m.kit);
      } else if (m.type === 'song') {
        this.songs[m.id] = m.song;
        // Before the context has started nobody can hear a hitch: get the synth compiled now.
        if (currentFrame === 0 && this.loaded < 0) this.engine?.warmUp(m.song);
        this.port.postMessage({ type: 'song', id: m.id } satisfies FromWorklet);
      } else if (m.type === 'select') {
        this.id = m.id;
        this.order = m.order;
      } else this.playing = m.type === 'play';
    };
  }

  process(_in: Float32Array[][], outputs: Float32Array[][], params: Record<string, Float32Array>): boolean {
    const engine = this.engine;
    const l = outputs[0][0];
    const r = outputs[0][1] ?? this.mono;
    if (!engine || !l) return true;
    const n = l.length;

    const switching = this.id !== this.loaded;
    if (this.fade <= 0) {
      if (switching) {
        const song = this.songs[this.id];
        // Not baked yet: stay silent, start the moment it arrives.
        if (!song) return true;
        engine.load(song);
        this.gap = this.loaded < 0 ? 0 : Math.round(GAP * sampleRate);
        this.loaded = this.id;
        this.bar = -1;
      }
      // Off costs nothing: the output is already silence.
      if (!this.playing) return true;
      if (this.gap > 0) {
        this.gap -= n;
        return true;
      }
    }

    engine.process(l, r, n, params.open[0]);
    const step = 1 / (FADE * sampleRate);
    const want = this.playing && !switching ? 1 : 0;
    // Square law, so the volume knob feels even.
    const target = params.volume[0] * params.volume[0];
    if (this.volume < 0) this.volume = target;
    for (let i = 0; i < n; i++) {
      this.fade = want ? Math.min(1, this.fade + step) : Math.max(0, this.fade - step);
      this.volume += (target - this.volume) * 0.001;
      l[i] *= this.fade * this.volume;
      r[i] *= this.fade * this.volume;
    }

    const bar = Math.floor(engine.bar);
    if (bar !== this.bar) {
      this.bar = bar;
      this.port.postMessage({ type: 'position', id: this.loaded, bar } satisfies FromWorklet);
    }
    if (engine.ended) {
      this.fade = 0;
      this.id = this.order[(this.order.indexOf(this.id) + 1) % this.order.length];
    }
    return true;
  }
}

registerProcessor('night-pass-music', MusicProcessor);
