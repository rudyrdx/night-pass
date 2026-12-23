/**
 * One run on the open pad: a player does one thing after another (go straight, turn in with the handbrake, ride the
 * slide, let go ...) while what the car really does is written down. Success is judged from that record, never from
 * what the player believes.
 */
import type { SimEvent, VehicleSim } from '../../../src/core/types.ts';
import type { Lab } from './load.ts';
import { clamp, DEG, DT, HANDS, Player, random, ride, slideOf, turned, type Ride, type Skill } from './players.ts';

/** Sideways by this much is a slide; past `ROUND` the car has gone round. Degrees. */
export const SLIDE = 15;
export const ROUND = 90;

export interface Now {
  p: Player;
  /** The way of the bend that is being driven, +1 right. A change of direction turns it round. */
  side: number;
  /** Seconds since this part began. */
  since: number;
  /** What the player sees of the slide, degrees and degrees per second; + = the tail is out for this side. */
  angle: number;
  swing: number;
}
/** Sets what the player wants; true = this part is over. */
export type Part = (n: Now) => boolean;
/** Made anew for every run, so that each has its own uneven timing. */
export type MakePart = (p: Player) => Part;

export interface Run {
  /** Per step: slide angle in degrees, + = the tail out for the first side; speed m/s; direction of travel in degrees, + = turned to the first side. */
  angle: Float32Array;
  speed: Float32Array;
  course: Float32Array;
  /** How fast the car itself turns, degrees a second, + to the first side. */
  yaw: Float32Array;
  steps: number;
  /** Step in which each part ended. */
  marks: number[];
  /** Step in which the car had gone round, or -1. */
  round: number;
  presses: number;
  /** Changes up by the automatic while the car was sideways. */
  ups: number;
  throttled: number;
}

const cars = new Map<string, VehicleSim>();
/** The same car again: `reset` has to forget everything (checked by `calm.ts`), and making one is slow. */
export async function padCar(lab: Lab, hp = lab.power): Promise<VehicleSim> {
  const id = `${lab.mode} ${hp}`;
  let car = cars.get(id);
  if (!car) cars.set(id, (car = lab.car(await lab.track('pad'), hp)));
  return car;
}

export interface Setup {
  kmh: number;
  hands: Skill;
  stick: boolean;
  seed: number;
  seconds: number;
}

export function drive(car: VehicleSim, o: Setup, parts: MakePart[]): Run {
  const r = random(o.seed * 7919 + Math.round(o.kmh) * 31 + 1);
  const side = r() < 0.5 ? 1 : -1;
  const hands = HANDS[o.hands];
  const p = new Player(hands, o.stick, r);
  car.reset({ s: 0, d: 0, speed: (o.kmh / 3.6) * (1 + 0.5 * hands.pace * (r() * 2 - 1)) });
  const n = Math.round(o.seconds / DT);
  const out: Run = { angle: new Float32Array(n), speed: new Float32Array(n), course: new Float32Array(n), yaw: new Float32Array(n), steps: 0, marks: [], round: -1, presses: 0, ups: 0, throttled: 0 };
  const now: Now = { p, side, since: 0, angle: 0, swing: 0 };
  let part = 0;
  let doing = parts[0]!(p);
  let last = 0;
  let sum = 0;
  const events: SimEvent[] = [];
  car.drainEvents(events);
  for (let i = 0; i < n; i++) {
    p.look(car.state);
    const v = p.view();
    now.angle = -now.side * v.angle;
    now.swing = -now.side * v.swing;
    while (part < parts.length && doing(now)) {
      out.marks.push(i);
      part++;
      now.since = 0;
      now.angle = -now.side * v.angle;
      now.swing = -now.side * v.swing;
      if (part < parts.length) doing = parts[part]!(p);
    }
    if (part >= parts.length) break;
    now.since += DT;
    p.step();
    car.step(p.c);
    const s = car.state;
    const a = slideOf(s);
    out.angle[i] = -side * a;
    const speed = Math.hypot(s.velocity[0], s.velocity[2]);
    out.speed[i] = speed;
    out.yaw[i] = -side * s.angularVelocity[1] * DEG;
    const way = speed > 1 ? Math.atan2(s.velocity[0], -s.velocity[2]) : last;
    if (i > 0) sum += turned(way - last) * DEG;
    last = way;
    out.course[i] = side * sum;
    if (p.c.throttle > 0.5) out.throttled++;
    out.steps = i + 1;
    events.length = 0;
    car.drainEvents(events);
    for (const e of events) if (e.type === 'shift' && e.to > e.from && Math.abs(a) > SLIDE) out.ups++;
    if (Math.abs(a) > ROUND) {
      out.round = i;
      break;
    }
  }
  out.presses = p.presses;
  return out;
}

// ---------------------------------------------------------------------------
// Parts
// ---------------------------------------------------------------------------

/** Straight on with the throttle down. */
export const along = (seconds: number): MakePart => (p) => {
  const end = seconds + p.slip();
  return (n) => {
    p.throttle(1, true);
    return n.since >= end;
  };
};

export type How = 'handbrake' | 'lift' | 'power';
export interface Entry {
  how: How;
  /** handbrake: seconds from turning in to the pull. lift: seconds the throttle is off before turning in. power: seconds in the bend first. */
  wait: number;
  /** handbrake: length of the pull. lift: how long the throttle stays off after turning in. */
  hold: number;
  /** handbrake: throttle down during the pull. power: lightly on in the bend. */
  foot: boolean;
  /** Seen angle at which he stops starting the slide and rides it. */
  take: number;
  /** Stick: how far over the thumb goes, and how far the trigger, 0..1. Full on keys and when left out. */
  over?: number;
  gas?: number;
}

/** Turn in and make the car slide. Ends when he sees that it does, or gives up after `patience` seconds. */
export const enter = (e: Entry, patience = 3): MakePart => (p) => {
  const a = Math.max(0, e.wait + p.slip());
  const b = a + Math.max(0.04, e.hold + 0.5 * p.slip());
  let pulled = false;
  const gas = e.gas ?? 1;
  return (n) => {
    const t = n.since;
    const side = n.side * (e.over ?? 1);
    const seen = n.angle > e.take;
    if (e.how === 'handbrake') {
      p.steer(side, true);
      const pull = t >= a && t < b;
      p.act('handbrake', pull ? 1 : 0);
      p.throttle(e.foot || t >= b ? gas : 0, true);
      if (t >= b) pulled = true;
      return t > patience || (pulled && seen);
    }
    if (e.how === 'lift') {
      p.steer(t >= a ? side : 0, true);
      p.throttle(t < a + e.hold && !seen ? 0 : gas, true);
      return t > patience || (t >= a && seen);
    }
    // Out of a bend: he drives round it tidily for a while, at about three quarters of what the road allows and with
    // the throttle lightly on or off; then the key and the throttle go down and stay down.
    if (t < a) {
      const v = p.view();
      const share = (n.side * v.turn * v.speed) / 6.6;
      if (p.stick) p.steer(n.side * clamp(0.85 + (0.75 - share), 0, 1));
      else p.answer('steer', share < 0.7 ? n.side : share > 0.8 ? 0 : p.wanted('steer'));
      p.throttle(e.foot ? (p.stick ? 0.4 : t % 0.4 < 0.16 ? 1 : 0) : 0, true);
      return false;
    }
    p.steer(side, true);
    p.throttle(gas, true);
    return t > a + patience || seen;
  };
};

/** Ride the slide for a time. */
export const riding = (w: Ride, seconds: number): MakePart => (p) => (n) => {
  p.act('handbrake', 0);
  ride(p, n.side, w);
  return n.since >= seconds;
};

/** Hands off the steering (and off the throttle too, with `foot` false). */
export const letGo = (seconds: number, foot: boolean): MakePart => (p) => (n) => {
  p.act('handbrake', 0);
  p.steer(0, true);
  p.throttle(foot ? 1 : 0, true);
  return n.since >= seconds;
};

/** The thumb kept still, this far over (+ into the bend). */
export const still = (over: number, foot: boolean, seconds: number): MakePart => (p) => (n) => {
  p.act('handbrake', 0);
  p.steer(over * n.side, true);
  p.throttle(foot ? 1 : 0, true);
  return n.since >= seconds;
};

/** A held key: `way` +1 into the bend, -1 against the slide. Until seconds have passed or the angle is seen. */
export const push = (way: number, foot: boolean, seconds: number, angle = Infinity): MakePart => (p) => (n) => {
  p.steer(way * n.side, true);
  p.throttle(foot ? 1 : 0, true);
  return n.since >= seconds || n.angle >= angle;
};

/** Everything against a slide that has grown too big: opposite key, and the throttle off if `lifts`, until it is small again. */
export const rescue = (lifts: boolean, until: number, seconds: number): MakePart => (p) => (n) => {
  p.answer('steer', -n.side);
  if (p.stick) p.steer(-n.side);
  p.throttle(lifts ? 0 : 1);
  return n.angle < until || n.since >= seconds;
};

export interface Swap {
  /** Seconds the throttle is off, from the moment the other key goes down. */
  lift: number;
  /** The key stays down until this angle is seen on the new side, degrees (negative: before the car is straight). */
  until: number;
}
/** From this slide into one the other way. */
export const change = (s: Swap): MakePart => (p) => {
  const off = s.lift > 0 ? Math.max(0, s.lift + p.slip()) : 0;
  let first = true;
  return (n) => {
    if (first) {
      first = false;
      n.side = -n.side;
    }
    p.steer(n.side, true);
    p.throttle(n.since < off ? 0 : 1, true);
    return (n.since > 0.1 && -n.side * p.view().angle > s.until) || n.since > 2;
  };
};
