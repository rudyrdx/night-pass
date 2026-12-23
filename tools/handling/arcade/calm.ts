/** Target 10, straight on, a tap of the steering and a full stop from high speed; and that the car keeps its contract. */
import type { Controls, SimEvent, Track, TrackFrame, VehicleSim, VehicleState } from '../../../src/core/types.ts';
import type { Lab, MapName } from './load.ts';
import { DEG, DT, random, slideOf, turned } from './players.ts';

export const newFrame = (): TrackFrame => ({
  s: 0, position: [0, 0, 0], tangent: [0, 0, -1], right: [1, 0, 0], up: [0, 1, 0], halfWidth: 0, leftLimit: 0, rightLimit: 0,
  leftBarrier: 'none', rightBarrier: 'none', curvature: 0, grade: 0, bank: 0,
});
const idle = (analog: boolean): Controls => ({ steer: 0, throttle: 0, brake: 0, handbrake: 0, shiftUp: false, shiftDown: false, analog });

/** Where the longest straight of a map begins. */
function longestStraight(track: Track): number {
  if (track.id === 'pad') return 0;
  const f = newFrame();
  let best = 0;
  let at = 0;
  let from = 0;
  for (let s = 0; s < track.length; s++) {
    if (Math.abs(track.frameAt(s, f).curvature) > 1e-4) from = s + 1;
    else if (s - from > best) {
      best = s - from;
      at = from;
    }
  }
  return at + 5;
}

const compass = (s: VehicleState): number => {
  const [x, y, z, w] = s.orientation;
  return -Math.atan2(2 * (x * z + y * w), 1 - 2 * (x * x + y * y));
};

export interface Calm {
  road: MapName;
  what: string;
  /** Largest slide angle, largest change of heading, both in degrees; change of heading per second at the end; metres to the side; seconds or metres it took. */
  slide: number;
  heading: number;
  turning: number;
  aside: number;
  distance: number;
}

export async function calm(lab: Lab, stick: boolean): Promise<Calm[]> {
  const out: Calm[] = [];
  for (const road of ['pad', 'mountain', 'city'] as const) {
    const track = await lab.track(road);
    const s0 = longestStraight(track);
    const car = lab.car(track);
    const test = (what: string, kmh: number, seconds: number, press: (t: number, c: Controls) => void): void => {
      car.reset({ s: s0, d: 0, speed: kmh / 3.6 });
      const c = idle(stick);
      const h0 = compass(car.state);
      const [x0, , z0] = car.state.position;
      const row: Calm = { road, what, slide: 0, heading: 0, turning: 0, aside: 0, distance: 0 };
      let before = h0;
      for (let i = 0; i < seconds / DT; i++) {
        c.steer = c.throttle = c.brake = 0;
        press(i * DT, c);
        car.step(c);
        const h = compass(car.state);
        row.slide = Math.max(row.slide, Math.abs(slideOf(car.state)));
        row.heading = Math.max(row.heading, Math.abs(turned(h - h0)) * DEG);
        row.turning = (Math.abs(turned(h - before)) * DEG) / DT;
        before = h;
        const [x, , z] = car.state.position;
        row.aside = Math.max(row.aside, Math.abs((x - x0) * Math.cos(h0) + (z - z0) * Math.sin(h0)));
        row.distance = Math.hypot(x - x0, z - z0);
        if (what.startsWith('stop') && car.state.speed < 0.3) break;
      }
      out.push(row);
    };
    // A tap on a stick goes half way.
    const press = stick ? 0.5 : 1;
    const flat = (_t: number, c: Controls): void => void (c.throttle = 1);
    test('straight on at 160', 160, 4, flat);
    for (const tap of [0.1, 0.2]) {
      test(`steering tap of ${tap} s at 160`, 160, 2.2, (t, c) => {
        c.throttle = 1;
        c.steer = t > 0.4 && t < 0.4 + tap ? press : 0;
      });
    }
    test('steering tap of 0.2 s at 160, foot off', 160, 2.2, (t, c) => void (c.steer = t > 0.4 && t < 0.6 ? press : 0));
    test('stop from 160', 160, 12, (_t, c) => void (c.brake = 1));
    test('stop from 100 with a steering tap', 100, 10, (t, c) => {
      c.brake = 1;
      c.steer = t > 0.3 && t < 0.45 ? press : 0;
    });
  }
  return out;
}

// ---------------------------------------------------------------------------

/** Somebody hitting keys, or throwing a stick about, without looking. */
export function* wild(seed: number, stick: boolean, shifts = false): Generator<Controls, never> {
  const r = random(seed);
  const c = idle(stick);
  const left = { steer: 0, throttle: 0, brake: 0, handbrake: 0, shift: 1 };
  for (;;) {
    for (const k of ['steer', 'throttle', 'brake', 'handbrake'] as const) {
      left[k] -= DT;
      if (left[k] > 0) continue;
      left[k] = 0.08 + r() * (k === 'throttle' ? 2.5 : k === 'handbrake' && c[k] === 0 ? 6 : 0.8);
      const q = r();
      if (k === 'steer') c.steer = stick ? r() * 2 - 1 : q < 0.35 ? -1 : q < 0.7 ? 1 : 0;
      else if (k === 'throttle') c.throttle = q < 0.8 ? (stick ? 0.4 + 0.6 * r() : 1) : 0;
      else if (k === 'brake') c.brake = q < 0.15 ? (stick ? r() : 1) : 0;
      else c.handbrake = c.handbrake > 0 ? 0 : q < 0.5 ? 1 : 0;
      if (k === 'handbrake' && c.handbrake > 0) left[k] = 0.1 + 0.5 * r();
    }
    left.shift -= DT;
    c.shiftUp = c.shiftDown = false;
    if (shifts && left.shift <= 0) {
      left.shift = 0.5 + 3 * r();
      c.shiftUp = r() < 0.55;
      c.shiftDown = !c.shiftUp;
    }
    yield c;
  }
}

/** All numbers, words and flags of a state in a fixed order. */
export function flatten(v: unknown, into: (number | string | boolean)[] = []): (number | string | boolean)[] {
  if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') into.push(v);
  else if (Array.isArray(v)) for (const x of v) flatten(x, into);
  else if (v && typeof v === 'object') for (const k of Object.keys(v).sort()) flatten((v as Record<string, unknown>)[k], into);
  return into;
}

function same(a: VehicleSim, b: VehicleSim, controls: Generator<Controls, never>, seconds: number): number {
  for (let i = 0; i < seconds / DT; i++) {
    const c = controls.next().value;
    a.step({ ...c });
    b.step({ ...c });
    const x = flatten(a.state);
    const y = flatten(b.state);
    for (let k = 0; k < x.length; k++) if (!Object.is(x[k], y[k])) return i * DT;
  }
  return -1;
}

export interface Contract {
  /** Seconds after which two cars that should do the same differ, -1 = never. */
  resetForgets: number;
  oldAidsIgnored: number;
  /** Seconds of wild driving in which every number stayed a number, of how many. */
  finite: number;
  driven: number;
  /** Microseconds for one step of the simulation. */
  step: number;
}

export async function contract(lab: Lab): Promise<Contract> {
  const mountain = await lab.track('mountain');
  const start = { s: 60, d: 0, speed: 20 };
  const used = lab.car(mountain);
  used.reset({ s: 400, d: 1, speed: 25 });
  const some = wild(5, false);
  for (let i = 0; i < 20 / DT; i++) used.step(some.next().value);
  used.drainEvents([]);
  used.reset(start);
  const fresh = lab.car(mountain);
  fresh.reset(start);
  const resetForgets = same(fresh, used, wild(6, false), 20);
  let oldAidsIgnored = -1;
  if (lab.mode === 'arcade') {
    for (const other of [{ abs: false, tractionControl: false, steeringHelp: 0, driftAssist: false }, { abs: true, tractionControl: true, steeringHelp: 1, driftAssist: true, stability: true }]) {
      const a = lab.car(mountain);
      const b = lab.car(mountain, undefined, other);
      a.reset(start);
      b.reset(start);
      const at = same(a, b, wild(7, false), 20);
      if (at >= 0) oldAidsIgnored = oldAidsIgnored < 0 ? at : Math.min(at, oldAidsIgnored);
    }
  }
  let finite = 0;
  let driven = 0;
  let spent = 0;
  let n = 0;
  const events: SimEvent[] = [];
  for (const [name, hp, stick] of [['mountain', 80, false], ['city', 400, false], ['yard', 400, true], ['mountain', 250, true]] as const) {
    const car = lab.car(await lab.track(name), hp);
    car.reset(start);
    const keys = wild(hp, stick, true);
    let fine = true;
    const t0 = performance.now();
    for (let i = 0; i < 40 / DT; i++) {
      car.step(keys.next().value);
      n++;
      if (i % 12 === 0) {
        const s = car.state;
        fine &&= Number.isFinite(s.speed + s.position[0] + s.position[1] + s.position[2] + s.orientation[3] + s.engine.rpm + s.angularVelocity[1]);
        events.length = 0;
        car.drainEvents(events);
      }
      if (fine) finite += DT;
    }
    spent += performance.now() - t0;
    driven += 40;
  }
  return { resetForgets, oldAidsIgnored, finite, driven, step: (spent * 1000) / n };
}
