/** The two gear modes, what a shift key does in each, reverse, and the automatic of the Arcade car in a slide. */
import { describe, expect, it } from 'vitest';
import { SIM_DT, type Assists, type Controls, type VehicleSim } from '../../src/core/types.ts';
import { AIDS } from '../../src/game/car.ts';
import { Drivetrain } from '../../src/sim/drivetrain.ts';
import { createVehicleSim, type SimOptions } from '../../src/sim/index.ts';
import { CAR } from '../../src/sim/params.ts';
import { createTrack } from '../../src/track/index.ts';
import { Drifter, habitOf } from './drifter.ts';
import { DAMP, DEG, random } from './measure.ts';
import { events, finite, keys, run, slideAngle } from './probe.ts';
import { straight, type StraightOptions } from './tracks.ts';

const AUTOMATIC: Partial<Assists> = { autoShift: true };
const MANUAL: Partial<Assists> = { autoShift: false };
const MODES = [
  ['Realistic', {}],
  ['Arcade', { drive: 'arcade' }],
] as const;

function start(assists: Partial<Assists>, kmh = 0, road: StraightOptions = {}, opts: SimOptions = {}): { sim: VehicleSim; c: Controls } {
  const sim = createVehicleSim(straight(road), { ...opts, assists });
  sim.reset({ s: 0, d: 0, speed: kmh / 3.6 });
  return { sim, c: keys() };
}

/** Press a shift key for one step and wait. */
function shift(sim: VehicleSim, c: Controls, key: 'shiftUp' | 'shiftDown', wait = 0.5): void {
  c[key] = true;
  sim.step(c);
  c[key] = false;
  run(sim, wait, c);
}

/** Gear changes since the last look, as "2>3". */
const changes = (sim: VehicleSim): string[] => events(sim).flatMap((e) => (e.type === 'shift' ? [`${e.from}>${e.to}`] : []));

describe.each(MODES)('manual, %s', (_, drive) => {
  const manual = { ...MANUAL, ...drive };

  it('sits on the limiter until the player changes up', () => {
    const { sim, c } = start(manual);
    c.throttle = 1;
    run(sim, 15, c);
    expect(sim.state.gear).toBe(1);
    expect(sim.state.engine.rpm).toBeGreaterThan(sim.info.limiterRpm - 300);
    expect(changes(sim)).toEqual([]);
    for (let gear = 2; gear <= 5; gear++) {
      shift(sim, c, 'shiftUp', 3);
      expect(sim.state.gear).toBe(gear);
    }
    shift(sim, c, 'shiftUp');
    expect(sim.state.gear).toBe(5);
    expect(changes(sim)).toEqual(['1>2', '2>3', '3>4', '4>5']);
  });

  it('labours in a high gear, stays in it down to a standstill, and pulls away again in it', () => {
    const { sim, c } = start(manual, 100);
    while (sim.state.gear < 4) shift(sim, c, 'shiftUp');
    changes(sim);
    c.brake = 1;
    run(sim, 10, c, () => sim.state.speed < 0.3);
    c.brake = 0;
    run(sim, 3, c);
    expect(Math.abs(sim.state.speed)).toBeLessThan(0.5);
    expect(sim.state.gear).toBe(4);
    expect(sim.state.engine.rpm).toBeGreaterThan(sim.info.idleRpm - 150);
    c.throttle = 1;
    run(sim, 5, c);
    expect(sim.state.speed * 3.6).toBeGreaterThan(15);
    expect(sim.state.gear).toBe(4);
    expect(changes(sim)).toEqual([]);
  });

  it('gives first gear to a car that cannot pull away at all, and only then', () => {
    const { sim, c } = start(manual, 0, { grade: 0.08, grip: DAMP }, { power: 80 });
    for (let i = 0; i < 4; i++) shift(sim, c, 'shiftUp', 0.3);
    expect(sim.state.gear).toBe(5);
    c.throttle = 1;
    run(sim, 1.2, c);
    expect(sim.state.gear).toBe(5);
    run(sim, 5, c);
    expect(sim.state.gear).toBe(1);
    expect(sim.state.speed * 3.6).toBeGreaterThan(20);
  });

  it('drives backwards on the throttle in a reverse picked with the key, until the next key', () => {
    const { sim, c } = start(manual);
    shift(sim, c, 'shiftDown');
    expect(sim.state.gear).toBe(-1);
    c.throttle = 1;
    run(sim, 2, c);
    expect(sim.state.gear).toBe(-1);
    expect(sim.state.speed).toBeLessThan(-3);
    // The brake is the brake, and holds the car.
    c.throttle = 0;
    c.brake = 1;
    run(sim, 3, c);
    expect(Math.abs(sim.state.speed)).toBeLessThan(0.1);
    expect(sim.state.gear).toBe(-1);
    // First can be asked for while still rolling back.
    c.brake = 0;
    c.throttle = 1;
    run(sim, 2, c);
    expect(sim.state.speed).toBeLessThan(-3);
    shift(sim, c, 'shiftUp', 3);
    expect(sim.state.gear).toBe(1);
    expect(sim.state.speed).toBeGreaterThan(2);
    expect(changes(sim)).toEqual(['1>-1', '-1>1']);
  });

  it('gets the usual pedals back in reverse when the player goes over to automatic', () => {
    const { sim, c } = start(manual);
    shift(sim, c, 'shiftDown');
    sim.setAssists({ autoShift: true });
    c.throttle = 1;
    run(sim, 3, c);
    expect(sim.state.gear).toBeGreaterThan(0);
    expect(sim.state.speed).toBeGreaterThan(3);
  });
});

describe.each(MODES)('reverse with the brake, %s', (_, drive) => {
  it.each([['automatic', AUTOMATIC], ['manual', MANUAL]] as const)('%s: hold it at a standstill, and the throttle goes forwards again', (_, mode) => {
    // From a high gear too: this is how somebody who knows no shift key gets away from a wall.
    const { sim, c } = start({ ...mode, ...drive }, 70);
    c.brake = 1;
    run(sim, 9, c);
    expect(sim.state.gear).toBe(-1);
    expect(sim.state.speed).toBeLessThan(-2);
    c.brake = 0;
    c.throttle = 1;
    run(sim, 4, c);
    expect(sim.state.gear).toBeGreaterThan(0);
    expect(sim.state.speed).toBeGreaterThan(3);
  });
});

describe.each(MODES)('a shift key in automatic, %s', (_, drive) => {
  const automatic = { ...AUTOMATIC, ...drive };

  it('changes gear now, and the automatic takes over again after 3 seconds', () => {
    const { sim, c } = start(automatic, 79);
    c.throttle = 1;
    expect(sim.state.gear).toBe(3);
    shift(sim, c, 'shiftDown', 2.8);
    expect(sim.state.gear).toBe(2);
    expect(sim.state.engine.rpm).toBeGreaterThan(sim.info.limiterRpm - 300);
    run(sim, 0.6, c);
    expect(sim.state.gear).toBe(3);
    expect(sim.getAssists().autoShift).toBe(true);
  });

  it('is counted from the last press', () => {
    const { sim, c } = start(automatic, 60);
    c.throttle = 0.5;
    shift(sim, c, 'shiftUp', 2);
    shift(sim, c, 'shiftUp', 2.8);
    expect(sim.state.gear).toBe(4);
    run(sim, 0.6, c);
    expect(sim.state.gear).toBeLessThan(4);
  });

  it('does not switch the automatic off when the change is refused', () => {
    const { sim, c } = start(automatic, 70);
    c.throttle = 1;
    expect(sim.state.gear).toBe(2);
    shift(sim, c, 'shiftDown', 2.6);
    expect(changes(sim)).toEqual(['2>3']);
  });
});

/** FNV-1a over every bit of every number of the state. */
function digest(h: number, value: unknown): number {
  if (typeof value === 'object' && value !== null) {
    for (const v of Object.values(value)) h = digest(h, v);
  } else if (typeof value === 'number') {
    const words = new Uint32Array(new Float64Array([value]).buffer);
    h = Math.imul(Math.imul(h ^ words[0]!, 16777619) ^ words[1]!, 16777619);
  }
  return h >>> 0;
}

it('the automatic of the Realistic car is the one the best laps were driven with, to the bit', { timeout: 30_000 }, () => {
  const track = createTrack();
  const press: [seconds: number, c: Partial<Controls>][] = [
    [9, { throttle: 1 }], [0.5, {}], [0.6, { steer: 1 }], [0.8, { throttle: 1, steer: -1 }], [1.5, { brake: 1 }], [2, { throttle: 1 }],
    [0.4, { throttle: 1, handbrake: 1, steer: -1 }], [1.2, { throttle: 1, steer: 1 }], [4, { brake: 1 }], [3, { throttle: 1 }],
  ];
  // The numbers come from the same drive with commit cc7d0e3.
  const expected = { full: 884811845, drift: 2968235827, off: 956700394 };
  const seen = { ...expected };
  let shifts = 0;
  for (const aids of ['full', 'drift', 'off'] as const) {
    const sim = createVehicleSim(track, { assists: { ...AIDS[aids], autoShift: true } });
    let h = 2166136261;
    for (const at of [{ s: track.gridS, d: 0 }, { s: 900, d: 0, speed: 38 }, { s: 1900, d: 0, speed: 25 }]) {
      sim.reset(at);
      for (const [seconds, c] of press) run(sim, seconds, { ...keys(), ...c }, () => void (h = digest(h, sim.state)));
      shifts += changes(sim).length;
    }
    seen[aids] = h;
  }
  expect(shifts).toBeGreaterThan(30);
  expect(seen).toEqual(expected);
});

describe('the automatic of the Arcade car', () => {
  /** The gearbox alone, on wheels that turn as told. Independent of how the car slides. */
  function gearbox(kmh: number) {
    const d = new Drivetrain(CAR);
    d.reset(kmh / 3.6);
    const seen: string[] = [];
    /** `spin`: speed of the rear wheels against the car's, `slide` in degrees. */
    const drive = (seconds: number, to: number, slide: number, spin = 1, throttle = 1, handbrake = 0) => {
      for (let t = 0; t < seconds; t += SIM_DT) {
        const v = to / 3.6;
        const a = slide / DEG;
        const forward = v * Math.cos(a);
        d.omegaL = d.omegaR = handbrake ? 0 : (forward * spin) / CAR.wheelRadius;
        d.control(SIM_DT, forward, throttle, handbrake, false, false, true, false, v, Math.abs(a) > 0.14, a);
        if (d.shiftStarted) seen.push(`${d.shiftEventFrom}>${d.shiftEventTo}`);
        d.omega = Math.min(CAR.limiterRpm, Math.max(CAR.idleRpm, d.omegaL * d.ratio(d.gear) * 9.549)) / 9.549;
      }
      return seen.splice(0);
    };
    return { d, drive };
  }

  it('does not change up in a slide, nor while the car swings to the other side, but soon after it', () => {
    const { d, drive } = gearbox(70);
    expect(d.gear).toBe(2);
    // Straight ahead these revs do change up: the rule is what holds the gear.
    expect(gearbox(70).drive(1, 92, 0)).toEqual(['2>3']);
    expect(drive(4, 80, 35, 1.45)).toEqual([]);
    expect(d.rpm).toBeGreaterThan(6300);
    expect(drive(0.3, 92, 0)).toEqual([]);
    expect(drive(4, 80, -35, 1.45)).toEqual([]);
    expect(drive(0.4, 92, 0)).toEqual([]);
    expect(drive(0.5, 92, 0)).toEqual(['2>3']);
  });

  it('takes the lower gear in a slide when the engine has too little to turn the wheels, not when it has enough', () => {
    const weak = gearbox(80);
    expect(weak.d.gear).toBe(3);
    expect(weak.drive(1, 80, 35)).toEqual(['3>2']);
    const strong = gearbox(80);
    strong.d.setPower(250 / 130);
    expect(strong.drive(1, 80, 35)).toEqual([]);
  });

  it('goes past a gear when the car has lost a lot of speed in the slide', () => {
    const { d, drive } = gearbox(135);
    expect(d.gear).toBe(4);
    expect(drive(1, 55, 35)).toEqual(['4>2']);
  });

  it('may do so behind the handbrake', () => {
    const { drive } = gearbox(79);
    expect(drive(0.5, 65, 20, 1, 1, 1)).toEqual(['3>2']);
  });

  it('does not take back a gear picked with a shift key before the slide is over', () => {
    const { d, drive } = gearbox(60);
    drive(0.5, 60, 35);
    expect(d.gear).toBe(2);
    d.control(SIM_DT, 14, 1, 0, true, false, true, false, 17, true, 0.6);
    expect(drive(6, 60, 35)).toEqual([]);
    expect(d.gear).toBe(3);
    expect(drive(3.3, 60, 0)).toEqual([]);
    expect(drive(0.4, 60, 0)).toEqual(['3>2']);
  });

  it('goes up and down through the gears once each', () => {
    const { sim, c } = start({ ...AUTOMATIC, drive: 'arcade' });
    c.throttle = 1;
    run(sim, 45, c);
    expect(changes(sim)).toEqual(['1>2', '2>3', '3>4', '4>5']);
    c.throttle = 0;
    c.brake = 1;
    run(sim, 20, c, () => sim.state.speed < 0.2);
    c.brake = 0;
    run(sim, 1, c);
    expect(changes(sim)).toEqual(['5>4', '4>3', '3>2', '2>1']);
  });

  it.each([0.15, 0.3, 0.5, 0.75])('does not hunt with the throttle held at %f', (throttle) => {
    for (const kmh of [30, 55, 80, 110, 140]) {
      const { sim, c } = start({ ...AUTOMATIC, drive: 'arcade' }, kmh);
      c.analog = true;
      c.throttle = throttle;
      run(sim, 25, c);
      const list = changes(sim);
      const turns = list.filter((x, i) => i > 0 && x === list[i - 1]!.split('>').reverse().join('>'));
      expect(turns.length, `${kmh} km/h: ${list.join(' ')}`).toBeLessThanOrEqual(1);
    }
  });

  /** Clumsy drifters on a pad: how often the automatic changed up in a slide, or within half a second of it. */
  function drifters(assists: Partial<Assists>) {
    let up = 0;
    let sideways = 0;
    for (let seed = 1; seed <= 24; seed++) {
      const kmh = 50 + 3 * seed;
      const { sim } = start({ ...AUTOMATIC, ...assists }, kmh, { grip: DAMP }, { power: [130, 200, 300][seed % 3] });
      const driver = new Drifter(habitOf(random(seed)), seed % 2 ? 1 : -1);
      let since = 9;
      for (let i = 0; i < 6 / SIM_DT; i++) {
        sim.step(driver.press(sim, i % 60 < 24 ? (seed % 2 ? 1 : -1) : 0));
        since = Math.abs(slideAngle(sim)) * DEG > 10 && Math.hypot(...sim.state.velocity) > 3 ? 0 : since + SIM_DT;
        if (since === 0) sideways += SIM_DT;
        for (const e of events(sim)) if (e.type === 'shift' && e.to > e.from && e.from > 0 && since < 0.45) up++;
      }
      expect(finite(sim)).toBe(true);
    }
    return { up, sideways };
  }

  it('never changes up on two dozen clumsy drifters, where the Realistic one does', { timeout: 30_000 }, () => {
    const arcade = drifters({ drive: 'arcade' });
    expect(arcade.sideways).toBeGreaterThan(20);
    expect(arcade.up).toBe(0);
    expect(drifters({ ...AIDS.drift }).up).toBeGreaterThan(0);
  });
});
