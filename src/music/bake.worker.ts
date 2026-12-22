/**
 * Runs one track's pattern code off the main thread, then is thrown away, and
 * Strudel with it. Started for the first track at load and again, one track at
 * a time, when the next is coming up.
 */
import './shim.ts';
import * as strudel from '@strudel/web';
import { bakeSteps } from './bake.ts';
import { makeDrums } from './drums.ts';
import type { DrumKit, Song } from './song.ts';
import { TRACKS } from './tracks/index.ts';

export type ToBaker =
  /** `drums`: the sample rate to make the drum kit at, when it is still missing. */
  { type: 'bake'; id: number; hurry: boolean; drums?: number } | { type: 'hurry' };
export type FromBaker = { type: 'kit'; kit: DrumKit } | { type: 'song'; id: number; song: Song };

const post = (m: FromBaker, transfer: Transferable[]) =>
  (self as unknown as { postMessage(m: unknown, t: Transferable[]): void }).postMessage(m, transfer);

let hurry = false;

self.onmessage = async (e: MessageEvent<ToBaker>) => {
  const m = e.data;
  if (m.type === 'hurry') {
    hurry = true;
    return;
  }
  hurry ||= m.hurry;
  if (m.drums) {
    const kit = makeDrums(m.drums);
    post({ type: 'kit', kit }, kitBuffers(kit));
  }
  const work = bakeSteps(strudel, TRACKS[m.id]);
  for (;;) {
    const began = performance.now();
    const step = work.next();
    if (step.done) {
      post({ type: 'song', id: m.id, song: step.value }, [step.value.events.buffer]);
      return;
    }
    // While someone is driving, rest as long as each bar took: half a core at most.
    if (!hurry) await new Promise((r) => setTimeout(r, performance.now() - began));
  }
};

/** The kit is handed over, not copied. Mono drums use one buffer for both sides. */
function kitBuffers(kit: DrumKit): Transferable[] {
  return [...new Set(Object.values(kit).flatMap((d) => [d.l.buffer, d.r.buffer]))];
}
