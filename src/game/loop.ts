import { SIM_DT } from '../core/types';

/** Longest stretch of time simulated for one frame: below 10 fps the game slows down instead of spiralling. */
export const MAX_FRAME_TIME = 0.1;

/**
 * Turns uneven frame times into whole simulation steps. What the simulation
 * does depends only on how many steps have run, never on the frame rate.
 */
export class FixedClock {
  private left = 0;
  /** Seconds of real time thrown away by the cap. */
  dropped = 0;

  /** Takes the time since the last frame; returns how many steps to run now. */
  advance(dt: number): number {
    if (dt > MAX_FRAME_TIME) {
      this.dropped += dt - MAX_FRAME_TIME;
      dt = MAX_FRAME_TIME;
    }
    this.left += dt;
    // The small allowance stops 1/60 s from giving 1 step, then 3, by rounding.
    const steps = Math.floor(this.left / SIM_DT + 1e-6);
    this.left = Math.max(0, this.left - steps * SIM_DT);
    return steps;
  }

  /** How far this frame is between the last two steps, 0..1. */
  get alpha(): number {
    return Math.min(1, this.left / SIM_DT);
  }

  reset(): void {
    this.left = 0;
  }
}

/** The last few seconds of frame intervals. */
export class FrameTimes {
  private readonly ms = new Float32Array(240);
  private count = 0;

  add(ms: number): void {
    this.ms[this.count++ % this.ms.length] = ms;
  }

  summary(): { fps: number; frameMs: number; frameMsP99: number } {
    const sorted = this.ms.slice(0, this.count).sort();
    if (sorted.length === 0) return { fps: 0, frameMs: 0, frameMsP99: 0 };
    const frameMs = sorted.reduce((sum, v) => sum + v, 0) / sorted.length;
    const frameMsP99 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99))]!;
    return { fps: 1000 / frameMs, frameMs, frameMsP99 };
  }
}
