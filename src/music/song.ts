/** The plain-data form of a track: what the pattern code is baked into and what the synth plays. */

/** Field offsets of one event in `Song.events`. */
export const BEAT = 0;
export const DUR = 1; // seconds
export const SOUND = 2;
export const FREQ = 3; // Hz; for drums, the playback rate
export const GAIN = 4;
export const PAN = 5; // -1..1
export const ORBIT = 6;
export const ATTACK = 7;
export const DECAY = 8;
export const SUSTAIN = 9;
export const RELEASE = 10;
export const CUTOFF = 11; // Hz, 0 = no filter
export const RES = 12;
export const LPENV = 13; // octaves
export const LPATTACK = 14;
export const LPDECAY = 15;
export const HCUT = 16; // Hz, 0 = no filter
export const DELAY = 17;
export const ROOM = 18;
export const DETUNE = 19; // semitones across the stack
export const UNISON = 20;
export const DRIVE = 21;
export const FMI = 22;
export const FMH = 23;
export const DUCKMASK = 24; // bit n = duck orbit n
export const DUCKDEPTH = 25;
export const DUCKATTACK = 26;
export const CHORUS = 27; // send, 0..1
export const VIB = 28; // Hz
export const VIBMOD = 29; // semitones either way
export const STRIDE = 30;

/** Oscillators. Strudel's names, so a track can also be pasted into strudel.cc. */
export const OSC = { sawtooth: 0, supersaw: 1, square: 2, triangle: 3, sine: 4, white: 5, acid: 6 } as const;
/** Drums are rendered to buffers once, at load, from formulas in drums.ts. */
export const DRUM_BASE = 32;
export const DRUMS = ['bd', 'bdhard', 'bdsoft', 'sd', 'cp', 'hh', 'oh', 'rd', 'rim', 'sh', 'cr', 'tom', 'boom', 'bd80', 'sdgate', 'tomgate'] as const;
export type DrumName = (typeof DRUMS)[number];
export const ORBITS = 6;

/** `trance` is the mountain's tape, `synthwave` the city's. */
export type TapeName = 'trance' | 'synthwave';

export interface TrackInfo {
  title: string;
  /** The tape it is on. */
  tape: TapeName;
  bpm: number;
  /** Bars of four beats. */
  bars: number;
  seconds: number;
  sections: { name: string; bar: number; bars: number }[];
}

export interface Song {
  title: string;
  bpm: number;
  bars: number;
  /** Events sorted by beat, STRIDE floats each. */
  events: Float32Array;
  /** Echo time in beats and feedback 0..1. */
  echoBeats: number;
  echoFeedback: number;
  /** Reverb decay time, seconds. */
  roomSeconds: number;
  /** Level trim so every track is equally loud. */
  trim: number;
}

/** One stereo drum hit. */
export interface DrumBuffer {
  l: Float32Array;
  r: Float32Array;
}
export type DrumKit = Record<DrumName, DrumBuffer>;
