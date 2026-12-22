/** The tapes in the car. A tape plays its tracks in this order, then starts again. */
import type * as Strudel from '@strudel/web';
import type { TapeName, TrackInfo } from '../song.ts';
import { sodium } from './sodium.ts';
import { aquaplane } from './aquaplane.ts';
import { guardRail } from './guard-rail.ts';
import { homeBeforeLight } from './home-before-light.ts';
import { vacancy } from './vacancy.ts';
import { overpass } from './overpass.ts';
import { afterimage } from './afterimage.ts';

export interface Track {
  title: string;
  bpm: number;
  /** Level trim, set from the measured loudness. */
  trim?: number;
  /** Echo time in beats (0.75 = dotted eighth) and how much comes back. */
  echoBeats?: number;
  echoFeedback?: number;
  roomSeconds?: number;
  /** Name and length in bars. Each section's pattern starts from its own bar 0. */
  sections: [name: string, bars: number][];
  /**
   * The music, as Strudel code: one pattern per section, in order. To hear a
   * section in strudel.cc, paste the body there and finish with `$: groove`.
   */
  patterns(strudel: typeof Strudel): Strudel.Pattern[];
}

/** `trance` was written for the mountain at night, `synthwave` for the city. */
export const TAPES: Readonly<Record<TapeName, readonly Track[]>> = {
  trance: [sodium, aquaplane, guardRail, homeBeforeLight],
  synthwave: [vacancy, overpass, afterimage],
};

/** Every track of every tape. A track's place in this list is its id between the threads. */
export const TRACKS: readonly Track[] = Object.values(TAPES).flat();

export function trackInfo(t: Track): TrackInfo {
  let bar = 0;
  const sections = t.sections.map(([name, bars]) => {
    const s = { name, bar, bars };
    bar += bars;
    return s;
  });
  const tape = (Object.keys(TAPES) as TapeName[]).find((name) => TAPES[name].includes(t))!;
  return { title: t.title, tape, bpm: t.bpm, bars: bar, seconds: (bar * 240) / t.bpm, sections };
}
