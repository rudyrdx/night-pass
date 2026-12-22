/** File formats of the prepared recordings (docs/SWARM.md, "Paths that will exist"). */

/** `free` (clean standstill revs) is optional. */
export type BankName = 'load' | 'overrun' | 'free';

export interface GrainJson {
  bank: BankName;
  rpm: number;
  /** Samples from the start of the bank's WAV. */
  offset: number;
  length: number;
  /** Whole engine cycles (two crank turns each) in the grain. */
  cycles: number;
  rms: number;
  /** Harmonic-to-noise ratio, dB, when the bank carries it: higher is cleaner. */
  hnr?: number;
}

export interface EngineBankJson {
  sampleRate: number;
  cylinders: number;
  source?: unknown;
  files: { load: string; overrun: string; free?: string; start?: string };
  /** Start-up recording: seconds until the engine catches, and until it has settled at idle. */
  startCatch?: number;
  startIdle?: number;
  /** The same in the bank's first edition. */
  start?: { catches: number; idle: number };
  grains: GrainJson[];
}

export interface SfxEntry {
  id: string;
  file: string;
  kind: 'loop' | 'oneshot';
  /** Samples. */
  loopStart?: number;
  /** Samples. */
  loopEnd?: number;
  gainDb: number;
  source?: string;
  author?: string;
  licence?: string;
}
