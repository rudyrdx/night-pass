/** How directly the car answers the keys, and that the help behind it goes off with the driving aids. */
import { describe, expect, it } from 'vitest';
import type { Assists, Controls, VehicleSim } from '../../src/core/types.ts';
import { createVehicleSim, type SimOptions } from '../../src/sim/index.ts';
import { straight } from './tracks.ts';
import { keys, run, slideAngle, yawRate } from './probe.ts';
import { cornering, DAMP, DEG, random } from './measure.ts';

const G = 9.81;
const DT = 1 / 120;
/** What the driving-aids switch in the settings sends. */
const NO_AIDS: Partial<Assists> = { abs: false, tractionControl: false, steeringHelp: 0 };

function rolling(kmh: number, opts?: SimOptions): { sim: VehicleSim; c: Controls } {
  const sim = createVehicleSim(straight({ grip: DAMP }), opts);
  sim.reset({ s: 0, d: 0, speed: kmh / 3.6 });
  const c = keys();
  run(sim, 1, c, () => {
    c.throttle = sim.state.speed < kmh / 3.6 ? 1 : 0;
  });
  return { sim, c };
}

/** Steps with the controls as they are until `done`; seconds used, or NaN after `most`. */
function until(sim: VehicleSim, c: Controls, done: () => boolean, most = 2): number {
  for (let i = 1; i <= most / DT; i++) {
    sim.step(c);
    if (done()) return i * DT;
  }
  return NaN;
}

const lateral = (sim: VehicleSim) => sim.state.localAcceleration[0] / G;

describe('the first answer to a key', () => {
  it.each([40, 80, 120])('turns the car at once at %i km/h, and hard soon after', (kmh) => {
    for (const dir of [1, -1] as const) {
      const { sim, c } = rolling(kmh);
      c.steer = dir;
      const turning = until(sim, c, () => yawRate(sim) * dir * DEG >= 3);
      expect(turning, 'turning at 3 deg/s').toBeLessThan(0.11);
      const gripping = turning + until(sim, c, () => lateral(sim) * dir >= 0.3);
      expect(gripping, '0.3 g').toBeLessThan(0.26);
      const limit = cornering(DAMP, kmh).g;
      expect(gripping + until(sim, c, () => lateral(sim) * dir >= 0.8 * limit), '80 % of the grip').toBeLessThan(0.52);
    }
  });

  it.each([60, 100, 140])('gives a held key at least 90 %% of the grip at %i km/h', (kmh) => {
    const { sim, c } = rolling(kmh);
    c.steer = 1;
    let sum = 0;
    let n = 0;
    let slide = 0;
    run(sim, 6, c, (t) => {
      c.throttle = Math.min(1, Math.max(0, (kmh / 3.6 - sim.state.speed) * 0.6 + 0.15));
      slide = Math.max(slide, Math.abs(slideAngle(sim)) * DEG);
      if (t < 1) return;
      sum += lateral(sim);
      n++;
    });
    expect(sum / n).toBeGreaterThan(0.9 * cornering(DAMP, kmh).g);
    expect(slide).toBeLessThan(8);
  });

  it.each([80, 120])('changes direction quickly at %i km/h without throwing the tail out', (kmh) => {
    const { sim, c } = rolling(kmh);
    c.steer = -1;
    run(sim, 0.8, c);
    c.steer = 1;
    expect(until(sim, c, () => yawRate(sim) > 0), 'turning the other way').toBeLessThan(0.2);
    let slide = 0;
    run(sim, 2, c, () => {
      slide = Math.max(slide, Math.abs(slideAngle(sim)) * DEG);
    });
    expect(slide).toBeLessThan(18);
  });

  it('puts the pedals down at once, and lets the brake off at once unless it is used to turn in', () => {
    const { sim, c } = rolling(80);
    const push = () => sim.state.wheels[2].fx + sim.state.wheels[3].fx;
    c.throttle = 0;
    run(sim, 0.5, c);
    const coasting = push();
    c.throttle = 1;
    const early: number[] = [];
    run(sim, 1, c, () => {
      early.push(push() - coasting);
    });
    expect(early.findIndex((f) => f > 0.5 * early.at(-1)!) * DT, 'half the drive').toBeLessThan(0.1);
    c.throttle = 0;
    c.brake = 1;
    expect(until(sim, c, () => sim.state.localAcceleration[2] > 0.5 * G), '0.5 g').toBeLessThan(0.07);
    run(sim, 0.3, c);
    c.brake = 0;
    expect(until(sim, c, () => sim.state.brake < 0.05), 'straight').toBeLessThan(0.1);
    c.brake = 1;
    c.steer = 1;
    run(sim, 0.4, c);
    c.brake = 0;
    expect(until(sim, c, () => sim.state.brake < 0.05), 'turning in').toBeGreaterThan(0.15);
  });
});

describe('clumsy keys', () => {
  it('do not spin the car in eight minutes of them', { timeout: 60_000 }, () => {
    let spins = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const r = random(seed * 77);
      const { sim, c } = rolling(60 + r() * 70);
      const [shortest, longest] = [[0.1, 1.2], [0.08, 0.4], [0.5, 2.5]][seed % 3]!;
      let nextSteer = 0;
      let nextPedal = 0;
      let was = false;
      run(sim, 40, c, (t) => {
        if (t >= nextSteer) {
          c.steer = Math.floor(r() * 3) - 1;
          nextSteer = t + shortest! + r() * (longest! - shortest!);
        }
        if (t >= nextPedal) {
          c.brake = r() < 0.2 ? 1 : 0;
          c.throttle = 1 - c.brake;
          nextPedal = t + 0.3 + r() * (c.brake ? 1 : 3);
        }
        const spun = Math.abs(slideAngle(sim)) * DEG > 45;
        if (spun && !was) spins++;
        was = spun;
      });
    }
    expect(spins).toBeLessThanOrEqual(2);
  });
});

describe('with the driving aids off', () => {
  /** Turn-ins, holds, catches and releases, with and without a handbrake pull. */
  function drive(car: SimOptions['car'], assists: Partial<Assists>, kmh: number): number[] {
    const { sim, c } = rolling(kmh, { car, assists });
    const path: number[] = [];
    run(sim, 9, c, (t) => {
      c.steer = t < 1.2 ? 1 : t < 2.2 ? -1 : t < 2.6 ? 0 : t < 4.6 ? 1 : t < 5.2 ? 0 : t < 5.4 ? -1 : t < 7.5 ? 1 : 0;
      c.throttle = t < 3.5 || t > 6.5 ? 1 : 0;
      c.brake = t > 5.2 && t < 5.8 ? 1 : 0;
      c.handbrake = t > 4 && t < 4.3 ? 1 : 0;
      path.push(sim.state.position[0], sim.state.position[2], sim.state.steeringWheelAngle);
    });
    return path;
  }

  it('gives way to nobody and unwinds nothing: only the rate and the limit for the speed are left', () => {
    const helps = { catchEase: 0, holdEase: 0, yawEase: 0, releaseYaw: 0, holdSlip: 0.4 };
    for (const kmh of [60, 100, 140]) {
      const plain = drive({}, NO_AIDS, kmh);
      for (const [name, value] of Object.entries(helps)) {
        expect(drive({ [name]: value }, NO_AIDS, kmh), `${name} at ${kmh} km/h`).toEqual(plain);
      }
      // The same drive does use them with the aids on.
      expect(drive(helps, {}, kmh)).not.toEqual(drive({}, {}, kmh));
    }
  });

  it('keeps a held key at the limit for the speed while the tail comes round', () => {
    const { sim, c } = rolling(100, { assists: NO_AIDS });
    // The limit as the stick has it at this speed: no slide, no time held.
    const stick = keys();
    stick.analog = true;
    stick.steer = 1;
    const reference = rolling(100, { assists: NO_AIDS }).sim;
    run(reference, 0.3, stick);
    const limit = reference.state.steeringWheelAngle;
    c.throttle = 0;
    c.steer = 1;
    run(sim, 0.6, c);
    for (let i = 0; i < 1.5 / DT; i++) {
      sim.step(c);
      expect(sim.state.steeringWheelAngle).toBeGreaterThan(0.95 * limit);
    }
  });
});
