/** The driving aids at "Drift": what they save, and what they must leave to the driver. And other engines. */
import { describe, expect, it } from 'vitest';
import type { Controls, VehicleSim } from '../../src/core/types.ts';
import { AIDS } from '../../src/game/car.ts';
import { recordingOf } from '../../src/game/demo-laps/pack.ts';
import { LAP as CITY } from '../../src/game/demo-laps/city.ts';
import { LAP as MOUNTAIN } from '../../src/game/demo-laps/mountain.ts';
import { findBends } from '../../src/game/demo-driver.ts';
import { newTrackFrame } from '../../src/game/maths.ts';
import { ControlPlayer, newControls } from '../../src/game/recording.ts';
import { createVehicleSim } from '../../src/sim/index.ts';
import { createTrack } from '../../src/track/index.ts';
import { createCityTrack } from '../../src/track-city/index.ts';
import { inBend, onPad, type Outcome } from './drifter.ts';
import { corner, cornerTrack } from './driver.ts';
import { DAMP, DEG, monkey } from './measure.ts';
import { finite, keys, run, slideAngle } from './probe.ts';
import { straight } from './tracks.ts';

const OFF_WITH_ABS = { ...AIDS.off, abs: true };
const share = (list: Outcome[], f: (o: Outcome) => boolean) => list.filter(f).length / list.length;

/** Moving at an angle to its nose, to the left, with the tail still coming round. */
function sliding(aids: object, kmh: number, degrees: number, swing = 0): { sim: VehicleSim; c: Controls } {
  const sim = createVehicleSim(straight({ grip: DAMP }), { assists: aids });
  sim.reset({ s: 0, d: 0, speed: kmh / 3.6 });
  const body = sim as unknown as { vx: number; vz: number; wy: number };
  body.vx = (-Math.sin(degrees / DEG) * kmh) / 3.6;
  body.vz = (-Math.cos(degrees / DEG) * kmh) / 3.6;
  body.wy = -swing / DEG;
  return { sim, c: keys() };
}

describe('a clumsy drifter on keys', () => {
  it.each([55, 90, 130])('spins on the pad without aids, and not with "Drift", at %i km/h', (kmh) => {
    const tries = (aids: object) => Array.from({ length: 10 }, (_, i) => onPad(aids, kmh, i + 1));
    expect(share(tries(AIDS.off), (o) => o.spun)).toBeGreaterThan(0.8);
    const drift = tries(AIDS.drift);
    expect(share(drift, (o) => o.spun)).toBeLessThan(0.1);
    // And it is a drift, not a car that cannot slide.
    expect(share(drift, (o) => o.slide > 28 && o.sideways > 0.7)).toBeGreaterThan(0.7);
  });

  it.each([['mountain', createTrack], ['city', createCityTrack]] as const)('hardly ever spins in the bends of the %s', { timeout: 30_000 }, (_, make) => {
    const track = make();
    const bends = findBends(track).filter((b) => b.turn > 0.6);
    const tries = (aids: object, pace: number) =>
      bends.flatMap((b) => [1, 2].map((seed) => inBend(track, b, aids, pace * Math.min(36, Math.sqrt(0.7 * 9.81 * b.radius)), seed)));
    expect(share(tries(AIDS.off, 1), (o) => o.spun)).toBeGreaterThan(0.6);
    expect(share(tries(AIDS.drift, 1), (o) => o.spun)).toBeLessThan(0.1);
    // Far too fast is far too fast.
    expect(share(tries(AIDS.drift, 1.3), (o) => o.hit)).toBeGreaterThan(0.75);
  });
});

it.each([55, 90])('a stick thrown to its stops: seldom a spin with "Drift", always one without, at %i km/h', (kmh) => {
  const tries = (aids: object) => Array.from({ length: 12 }, (_, i) => onPad(aids, kmh, i + 1, {}, true));
  expect(share(tries(AIDS.off), (o) => o.spun)).toBeGreaterThan(0.8);
  expect(share(tries(AIDS.drift), (o) => o.spun)).toBeLessThan(0.3);
});

describe('"Drift" stays out of it', () => {
  it.each([['mountain', MOUNTAIN, createTrack], ['city', CITY, createCityTrack]] as const)(
    'on the demo lap of the %s, up to 48 degrees sideways: not one step is different',
    (_, lap, make) => {
      const recording = recordingOf(lap);
      const drive = (driftAssist: boolean) => {
        const sim = createVehicleSim(make());
        sim.setAssists({ ...recording.assists, driftAssist });
        sim.reset(recording.start);
        const player = new ControlPlayer(recording);
        const c = newControls();
        while (!player.done) sim.step(player.next(c));
        return structuredClone(sim.state);
      };
      expect(drive(true)).toEqual(drive(false));
    },
  );

  it('until a slide is there: turning in, braking and accelerating are those of the car without aids', () => {
    for (const kmh of [60, 100, 140]) {
      const drive = (aids: object) => {
        const { sim, c } = sliding(aids, kmh, 0);
        const path: number[] = [];
        run(sim, 7, c, (t) => {
          c.steer = t < 0.6 ? 1 : t < 1.2 ? 0 : t < 1.9 ? -1 : 0;
          c.throttle = t > 2.5 ? 1 : 0.3;
          c.brake = t > 5 ? 1 : 0;
          path.push(...sim.state.position, sim.state.steeringWheelAngle);
        });
        return path;
      };
      expect(drive(AIDS.drift), `${kmh} km/h`).toEqual(drive(OFF_WITH_ABS));
    }
  });

  it('gives no grip: a corner driven tidily takes as long as without it', () => {
    // The fastest plans of a sweep without aids.
    for (const [radius, angle, kmh, plan] of [
      [60, 1.2, 100, { brakeAt: 32, release: -4, power: 30, apex: 0.5 }],
      [20, Math.PI, 80, { brakeAt: 38, release: 0, power: 40, apex: 0.5 }],
    ] as const) {
      const track = cornerTrack(radius, angle, DAMP);
      const time = (aids: object) => corner(track, radius, angle, kmh, DAMP, plan, aids).time;
      expect(time(OFF_WITH_ABS)).toBeLessThan(20);
      expect(time(AIDS.drift)).toBeGreaterThan(time(OFF_WITH_ABS) - 0.03);
    }
  });

  it('when the player stops feeding the slide: it ends', () => {
    for (const kmh of [60, 80, 110]) {
      const { sim, c } = sliding(AIDS.drift, kmh, 30, 20);
      run(sim, 3, c);
      expect(Math.abs(slideAngle(sim)) * DEG, `${kmh} km/h`).toBeLessThan(5);
    }
  });

  it('lets the throttle alone start a slide, and spin the wheels', () => {
    const { sim, c } = sliding(AIDS.drift, 45, 0);
    c.steer = 1;
    run(sim, 0.8, c);
    c.throttle = 1;
    let slide = 0;
    let slip = 0;
    run(sim, 2, c, () => {
      slide = Math.max(slide, Math.abs(slideAngle(sim)) * DEG);
      slip = Math.max(slip, sim.state.wheels[2].slipRatio);
    });
    expect(slide).toBeGreaterThan(25);
    expect(slip).toBeGreaterThan(0.15);
  });
});

describe('what "Drift" does past the limit', () => {
  it('steers into the slide although the player does not, and eases the throttle', () => {
    const { sim, c } = sliding(AIDS.drift, 80, 20, 50);
    c.throttle = 1;
    c.steer = 1;
    let throttle = 1;
    run(sim, 0.35, c, () => {
      throttle = Math.min(throttle, sim.state.engine.throttle);
    });
    // Sliding to the left: opposite lock is to the left, and this is more than half of all there is.
    expect(sim.state.steeringWheelAngle / 16).toBeLessThan(-0.3);
    expect(throttle).toBeLessThan(0.6);
    let slide = 0;
    run(sim, 2, c, () => {
      slide = Math.max(slide, Math.abs(slideAngle(sim)) * DEG);
    });
    expect(slide).toBeLessThan(62);
  });

  it.each([false, true])('never turns the wheel past its lock (stick: %s)', (stick) => {
    const { sim, c } = sliding(AIDS.drift, 100, 40, 70);
    c.analog = stick;
    c.throttle = 1;
    const lock = sim.info.maxSteeringWheelAngle + 1e-9;
    run(sim, 4, c, (t) => {
      c.steer = t < 0.5 ? 1 : -1;
      expect(Math.abs(sim.state.steeringWheelAngle)).toBeLessThanOrEqual(lock);
    });
  });

  it('gives a held counter-steer key as much lock as the slide needs', () => {
    const lock = (degrees: number) => {
      const { sim, c } = sliding(AIDS.drift, 80, degrees);
      c.steer = -1;
      run(sim, 0.25, c);
      return -sim.state.steeringWheelAngle / 16;
    };
    expect(lock(15)).toBeLessThan(lock(22) - 0.05);
    expect(lock(22)).toBeLessThan(lock(35) - 0.05);
  });
});

describe('engine power', () => {
  const launch = (power: number, seconds: number) => {
    const sim = createVehicleSim(straight(), { power });
    const c = keys();
    c.throttle = 1;
    run(sim, seconds, c);
    return sim;
  };

  it('is the standard car at 130 hp, also after another engine was in', () => {
    const sim = createVehicleSim(straight(), { power: 400 });
    sim.setPower!(130);
    sim.reset({ s: 0, d: 0 });
    const c = keys();
    c.throttle = 1;
    run(sim, 8, c);
    const standard = createVehicleSim(straight());
    standard.reset({ s: 0, d: 0 });
    run(standard, 8, c);
    expect(sim.state).toEqual(standard.state);
  });

  it('is felt from 80 to 400 hp', () => {
    const speeds = [80, 130, 200, 400].map((hp) => launch(hp, 9).state.speed * 3.6);
    for (let i = 1; i < speeds.length; i++) expect(speeds[i]!).toBeGreaterThan(speeds[i - 1]! + 5);
  });

  it.each(['full', 'drift', 'off'] as const)('does not break the simulation at 400 hp with aids "%s"', { timeout: 30_000 }, (aids) => {
    const track = createTrack();
    const f = newTrackFrame();
    const sim = createVehicleSim(track, { assists: AIDS[aids], power: 400 });
    const c = keys();
    const mash = monkey(1);
    run(sim, 90, c, () => {
      mash(c);
      if (!finite(sim)) throw new Error(`not finite at ${sim.state.time} s`);
      track.frameAt(sim.state.s, f);
      expect(sim.state.d).toBeLessThan(f.rightLimit + 0.05);
      expect(sim.state.d).toBeGreaterThan(f.leftLimit - 0.05);
    });
  });
});
