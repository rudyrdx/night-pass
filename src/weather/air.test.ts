import { describe, expect, it } from 'vitest';
import { falling, streakTime } from './air';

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

describe('the number of drops sent to the graphics card', () => {
  const f = Math.fround;
  /** What the shader makes of drop `i` of `n`, in 32-bit floats: above 0 it is there. */
  const alive = (rain: number, i: number, n: number): number => f(f(f(rain) * f(1.05)) - f(i / n));

  it('takes in every drop that falls and hardly any other', () => {
    const totals = [6000, 13000, 2200, 70];
    for (let step = 0; step <= 200; step++) {
      const rain = step / 200;
      falling(rain).forEach((count, kind) => {
        const n = totals[kind]!;
        // The first one left out is not there, and none after it can be.
        if (count < n) expect(alive(rain, count, n), `drop ${count} of ${n} at rain ${rain}`).toBeLessThanOrEqual(0);
        expect(count - 1.05 * rain * n, `kind ${kind} at rain ${rain}`).toBeLessThanOrEqual(2);
      });
    }
  });

  it('is about half of them at the default rain, all of them in a downpour', () => {
    const sum = (rain: number): number => falling(rain).reduce((a, b) => a + b);
    expect(sum(1)).toBe(21270);
    expect(sum(0.5)).toBeLessThan(0.53 * 21270);
  });
});
