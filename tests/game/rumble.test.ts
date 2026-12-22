import { describe, expect, it } from 'vitest';
import { GRIP_ONSET, gripOver, gripUse } from '../../src/audio/mix';
import type { Controls, SimEvent, VehicleState } from '../../src/core/types';
import { createRumble } from '../../src/input/rumble';
import { FEEL, hitOf, newRumble, rumbleOf } from '../../src/game/rumble';
import { keyMash, makeGame, makeSim, makeTrack, released } from './setup';

const IDLE = 850;
const base = structuredClone(makeSim(makeTrack()).state);

/** A car rolling quietly in a straight line at 20 m/s, with changes. */
function car(change: (v: VehicleState) => void = () => {}): VehicleState {
  const v = structuredClone(base);
  v.speed = 20;
  v.time = 0;
  v.brake = 0;
  v.absActive = false;
  Object.assign(v.engine, { rpm: 3500, throttle: 0.3 });
  for (const w of v.wheels) {
    Object.assign(w, { grounded: true, load: 2700, roughness: 0.25, slide: 0.3, slipRatio: 0, surface: 'asphalt' });
  }
  change(v);
  return v;
}
const feel = (v: VehicleState, hit = 0) => rumbleOf(v, IDLE, hit, newRumble());

describe('rumble', () => {
  it('idles very faintly and is silent at the tyres when parked', () => {
    const parked = feel(
      car((v) => {
        v.speed = 0;
        v.engine.rpm = IDLE;
        for (const w of v.wheels) w.slide = 4;
      }),
    );
    expect(parked.low).toBeGreaterThan(0);
    expect(parked.low).toBeLessThan(0.1);
    expect(parked).toMatchObject({ high: 0, leftTrigger: 0, rightTrigger: 0 });
  });

  it('feels the road a little, more with speed, and a kerb or ribbed line under one wheel clearly', () => {
    const at = (speed: number, roughness: number) =>
      feel(
        car((v) => {
          v.speed = speed;
          v.wheels[1].roughness = roughness;
        }),
      ).low;
    expect(at(30, 0.25)).toBeGreaterThan(at(10, 0.25));
    expect(at(30, 0.25)).toBeLessThan(0.15);
    expect(at(30, 0.9)).toBeGreaterThan(0.6);
    expect(at(10, 0.9)).toBeGreaterThan(at(30, 0.25));
  });

  it('starts at the tyres where the scrub sound starts, and rises with it', () => {
    const high = (slide: number) => feel(car((v) => (v.wheels[2].slide = slide))).high;
    expect(FEEL.grip.onset).toBe(GRIP_ONSET);
    expect(high(GRIP_ONSET - 0.01)).toBe(0);
    let last = 0;
    for (let slide = 0.7; slide < 1.4; slide += 0.05) {
      expect(high(slide)).toBeGreaterThan(last);
      expect(high(slide)).toBeCloseTo(
        FEEL.slide.limit * gripUse(slide) + FEEL.slide.over * gripOver(slide),
        6,
      );
      last = high(slide);
    }
    // A wheel in the air has nothing to say.
    const lifted = car((v) => Object.assign(v.wheels[2], { slide: 2, grounded: false }));
    expect(feel(lifted).high).toBe(0);
  });

  it('pulses with the ABS, and the pulses survive the rate limit of the input module', () => {
    const sent: { at: number; until: number; weak: number }[] = [];
    let now = 0;
    const motors = {
      playEffect(_type: string, effect: object) {
        const { duration, weakMagnitude } = effect as { duration: number; weakMagnitude: number };
        sent.push({ at: now, until: now + duration, weak: weakMagnitude });
        return undefined;
      },
    };
    const limiter = createRumble();
    const strong: boolean[] = [];
    for (let i = 0; i < 144; i++) {
      now = (i * 1000) / 72;
      const v = car((c) => Object.assign(c, { absActive: true, time: now / 1000, brake: 1 }));
      limiter.request({ ...feel(v), ms: 80 }, now);
      limiter.deliver(motors, 1, now);
      const last = sent.at(-1);
      strong.push(!!last && now < last.until && last.weak > 0.5);
    }
    const starts = strong.filter((on, i) => on && !strong[i - 1]).length;
    expect(starts).toBe(2 * FEEL.abs.rate);
    const share = strong.filter(Boolean).length / strong.length;
    expect(share).toBeGreaterThan(0.3);
    expect(share).toBeLessThan(0.8);
  });

  it('puts wheelspin under the right finger and lock-up under the left', () => {
    const spin = car((v) => (v.wheels[3].slipRatio = 0.3));
    expect(feel(spin)).toMatchObject({ rightTrigger: 1, leftTrigger: 0 });
    spin.engine.throttle = 0;
    expect(feel(spin).rightTrigger).toBe(0);

    const lock = car((v) => {
      v.brake = 0.8;
      v.wheels[0].slipRatio = -0.8;
    });
    expect(feel(lock)).toMatchObject({ rightTrigger: 0, leftTrigger: 1 });
    lock.brake = 0;
    expect(feel(lock).leftTrigger).toBe(0);
  });

  it('sizes a blow by its speed and stays within 0..1', () => {
    const impact = (speed: number): SimEvent => ({
      type: 'impact',
      speed,
      position: [0, 0, 0],
      normal: [1, 0, 0],
      barrier: 'wall',
    });
    expect(hitOf([])).toBe(0);
    expect(hitOf([{ type: 'shift', from: 1, to: 2 }])).toBe(0);
    expect(hitOf([impact(0.6)])).toBeGreaterThan(0.3);
    expect(hitOf([impact(3), { type: 'bottomOut', wheel: 0, speed: 0.4 }])).toBeCloseTo(0.5);
    expect(hitOf([impact(30)])).toBe(1);
    const all = feel(
      car((v) => {
        v.speed = 60;
        v.absActive = true;
        for (const w of v.wheels) Object.assign(w, { roughness: 1, slide: 4 });
      }),
      1,
    );
    expect(Object.values(all).every((x) => x >= 0 && x <= 1)).toBe(true);
    expect(all.low).toBe(1);
  });
});

describe('rumble in the game', () => {
  function play(analog: boolean) {
    const calls: { low: number; high: number; ms: number }[] = [];
    const controls: Controls = released();
    let step = 0;
    const game = makeGame(undefined, {
      input: {
        sample() {
          keyMash(step++, Object.assign(controls, released()));
          return Object.assign(controls, { analog });
        },
        rumble: (effect) => void calls.push({ ...effect } as (typeof calls)[number]),
        dispose() {},
      },
    });
    return { game, calls };
  }

  it('shakes the controller only while it is driving a running car', () => {
    const { game, calls } = play(true);
    game.stepFrames(30);
    game.start();
    game.stepFrames(40);
    expect(calls).toHaveLength(0);
    game.stepFrames(200);
    expect(calls.length).toBeGreaterThan(190);
    expect(calls.every((c) => c.ms > 1000 / 60)).toBe(true);
    expect(calls.every((c) => c.low > 0)).toBe(true);

    // One last call, with everything off.
    const before = calls.length;
    game.pause();
    for (let t = 0; t < 500; t += 16) game.tick(t);
    expect(calls).toHaveLength(before + 1);
    expect(calls.at(-1)).toMatchObject({ low: 0, high: 0, leftTrigger: 0, rightTrigger: 0 });

    game.resume();
    game.stepFrames(5);
    expect(calls.at(-1)!.low).toBeGreaterThan(0);
    game.setAutopilot(true);
    game.stepFrames(5);
    const silent = calls.length;
    expect(calls.at(-1)).toMatchObject({ low: 0, high: 0 });
    game.stepFrames(20);
    expect(calls).toHaveLength(silent);
  });

  it('leaves the controller alone when the keys are driving, from the very first frame', () => {
    const { game, calls } = play(false);
    game.start();
    game.stepFrames(300);
    expect(calls).toHaveLength(0);
  });

  it('turns a wall into one short, strong hit', () => {
    const { game, calls } = play(true);
    const hits: number[] = [];
    game.onFrame((_, events) => {
      const hit = hitOf(events);
      if (hit > 0.3) hits.push(calls.length);
    });
    game.start();
    game.stepFrames(60 * 60);
    expect(hits.length).toBeGreaterThan(0);
    // onFrame comes after the call for the same frame, so the blow is felt at once.
    const at = hits[0]! - 1;
    expect(calls[at]!.low).toBeGreaterThan(0.39);
  });
});
