import { describe, expect, it } from 'vitest';
import type { Controls, SimEvent, Track } from '../../src/core/types.ts';
import { createVehicleSim } from '../../src/sim/index.ts';
import { circuit, newSample, straight } from './tracks.ts';
import { events, finite, heading, keys, run, slideAngle, yawRate } from './probe.ts';
import * as m from './measure.ts';
import { compareEntries, cornerTrack, CORNERS, Pilot } from './driver.ts';

describe('standing still', () => {
  it('stays put on the flat, on a 10 % hill and on a cross slope', () => {
    for (const t of [{}, { grade: 0.1 }, { grade: -0.1 }, { cross: 0.06, grade: 0.08, grip: 0.75 }]) {
      const r = m.parked(t);
      expect(r.drift).toBeLessThan(0.002);
      expect(r.speed).toBeLessThan(0.01);
      expect(r.rpm).toBeLessThan(15);
    }
  });

  it('carries its own weight and idles', () => {
    const sim = createVehicleSim(straight());
    run(sim, 1, keys());
    const load = sim.state.wheels.reduce((a, w) => a + w.load, 0);
    expect(load / (sim.info.mass * 9.81)).toBeCloseTo(1, 2);
    expect(Math.abs(sim.state.engine.rpm - sim.info.idleRpm)).toBeLessThan(20);
    expect(sim.state.clutch).toBe(0);
  });
});

describe('straight line', () => {
  it('reaches 100 km/h in 9 to 10.5 s', () => {
    const r = m.sprint(1, 100);
    expect(r.time).toBeGreaterThan(9);
    expect(r.time).toBeLessThan(10.5);
  });

  it('tops out between 185 and 205 km/h', () => {
    const v = m.topSpeed();
    expect(v).toBeGreaterThan(185);
    expect(v).toBeLessThan(205);
  });

  it('stops from 100 km/h in 38 to 44 m, straight', () => {
    const r = m.stop(1);
    expect(r.distance).toBeGreaterThan(38);
    expect(r.distance).toBeLessThan(44);
    expect(r.drift).toBeLessThan(0.3);
    expect(r.yaw).toBeLessThan(2);
  });

  it('locks the front wheels without ABS and does not with it', () => {
    expect(m.stop(1, { abs: false }).locked).toBeGreaterThan(1);
    expect(m.stop(1).locked).toBe(0);
  });

  it('holds the limiter', () => {
    const sim = createVehicleSim(straight(), { assists: { autoShift: false } });
    const c = keys();
    c.throttle = 1;
    let top = 0;
    let cut = 0;
    run(sim, 12, c, () => {
      top = Math.max(top, sim.state.engine.rpm);
      if (sim.state.engine.limiter) cut++;
    });
    expect(top).toBeLessThan(sim.info.limiterRpm + 120);
    expect(cut).toBeGreaterThan(100);
    expect(sim.state.gear).toBe(1);
  });

  it('never gains distance or speed from weaving, the handbrake or a wall', { timeout: 60_000 }, () => {
    const tricks: [string, (c: Controls, t: number) => void, number?][] = [
      ['weaving on full keys', (c, t) => (c.steer = Math.sin(t * 5) > 0 ? 1 : -1)],
      ['weaving with taps', (c, t) => (c.steer = t % 1 < 0.15 ? 1 : t % 1 < 0.3 ? -1 : 0)],
      ['quick little taps', (c, t) => (c.steer = t % 0.2 < 0.05 ? 1 : t % 0.2 > 0.1 && t % 0.2 < 0.15 ? -1 : 0)],
      ['handbrake taps', (c, t) => (c.handbrake = t % 1.5 < 0.15 ? 1 : 0)],
      ['handbrake at every upshift', (c, t) => (c.handbrake = t % 3 < 0.05 ? 1 : 0)],
      ['leaning on the wall', (c, t) => (c.steer = t > 1 ? 1 : 0), 3],
      ['bouncing off the wall', (c, t) => (c.steer = t % 2 < 0.2 ? 1 : 0), 3],
      ['weaving between walls', (c, t) => (c.steer = Math.sin(t * 3) > 0 ? 1 : -1), 3],
    ];
    for (const from of [0, 60, 120]) {
      const plain = flatOut(from, () => {});
      for (const [name, f, wall] of tricks) {
        const r = flatOut(from, f, wall);
        expect(r.metres, `${name} from ${from} km/h: distance`).toBeLessThan(plain.metres);
        expect(r.speed, `${name} from ${from} km/h: speed`).toBeLessThan(plain.speed + 0.01);
      }
    }
  });

  it('never gains by touching the wall in a bend', { timeout: 60_000 }, () => {
    // The same bend at the same speed: driven clean, and leant on the outer wall.
    const track = cornerTrack(40, Math.PI / 2, m.DAMP);
    const clean = compareWall(track, false);
    const leant = compareWall(track, true);
    expect(clean.hits).toBe(0);
    expect(leant.hits).toBeGreaterThan(0);
    expect(leant.time).toBeGreaterThan(clean.time);
  });
});

/** Metres and final speed after 10 s at full throttle. */
function flatOut(from: number, f: (c: Controls, t: number) => void, wall = 500) {
  const sim = createVehicleSim(straight({ grip: m.DAMP, wall }));
  sim.reset({ s: 0, d: 0, speed: from / 3.6 });
  const c = keys();
  c.throttle = 1;
  run(sim, 10, c, (t) => {
    f(c, t);
  });
  return { metres: sim.state.s, speed: sim.state.speed };
}

function compareWall(track: Track, lean: boolean) {
  const sim = createVehicleSim(track);
  sim.reset({ s: 180, d: 0, speed: 58 / 3.6 });
  const pilot = new Pilot(sim, track, () => 0, m.DAMP);
  let hits = 0;
  const time = run(sim, 30, pilot.c, () => {
    pilot.steer();
    // The leaner turns in late and lets the wall do the turning, flat out.
    if (lean && sim.state.s < 262) pilot.c.steer = 0;
    pilot.c.throttle = lean || sim.state.speed < 55 / 3.6 || sim.state.s > 270 ? 1 : 0;
    if (sim.state.scrape > 0 || events(sim).some((e) => e.type === 'impact')) hits++;
    return sim.state.s > 340;
  });
  return { time, hits };
}

describe('cornering', () => {
  it('holds 0.86 to 0.95 g in the dry and about three quarters of it at grip 0.75', () => {
    const dry = m.cornering(1);
    const damp = m.cornering(0.75);
    expect(dry.g).toBeGreaterThan(0.86);
    expect(dry.g).toBeLessThan(0.95);
    expect(damp.g / dry.g).toBeGreaterThan(0.71);
    expect(damp.g / dry.g).toBeLessThan(0.81);
  });

  it('pushes its nose mildly at the limit', () => {
    for (const g of [1, m.DAMP]) {
      const r = m.cornering(g);
      expect(r.front - r.rear).toBeGreaterThan(0.8);
      expect(r.front - r.rear).toBeLessThan(4);
    }
  });

  it('keeps at least 85 % of its grip at 20 degrees of slip', () => {
    // Slide the car sideways on the pad and read the tyres directly.
    let peak = 0;
    let at20 = 0;
    // The steering limit is lifted so that the front wheels can be over-turned on purpose.
    const sim = createVehicleSim(straight({ grip: m.DAMP }), { car: { steerPeak: 5, steerPeakFast: 5 } });
    sim.reset({ s: 0, d: 0, speed: 20 });
    const c = keys();
    c.analog = true;
    c.steer = 1;
    run(sim, 1.5, c, () => {
      const w = sim.state.wheels[0];
      if (w.load < 1500) return;
      const mu = Math.hypot(w.fx, w.fy) / w.load / (1 - 0.1 * (w.load / 2700 - 1));
      const a = w.slipAngle * m.DEG;
      peak = Math.max(peak, mu);
      if (a > 19 && a < 21) at20 = Math.max(at20, mu);
    });
    expect(at20).toBeGreaterThan(0.85 * peak);
  });

  it('steps the tail out under power in second at grip 0.75 without traction control', () => {
    expect(m.powerSlide(45, 0.75, false).slide).toBeGreaterThan(12);
    expect(m.powerSlide(45, 0.75, true).slide).toBeLessThan(12);
  });

  it('tightens its line when the driver lifts, without spinning', () => {
    const r = m.liftOff(80, m.DAMP, 2);
    expect(r.yawRise).toBeGreaterThan(0.08);
    expect(r.yawRise).toBeLessThan(0.3);
    expect(r.worst).toBeLessThan(12);
  });

  it('rotates harder after a flick', () => {
    expect(m.flick(90, m.DAMP)).toBeGreaterThan(0.12);
    expect(m.flick(60, m.DAMP)).toBeGreaterThan(0.08);
  });

  it('pivots on the handbrake and drives out', () => {
    const r = m.handbrakeTurn(50, m.DAMP);
    expect(r.locked).toBe(true);
    expect(r.turned).toBeGreaterThan(70);
    expect(r.speedLoss).toBeLessThan(0.45);
    expect(r.drive).toBeLessThan(0.5);
  });
});

describe('technique', () => {
  // On the wider 30 m bend this key-pressing driver gains nothing from braking into
  // the turn; `tools/sim/bench.ts corners` prints that number. The claim here is the
  // tight corner.
  it('rewards turning a hairpin on the brakes over a tidy slow-in line', { timeout: 120_000 }, () => {
    const hairpin = CORNERS[0]!;
    const [r] = compareEntries([hairpin], m.DAMP, false);
    const tidy = r!.tidy.result.time;
    expect(tidy, 'the tidy driver gets round').toBeLessThan(20);
    // Best against best, both searched the same way.
    expect(tidy - r!.rotated.result.time).toBeGreaterThan(0.1);
    expect(tidy - r!.rotated.result.time, 'a bigger gap would mean an unfair search').toBeLessThan(1);
    // Everything else equal: take the rotated plan and move only its braking out of the turn.
    expect(r!.earlier.result.time - r!.rotated.result.time).toBeGreaterThan(0.05);
  });
});

describe('keyboard', () => {
  it('survives a full key held for one second and straightens', () => {
    for (const v of [100, 150]) {
      for (const g of [1, m.DAMP, 0.6]) {
        const r = m.keyStep(v, g);
        expect(r.slide, `${v} km/h grip ${g}`).toBeLessThan(15);
        expect(r.straight, `${v} km/h grip ${g}`).toBeLessThan(2.5);
      }
    }
  });

  it('survives the same with the throttle flat or shut', () => {
    for (const v of [60, 100, 130]) {
      for (const g of [1, m.DAMP]) {
        for (const t of ['full', 'off'] as const) {
          const r = m.keyStep(v, g, t);
          expect(r.slide, `${v} km/h grip ${g} throttle ${t}`).toBeLessThan(20);
          expect(r.straight, `${v} km/h grip ${g} throttle ${t}`).toBeLessThan(2.5);
        }
      }
    }
  });

  it('settles after a lane change at 90 km/h', { timeout: 60_000 }, () => {
    for (const g of [1, m.DAMP]) {
      const r = m.laneChange(90, g);
      expect(Math.abs(r.across - 3.5)).toBeLessThan(0.5);
      expect(r.settle).toBeLessThan(3);
      expect(r.slide).toBeLessThan(8);
    }
  });

  it('turns quicker against the slide than into the turn', () => {
    const sim = createVehicleSim(straight({ grip: m.DAMP }));
    sim.reset({ s: 0, d: 0, speed: 20 });
    const c = keys();
    c.steer = 1;
    run(sim, 0.1, c);
    const first = sim.state.steeringWheelAngle;
    run(sim, 0.8, c);
    const a = sim.state.steeringWheelAngle;
    c.steer = -1;
    run(sim, 0.1, c);
    expect(a - sim.state.steeringWheelAngle).toBeGreaterThan(1.4 * first);
  });

  it('reaches full throttle and brake in about a tenth of a second', () => {
    const sim = createVehicleSim(straight());
    sim.reset({ s: 0, d: 0, speed: 30 });
    const c = keys();
    c.brake = 1;
    run(sim, 0.05, c);
    expect(sim.state.brake).toBeGreaterThan(0.3);
    expect(sim.state.brake).toBeLessThan(0.9);
    run(sim, 0.05, c);
    expect(sim.state.brake).toBe(1);
  });

  it('eases the brake while a steer key is held', () => {
    const sim = createVehicleSim(straight());
    sim.reset({ s: 0, d: 0, speed: 25 });
    const c = keys();
    c.brake = 1;
    c.steer = 1;
    run(sim, 0.7, c);
    expect(sim.state.brake).toBeGreaterThan(0.35);
    expect(sim.state.brake).toBeLessThan(0.55);
  });
});

describe('analog stick', () => {
  it('survives a full stick step at 100 and 150 km/h', () => {
    for (const v of [100, 150]) {
      for (const g of [1, m.DAMP]) {
        for (const t of ['hold', 'full'] as const) {
          const r = m.stickStep(v, g, t);
          expect(r.slide, `${v} km/h grip ${g} throttle ${t}`).toBeLessThan(15);
          // With the stick back at centre nobody steers for the player; flat out it takes longer.
          if (t === 'hold') expect(r.straight, `${v} km/h grip ${g}`).toBeLessThan(2.5);
        }
      }
    }
  });

  it('steers in proportion to the stick', () => {
    for (const v of [50, 100, 150]) {
      const sweep = m.stickSweep(v, m.DAMP);
      const full = sweep[10]!.angle;
      expect(full).toBeGreaterThan(1);
      for (let k = 1; k <= 10; k++) {
        expect(sweep[k]!.angle, `${v} km/h, stick ${k / 10}`).toBeGreaterThan(sweep[k - 1]!.angle);
        expect(Math.abs(sweep[k]!.angle / full - k / 10), `${v} km/h, stick ${k / 10}`).toBeLessThan(0.06);
      }
    }
  });

  it('steers less at speed for the same stick', () => {
    const at = (v: number) => m.stickSweep(v, m.DAMP)[10]!.angle;
    expect(at(150)).toBeLessThan(at(100));
    expect(at(100)).toBeLessThan(at(50) * 0.6);
  });

  it('reaches the same cornering grip as the keys', () => {
    for (const v of [60, 100, 140]) {
      const stick = m.fullSteerGrip(v, m.DAMP, true);
      const key = m.fullSteerGrip(v, m.DAMP, false);
      expect(Math.abs(stick / key - 1), `${v} km/h: stick ${stick.toFixed(3)} g, keys ${key.toFixed(3)} g`).toBeLessThan(0.04);
    }
  });

  it('uses the pedals as given, with no easing for steer', () => {
    const sim = createVehicleSim(straight());
    sim.reset({ s: 0, d: 0, speed: 25 });
    const c = keys();
    c.analog = true;
    c.brake = 0.6;
    c.steer = 1;
    sim.step(c);
    expect(sim.state.brake).toBeCloseTo(0.6, 6);
    run(sim, 0.5, c);
    expect(sim.state.brake).toBeCloseTo(0.6, 6);
  });
});

describe('gearbox', () => {
  it('goes to reverse when stopped with the brake held, and back', () => {
    const sim = createVehicleSim(straight());
    const c = keys();
    c.brake = 1;
    run(sim, 3, c);
    expect(sim.state.gear).toBe(-1);
    expect(sim.state.speed).toBeLessThan(-2);
    c.brake = 0;
    c.throttle = 1;
    run(sim, 4, c);
    expect(sim.state.gear).toBeGreaterThan(0);
    expect(sim.state.speed).toBeGreaterThan(3);
  });

  it('obeys the driver until the next reset once a shift key is used', () => {
    const sim = createVehicleSim(straight());
    sim.reset({ s: 0, d: 0, speed: 22 });
    const c = keys();
    c.throttle = 1;
    const g = sim.state.gear;
    c.shiftDown = true;
    sim.step(c);
    c.shiftDown = false;
    run(sim, 6, c);
    expect(sim.state.gear).toBe(g - 1);
    sim.reset({ s: 0, d: 0, speed: 22 });
    run(sim, 6, c);
    expect(sim.state.gear).toBeGreaterThan(g - 1);
  });

  it('refuses a downshift that would over-rev', () => {
    const sim = createVehicleSim(straight());
    sim.reset({ s: 0, d: 0, speed: 45 });
    const c = keys();
    const g = sim.state.gear;
    for (let i = 0; i < 6; i++) {
      c.shiftDown = true;
      sim.step(c);
      c.shiftDown = false;
      run(sim, 0.3, c);
    }
    expect(sim.state.gear).toBeLessThan(g);
    expect(sim.state.engine.rpm).toBeLessThan(sim.info.limiterRpm + 150);
  });
});

describe('barriers', () => {
  it('stays inside at 30 degrees and 120 km/h, and head-on at 180 km/h', () => {
    for (const [v, a] of [[120, 30], [180, 90], [100, 10], [60, 60]] as const) {
      const r = m.wallHit(v, a);
      expect(r.ok).toBe(true);
      expect(r.over, `${v} km/h at ${a}`).toBeLessThan(0.05);
      expect(r.hits).toBeGreaterThan(0);
      expect(r.spin).toBeLessThan(8);
      expect(r.lift).toBeLessThan(1);
      expect(r.moved, 'reverses away').toBeGreaterThan(1);
      expect(r.speedAfter, 'drives on').toBeGreaterThan(8);
    }
  });

  it('meets a wall square on without being thrown sideways or spun', () => {
    const r = m.wallHit(180, 90);
    expect(r.spin).toBeLessThan(1.5);
  });

  it('costs little for a glancing touch and keeps pointing forward', () => {
    const sim = createVehicleSim(straight({ wall: 4, grip: m.DAMP }));
    sim.reset({ s: 0, d: 0, speed: 25 });
    const c = keys();
    let hit = false;
    run(sim, 4, c, (t) => {
      c.throttle = 1;
      c.steer = t < 0.35 ? 1 : 0;
      if (events(sim).some((e) => e.type === 'impact')) hit = true;
    });
    expect(hit || sim.state.d > 3).toBe(true);
    expect(Math.abs(heading(sim)) * m.DEG).toBeLessThan(10);
    expect(sim.state.speed).toBeGreaterThan(20);
  });

  it('reports the impact with where, how fast and what', () => {
    const sim = createVehicleSim(straight({ wall: 4, barrier: 'guardrail' }));
    sim.reset({ s: 0, d: 0, speed: 25 });
    const c = keys();
    c.steer = 1;
    const seen: SimEvent[] = [];
    run(sim, 3, c, () => {
      seen.push(...events(sim));
    });
    const hit = seen.find((e) => e.type === 'impact');
    expect(hit).toBeDefined();
    if (hit?.type === 'impact') {
      expect(hit.barrier).toBe('guardrail');
      expect(hit.normal[0]).toBeCloseTo(-1, 3);
      expect(hit.speed).toBeGreaterThan(1);
      expect(hit.position[0]).toBeGreaterThan(3);
    }
  });
});

describe('the test circuit itself', () => {
  it('projects points back to where they were put, on left and right bends', () => {
    const track = circuit();
    const p: [number, number, number] = [0, 0, 0];
    const out = newSample();
    for (let s = 0; s < track.length; s += 3.7) {
      for (const d of [-5, 0, 5]) {
        track.toWorld(s, d, p);
        track.sampleSurface(p[0], p[2], out, s);
        expect(Math.abs(out.s - s), `s ${s} d ${d}`).toBeLessThan(0.01);
        expect(Math.abs(out.d - d), `s ${s} d ${d}`).toBeLessThan(0.01);
      }
    }
  });
});

describe('robustness', () => {
  it('stays finite and inside through ten minutes of random keys', { timeout: 60_000 }, () => {
    const tracks = [straight({ wall: 5.5, grip: 0.78 }), circuit(0.78)];
    for (const [i, track] of tracks.entries()) {
      const sim = createVehicleSim(track);
      const c = keys();
      const mash = m.monkey(11 + i);
      let over = -Infinity;
      let low = 1;
      let top = 0;
      run(sim, 300, c, () => {
        mash(c);
        over = Math.max(over, Math.abs(sim.state.d) - 5.5);
        const [x, , z] = sim.state.orientation;
        low = Math.min(low, 1 - 2 * (x * x + z * z));
        top = Math.max(top, Math.abs(sim.state.speed));
        events(sim);
        if (!finite(sim)) throw new Error(`not finite at ${sim.state.time}`);
      });
      expect(over).toBeLessThan(0);
      expect(low, 'stays on its wheels').toBeGreaterThan(0.8);
      expect(top).toBeLessThan(65);
      expect(top).toBeGreaterThan(5);
    }
  });

  it('never passes a barrier in a long drive all round a circuit', { timeout: 60_000 }, () => {
    // Long enough to leave a barrier and meet another one far away, many times.
    const track = circuit(0.78);
    const sim = createVehicleSim(track);
    const c = keys();
    const mash = m.monkey(99);
    let over = -Infinity;
    run(sim, 600, c, () => {
      mash(c);
      over = Math.max(over, Math.abs(sim.state.d));
    });
    expect(over).toBeLessThan(5.5 - 0.7);
  });

  it('replays bit for bit', () => {
    const go = () => {
      const sim = createVehicleSim(circuit(0.8));
      const c = keys();
      const mash = m.monkey(7);
      const out: number[] = [];
      run(sim, 60, c, () => {
        mash(c);
        out.push(sim.state.position[0], sim.state.orientation[1], sim.state.engine.rpm, sim.state.wheels[3].slipAngle);
      });
      return out;
    };
    const a = go();
    const b = go();
    expect(a.every((v, i) => Object.is(v, b[i]))).toBe(true);
  });

  it('gives the same run after a reset as in a new sim', () => {
    const c = keys();
    const go = (sim: ReturnType<typeof createVehicleSim>) => {
      sim.reset({ s: 20, d: 1, speed: 15 });
      const mash = m.monkey(3);
      const k = keys();
      run(sim, 10, k, () => mash(k));
      return [...sim.state.position, ...sim.state.orientation, sim.state.engine.rpm];
    };
    const used = createVehicleSim(circuit(0.8));
    c.throttle = 1;
    c.steer = 1;
    run(used, 7, c);
    expect(go(used)).toEqual(go(createVehicleSim(circuit(0.8))));
  });

  it('simulates 60 s in under 0.25 s', { timeout: 30_000 }, () => {
    let bestMs = Infinity;
    for (let k = 0; k < 8 && bestMs > 250; k++) {
      const sim = createVehicleSim(straight({ wall: 6, grip: 0.8 }));
      const c = keys();
      const mash = m.monkey(5);
      const t = performance.now();
      run(sim, 60, c, () => mash(c));
      bestMs = Math.min(bestMs, performance.now() - t);
    }
    expect(bestMs).toBeLessThan(250);
  });

  it('lands from a crest and reports it', () => {
    // A fair crest, and one far beyond anything on a road.
    for (const [height, length] of [[0.5, 30], [0.9, 20]] as const) {
      const bump = (s: number) =>
        s > 40 && s < 40 + length ? height * Math.sin(((s - 40) / length) * Math.PI) ** 2 : 0;
      const sim = createVehicleSim(straight({ bump }));
      sim.reset({ s: 0, d: 0, speed: 35 });
      const seen: SimEvent[] = [];
      run(sim, 6, keys(), () => {
        seen.push(...events(sim));
      });
      expect(finite(sim)).toBe(true);
      const landings = seen.filter((e) => e.type === 'landing');
      expect(landings.length).toBeGreaterThan(0);
      expect(landings.length, 'does not bounce along').toBeLessThan(4);
      expect(sim.state.wheels.every((w) => w.grounded)).toBe(true);
      expect(Math.abs(sim.state.velocity[1])).toBeLessThan(0.2);
    }
  });
});

describe('conventions', () => {
  it('has the signs the contract asks for', () => {
    const sim = createVehicleSim(straight());
    sim.reset({ s: 0, d: 0, speed: 20 });
    const c = keys();
    c.throttle = 1;
    run(sim, 0.8, c);
    expect(sim.state.localAcceleration[2]).toBeLessThan(-0.5);
    expect(sim.state.engine.load).toBeGreaterThan(0.9);
    expect(sim.state.wheels[2].angularVelocity).toBeGreaterThan(0);
    expect(sim.state.position[2]).toBeLessThan(0);
    c.throttle = 0;
    c.steer = 1;
    run(sim, 0.6, c);
    expect(sim.state.steeringWheelAngle).toBeGreaterThan(0);
    expect(sim.state.steerInput).toBeGreaterThan(0.8);
    expect(sim.state.localAcceleration[0]).toBeGreaterThan(1);
    expect(sim.state.wheels[0].fy).toBeGreaterThan(0);
    expect(sim.state.wheels[0].slipAngle).toBeGreaterThan(0);
    expect(sim.state.wheels[0].load).toBeGreaterThan(sim.state.wheels[1].load);
    expect(heading(sim)).toBeLessThan(0);
    expect(yawRate(sim)).toBeGreaterThan(0);
    expect(Math.abs(slideAngle(sim))).toBeLessThan(0.3);
    expect(sim.state.engine.load).toBeLessThan(0);
    c.steer = 0;
    c.brake = 1;
    run(sim, 0.5, c);
    expect(sim.state.localAcceleration[2]).toBeGreaterThan(3);
    expect(sim.state.wheels[0].fx).toBeLessThan(0);
  });
});
