/**
 * Scripted people for the arcade yardstick. They work a keyboard or a stick with a reaction time, uneven timing and
 * small misjudgements, and they are given nothing about the car but what a person in it can see.
 *
 * `Eyes.look` is the only place that reads the simulation for a player: speed, the angle between where the car points
 * and where it goes, where it is and which way it is heading. No tyre, wheel, steering, engine or helper value may be
 * read there, or anywhere else on behalf of a player.
 */
import { SIM_DT, type Controls, type VehicleState } from '../../../src/core/types.ts';
import { applyCurve, DEFAULT_PAD_SETTINGS } from '../../../src/input/pad.ts';

export const DT = SIM_DT;
export const DEG = 180 / Math.PI;
export const G = 9.81;
export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

export type Rnd = () => number;
/** Other people, other luck: `--seed` of the command. 0 is the usual run. */
let luck = 0;
export const setLuck = (n: number): void => void (luck = n);
export function random(seed: number): Rnd {
  let a = ((seed + luck * 15485863) * 2654435761) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** Bell-shaped, standard deviation 1, never beyond 3. */
export const bell = (r: Rnd): number => (r() + r() + r() - 1.5) * 2;

/**
 * What the simulation gets when a thumb holds the stick this far over (-1..1, dead zone taken off): the game's own
 * curve at its default. Three quarters of the way is only half of the steering.
 */
export const thumb = (travel: number): number => applyCurve(DEFAULT_PAD_SETTINGS.steeringCurve, clamp(travel, -1, 1));

export type Skill = 'ordinary' | 'practised' | 'perfect';
export interface Hands {
  name: Skill;
  /** Seconds from something happening to a key moving because of it. */
  react: number;
  /** Standard deviation of the timing of every action, seconds. */
  jitter: number;
  /** Misjudgement: angle in degrees, place on the road in metres, speed as a share. */
  angle: number;
  place: number;
  pace: number;
  /** A finger stays on or off a key for at least this long, seconds. */
  tap: number;
}
export const HANDS: Record<Skill, Hands> = {
  ordinary: { name: 'ordinary', react: 0.2, jitter: 0.05, angle: 2.5, place: 0.3, pace: 0.03, tap: 0.08 },
  practised: { name: 'practised', react: 0.15, jitter: 0.025, angle: 1.2, place: 0.15, pace: 0.015, tap: 0.06 },
  perfect: { name: 'perfect', react: 0, jitter: 0, angle: 0, place: 0, pace: 0, tap: 0.03 },
};

/** What a person in the car sees at one moment. */
export interface View {
  /** Speed over the ground, m/s. */
  speed: number;
  /** Where the car goes against where it points, degrees, + = to the right of its nose; and how fast that changes, per second. */
  angle: number;
  swing: number;
  /** Place in the world, the way it is going (compass, radians, clockwise from -Z) and how fast that turns, rad/s, + right. */
  x: number;
  z: number;
  course: number;
  turn: number;
}
const LENGTH = 64;
const SPAN = 6; // steps over which a change is judged: 0.05 s

export const turned = (a: number): number => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));

export function slideOf(s: VehicleState): number {
  const v = s.localVelocity;
  return Math.hypot(v[0], v[2]) < 2 ? 0 : Math.atan2(v[0], -v[2]) * DEG;
}

class Eyes {
  private readonly past: View[] = Array.from({ length: LENGTH }, () => ({ speed: 0, angle: 0, swing: 0, x: 0, z: 0, course: 0, turn: 0 }));
  private n = 0;
  look(s: VehicleState): void {
    const now = this.past[this.n % LENGTH]!;
    const before = this.n >= SPAN ? this.past[(this.n - SPAN) % LENGTH]! : null;
    now.speed = Math.hypot(s.velocity[0], s.velocity[2]);
    now.angle = slideOf(s);
    now.x = s.position[0];
    now.z = s.position[2];
    now.course = now.speed > 1 ? Math.atan2(s.velocity[0], -s.velocity[2]) : before ? before.course : 0;
    now.swing = before ? ((turned((now.angle - before.angle) / DEG) * DEG) / (SPAN * DT)) : 0;
    now.turn = before ? turned(now.course - before.course) / (SPAN * DT) : 0;
    this.n++;
  }
  /** As it was `steps` ago. */
  back(steps: number): View {
    return this.past[Math.max(0, this.n - 1 - steps) % LENGTH]!;
  }
}

/** One finger on one on/off key (or a three-way one: left, none, right). */
class Finger {
  now = 0;
  wanted = 0;
  presses = 0;
  private since = 9;
  private readonly due: { at: number; value: number }[] = [];
  want(value: number, at: number): void {
    if (value === this.wanted) return;
    this.wanted = value;
    const last = this.due[this.due.length - 1];
    // Two changes of mind at once: only the last one reaches the finger.
    if (this.due.length > 1) this.due.pop();
    this.due.push({ at: last ? Math.max(at, last.at) : at, value });
  }
  step(t: number, tap: number): void {
    this.since += DT;
    const next = this.due[0];
    if (!next || t < next.at || this.since < tap) return;
    this.due.shift();
    if (next.value === this.now) return;
    if (next.value !== 0) this.presses++;
    this.now = next.value;
    this.since = 0;
  }
}

type Key = 'steer' | 'throttle' | 'brake' | 'handbrake';

export class Player {
  readonly c: Controls;
  t = 0;
  private readonly eyes = new Eyes();
  private readonly fingers: Record<Key, Finger> = { steer: new Finger(), throttle: new Finger(), brake: new Finger(), handbrake: new Finger() };
  private readonly seen: View = { speed: 0, angle: 0, swing: 0, x: 0, z: 0, course: 0, turn: 0 };
  /** Part of the reaction time spent seeing; the rest, with its unevenness, passes before the finger moves. */
  readonly delay: number;
  private readonly motor: number;
  private wrong = { angle: 0, pace: 0, side: 0, stick: 0, foot: 0 };
  private nextWrong = 0;
  /** Where the stick and the pedal should go, and where they are. */
  private aim = { steer: 0, throttle: 0, brake: 0 };
  private at = { steer: 0, throttle: 0, brake: 0 };

  constructor(readonly hands: Hands, readonly stick: boolean, readonly r: Rnd) {
    this.motor = Math.min(2 * hands.jitter, hands.react);
    this.delay = hands.react - this.motor;
    this.c = { steer: 0, throttle: 0, brake: 0, handbrake: 0, shiftUp: false, shiftDown: false, analog: stick };
  }

  look(s: VehicleState): void {
    this.eyes.look(s);
    if (this.t >= this.nextWrong) {
      const { hands, r } = this;
      this.nextWrong = this.t + 0.3;
      this.wrong = { angle: hands.angle * bell(r), pace: hands.pace * bell(r), side: hands.place * bell(r), stick: 0.8 * hands.jitter * bell(r), foot: 0.8 * hands.jitter * bell(r) };
    }
  }

  /** What the player knows now: a little old, a little wrong. */
  view(): View {
    const v = this.eyes.back(Math.round((this.stick ? this.hands.react - 0.5 * this.motor : this.delay) / DT));
    Object.assign(this.seen, v);
    this.seen.angle += this.wrong.angle;
    this.seen.speed *= 1 + this.wrong.pace;
    return this.seen;
  }
  /** How far the player misjudges the car's place across the road now, metres. */
  get misplaced(): number {
    return this.wrong.side;
  }
  /** Age of what `view` shows, seconds. */
  get age(): number {
    return this.stick ? this.hands.react - 0.5 * this.motor : this.delay;
  }
  /** Unevenness of one planned action, seconds. */
  slip(): number {
    return this.hands.jitter * bell(this.r);
  }

  /** An answer to something seen: the finger moves after the rest of the reaction time. */
  answer(key: Key, value: number): void {
    const f = this.fingers[key];
    if (value !== f.wanted) f.want(value, this.t + Math.max(0, this.motor + this.slip()));
  }
  /** Something planned beforehand: at once (its unevenness is in the plan's times). */
  act(key: Key, value: number): void {
    this.fingers[key].want(value, this.t);
  }
  wanted(key: Key): number {
    return this.fingers[key].wanted;
  }
  get presses(): number {
    return this.fingers.steer.presses;
  }

  /** Steering and pedals, whichever device: travel of the thumb -1..1, of the trigger 0..1. On keys anything but 0 is a full press. */
  steer(x: number, planned = false): void {
    if (this.stick) this.aim.steer = x;
    else if (planned) this.act('steer', Math.sign(x));
    else this.answer('steer', Math.sign(x));
  }
  throttle(x: number, planned = false): void {
    if (this.stick) this.aim.throttle = x;
    else if (planned) this.act('throttle', x > 0.5 ? 1 : 0);
    else this.answer('throttle', x > 0.5 ? 1 : 0);
  }
  brake(x: number, planned = false): void {
    if (this.stick) this.aim.brake = x;
    else if (planned) this.act('brake', x > 0.5 ? 1 : 0);
    else this.answer('brake', x > 0.5 ? 1 : 0);
  }

  /** Move fingers and thumbs, one step. */
  step(): void {
    const { c, fingers, hands, t } = this;
    for (const k in fingers) fingers[k as Key].step(t, hands.tap);
    c.handbrake = fingers.handbrake.now;
    if (this.stick) {
      const to = (k: 'steer' | 'throttle' | 'brake', most: number, off: number): number => {
        const goal = this.aim[k] === 0 ? 0 : this.aim[k] + off;
        return (this.at[k] = clamp(this.at[k] + clamp(goal - this.at[k], -most * DT, most * DT), k === 'steer' ? -1 : 0, 1));
      };
      // A thumb takes about a quarter of a second from one side to the other. All of this is thumb travel; the
      // simulation gets what the game makes of it.
      c.steer = thumb(to('steer', 8, this.wrong.stick));
      c.throttle = to('throttle', 8, this.wrong.foot);
      c.brake = to('brake', 8, 0);
    } else {
      c.steer = fingers.steer.now;
      c.throttle = fingers.throttle.now;
      c.brake = fingers.brake.now;
    }
    this.t += DT;
  }
}

/**
 * How somebody rides a slide. Everything is in terms of the angle he sees and the angle he wants; nothing is about how
 * a certain car works inside.
 */
export interface Ride {
  /** Angle he wants, degrees, and how far off it must be before he does something. */
  goal: number;
  band: number;
  /** Looks this far ahead, seconds: angle now plus its change. */
  lead: number;
  /** Lifts the throttle when the angle is far over what he wants. */
  lifts: boolean;
  /** Presses the bend-side key to open the angle. Without it he only does so when the slide is nearly over. */
  opens: boolean;
  /** Stick: where it rests in a slide (+ = against it) and how much it moves for 30 degrees of error. */
  bias: number;
  gain: number;
}

/** One moment of riding. `side`: the way the bend goes, +1 right. `goal` may move with the road. */
export function ride(p: Player, side: number, w: Ride, goal = w.goal): void {
  const v = p.view();
  const angle = -side * v.angle;
  const ahead = angle - side * v.swing * (w.lead + p.age);
  const e = ahead - goal;
  if (p.stick) {
    p.steer(-side * clamp(w.bias * clamp(ahead / 15, 0, 1) + (w.gain * e) / 30, -1, 1));
    p.throttle(w.lifts ? clamp(1 - (e - w.band) / 20, 0, 1) : 1);
    return;
  }
  const floor = w.opens ? goal - w.band : Math.min(goal - w.band, 14);
  let k = p.wanted('steer') * -side; // +1 against the slide, -1 into the bend
  if (ahead > goal + w.band) k = 1;
  else if (ahead < floor) k = -1;
  else if ((k > 0 && ahead < goal) || (k < 0 && ahead > floor + Math.min(4, w.band))) k = 0;
  p.answer('steer', -side * k || 0);
  if (!w.lifts) p.answer('throttle', 1);
  else if (e > w.band + 10) p.answer('throttle', 0);
  else if (e < w.band) p.answer('throttle', 1);
}
