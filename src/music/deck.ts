/**
 * What is in the deck: which tape, which track, and which track's notes should
 * be written out next. Plain state with no audio in it, so it can be tested.
 */
import type { TapeName, TrackInfo } from './song.ts';
import { TAPES, TRACKS, trackInfo } from './tracks/index.ts';

const INFO: readonly TrackInfo[] = TRACKS.map(trackInfo);
const TRACKS_OF = Object.fromEntries(Object.keys(TAPES).map((name) => [name, INFO.filter((t) => t.tape === name)])) as unknown as Readonly<Record<TapeName, readonly TrackInfo[]>>;
export const TAPE_NAMES = Object.keys(TAPES) as readonly TapeName[];

/** Bars a track plays before the one after it is prepared: well clear of start-up, well before it is due. */
export const LOOK_AHEAD_BARS = 8;

export class Deck {
  readonly position = { playing: false, index: 0, bar: 0, section: '' };
  private name: TapeName;
  private readonly baked = new Set<number>();

  constructor(tape: TapeName = 'trance', index = 0) {
    if (!(tape in TRACKS_OF)) throw new Error(`music: no tape called "${tape}"`);
    this.name = tape;
    this.show(Math.max(0, Math.min(this.tracks.length - 1, index)), 0);
  }

  get tape(): TapeName {
    return this.name;
  }
  get tracks(): readonly TrackInfo[] {
    return TRACKS_OF[this.name];
  }
  tracksOf(tape: TapeName): readonly TrackInfo[] {
    return TRACKS_OF[tape] ?? [];
  }
  get current(): TrackInfo {
    return this.tracks[this.position.index];
  }
  /** Id of the current track: its place in TRACKS. */
  get id(): number {
    return INFO.indexOf(this.current);
  }
  /** Ids of the whole tape, in playing order. */
  get order(): number[] {
    return this.tracks.map((t) => INFO.indexOf(t));
  }

  /** Put another tape in, at its first track. False if that tape is already in. */
  setTape(tape: TapeName): boolean {
    if (!(tape in TRACKS_OF)) throw new Error(`music: no tape called "${tape}"`);
    if (tape === this.name) return false;
    this.name = tape;
    this.show(0, 0);
    return true;
  }

  next(): void {
    this.show((this.position.index + 1) % this.tracks.length, 0);
  }

  /** The audio thread says where it is. It moves to the next track by itself. */
  heard(id: number, bar: number): void {
    const index = this.tracks.indexOf(INFO[id]);
    // A late report from the tape or track being left must not undo the change.
    if (index < 0 || (index !== this.position.index && bar !== 0)) return;
    this.show(index, bar);
  }

  setBaked(id: number): void {
    this.baked.add(id);
  }

  /** The one track worth preparing now, or -1. Never more than one ahead. */
  get wanted(): number {
    if (!this.baked.has(this.id)) return this.id;
    if (this.position.bar < LOOK_AHEAD_BARS) return -1;
    const after = this.order[(this.position.index + 1) % this.tracks.length];
    return this.baked.has(after) ? -1 : after;
  }

  private show(index: number, bar: number): void {
    const t = this.tracks[index];
    this.position.index = index;
    this.position.bar = Math.min(bar, t.bars - 1);
    for (const s of t.sections) if (bar >= s.bar) this.position.section = s.name;
  }
}
