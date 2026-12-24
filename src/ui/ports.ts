/** What the interface needs from the rest of the program. */
import type { Game } from '../game/api';
import type { Bindings } from '../input';
import type { UiPad } from './pad';

/** The part of the game the interface uses, so that the demo can stand in for it. */
export type UiGame = Pick<
  Game,
  | 'phase'
  | 'paused'
  | 'lap'
  | 'best'
  | 'standardBest'
  | 'targets'
  | 'practice'
  | 'drift'
  | 'cameraMount'
  | 'start'
  | 'pause'
  | 'resume'
  | 'setSettings'
  | 'setAssists'
  | 'onEvent'
> & {
  readonly settings: Pick<Game['settings'], 'masterVolume' | 'musicVolume' | 'cameraShake' | 'fieldOfView' | 'assists' | 'enginePower'>;
  readonly frame: { readonly env: { readonly time: number }; readonly vehicle: { readonly gear: number } };
  onFrame(listener: () => void): () => void;
};

/** What the assembler (src/main.ts) hands over next to the game. */
export interface UiOptions {
  /**
   * Runs inside the key press that starts the game: the assembler starts the
   * sound and the car stereo here, because browsers allow it only then.
   */
  onStart?(): void;
  /** The car stereo. Without it no track name is shown. Its on/off and next-track keys belong to the assembler. */
  music?: { readonly on: boolean; readonly trackName: string };
  /** The input module: for the keys now in use, and the controller. Without it its default key table is shown. */
  input?: { getBindings(): Bindings } & Partial<UiPad>;
  /**
   * The map being driven and those that can be started. `set` remembers the
   * choice and starts again on that map. Without more than one in the list
   * neither the setting nor the name is shown.
   */
  map?: {
    readonly id: string;
    readonly list?: readonly { readonly id: string; readonly name: string }[];
    set(id: string): void;
  };
  /** The car driving itself for whoever is watching. Without it no demo is offered. */
  demo?: {
    readonly on: boolean;
    /** The browser keeps the sound off until there has been a tap or a key. */
    readonly silent: boolean;
    /** Runs inside the click. */
    start(): void;
    /** The player takes the wheel. */
    stop(): void;
    /** Back to where the demo was chosen. Only where there is such a place: then a control for it is on the picture. */
    back?(): void;
  };
  /** Driving with somebody else. Without it nothing of that is offered. */
  lobby?: { open(): void };
  /** How strongly the picture looks like tape, 0 to 1. Without it there is no such setting. */
  look?: { get(): number; set(value: number): void };
  /** Where the game's own source can be read. */
  sourceUrl?: string;
  /** Where a player can say how the game went. Without it nothing asks for feedback. */
  feedbackUrl?: string;
  /** Where the player's choices are kept. Defaults to localStorage; null keeps nothing. */
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
}

/** Numbers from a benchmark run. Only what is handed over is shown. */
export interface BenchmarkResult {
  gpu: string;
  /** Frame times in milliseconds. */
  frameMs: { p50: number; p95: number; p99: number; max?: number };
  drawCalls: number;
  triangles?: number;
  frames?: number;
  seconds?: number;
  /** Size the scene is rendered at, before scaling up. */
  renderSize?: readonly [number, number];
}
