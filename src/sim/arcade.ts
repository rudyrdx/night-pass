import type { Controls } from '../core/types.ts';
import { clamp } from './drivetrain.ts';

const DEG = Math.PI / 180;

/**
 * The Arcade car's slide. Outside a slide that car is the ordinary one on its ordinary tyres. A slide is a state of its
 * own: it has to be asked for, and while it lasts the player steers the angle of the car to its way, not the wheels.
 *
 *   throttle down, no steer key   rests at `rest`
 *   key into the bend             opens the angle, slowly past the comfortable end of it: `open`, then the edge
 *   the other key                 closes it; with the throttle up it swings through to the other side
 *   throttle up                   closes it, and tightens the line while it does
 *
 * On a stick the thumb gives the angle itself: how far it is pushed into the bend is how far the tail is out (`stick`),
 * let go the car comes straight, thrown across it swings to the other side. The trigger says how hard it is driven.
 *
 * The car's way follows from the angle: `bite` says which share of the grip under the tyres bends it, `scrub` which
 * share slows it. The engine pays for the scrub at `rest` and not above. Nothing here knows the road. The vehicle turns
 * what is asked for here into forces at the four contact patches.
 */
export const SLIDE = {
  /** Where the angle rests with the throttle down and no key, and where a held key takes it. */
  rest: 34 * DEG,
  open: 60 * DEG,
  /** The same key with the throttle up. */
  openIdle: 38 * DEG,
  /** Where the other key goes with the throttle down (the slide ends on the way), and with it up: the other side. */
  shut: -15 * DEG,
  swap: -38 * DEG,
  /** In the first `catchTime` seconds of a slide the other key only holds it here. */
  catch: 20 * DEG,
  catchTime: 0.6,
  /** On a stick: the angle for this share of its way into the bend, degrees. */
  stickAt: [0, 0.15, 0.3, 0.5, 0.75, 1],
  stick: [0, 14, 24, 37, 51, 62],
  /** Pushed this far the other way it swings over, with or without a lift. */
  stickSwap: 0.55,
  /** How closely the car follows the thumb, 1/s² and 1/s; and how slowly it closes when the stick is let go and the throttle is not. */
  kStick: 17,
  dampStick: 7.6,
  kStickShut: 14,
  dampStickShut: 7.4,
  /** Asking for a slide with the stick and the throttle: this far over and this far down, for so many seconds. */
  askStick: 0.6,
  askTrigger: 0.5,
  stickWait: 0.05,
  stickWaitFast: 0.3,
  /** Beyond `edge` a held key goes on opening after `edgeWait` seconds, by `edgeRate` rad/s: the way to a spin. */
  edge: 52 * DEG,
  edgeWait: 0.5,
  edgeRate: 14 * DEG,
  /** With the handbrake on. */
  handbrake: 95 * DEG,
  /** Past this it lets go of the car. */
  lost: 79 * DEG,
  /** From here on a slide goes on by itself with the throttle down; below `loose` it no longer does; at `end` it is over. */
  latch: 15 * DEG,
  loose: 9 * DEG,
  end: 5 * DEG,
  /** And turning no faster than this against its way, rad/s: the tyres are not handed a car in mid-swing. */
  endSwing: 0.5,

  /** How hard the car is turned toward the angle asked for, 1/s², by case, and what brakes the swing, 1/s. */
  kRest: 5,
  kOpen: 9,
  kShut: 14,
  kIdle: 12,
  kSwap: 20,
  damp: 6,
  dampIdle: 7,
  /** For the car that has swung through and is let go. */
  kCatch: 26,
  dampCatch: 10.5,
  /** Most turning, rad/s², on a wet road; follows the grip. */
  most: 11,
  /** The same while a slide begins. */
  mostStart: 7,
  mostStickStart: 12,

  /** Seconds in which the slide takes over from the tyres, and gives back. */
  fadeIn: 0.2,
  fadeInStick: 0.1,
  fadeOut: 0.3,
  /** The share of the forces the tyres always keep: bumps and patches stay in the picture. */
  tyres: 0.1,

  /** Degrees; the share of the grip that bends the way at that angle; the share that slows the car. */
  angles: [0, 5, 10, 15, 25, 34, 45, 55, 65, 80, 95],
  bite: [0, 0.2, 0.4, 0.57, 0.72, 0.8, 0.96, 1.06, 1.1, 1, 0.8],
  /** The same with the throttle up: tighter, until the slide is nearly closed. */
  biteIdle: [0, 0.1, 0.3, 0.6, 0.97, 1.03, 1.06, 1.1, 1.1, 1, 0.8],
  scrub: [0, 0.1, 0.17, 0.21, 0.27, 0.35, 0.44, 0.55, 0.74, 1, 1.1],
  /** Turning in with the front wheels at a small angle costs what it costs on the tyres. */
  scrubKey: 0.12,
  /** What the keys and the foot do to the line at once. */
  biteKey: 0.9,
  /** Against the slide the front wheels begin to turn the car below this angle, degrees. */
  biteFront: 12,
  biteOpen: 0.2,
  biteShut: 0.25,
  /** The engine brakes. */
  idle: 0.1,
  brake: 0.55,
  /** And the handbrake. */
  drag: 0.2,
  /** Most force of all kinds, share of the grip. */
  cap: 1.28,
  /** Share of the rear tyres' grip the engine can use at most. */
  pull: 0.8,
  /** How much faster than the road the rear wheels turn, with the throttle down. */
  spin: 0.45,

  /** The front wheels: this much further into the bend than the way they travel, and what a key adds. */
  wheelLead: 5 * DEG,
  wheelKey: 5 * DEG,
  wheelLock: 46 * DEG,
  wheelRate: 1.8,

  // --- asking for a slide
  /** Slowest speeds, m/s. */
  askHand: 6,
  askLift: 10,
  askPower: 4,
  /** Fastest for the throttle alone. */
  askPowerTop: 32,
  /** Seconds between a tap of the handbrake and the steer key. */
  handWait: 0.4,
  /**
   * Lift and turn in hard: the key goes down at most this long after the throttle came up, or a moment before it, and
   * is held for `liftKey`.
   */
  liftWait: 0.45,
  liftEarly: 0.25,
  liftKey: 0.28,
  /** The same key time after a flick the other way. */
  flickKey: 0.06,
  /** Throttle flat and the key held, both together, for this long: at 60 km/h and below, and at 110. */
  powerKey: 0.45,
  powerKeyFast: 0.8,
  /** The tail then first leans out to this angle and waits there for so long: whoever eases the key keeps the tidy line. */
  lean: 11 * DEG,
  leanTime: 0.9,
  /** The front tyres must be working at least this hard. */
  use: 0.7,
} as const;

/** What the vehicle tells the slide in every step. Angles and turning: + = to the right. */
export interface SlideInput {
  /** Over the ground, m/s. */
  speed: number;
  /** Angle of the nose to the way the car is going. */
  nose: number;
  yaw: number;
  /** All the grip under the tyres, m/s², and that of the front tyres in use, 0..1. */
  grip: number;
  use: number;
  /** What the engine could give at full throttle, and what it takes to keep the speed on this slope, m/s². */
  pull: number;
  climb: number;
  /** Direction in which the front axle travels, to the car's nose. */
  front: number;
  throttle: number;
  brake: number;
  handbrake: number;
  touching: boolean;
}

function table(y: readonly number[], degrees: number, x: readonly number[] = SLIDE.angles): number {
  let i = 0;
  while (i < x.length - 2 && degrees > x[i + 1]!) i++;
  return y[i]! + (y[i + 1]! - y[i]!) * clamp((degrees - x[i]!) / (x[i + 1]! - x[i]!), 0, 1);
}

const step = (v: number, to: number, by: number): number => (v < to ? Math.min(to, v + by) : Math.max(to, v - by));

export class Slide {
  /** The bend it goes round: 1 right, -1 left, 0 no slide. */
  side = 0;
  /** 0..1: how much of the forces on the car is the slide's; the tyres have the rest. */
  mix = 0;
  /** What it asks for: turning, rad/s², + right; along and across the car's way, m/s², + forward and + right. */
  turn = 0;
  along = 0;
  across = 0;
  /** Road-wheel angle, + right, and how fast the rear wheels should turn against the road, 0 = as the road. */
  wheel = 0;
  spin = 0;
  /** The angle now, + = the way a slide round this bend goes. */
  angle = 0;
  /** It has gone far enough to go on by itself. */
  latched = false;

  private nose = 0;
  private swing = 0;
  private key = 0;
  private edge = 0;
  /** Seconds left of leaning out before the slide opens. */
  private lean = 0;
  private swapping = false;
  private age = 0;
  // asking
  private held = 0;
  private heldSide = 0;
  private flick = false;
  private gone = 9;
  private goneSide = 0;
  private goneHeld = 0;
  private down = 0;
  /** Seconds the throttle has been flat and the key held at the same time. */
  private both = 0;
  private lifted = 9;
  private pulled = 9;
  private quiet = 0;

  reset(): void {
    this.side = this.mix = this.turn = this.along = this.across = this.wheel = this.spin = this.angle = 0;
    this.nose = this.swing = this.key = this.edge = this.lean = this.age = 0;
    this.held = this.heldSide = this.goneSide = this.goneHeld = this.down = this.both = this.quiet = 0;
    this.gone = this.lifted = this.pulled = 9;
    this.latched = this.swapping = this.flick = false;
  }

  /** The hands and the foot: what they have done lately. */
  private watch(dt: number, c: Controls, handbrake: number): void {
    const over = c.analog ? SLIDE.askStick : 0.7;
    const side = c.steer > over ? 1 : c.steer < -over ? -1 : 0;
    this.gone += dt;
    if (side !== this.heldSide) {
      if (this.heldSide !== 0) {
        this.goneSide = this.heldSide;
        this.goneHeld = this.held;
        this.gone = 0;
      }
      this.flick = side !== 0 && side === -this.goneSide && this.gone < 0.25 && this.goneHeld > 0.1;
      this.heldSide = side;
      this.held = this.both = 0;
    }
    if (side !== 0) this.held += dt;
    this.both = side !== 0 && c.throttle > (c.analog ? SLIDE.askTrigger : 0.9) ? this.both + dt : 0;
    // Braked into the bend: that is the tidy way.
    if (c.brake > 0.1) this.lifted = 9;
    this.lifted += dt;
    if (c.throttle > 0.5) this.down += dt;
    else if (c.throttle < 0.2) {
      if (this.down > 0.15) this.lifted = 0;
      this.down = 0;
    }
    this.pulled = handbrake > 0.3 ? 0 : this.pulled + dt;
    this.quiet = Math.max(0, this.quiet - dt);
  }

  /** Which way a slide is asked for, 0 for none. */
  private asked(c: Controls, v: SlideInput): number {
    const S = SLIDE;
    if (this.quiet > 0) return 0;
    const lean = Math.abs(v.nose) > S.latch ? Math.sign(v.nose) : 0;
    if (v.speed > S.askHand && this.pulled < S.handWait) {
      if (Math.abs(c.steer) > (c.analog ? 0.15 : 0.3)) return Math.sign(c.steer);
      if (this.pulled === 0 && Math.abs(v.yaw) > 0.2 && v.use > 0.4) return Math.sign(v.yaw);
    }
    const side = this.heldSide;
    if (side !== 0) {
      if (c.throttle < 0.2 && this.lifted - this.held < S.liftWait && this.held - this.lifted < S.liftEarly && v.speed > S.askLift && this.held > (this.flick || c.analog ? S.flickKey : S.liftKey)) {
        return side;
      }
      const fast = clamp((v.speed - 16.7) / 13.9, 0, 1);
      const wait = c.analog ? S.stickWait + (S.stickWaitFast - S.stickWait) * fast : S.powerKey + (S.powerKeyFast - S.powerKey) * fast;
      if (this.both > wait && (c.analog || v.use > S.use) && v.speed > S.askPower && v.speed < S.askPowerTop) return side;
    }
    // The tail is out already, for whatever reason, and the foot is down.
    if (lean !== 0 && Math.abs(v.nose) < 1.2 && c.throttle > 0.3 && v.speed > S.askHand) return lean;
    return 0;
  }

  step(dt: number, c: Controls, v: SlideInput): void {
    const S = SLIDE;
    this.watch(dt, c, v.handbrake);
    const swing = clamp((v.nose - this.nose) / dt, -8, 8);
    this.nose = v.nose;
    this.swing += (swing - this.swing) * 0.4;

    if (v.touching) {
      // A wall ends it.
      this.side = 0;
      this.quiet = 0.6;
    }
    if (this.side === 0) {
      const side = this.asked(c, v);
      if (side !== 0) {
        this.side = side;
        this.age = this.edge = this.key = 0;
        this.lean = !c.analog && this.both > 0 && this.pulled > S.handWait ? S.leanTime : 0;
        this.latched = c.analog || this.pulled < S.handWait;
        this.swapping = false;
      }
    }
    if (this.side === 0) {
      this.mix = Math.max(0, this.mix - dt / (v.touching ? 0.1 : S.fadeOut));
      if (this.mix === 0) this.angle = 0;
      return;
    }

    this.age += dt;
    let angle = v.nose * this.side;
    let swings = this.swing * this.side;
    // Through the middle to the other side.
    if (angle < -3 * DEG && swings < -0.3) {
      this.side = -this.side;
      angle = -angle;
      swings = -swings;
      this.key = -this.key;
      this.swapping = this.latched = false;
      this.age = 0.3;
      this.edge = 0;
    }
    this.angle = angle;
    const steer = clamp(c.steer, -1, 1) * this.side;
    this.key = step(this.key, steer, dt / (c.analog ? 0.05 : 0.07));
    const key = this.key;
    const foot = clamp(v.throttle, 0, 1);
    const hand = v.handbrake > 0.3;

    this.lean = angle > S.latch ? 0 : Math.max(0, this.lean - dt);
    // Once it has swung through, only a key that is still down makes a slide of it: let go in time, it ends straight.
    if (angle > S.latch && key > 0.2) this.latched = true;
    else if (angle < S.loose && this.age > 0.6 && !hand && !(c.analog && key > 0.08)) this.latched = false;
    if (c.analog && key > 0.08) this.latched = true;

    // --- the angle asked for
    const rest = this.latched ? S.rest * Math.min(1, foot * 1.1) ** 0.7 : 0;
    let goal = rest;
    let k: number = S.kRest;
    let damp: number = S.damp;
    if (!this.latched) {
      k = S.kCatch;
      damp = S.dampCatch;
    } else if (foot < 0.3) {
      k = S.kIdle;
      damp = S.dampIdle;
    }
    if (c.analog) {
      // The thumb is the angle. The trigger takes from it; without any it closes.
      const driven = clamp(foot / 0.15, 0, 1) * (0.7 + 0.3 * clamp(foot / 0.8, 0, 1));
      if (key < -S.stickSwap && angle < 65 * DEG) this.swapping = true;
      if (this.swapping) {
        goal = -table(S.stick, -key, S.stickAt) * DEG;
        k = S.kSwap;
        damp = S.damp;
      } else {
        const open = table(S.stick, Math.max(0, key), S.stickAt) * DEG;
        // Off the trigger with the stick still over: it stays sideways and slows.
        goal = open * (0.6 + 0.4 * driven);
        const at = clamp(key / 0.12, 0, 1);
        k = S.kStickShut + (S.kStick - S.kStickShut) * Math.max(at, clamp(-key / 0.3, 0, 1));
        damp = S.dampStickShut + (S.dampStick - S.dampStickShut) * Math.max(at, clamp(-key / 0.3, 0, 1));
        // Everybody steers against the tail as it comes round: in the first moment that holds the slide.
        if (key < 0) goal = this.latched ? S.catch * (1 - clamp((this.age - S.catchTime) / 0.3, 0, 1)) : 0;
      }
    } else if (key > 0) {
      goal = rest + key * (S.openIdle + (S.open - S.openIdle) * foot - rest);
      k += (S.kOpen - k) * key;
      damp += (S.damp - damp) * key;
      if (this.lean > 0) goal = Math.min(goal, S.lean);
      // (Slowly round and round is no way to a spin.)
      if (angle > S.edge && key > 0.8 && foot > 0.6) this.edge += dt * clamp((v.speed - 8) / 3, 0, 1);
    } else if (key < 0) {
      if (key < -0.6 && foot < 0.35 && angle < 60 * DEG) this.swapping = true;
      // Everybody steers against the tail as it comes round. In the first moment that holds the slide, it does not end it.
      const shut = this.latched ? S.catch + (S.shut - S.catch) * clamp((this.age - S.catchTime) / 0.3, 0, 1) : S.shut;
      goal = rest + (rest - (this.swapping ? S.swap : shut)) * key;
      k += ((this.swapping ? S.kSwap : S.kShut) - k) * -key;
      damp += (S.damp - damp) * -key;
    }
    if (key < 0.5) this.edge = Math.max(0, this.edge - 3 * dt);
    if (key > -0.1) this.swapping = false;
    goal += S.edgeRate * Math.max(0, this.edge - S.edgeWait);
    if (hand && key > -0.3) {
      goal = S.handbrake;
      k = 7;
    }

    // --- over?
    if (angle > S.lost) {
      this.side = 0;
      this.quiet = 1;
      return;
    }
    if (!this.swapping && angle < S.end && Math.abs(swings) < S.endSwing && this.age > 0.5 && (goal < S.end || !this.latched) && key <= (c.analog ? 0.08 : 0)) {
      this.side = 0;
      this.held = this.both = 0;
      this.quiet = 0.15;
      return;
    }
    if (v.speed < 3) {
      this.side = 0;
      return;
    }

    const wet = clamp(v.grip / 7.5, 0, 1.3);
    const most = (this.age < 0.35 ? (c.analog ? S.mostStickStart : S.mostStart) : S.most) * wet;
    this.turn = clamp(k * (goal - angle) - damp * swings, -most, most) * this.side;

    // --- the way it takes. For a moment in a swing the tail is on the other side already: `toward` says where it is.
    const degrees = Math.abs(angle) / DEG;
    const toward = angle < 0 ? -this.side : this.side;
    const held = angle < 0 ? -key : key;
    const deep = clamp(degrees / 15, 0, 1);
    // At a small angle the front wheels turn the car as they always do.
    const front = S.biteKey * held;
    let bite = table(S.bite, degrees) * foot + table(S.biteIdle, degrees) * (1 - foot);
    if (held > 0) bite = Math.max(bite, front) + deep * S.biteOpen * held;
    else bite += deep * S.biteShut * held + clamp(1 - degrees / S.biteFront, 0, 1) * front;
    this.across = bite * v.grip * toward;
    const share = 1 - 0.2 * Math.min(1, degrees / 34) - 0.3 * clamp((degrees - 34) / 30, 0, 1);
    const slow = clamp((v.speed - 2) / 8, 0.1, 1);
    const drag =
      (table(S.scrub, degrees) * slow + S.scrubKey * Math.abs(held) * clamp((26 - degrees) / 16, 0, 1) + S.idle * (1 - foot) + S.brake * v.brake + S.drag * v.handbrake) *
      v.grip;
    const pull = foot * v.pull * (1 - v.handbrake);
    this.along = share * pull - drag;
    // Throttle down and no key: everything stays as it is, the speed too, uphill and down, as far as the engine can.
    const free = c.analog ? clamp((50 - degrees) / 8, 0, 1) : 1 - Math.abs(key);
    const still = this.latched ? free * (1 - v.handbrake) * clamp((degrees - 18) / 8, 0, 1) * clamp((foot - 0.6) / 0.3, 0, 1) : 0;
    this.along += (Math.min(v.climb, pull - drag) - this.along) * still;
    const all = Math.hypot(this.across, this.along);
    const cap = S.cap * v.grip;
    if (all > cap) {
      this.across *= cap / all;
      this.along *= cap / all;
    }

    // --- what the wheels show
    this.wheel = clamp(v.front + this.side * (S.wheelLead + S.wheelKey * key) * clamp(degrees / 12, 0, 1), -S.wheelLock, S.wheelLock);
    this.spin = S.spin * foot * clamp((degrees - 5) / 20, 0, 1);
    const near = clamp((v.speed - 3) / 2, 0, 1);
    this.mix = Math.min(near, this.mix + dt / (c.analog ? S.fadeInStick : S.fadeIn));
  }
}
