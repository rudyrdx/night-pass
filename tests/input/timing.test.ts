import { describe, expect, it } from 'vitest';
import { SIM_DT, type Controls } from '../../src/core/types';
import { createInput } from '../../src/input';
import { FakeWindow } from './fakes';

const STEP = SIM_DT * 1000;

interface Press {
  code: string;
  from: number;
  to: number;
}
interface Step extends Controls {
  /** Real time at which this step ends, ms. */
  end: number;
}

/**
 * Plays key presses against a loop that works like the game's: uneven frames,
 * each running as many whole steps as have come due. `phase` is how far the
 * steps lag behind the frames to begin with. A `stutter` adds that many
 * milliseconds to the first frame after 300 ms.
 */
function play(fps: number, phase: number, presses: Press[], stutter = 0): Step[] {
  const win = new FakeWindow();
  const input = createInput(win.asWindow());
  const keys = presses
    .flatMap(({ code, from, to }) => [
      { type: 'keydown' as const, code, timeStamp: from },
      { type: 'keyup' as const, code, timeStamp: to },
    ])
    .sort((a, b) => a.timeStamp - b.timeStamp);

  const steps: Step[] = [];
  let left = phase;
  let last = 0;
  for (let i = 1; last < 1000; i++) {
    let frame = (i + 0.2 * Math.sin(i * 7)) * (1000 / fps);
    if (frame > 300) frame += stutter;
    while (keys[0] && keys[0].timeStamp <= frame) {
      const { type, code, timeStamp } = keys.shift()!;
      win.key(type, code, { timeStamp });
    }
    win.document.timeline.currentTime = frame;
    left += Math.min(frame - last, 100);
    last = frame;
    for (; left >= STEP; left -= STEP) steps.push({ ...input.sample(), end: frame - left + STEP });
  }
  return steps;
}

describe.each([30, 60, 72, 100, 144, 240])('at %i frames a second', (fps) => {
  it('puts a press and a release in the step they happened in, or one earlier, never later', () => {
    for (let i = 0; i < 40; i++) {
      const from = 300 + i * 3.7;
      const to = from + 5 + i * 4.3;
      const steps = play(fps, (i * 1.9) % STEP, [{ code: 'KeyD', from, to }]);
      const on = steps.findIndex((step) => step.steer === 1);
      const off = steps.findIndex((step, n) => n > on && step.steer === 0);
      const exactOn = steps.findIndex((step) => step.end >= from);
      const exactOff = Math.max(steps.findIndex((step) => step.end >= to), exactOn + 1);
      expect([exactOn - 1, exactOn], `press at ${from}`).toContain(on);
      expect([exactOff - 1, exactOff], `release at ${to}`).toContain(off);
    }
  });

  it('gives a tap its real length, not a whole number of frames', () => {
    for (const length of [12, 25, 40, 60]) {
      for (let from = 300; from < 340; from += 2.3) {
        const steps = play(fps, 3, [{ code: 'KeyA', from, to: from + length }]);
        const held = steps.filter((step) => step.steer === -1).length;
        expect(Math.abs(held * STEP - length), `${length} ms at ${from}`).toBeLessThanOrEqual(STEP);
      }
    }
  });

  it('turns a flick into one clean reversal', () => {
    const steps = play(fps, 5, [
      { code: 'KeyA', from: 300, to: 420 },
      { code: 'KeyD', from: 400, to: 500 },
    ]);
    const path = steps.map((step) => step.steer).filter((steer, i, all) => steer !== all[i - 1]);
    expect(path).toEqual([0, -1, 1, 0]);
  });

  it('puts a gear change in its own step, once', () => {
    const steps = play(fps, 2, [{ code: 'KeyE', from: 333, to: 336 }]);
    const shifts = steps.filter((step) => step.shiftUp);
    expect(shifts).toHaveLength(1);
    expect(Math.abs(shifts[0]!.end - 333)).toBeLessThanOrEqual(STEP);
  });
});

it.each([110, 150, 400])('keeps the timing of keys pressed during a %i ms stutter', (stutter) => {
  // The loop simulates the last 100 ms of the stutter.
  for (let back = 90; back >= 45; back -= 5) {
    const from = 300 + stutter - back;
    const steps = play(72, 4, [{ code: 'KeyA', from, to: from + 40 }], stutter);
    const held = steps.filter((step) => step.steer === -1);
    expect(Math.abs(held.length * STEP - 40), `pressed at ${from}`).toBeLessThanOrEqual(STEP);
    expect(Math.abs(held[0]!.end - from), `pressed at ${from}`).toBeLessThanOrEqual(STEP);
  }
});

it('acts at once after a short pause that ended with clearPending', () => {
  const win = new FakeWindow();
  const input = createInput(win.asWindow());
  input.sample();
  input.clearPending();
  win.document.timeline.currentTime += 300;
  win.down('KeyW');
  expect(input.sample().throttle).toBe(1);
});

it('acts at once after a long pause', () => {
  const win = new FakeWindow();
  const input = createInput(win.asWindow());
  input.sample();
  win.document.timeline.currentTime += 60_000;
  win.down('KeyW');
  expect(input.sample().throttle).toBe(1);
});

it('does not hold a key back when steps are run by hand and no frames are drawn', () => {
  const win = new FakeWindow();
  const input = createInput(win.asWindow());
  input.sample();
  win.down('KeyW', { timeStamp: win.document.timeline.currentTime + 500 });
  expect(input.sample().throttle).toBe(1);
});
