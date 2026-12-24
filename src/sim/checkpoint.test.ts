import { describe, expect, it } from 'vitest';
import { keys, slideAngle } from '../../tests/sim/probe.ts';
import { straight } from '../../tests/sim/tracks.ts';
import type { Controls, SimEvent, VehicleSim } from '../core/types.ts';
import { createCityTrack } from '../track-city/index.ts';
import { captureVehicle, isVehicleCheckpoint, matchesVehicleSettings, restoreVehicle, VEHICLE_CHECKPOINT_LENGTH } from './checkpoint.ts';
import { createVehicleSim } from './index.ts';

function tick(sim: VehicleSim, controls: Controls): SimEvent[] {
  sim.step(controls);
  const events: SimEvent[] = [];
  sim.drainEvents(events);
  return events;
}

function resume(source: VehicleSim, target: VehicleSim): void {
  const checkpoint = captureVehicle(source);
  expect(checkpoint).toHaveLength(VEHICLE_CHECKPOINT_LENGTH);
  const wire = Array.from(Float64Array.from(checkpoint));
  expect(isVehicleCheckpoint(wire)).toBe(true);
  const { state } = target;
  const wheel = state.wheels[0];
  restoreVehicle(target, wire);
  wire.fill(0);
  expect(target.state).toBe(state);
  expect(target.state.wheels[0]).toBe(wheel);
  expect(target.state).toStrictEqual(source.state);
  expect(target.getAssists()).toStrictEqual(source.getAssists());
  expect(captureVehicle(target)).toStrictEqual(checkpoint);
}

describe('vehicle checkpoint', () => {
  it('matches all seat settings before accepting a correction', () => {
    const sim = createVehicleSim(straight(), { power: 400 });
    const state = captureVehicle(sim);
    const assists = sim.getAssists();
    expect(matchesVehicleSettings(state, { ...assists, drive: 'realistic' }, 400)).toBe(true);
    expect(matchesVehicleSettings(state, assists, 390)).toBe(false);
    for (const change of [
      { drive: 'arcade' as const }, { abs: false }, { tractionControl: false }, { stability: true },
      { autoShift: false }, { autoClutch: false }, { steeringHelp: 0.5 }, { driftAssist: true },
    ]) expect(matchesVehicleSettings(state, { ...assists, ...change }, 400)).toBe(false);
  });

  it('keeps manual reverse separate from automatic pedal swapping', () => {
    const track = straight();
    const car = createVehicleSim(track, { power: 80, assists: { autoShift: false } });
    const copy = createVehicleSim(track);
    tick(car, { ...keys(), shiftDown: true });
    for (let i = 0; i < 40; i++) tick(car, keys());
    expect(car.state.gear).toBe(-1);
    resume(car, copy);
    const c = { ...keys(), analog: true, throttle: 0.85, steer: 0.25 };
    for (let i = 0; i < 60; i++) {
      const expected = tick(car, c);
      expect(tick(copy, c)).toStrictEqual(expected);
      expect(copy.state).toStrictEqual(car.state);
    }
    expect(copy.state.speed).toBeLessThan(0);
  });

  it.each([true, false])('carries a car in neutral (automatic: %s)', autoShift => {
    const track = straight();
    const car = createVehicleSim(track, { assists: { autoShift } });
    const copy = createVehicleSim(track);
    // Shift up before reverse is in: the gearbox stops between the two, and stays there.
    for (let n = 0; n < 60; n++) tick(car, { ...keys(), shiftDown: n === 0, shiftUp: n === 6 });
    expect(car.state.gear).toBe(0);
    resume(car, copy);
    for (let n = 0; n < 120; n++) {
      const c = { ...keys(), throttle: 1, shiftUp: n === 20 };
      expect(tick(copy, c)).toStrictEqual(tick(car, c));
      expect(copy.state).toStrictEqual(car.state);
    }
    expect(copy.state.gear).toBe(1);
    expect(copy.state.speed).toBeGreaterThan(0);
  });

  it('restarts during a handbrake slide and after a city barrier impact', () => {
    const track = createCityTrack();
    const car = createVehicleSim(track, { assists: { drive: 'arcade' } });
    const copy = createVehicleSim(track);
    car.reset({ s: track.startS - 5, d: 0, speed: 20 });
    const c = keys();
    c.throttle = 1;
    let impact = false;
    let peak = 0;
    for (let n = 0; n < 360; n++) {
      c.steer = n < 60 ? 1 : 0;
      c.handbrake = n >= 18 && n < 42 ? 1 : 0;
      const events = tick(car, c);
      peak = Math.max(peak, Math.abs(slideAngle(car)));
      if (n === 39) resume(car, copy);
      if (n <= 39) continue;
      expect(tick(copy, c)).toStrictEqual(events);
      expect(copy.state).toStrictEqual(car.state);
      if (!impact && events.some(e => e.type === 'impact')) {
        impact = true;
        resume(car, copy);
      }
    }
    expect(peak).toBeGreaterThan(Math.PI / 6);
    expect(impact).toBe(true);
    expect(captureVehicle(copy)).toStrictEqual(captureVehicle(car));
  });

  it('resumes a swing on its way through the middle into the next slide', () => {
    const track = straight({ grip: 0.75 });
    const car = createVehicleSim(track, { assists: { drive: 'arcade' } });
    car.reset({ s: 0, d: 0, speed: 20 });
    // A thumb that goes on from side to side, never far enough to be a throw right across.
    const controls = (n: number): Controls => ({
      ...keys(), analog: true, throttle: 1, handbrake: n > 10 && n < 30 ? 1 : 0,
      steer: n < 40 ? 1 : Math.floor((n - 40) / 100) % 2 ? 0.6 : -0.6,
    });
    const copies: VehicleSim[] = [];
    for (let n = 0; n < 480; n++) {
      const events = tick(car, controls(n));
      for (const copy of copies) {
        expect(tick(copy, controls(n))).toStrictEqual(events);
        expect(copy.state).toStrictEqual(car.state);
      }
      if (n >= 60 && n < 360 && n % 12 === 11) {
        const copy = createVehicleSim(track);
        resume(car, copy);
        copies.push(copy);
      }
    }
  });

  it('resumes a manual shift, shaped controls and drift assist on a different power setting', () => {
    const track = straight({ grip: 0.75, grade: 0.03 });
    const car = createVehicleSim(track, { power: 260, assists: { autoShift: false, driftAssist: true, tractionControl: false } });
    const copy = createVehicleSim(track, { assists: { drive: 'arcade' } });
    car.reset({ s: 20, d: 1, speed: 18 });
    const c = { ...keys(), throttle: 1, steer: -1 };
    for (let n = 0; n < 35; n++) tick(car, c);
    car.step({ ...c, shiftUp: true });
    expect(() => captureVehicle(car)).toThrow(/drain/i);
    const events: SimEvent[] = [];
    car.drainEvents(events);
    expect(events.some(e => e.type === 'shift')).toBe(true);
    for (let i = 0; i < 5; i++) tick(car, c);
    expect(car.state.shifting).toBe(true);
    resume(car, copy);
    for (let i = 0; i < 120; i++) {
      c.analog = i >= 45;
      c.steer = c.analog ? 0.45 : -1;
      c.brake = i >= 80 ? 0.7 : 0;
      c.shiftDown = i === 70;
      const expected = tick(car, c);
      expect(tick(copy, c)).toStrictEqual(expected);
      expect(copy.state).toStrictEqual(car.state);
    }
    expect(captureVehicle(copy)).toStrictEqual(captureVehicle(car));
  });

  it('rejects malformed wire data before writing any state', () => {
    const sim = createVehicleSim(straight());
    const before = captureVehicle(sim);
    tick(sim, { ...keys(), throttle: 1 });
    const after = captureVehicle(sim);
    expect(before).not.toStrictEqual(after);
    const corrupt = (at: number, value: number) => {
      const copy = [...before];
      copy[at] = value;
      return copy;
    };
    for (const bad of [
      null, {}, before.slice(1), [...before, 0], corrupt(0, 999),
      corrupt(1, Infinity), corrupt(2, NaN), corrupt(8, 1e100),
      [...before].fill(0, 4, 8), // zero quaternion
      corrupt(19, 0.5), // ABS flag
      corrupt(before.length - 1, -1), // last wheel's surface
    ]) {
      expect(isVehicleCheckpoint(bad)).toBe(false);
      expect(() => restoreVehicle(sim, bad)).toThrow();
      expect(captureVehicle(sim)).toStrictEqual(after);
    }
  });
});
