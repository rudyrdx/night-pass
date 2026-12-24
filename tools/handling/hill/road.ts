/** The mountain's slopes for the downhill brakes: where they are, and the same piece of road laid level. */
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import type { VehicleSim } from '../../../src/core/types.ts';
import { createVehicleSim } from '../../../src/sim/index.ts';
import { createTrack } from '../../../src/track/index.ts';
import { newTrackFrame } from '../../../src/game/maths.ts';
import { sloped } from '../../../tests/sim/tracks.ts';

export const mountain = createTrack();
export type Make = typeof createVehicleSim;
export const now: Make = createVehicleSim;

/** The car of another copy of the game, to compare with: a folder that has its `src`. */
export async function carOf(folder: string | undefined): Promise<Make> {
  if (!folder) throw new Error('Which copy to compare with? Give the folder that has its src.');
  return ((await import(pathToFileURL(resolve(folder, 'src/sim/index.ts')).href)) as { createVehicleSim: Make }).createVehicleSim;
}

const STEP = 5;
const f = newTrackFrame();
const grades: number[] = [];
const bends: number[] = [];
for (let s = 0; s < mountain.length; s += STEP) {
  mountain.frameAt(s, f);
  grades.push(f.grade);
  bends.push(Math.abs(f.curvature));
}

/** The straightest `len` metres whose mean grade is nearest to `want`. */
export function stretch(want: number, len = 110): { s: number; grade: number; bend: number } {
  const n = Math.round(len / STEP);
  let best = { s: 0, grade: 0, bend: 0 };
  let least = Infinity;
  for (let i = 0; i + n < grades.length; i++) {
    const grade = grades.slice(i, i + n).reduce((a, g) => a + g, 0) / n;
    const bend = Math.max(...bends.slice(i, i + n));
    const miss = Math.abs(grade - want) * 100 + bend * 400;
    if (miss < least) {
      least = miss;
      best = { s: i * STEP, grade, bend };
    }
  }
  return best;
}

/** Height the road has gained since s = 0, every `FINE` metres, without its ruts and hollows. */
const FINE = 0.25;
const rise: number[] = [0];
for (let i = 0; i * FINE < mountain.length; i++) rise.push(rise[i]! + mountain.frameAt((i + 0.5) * FINE, f).grade * FINE);
function gained(s: number): number {
  const i = Math.min(rise.length - 2, Math.floor(s / FINE));
  return rise[i]! + (rise[i + 1]! - rise[i]!) * (s / FINE - i);
}

/**
 * The same road with its climbs and descents taken out: the same bends, water, ruts and hollows, but level. What the
 * brakes do there is what they should do downhill.
 */
export const level = sloped(mountain, (s) => -mountain.frameAt(s, f).grade, (s) => -gained(s));

export const speedOf = (sim: VehicleSim): number => Math.hypot(...sim.state.velocity);
