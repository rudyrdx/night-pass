/**
 * The controls of a demo lap, stored exactly in little space: values are whole 256ths. The game does
 * not use them, because only the engine they were recorded in drives the same lap from them. They
 * are for `tools/demo-driver` and the tests.
 */
import type { ControlRecording } from '../api';

type Run = ControlRecording['runs'][number];

/** One recorded lap, as `mountain.ts` and `city.ts` hold it. */
export interface ControlLap {
  trackId: string;
  /** Version of the course and the car it was driven on: `versionKey` in `../records`. */
  key: string;
  /** Engine torque of the demo car against the player's: `demoCar` in `../demo-driver`. */
  power: number;
  start: ControlRecording['start'];
  assists: ControlRecording['assists'];
  steps: number;
  /** Lap time, seconds, and the steps between which the clock ran. */
  lap: NonNullable<ControlRecording['lap']>;
  /**
   * What was measured when it was made: bends with a slide of 15 degrees and of 30, out of how many;
   * largest angle between nose and path, and the median bend's mean, degrees; share of all turning
   * done at more than 12 degrees; closest to a barrier, metres.
   */
  facts: { slides: number; big: number; bends: number; peak: number; typical: number; sideways: number; gap: number };
  /** Fingerprint of the car after the last step. */
  endHash: string;
  /** Base64: see `packRuns`. */
  controls: string;
}

export const CONTROL_UNIT = 256;

/**
 * For each of the five values of a run in turn: how many changes it has, then for every change the
 * steps since the last one and by how much, each as a variable-length number.
 */
export function packRuns(runs: readonly Run[]): string {
  const bytes: number[] = [];
  const put = (v: number) => {
    for (; v > 127; v >>>= 7) bytes.push((v & 127) | 128);
    bytes.push(v);
  };
  for (let channel = 1; channel <= 5; channel++) {
    const unit = channel === 5 ? 1 : CONTROL_UNIT;
    const changes: number[] = [];
    let value = 0;
    let since = 0;
    for (const run of runs) {
      const now = run[channel]! * unit;
      if (!Number.isInteger(now)) throw new Error('A control that is not a whole number of units cannot be stored exactly');
      if (now !== value) {
        const by = now - value;
        changes.push(since, by < 0 ? -2 * by - 1 : 2 * by);
        value = now;
        since = 0;
      }
      since += run[0];
    }
    put(changes.length / 2);
    changes.forEach(put);
  }
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.slice(i, i + 0x8000));
  return btoa(text);
}

export function unpackRuns(text: string, steps: number): Run[] {
  const raw = atob(text);
  let at = 0;
  const take = (): number => {
    let v = 0;
    for (let shift = 0; ; shift += 7) {
      const byte = raw.charCodeAt(at++);
      v |= (byte & 127) << shift;
      if (byte < 128) return v;
    }
  };
  /** Value of each channel from each step at which it changes. */
  const rows = new Map<number, [number, number][]>();
  for (let channel = 1; channel <= 5; channel++) {
    const unit = channel === 5 ? 1 : CONTROL_UNIT;
    let value = 0;
    let step = 0;
    for (let left = take(); left > 0; left--) {
      step += take();
      const by = take();
      value += by & 1 ? -(by + 1) / 2 : by / 2;
      const row = rows.get(step);
      if (row) row.push([channel, value / unit]);
      else rows.set(step, [[channel, value / unit]]);
    }
  }
  const runs: Run[] = [];
  let now: Run = [0, 0, 0, 0, 0, 0];
  let from = 0;
  for (const step of [...rows.keys()].sort((a, b) => a - b)) {
    if (step > from) runs.push([step - from, now[1], now[2], now[3], now[4], now[5]]);
    from = step;
    now = [...now];
    for (const [channel, value] of rows.get(step)!) now[channel] = value;
  }
  if (steps > from) runs.push([steps - from, now[1], now[2], now[3], now[4], now[5]]);
  return runs;
}

/** The lap as the game's own replay takes it, with the demo car: `game.playReplay(recordingOf(lap))`. */
export function recordingOf(lap: ControlLap): ControlRecording {
  return {
    version: 1,
    trackId: lap.trackId,
    key: lap.key,
    driver: 'autopilot',
    start: { ...lap.start },
    assists: { ...lap.assists },
    steps: lap.steps,
    runs: unpackRuns(lap.controls, lap.steps),
    ops: [],
    lap: { ...lap.lap },
    endHash: lap.endHash,
  };
}
