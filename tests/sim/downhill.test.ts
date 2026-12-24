/** Arcade: the brake takes back what a downhill road gives. Nothing else about the car knows of it. */
import { describe, expect, it } from 'vitest';
import type { Assists, Controls, Track, VehicleSim } from '../../src/core/types.ts';
import { createVehicleSim } from '../../src/sim/index.ts';
import { keys, run, slideAngle } from './probe.ts';
import { arcs, circuit, sloped, straight } from './tracks.ts';

const WET = 0.75;
const KMH = 3.6;
/** No road falls this steeply: with it the car is the one without the help. */
const WITHOUT = { arcadeHillFrom: 1e9 };

interface Car {
  drive?: Assists['drive'];
  stick?: boolean;
  without?: boolean;
}
function car(track: Track, kmh: number, { drive = 'arcade', stick = true, without = false }: Car = {}): { sim: VehicleSim; c: Controls } {
  const sim = createVehicleSim(track, { assists: { drive }, car: without ? WITHOUT : {} });
  sim.reset({ s: 5, d: 0, speed: kmh / KMH });
  const c = keys();
  c.analog = stick;
  return { sim, c };
}
const speed = (sim: VehicleSim): number => Math.hypot(...sim.state.velocity) * KMH;
const road = (grade: number, grip = WET): Track => straight({ grade, grip });

/** Metres from one speed to another. */
function stop(grade: number, from: number, to: number, pedal: number, o: Car & { grip?: number } = {}): number {
  const { sim, c } = car(road(grade, o.grip), from, o);
  c.brake = pedal;
  let way = 0;
  run(sim, 12, c, () => {
    way += speed(sim) / KMH / 120;
    return speed(sim) <= to;
  });
  return way;
}

describe('outside a slide', () => {
  it.each([[100, 40], [60, 5], [140, 40]])('stops downhill as on a level road, from %i to %i km/h', (from, to) => {
    for (const grade of [-0.03, -0.05, -0.09, -0.12]) for (const grip of [WET, 1]) for (const [pedal, stick] of [[1, true], [0.5, true], [1, false]] as const) {
      const share = stop(grade, from, to, pedal, { stick, grip }) / stop(0, from, to, pedal, { stick, grip });
      expect(share, `road ${grade}, grip ${grip}, pedal ${pedal}, ${stick ? 'stick' : 'key'}`).toBeGreaterThan(0.97);
      expect(share, `road ${grade}, grip ${grip}, pedal ${pedal}, ${stick ? 'stick' : 'key'}`).toBeLessThan(1.03);
    }
  });

  it('comes in with the pedal: no step at a light touch, none where it is all there', () => {
    const slows = (grade: number, pedal: number, without = false): number => {
      const { sim, c } = car(straight({ grade, grip: 1, roughness: 0 }), 100, { without });
      c.brake = pedal;
      run(sim, 0.3, c);
      const before = speed(sim);
      run(sim, 0.7, c);
      return (before - speed(sim)) / KMH / 0.7;
    };
    // Up to where the tyres reach their limit, on the level as here.
    const pedals = Array.from({ length: 15 }, (_, i) => i * 0.05);
    const is = pedals.map((p) => slows(-0.09, p));
    const more = pedals.map((p, i) => is[i]! - slows(-0.09, p, true));
    const steps = is.slice(1).map((a, i) => a - is[i]!);
    expect(more[0]).toBe(0);
    expect(more[1]).toBeGreaterThan(0.05);
    expect(more[1]).toBeLessThan(0.25);
    expect(more[8]).toBeGreaterThan(0.75);
    expect(Math.min(...steps)).toBeGreaterThan(0.5);
    // From one press to the next the steps themselves hardly change.
    for (let i = 1; i < steps.length; i++) expect(Math.abs(steps[i]! - steps[i - 1]!)).toBeLessThan(0.12);
  });

  it('keeps the car straight and locks no wheel', () => {
    const { sim, c } = car(road(-0.1), 140);
    c.brake = 1;
    run(sim, 8, c, () => {
      if (speed(sim) < 20) return true;
      for (const w of sim.state.wheels) expect(w.angularVelocity * sim.info.wheelRadius).toBeGreaterThan((0.4 * speed(sim)) / KMH);
    });
    expect(Math.abs(sim.state.d)).toBeLessThan(0.5);
  });

  it('stops on the slope and stays there', () => {
    const { sim, c } = car(road(-0.1), 30);
    c.brake = 0.5;
    run(sim, 3, c);
    const at = sim.state.s;
    run(sim, 2, c);
    // Held longer the pedal selects reverse; half a pedal does not.
    expect(Math.abs(sim.state.s - at)).toBeLessThan(0.05);
  });

  it('helps backwards down a hill too, with a light press: harder, the front tyres have no more to give in reverse', () => {
    const back = (grade: number, without = false) => {
      const { sim, c } = car(road(grade), 0, { without });
      c.brake = 1;
      run(sim, 6, c, () => sim.state.speed * KMH < -20);
      c.brake = 0;
      c.throttle = 0.2;
      const from = sim.state.s;
      run(sim, 5, c, () => sim.state.speed > -1);
      return from - sim.state.s;
    };
    expect(back(0.09)).toBeLessThan(back(0.09, true) * 0.9);
    expect(back(0.09)).toBeGreaterThan(back(0));
  });
});

describe('in a slide', () => {
  /** What a dab of 0.3 s costs in the middle of a slide round a bend, km/h. */
  const dab = (grade: number, kmh: number, pedal: number, throttle: number, stick: boolean) => {
    const v = kmh / KMH;
    const bend = arcs([[25, 0], [900, (0.8 * WET * 9.81) / v ** 2]], { grip: WET, wall: 60 });
    const { sim, c } = car(sloped(bend, () => grade, (s) => grade * s), kmh, { stick });
    c.throttle = 1;
    run(sim, 2, c, (t) => {
      c.steer = t < 0.5 ? 1 : 0;
      c.handbrake = t > 0.15 && t < 0.35 ? 1 : 0;
    });
    const before = speed(sim);
    c.throttle = throttle;
    c.brake = pedal;
    run(sim, 0.3, c);
    return { lost: before - speed(sim), slide: (-slideAngle(sim) * 180) / Math.PI };
  };

  it.each([60, 80, 100])('a dab of the brake costs what it costs on a level road, at %i km/h', (kmh) => {
    for (const throttle of [0, 1]) for (const [pedal, stick] of [[1, true], [0.5, true], [1, false]] as const) {
      const [down, flat] = [dab(-0.09, kmh, pedal, throttle, stick), dab(0, kmh, pedal, throttle, stick)];
      const what = `pedal ${pedal}, throttle ${throttle}, ${stick ? 'stick' : 'keys'}`;
      expect(down.lost / flat.lost, what).toBeGreaterThan(0.9);
      expect(down.lost / flat.lost, what).toBeLessThan(1.1);
      expect(Math.abs(down.slide - flat.slide), what).toBeLessThan(1);
    }
  });
});

describe('what it leaves alone', () => {
  /** Hands that do everything there is, the same every time. */
  const wild = (c: Controls, t: number, brakes: boolean): void => {
    c.steer = Math.sin(t * 2.1) > 0.3 ? 0.8 : Math.sin(t * 1.3) < -0.6 ? -0.7 : 0;
    c.throttle = Math.sin(t * 0.9) > -0.3 ? 1 : 0;
    c.brake = brakes && Math.sin(t * 1.7) > 0.5 ? 0.3 + 0.7 * Math.abs(Math.sin(t * 5)) : 0;
    c.handbrake = t % 5 > 4.8 ? 1 : 0;
  };
  /** Where a drive ends, with and without the help. */
  const ends = (track: Track, brakes: boolean, o: Car, straightOn = false) =>
    [false, true].map((without) => {
      const { sim, c } = car(track, 70, { ...o, without });
      run(sim, 12, c, (t) => {
        wild(c, t, brakes);
        if (straightOn) c.steer = c.handbrake = 0;
      });
      return structuredClone(sim.state);
    });

  it('a level road, a climb, a descent with the brake up, and the realistic car: the same to the bit', () => {
    for (const stick of [true, false]) {
      for (const track of [road(0), circuit()]) {
        const [a, b] = ends(track, true, { stick });
        expect(a).toEqual(b);
      }
      // Round on a slope the car would go downhill: straight on up it.
      const [up, upWithout] = ends(road(0.09), true, { stick }, true);
      expect(up).toEqual(upWithout);
      const [off, offWithout] = ends(road(-0.09), false, { stick });
      expect(off).toEqual(offWithout);
      const [real, realWithout] = ends(road(-0.09), true, { stick, drive: 'realistic' });
      expect(real).toEqual(realWithout);
      // And braking down it is not.
      const [down, downWithout] = ends(road(-0.09), true, { stick }, true);
      expect(down!.s).toBeLessThan(downWithout!.s - 1);
    }
  });

  it('a road that is only not quite level is a level one', () => {
    const [a, b] = ends(road(-0.0045), true, {}, true);
    expect(a).toEqual(b);
    const share = stop(-0.0075, 100, 40, 0.5) / stop(-0.0075, 100, 40, 0.5, { without: true });
    expect(share).toBeLessThan(1);
    expect(share).toBeGreaterThan(0.99);
  });
});
