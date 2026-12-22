import { describe, expect, it } from 'vitest';
import { streakTime } from './air';

/** What the camera module sends: its exposure of 1/72 s as a share of the frame interval. */
const shutterAt = (fps: number): number => Math.min(1, fps / 72);

describe('length of the rain streaks', () => {
  it('covers the same time at every frame rate', () => {
    for (const fps of [20, 30, 36, 50, 60, 72, 100, 144]) {
      expect(streakTime(shutterAt(fps), 1 / fps), `${fps} frames a second`).toBeCloseTo(1.5 / 72, 6);
    }
  });

  it('gets shorter when the camera closes its shutter, but never so short that it has no direction', () => {
    expect(streakTime(0.5, 1 / 72)).toBeCloseTo(streakTime(1, 1 / 72) / 2, 6);
    expect(streakTime(0.01, 1 / 72)).toBeCloseTo(0.35 * streakTime(1, 1 / 72), 6);
  });
});
