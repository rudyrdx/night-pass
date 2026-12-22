/** The first minute of a new player: throttle down and nothing else. */
import { describe, expect, it } from 'vitest';
import type { Track, VehicleSim } from '../../src/core/types.ts';
import { createVehicleSim } from '../../src/sim/index.ts';
import { createTrack } from '../../src/track/index.ts';
import { straight } from './tracks.ts';
import { events, finite, heading, keys, run } from './probe.ts';
import { DAMP, DEG } from './measure.ts';
import { tap } from './tap.ts';

/** A damp straight with standing water under the left wheels only, more than once. */
function puddles(): Track {
  const t = straight({ grip: DAMP, wall: 4.8, barrier: 'guardrail' });
  const sample = t.sampleSurface;
  t.sampleSurface = (x, z, out, hint) => {
    sample.call(t, x, z, out, hint);
    const s = -z;
    const wet = x < 0 && ((s > 5 && s < 22) || (s > 90 && s < 110) || (s > 200 && s < 230));
    out.wetness = wet ? 1 : 0.4;
    if (wet) {
      out.grip = 0.45;
      out.rollingResistance = 0.032;
    }
    return out;
  };
  return t;
}

function flatOut(sim: VehicleSim, until: number) {
  const c = keys();
  c.throttle = 1;
  const d0 = sim.state.d;
  const s0 = sim.state.s;
  let off = 0;
  let hundred = NaN;
  run(sim, 40, c, (t) => {
    off = Math.max(off, Math.abs(sim.state.d - d0));
    if (Number.isNaN(hundred) && sim.state.speed > 100 / 3.6) hundred = t;
    return sim.state.s - s0 > until;
  });
  return { off, hundred, metres: sim.state.s - s0 };
}

describe('throttle only, from the grid', () => {
  it('runs straight on the real circuit and passes 100 km/h', { timeout: 60_000 }, () => {
    const track = createTrack();
    const sim = createVehicleSim(track);
    sim.reset({ s: track.gridS, d: 0 });
    // The straight ends where the road first bends.
    const f = track.frameAt(track.gridS, {
      s: 0, position: [0, 0, 0], tangent: [0, 0, 0], right: [0, 0, 0], up: [0, 0, 0], halfWidth: 0,
      leftLimit: 0, rightLimit: 0, leftBarrier: 'none', rightBarrier: 'none', curvature: 0, grade: 0, bank: 0,
    });
    let end = track.gridS;
    while (Math.abs(track.frameAt(end, f).curvature) < 1e-4 && end < track.gridS + 600) end += 2;
    const r = flatOut(sim, end - track.gridS);
    expect(r.metres).toBeGreaterThan(250);
    expect(r.off).toBeLessThan(1);
    expect(r.hundred).toBeLessThan(12);
  });

  it('stays within a metre with standing water under one side', () => {
    const track = puddles();
    const sim = createVehicleSim(track);
    sim.reset({ s: 0, d: 0 });
    const r = flatOut(sim, 400);
    expect(r.off).toBeLessThan(1);
    expect(r.hundred).toBeLessThan(13);
  });
});

describe('at rest against a barrier', () => {
  const WALL = 4.8;
  /** Leave the car touching the barrier on `side`, nose `degrees` off the road's direction. */
  function against(degrees: number, side: 1 | -1): VehicleSim {
    const sim = createVehicleSim(straight({ grip: DAMP, wall: WALL }));
    // Turn on the spot in the open by circling slowly, then roll in and stop.
    const c = keys();
    c.analog = true;
    c.throttle = 0.4;
    c.steer = side;
    sim.reset({ s: 0, d: -side * 2.4 });
    run(sim, 15, c, () => Math.abs(heading(sim)) * DEG >= degrees);
    c.steer = 0;
    c.throttle = 0.3;
    run(sim, 6, c, () => sim.state.speed < 0.05 && sim.state.time > 3);
    c.throttle = 0;
    run(sim, 1, c);
    return sim;
  }

  it('drives away or scrapes along with the throttle held, never touching reverse', { timeout: 120_000 }, () => {
    for (const degrees of [25, 50, 75, 90]) {
      for (const side of [1, -1] as const) {
        for (const steer of [0, 1, -1]) {
          const name = `${degrees} deg into the ${side > 0 ? 'right' : 'left'}, steer ${steer}`;
          const sim = against(degrees, side);
          expect(Math.abs(sim.state.speed), `${name}: at rest`).toBeLessThan(1);
          const c = keys();
          c.throttle = 1;
          c.steer = steer;
          events(sim);
          const s0 = sim.state.s;
          let still = 0;
          let longest = 0;
          let path = 0;
          let x = sim.state.position[0];
          let z = sim.state.position[2];
          const bad: string[] = [];
          run(sim, 12, c, () => {
            still = Math.hypot(sim.state.velocity[0], sim.state.velocity[2]) < 0.3 ? still + 1 / 120 : 0;
            longest = Math.max(longest, still);
            path += Math.hypot(sim.state.position[0] - x, sim.state.position[2] - z);
            x = sim.state.position[0];
            z = sim.state.position[2];
            if (sim.state.gear < 1) bad.push(`gear ${sim.state.gear}`);
            for (const e of events(sim)) if (e.type === 'shift' && e.to < 1) bad.push(`shift to ${e.to}`);
          });
          expect(bad, name).toEqual([]);
          expect(finite(sim)).toBe(true);
          expect(longest, `${name}: longest standstill`).toBeLessThan(2.5);
          expect(path, `${name}: metres covered`).toBeGreaterThan(15);
          // Held into one side it may circle; with no key it must get down the road.
          if (steer === 0) expect(Math.abs(sim.state.s - s0), name).toBeGreaterThan(15);
        }
      }
    }
  });

  it('reverses off the barrier with the brake key alone', { timeout: 60_000 }, () => {
    for (const degrees of [25, 75, 90]) {
      for (const side of [1, -1] as const) {
        const sim = against(degrees, side);
        const c = keys();
        c.brake = 1;
        const x = sim.state.position[0];
        const z = sim.state.position[2];
        run(sim, 3, c);
        expect(sim.state.gear).toBe(-1);
        expect(Math.hypot(sim.state.position[0] - x, sim.state.position[2] - z), `${degrees} deg`).toBeGreaterThan(1.5);
      }
    }
  });

  it('never selects reverse while the throttle is held, or while still moving', () => {
    const sim = createVehicleSim(straight({ grip: DAMP }));
    const c = keys();
    c.throttle = 1;
    c.brake = 1;
    run(sim, 3, c);
    expect(sim.state.gear).toBeGreaterThan(0);
    // Sideways at speed: no forward speed, but far from stopped.
    sim.reset({ s: 0, d: 0, speed: 20 });
    c.throttle = 0;
    c.brake = 0;
    c.handbrake = 1;
    c.steer = 1;
    let wrong = false;
    run(sim, 4, c, (t) => {
      if (t > 0.9) {
        c.handbrake = 0;
        c.brake = 1;
      }
      const v = Math.hypot(sim.state.velocity[0], sim.state.velocity[2]);
      if (sim.state.gear < 1 && !wrong && v > 2.5 && t < 2) wrong = true;
    });
    expect(wrong).toBe(false);
  });
});

describe('small corrections', () => {
  // Limits: road-wheel angle, degrees the car turns, metres across one second after the tap.
  it.each([
    [40, 100, 3, 1, 0.2],
    [40, 180, 8, 4, 0.7],
    [80, 100, 1.5, 1, 0.2],
    [80, 180, 3.5, 3, 0.6],
    [120, 100, 1.5, 1, 0.2],
    [120, 180, 3, 3, 0.6],
  ])('a tap at %i km/h for %i ms is a small correction', (kmh, ms, wheel, turned, across) => {
    const r = tap(kmh, ms);
    expect(r.wheel).toBeGreaterThan(0.1);
    expect(r.wheel).toBeLessThan(wheel);
    expect(r.turned).toBeLessThan(turned);
    expect(r.across).toBeGreaterThan(0);
    expect(r.across).toBeLessThan(across);
    expect(r.left, 'the wheel comes back').toBeLessThan(0.2);
  });

  it('survives alternating taps at full throttle from the start', () => {
    const sim = createVehicleSim(straight({ grip: DAMP, wall: 4.8 }));
    const c = keys();
    c.throttle = 1;
    let gear = 1;
    let slide = 0;
    run(sim, 12, c, (t) => {
      const k = t % 1;
      c.steer = k < 0.15 ? 1 : k > 0.5 && k < 0.65 ? -1 : 0;
      gear = Math.max(gear, sim.state.gear);
      slide = Math.max(slide, Math.abs(Math.atan2(sim.state.localVelocity[0], Math.max(3, sim.state.speed))));
    });
    expect(slide * 57.3).toBeLessThan(12);
    expect(gear).toBeGreaterThan(1);
    expect(sim.state.speed * 3.6).toBeGreaterThan(80);
  });

  it('shifts up on revs whether or not the player steers', () => {
    const steering: [string, (t: number) => number][] = [
      ['held', (t) => (t > 1.5 ? 1 : 0)],
      ['swapped', (t) => (t % 1.2 < 0.6 ? 1 : -1)],
      ['tapped', (t) => (t % 0.5 < 0.18 ? (t % 1 < 0.5 ? 1 : -1) : 0)],
    ];
    for (const [name, f] of steering) {
      const sim = createVehicleSim(straight({ grip: DAMP }));
      const c = keys();
      c.throttle = 1;
      let hanging = 0;
      let longest = 0;
      let top = 1;
      run(sim, 10, c, (t) => {
        c.steer = f(t);
        const atShiftPoint = sim.state.engine.rpm > 6200 && sim.state.gear < 5 && !sim.state.shifting;
        hanging = atShiftPoint ? hanging + 1 / 120 : 0;
        longest = Math.max(longest, hanging);
        top = Math.max(top, sim.state.gear);
      });
      expect(longest, `${name}: seconds at the shift point without a shift`).toBeLessThan(0.5);
      // Full lock from walking pace circles too slowly to need second.
      if (name !== 'held') expect(top, `${name}: highest gear`).toBeGreaterThan(1);
    }
  });

  it('keeps its gear when the driver lifts', () => {
    const sim = createVehicleSim(straight({ grip: DAMP }));
    sim.reset({ s: 0, d: 0, speed: 24 });
    const c = keys();
    c.throttle = 1;
    run(sim, 20, c, () => sim.state.speed > 109 / 3.6 && !sim.state.shifting);
    const gear = sim.state.gear;
    c.throttle = 0;
    run(sim, 2, c);
    expect(sim.state.gear).toBe(gear);
  });
});

describe('after a reset at speed', () => {
  it('stays in the gear it was given', () => {
    for (const kmh of [60, 80, 95, 110]) {
      const sim = createVehicleSim(straight({ grip: DAMP }));
      sim.reset({ s: 0, d: 0, speed: kmh / 3.6 });
      const gear = sim.state.gear;
      const c = keys();
      c.throttle = 1;
      run(sim, 0.5, c);
      expect(sim.state.gear, `${kmh} km/h`).toBe(gear);
    }
  });
});
