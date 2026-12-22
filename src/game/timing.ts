import type { Track } from '../core/types';
import { mod } from './maths';

export type TimedTrack = Pick<Track, 'length' | 'closed' | 'startS' | 'finishS' | 'sectorS'>;

export interface TimerListener {
  /** The clock started. */
  onStart?(): void;
  /** The car went back over the start line: that start does not count. */
  onCancel?(): void;
  onSplit?(index: number, time: number, sectorTime: number): void;
  onFinish?(time: number, sectors: number[]): void;
}

/** Spacing of the time-at-distance trace a live delta is read from, metres. */
export const TRACE_STEP = 5;

/** More than this in one step was not driven: 3 m at 120 Hz is 1,300 km/h. */
const MAX_STEP = 3;

/**
 * The lap clock. It sees the car only as a distance around the course, once per
 * simulation step, and works out when inside the step a line was crossed.
 *
 * `distance` is measured from the start line and kept unwrapped, so rolling
 * back over a line undoes the crossing instead of counting as a lap.
 */
export class LapTimer {
  phase: 'waiting' | 'running' | 'finished' = 'waiting';
  time = 0;
  distance = 0;
  sector = 0;
  readonly splits: (number | null)[];
  /** Clock at every TRACE_STEP metres reached this lap. */
  readonly trace: Float32Array;
  traceCount = 0;
  /** In the last step the car got further along the course than any car can drive: a short cut. */
  jumped = false;

  readonly splitDistance: number[];
  readonly lapDistance: number;
  private lastS = 0;

  constructor(
    private readonly track: TimedTrack,
    private readonly listener: TimerListener = {},
  ) {
    const from = (s: number) =>
      track.closed ? mod(s - track.startS, track.length) : s - track.startS;
    this.lapDistance = from(track.finishS) || track.length;
    this.splitDistance = track.sectorS
      .map(from)
      .filter((d) => d > 0 && d < this.lapDistance)
      .sort((a, b) => a - b);
    this.splits = this.splitDistance.map(() => null);
    this.trace = new Float32Array(Math.ceil(this.lapDistance / TRACE_STEP) + 2);
  }

  /** The car has been put down at s: wait for the start line ahead. */
  place(s: number): void {
    const { track } = this;
    let d = s - track.startS;
    if (track.closed) d = mod(d, track.length) - track.length;
    // Standing exactly on the line counts as just behind it.
    if (d === 0 || d === -track.length) d = -1e-9;
    this.distance = d;
    this.lastS = s;
    this.jumped = false;
    this.wait();
  }

  /** The car has been put on the line where `sector` starts, with the clock at `time`. */
  placeInLap(sector: number, time: number): void {
    const { track } = this;
    const d = sector > 0 ? this.splitDistance[sector - 1]! : 0;
    this.distance = d;
    this.lastS = track.closed ? mod(track.startS + d, track.length) : track.startS + d;
    this.jumped = false;
    this.phase = 'running';
    this.time = time;
    this.sector = sector;
    if (sector > 0) this.splits[sector - 1] = time;
    for (let i = sector; i < this.splits.length; i++) this.splits[i] = null;
  }

  step(s: number, dt: number): void {
    const { length, closed } = this.track;
    let ds = s - this.lastS;
    if (closed) ds -= length * Math.round(ds / length);
    this.lastS = s;
    this.jumped = Math.abs(ds) > MAX_STEP;

    const before = this.distance;
    const now = before + ds;
    this.distance = now;

    if (this.phase === 'waiting') {
      if (before < 0 && now >= 0) this.begin((now / ds) * dt);
      else if (closed && now < -length) this.distance += length;
      return;
    }
    if (this.phase === 'finished') return;

    if (now < 0) {
      this.wait();
      this.listener.onCancel?.();
      return;
    }

    const t0 = this.time;
    const at = (line: number) => t0 + ((line - before) / ds) * dt;
    this.time = t0 + dt;

    while (now >= this.traceCount * TRACE_STEP && this.traceCount < this.trace.length) {
      this.trace[this.traceCount] = at(this.traceCount * TRACE_STEP);
      this.traceCount++;
    }

    while (this.sector < this.splitDistance.length && now >= this.splitDistance[this.sector]!) {
      const i = this.sector;
      const t = at(this.splitDistance[i]!);
      const previous = i > 0 ? this.splits[i - 1]! : 0;
      this.splits[i] = t;
      this.sector = i + 1;
      this.listener.onSplit?.(i, t, t - previous);
    }

    if (now >= this.lapDistance) {
      const t = at(this.lapDistance);
      this.time = t;
      const sectors: number[] = [];
      let previous = 0;
      for (const split of this.splits) {
        sectors.push(split! - previous);
        previous = split!;
      }
      sectors.push(t - previous);
      this.listener.onFinish?.(t, sectors);

      if (!closed) {
        this.phase = 'finished';
      } else {
        this.distance = now - length;
        // The finish line is normally also the start line of the next lap.
        if (this.distance >= 0) this.begin((this.distance / ds) * dt);
        else this.wait();
      }
    }
  }

  private begin(time: number): void {
    this.clear();
    this.phase = 'running';
    this.time = time;
    this.trace[0] = 0;
    this.traceCount = 1;
    this.listener.onStart?.();
  }

  private wait(): void {
    this.clear();
    this.phase = 'waiting';
  }

  private clear(): void {
    this.time = 0;
    this.sector = 0;
    this.traceCount = 0;
    this.splits.fill(null);
  }
}

/** Time on the clock at a distance into a traced lap. */
export function traceTime(trace: Float32Array, distance: number): number {
  const at = Math.max(0, distance / TRACE_STEP);
  const i = Math.min(Math.floor(at), trace.length - 2);
  const a = trace[i]!;
  return a + (trace[i + 1]! - a) * Math.min(1, at - i);
}

/** Speed of a traced lap at a distance, m/s. */
export function traceSpeed(trace: Float32Array, distance: number): number {
  const from = Math.max(0, distance - TRACE_STEP);
  const time = traceTime(trace, from + 2 * TRACE_STEP) - traceTime(trace, from);
  return time > 0 ? (2 * TRACE_STEP) / time : 0;
}
