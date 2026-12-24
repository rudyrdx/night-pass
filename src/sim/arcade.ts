import type { Controls } from '../core/types.ts';
import type { VehicleTransfer } from './checkpoint.ts';
import { clamp } from './drivetrain.ts';

const DEG = Math.PI / 180;

/**
 * The Arcade car's slide. Outside a slide that car is the ordinary one on its ordinary tyres. A slide is a state of its
 * own: it has to be asked for, and while it lasts the player steers the angle of the car to its way, not the wheels.
 *
 *   throttle down, no steer key   rests at `rest`
 *   key into the bend             opens the angle, slowly past the comfortable end of it: `open`, then the edge
 *   the other key                 closes it; held on, it swings through to the other side, quicker with the throttle up
 *   throttle up                   closes it, and tightens the line while it does
 *
 * A stick gives the same car the same orders by degrees: in its middle the angle rests, pushed into the bend it opens in
 * proportion, against the bend it closes in proportion, and further over than a slide can be held with it swings to the
 * other side. What a thumb needs beyond that (it is never quite in the middle, and it moves on while the car follows)
 * stands in `STICK`. Nothing in there touches the keys.
 *
 * A swing is one motion. While the hands are on the other side and the foot is down nothing brakes the tail in the
 * middle, and one slide hands over to the next. Brought back to the middle in time, they get a car that runs straight.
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
  /** Where the other key goes with the throttle down while there is a slide to close, and with it up: the other side. */
  shut: -15 * DEG,
  swap: -38 * DEG,
  /** In the first `catchTime` seconds of a slide the other key only holds it here. */
  catch: 20 * DEG,
  catchTime: 0.6,
  /** Beyond `edge` a held key goes on opening after `edgeWait` seconds, by `edgeRate` rad/s. */
  edge: 52 * DEG,
  edgeWait: 0.5,
  edgeRate: 14 * DEG,
  /** But not further than this, reached after about two and a half seconds: a key alone never takes the car round. */
  edgeMost: 13 * DEG,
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
  /** Between `loose` and here the other key, still held with the throttle down, becomes the key of the next slide. */
  through: 5 * DEG,
  /** A slide that was swung into goes on by itself only from here: whoever lets go before that ends straight. */
  latchOver: 24 * DEG,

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

  /** Seconds in which the slide takes over from the tyres, and gives back. */
  fadeIn: 0.2,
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
  biteOpen: 0.2,
  biteShut: 0.25,
  /** The engine brakes. */
  idle: 0.1,
  brake: 0.55,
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
  wheelRate: 2.6,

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

/**
 * The same car for a thumb. All of it in shares of the stick's own way (and the trigger's): the game bends a stick's
 * signal so that it is fine around the middle, which is right for steering, but half of the way then is a quarter of
 * the order. An angle is given by where the thumb is, so that bend is taken off again (`wayOf`).
 */
export const STICK = {
  /** The bend of the signal: order = way + curve * (way^3 - way), as the game has it for a new player. */
  curve: 0.7,
  /** What a place of the thumb gives of a key's order: this power of its way. */
  power: 1.2,
  /** Asking for a slide: this far over with the trigger this far down; the front tyres working at least this hard. */
  over: 0.62,
  trigger: 0.5,
  use: 0.25,
  /** For so many seconds at `over`, and from `firm` on, where he means it; `waitFast` more at 110 km/h; not above `top`, m/s. */
  firm: 0.92,
  wait: 0.35,
  waitFirm: 0.1,
  waitFast: 0.2,
  top: 36,
  /** The tail leans out first for so long at `over`, and not at all from `firm` on: a hard corner on the tyres stays possible. */
  lean: 1.1,
  /** After a lift, and with a tap of the handbrake: how long, how far. */
  lift: 0.12,
  hand: 0.2,
  /** Most turning while a slide begins, rad/s², and the seconds in which it takes over from the tyres. */
  start: 10,
  fadeIn: 0.14,
  /** How closely the angle follows the thumb, 1/s² and 1/s. */
  follow: 14,
  damp: 7,
  /** With the trigger up, the stick has to be further over than this to keep the slide open. */
  keep: 0.6,
  /** Thrown across: with a lift from here on, with the trigger down from `across` on after `thrown` seconds. */
  swap: 0.6,
  across: 0.86,
  thrown: 0.2,
  /** Against the slide the front wheels begin to turn the car below this angle, degrees. */
  front: 12,
  /** A slide that has closed, or come through the middle, begins again only with the stick this far over: nobody finds the middle at once. */
  again: 0.75,
  /**
   * With the trigger down and the thumb further than this against the slide, the car swings on into the next one. Up to
   * here the thumb holds a slide, down to one of 9 degrees; beyond, there is none it could ask for on this side.
   */
  carry: 0.57,
  /** Past the middle it may come back to here before the next slide is there; nearer to the middle the car runs straight. */
  carryKeep: 0.3,
  /** Between these two angles closing the slide becomes swinging over. */
  carryFrom: 25 * DEG,
  carryFull: 15 * DEG,
} as const;

/** How far a stick is pushed that gives this order, -1..1. */
export function wayOf(order: number): number {
  const q = Math.min(1, Math.abs(order));
  const { curve } = STICK;
  let x = q ** 0.6;
  for (let i = 0; i < 4; i++) x -= (x + curve * (x * x * x - x) - q) / (1 - curve + 3 * curve * x * x);
  return Math.sign(order) * clamp(x, 0, 1);
}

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
  /** What the brake takes back from a downhill road, m/s²; 0 on a level road, uphill and with the brake up. */
  hill: number;
  /** Direction in which the front axle travels, to the car's nose. */
  front: number;
  throttle: number;
  brake: number;
  handbrake: number;
  touching: boolean;
}

function table(y: readonly number[], degrees: number): number {
  const x = SLIDE.angles;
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
  // a stick only: seconds it has been right across, and that this slide is over but for the last degrees
  private thrown = 0;
  private spent = false;
  /** A swing goes on into the next slide: see `carry`. */
  private carried = false;
  /** The car has come through the middle, and there is no slide on this side yet. */
  private crossed = false;
  /** The thumb was thrown right across, nothing half-hearted about it: that slide begins from `latch` on, like any other. */
  private flung = false;
  private readonly thumb: Controls = { steer: 0, throttle: 0, brake: 0, handbrake: 0, shiftUp: false, shiftDown: false, analog: true };

  /** The thumb input is overwritten on every analog tick. Slide forces survive fade-out. */
  checkpoint(io: VehicleTransfer): void {
    io.slide(this, k => this[k]);
  }

  reset(): void {
    this.side = this.mix = this.turn = this.along = this.across = this.wheel = this.spin = this.angle = 0;
    this.nose = this.swing = this.key = this.edge = this.lean = this.age = 0;
    this.held = this.heldSide = this.goneSide = this.goneHeld = this.down = this.both = this.quiet = 0;
    this.gone = this.lifted = this.pulled = 9;
    this.latched = this.swapping = this.flick = this.spent = this.carried = this.crossed = this.flung = false;
    this.thrown = 0;
  }

  /** The hands and the foot: what they have done lately. */
  private watch(dt: number, c: Controls, handbrake: number): void {
    const over = c.analog ? STICK.over : 0.7;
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
    this.both = side !== 0 && c.throttle > (c.analog ? STICK.trigger : 0.9) ? this.both + dt : 0;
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

  /** How little a stick that is over far enough is over, 0..1. */
  private gentle(c: Controls): number {
    return clamp((STICK.firm - Math.abs(c.steer)) / (STICK.firm - STICK.over), 0, 1);
  }

  /** Which way a slide is asked for, 0 for none. */
  private asked(c: Controls, v: SlideInput): number {
    const S = SLIDE;
    if (this.quiet > 0) return 0;
    const lean = Math.abs(v.nose) > S.latch ? Math.sign(v.nose) : 0;
    if (v.speed > S.askHand && this.pulled < S.handWait) {
      if (Math.abs(c.steer) > (c.analog ? STICK.hand : 0.3)) return Math.sign(c.steer);
      if (this.pulled === 0 && Math.abs(v.yaw) > 0.2 && v.use > 0.4) return Math.sign(v.yaw);
    }
    const side = this.heldSide;
    if (side !== 0) {
      if (c.throttle < 0.2 && this.lifted - this.held < S.liftWait && this.held - this.lifted < S.liftEarly && v.speed > S.askLift && this.held > (this.flick ? S.flickKey : c.analog ? STICK.lift : S.liftKey)) {
        return side;
      }
      const slow = clamp((v.speed - 16.7) / 13.9, 0, 1);
      const wait = c.analog ? STICK.waitFirm + (STICK.wait - STICK.waitFirm) * this.gentle(c) + STICK.waitFast * slow : S.powerKey + (S.powerKeyFast - S.powerKey) * slow;
      if (this.both > wait && v.use > (c.analog ? STICK.use : S.use) && v.speed > S.askPower && v.speed < (c.analog ? STICK.top : S.askPowerTop)) return side;
    }
    // The tail is out already, for whatever reason, and the foot is down.
    if (lean !== 0 && Math.abs(v.nose) < 1.2 && c.throttle > 0.3 && v.speed > S.askHand) return lean;
    return 0;
  }

  /**
   * The hands on the other side with the foot down, while the car comes through the middle: it is not caught there, the
   * next slide takes the swing over. Gives how far the closing slide is the next one already, 0..1.
   */
  private carry(stick: boolean, push: number, angle: number, foot: boolean): number {
    const S = SLIDE;
    const was = this.carried;
    this.carried = false;
    let over = 0;
    if (foot && push < 0) {
      // Before the middle. A slide that has just begun is held like this, and a tail that only leans out is none yet.
      if (this.age <= S.catchTime || (!this.latched && !this.spent)) return 0;
      if (!stick) over = this.swapping ? 0 : clamp((S.loose - angle) / (S.loose - S.through), 0, 1);
      else if (push < -STICK.carry) over = clamp((STICK.carryFrom - angle) / (STICK.carryFrom - STICK.carryFull), 0, 1);
      this.carried = over > 0;
    } else if (!this.latched && !this.flung) {
      // Past it, until the next slide is there. Thumb and foot may come late, as long as the old one is not quite over.
      if (foot && push > 0) this.carried = push > (was || angle > S.loose ? STICK.carryKeep : STICK.carry) && (was || (stick && this.crossed));
      if (was || this.carried) this.spent = !this.carried;
    }
    return over;
  }

  step(dt: number, given: Controls, v: SlideInput): void {
    const S = SLIDE;
    let c = given;
    if (given.analog) {
      c = this.thumb;
      Object.assign(c, given);
      c.steer = wayOf(given.steer);
    }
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
        this.lean = this.both > 0 && this.pulled > S.handWait ? S.leanTime : 0;
        if (c.analog && this.lean > 0) this.lean = STICK.lean * this.gentle(c);
        this.latched = this.pulled < S.handWait;
        this.swapping = this.spent = this.carried = this.crossed = this.flung = false;
        this.thrown = 0;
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
    // Through the middle to the other side. Whoever is asked for there takes over at once.
    if (angle < (this.carried || (c.analog && this.swapping) ? 0 : -3 * DEG) && swings < -0.3) {
      this.side = -this.side;
      angle = -angle;
      swings = -swings;
      this.key = -this.key;
      this.flung = c.analog && this.swapping && Math.abs(c.steer) > STICK.again;
      this.swapping = this.latched = false;
      this.age = 0.3;
      this.edge = 0;
      this.spent = this.crossed = true;
    }
    this.angle = angle;
    const steer = (c.analog ? Math.sign(c.steer) * Math.abs(c.steer) ** STICK.power : clamp(c.steer, -1, 1)) * this.side;
    /** Where the thumb is, + = into the bend. */
    const push = c.steer * this.side;
    this.key = step(this.key, steer, dt / 0.07);
    const key = this.key;
    const foot = clamp(v.throttle, 0, 1);
    const hand = v.handbrake > 0.3;

    this.lean = angle > S.latch ? 0 : Math.max(0, this.lean - dt);
    // Once it has swung through, only a key that is still down makes a slide of it: let go in time, it ends straight.
    if (angle > (this.carried ? S.latchOver : S.latch) && key > 0.2 && !this.spent) {
      this.latched = true;
      this.crossed = this.flung = false;
    } else if (angle < S.loose && this.age > 0.6 && !hand) {
      this.spent ||= this.latched;
      this.latched = false;
    }
    // Everybody steers against the tail as it comes round: in the first moment that holds the slide.
    const settled = clamp((this.age - S.catchTime) / 0.3, 0, 1);
    const over = settled * this.carry(c.analog, push, angle, foot >= 0.3 && !hand);
    if (push > STICK.again) this.spent = false;

    // --- the angle asked for
    const resting = S.rest * Math.min(1, foot * 1.1) ** 0.7;
    const rest = this.latched || (this.carried && push > 0) ? resting : 0;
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
    if (key > 0) {
      goal = rest + key * (S.openIdle + (S.open - S.openIdle) * foot - rest);
      k += (S.kOpen - k) * key;
      damp += (S.damp - damp) * key;
      if (this.lean > 0) goal = Math.min(goal, S.lean);
      if (angle > S.edge && key > 0.8 && foot > 0.6) this.edge = Math.min(this.edge + dt, 3);
    } else if (key < 0) {
      if (key < -0.6 && foot < 0.35 && angle < 60 * DEG) this.swapping = true;
      const shut = this.latched ? S.catch + (S.shut - S.catch) * settled : S.shut;
      goal = rest + (rest - (this.swapping ? S.swap : shut)) * key;
      k += ((this.swapping ? S.kSwap : S.kShut) - k) * -key;
      damp += (S.damp - damp) * -key;
      // What the same hands will ask for on the other side.
      goal += (key * (S.openIdle + (S.open - S.openIdle) * foot - resting) - resting - goal) * over;
      k += (S.kOpen - k) * over;
    }
    if (c.analog) {
      this.edge = 0;
      this.thrown = push < -STICK.across ? this.thrown + dt : 0;
      if (angle < 60 * DEG && (this.thrown > STICK.thrown || (push < -STICK.swap && foot < 0.35))) this.swapping = true;
      if (this.swapping && key <= -0.1) {
        goal = S.swap;
        k = S.kSwap;
        damp = S.damp;
      } else if (this.spent && over === 0) {
        goal = 0;
        k = S.kCatch;
        damp = S.dampCatch;
      } else if (foot >= 0.3) {
        if (this.latched || key > 0 || over > 0) {
          k = STICK.follow;
          damp = STICK.damp;
        }
      } else if (this.latched && key > 0) {
        // Off the trigger it closes, unless the stick is well over: a thumb on its way back does not keep it open.
        goal = S.openIdle * clamp((push - STICK.keep) / 0.25, 0, 1);
      }
    }
    if (key < 0.5) this.edge = Math.max(0, this.edge - 3 * dt);
    if (key > -0.1) this.swapping = false;
    goal += Math.min(S.edgeMost, S.edgeRate * Math.max(0, this.edge - S.edgeWait));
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
    if (!this.swapping && !this.carried && angle < S.end && Math.abs(swings) < S.endSwing && this.age > 0.5 && (goal < S.end || !this.latched) && (c.analog ? push <= STICK.again : key <= 0)) {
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
    const most = (this.age < 0.35 ? (c.analog ? STICK.start : S.mostStart) : S.most) * wet;
    this.turn = clamp(k * (goal - angle) - damp * swings, -most, most) * this.side;

    // --- the way it takes
    const degrees = Math.abs(angle) / DEG;
    let bite = table(S.bite, degrees) * foot + table(S.biteIdle, degrees) * (1 - foot);
    // At a small angle the front wheels turn the car as they always do.
    if (key > 0) bite = Math.max(bite, S.biteKey * key);
    const deep = clamp(degrees / 15, 0, 1);
    bite += deep * (key > 0 ? S.biteOpen * key : S.biteShut * key);
    if (key < 0) bite += S.biteKey * key * clamp(1 - degrees / STICK.front, 0, 1) * (c.analog ? 1 : over);
    this.across = bite * v.grip * Math.sign(angle) * this.side;
    const share = 1 - 0.2 * Math.min(1, degrees / 34) - 0.3 * clamp((degrees - 34) / 30, 0, 1);
    const slow = clamp((v.speed - 2) / 8, 0.1, 1);
    const drag = (table(S.scrub, degrees) * slow + S.scrubKey * Math.max(0, key) * clamp((26 - degrees) / 16, 0, 1) + S.idle * (1 - foot) + S.brake * v.brake + (hand ? 0.2 : 0)) * v.grip + v.hill;
    const pull = hand ? 0 : foot * v.pull;
    this.along = share * pull - drag;
    // Throttle down and no key: everything stays as it is, the speed too, uphill and down, as far as the engine can.
    const still = this.latched && foot > 0.7 && !hand ? (1 - Math.abs(key)) * clamp((degrees - 18) / 8, 0, 1) : 0;
    this.along += (Math.min(v.climb, pull - drag) - this.along) * still;
    // What is taken back from a hill does not count: without it this is the slide of a level road.
    const level = this.along + v.hill;
    const all = Math.hypot(this.across, level);
    const cap = S.cap * v.grip;
    if (all > cap) {
      this.across *= cap / all;
      this.along = level * (cap / all) - v.hill;
    }

    // --- what the wheels show
    this.wheel = clamp(v.front + this.side * (S.wheelLead + S.wheelKey * key) * clamp(degrees / 12, 0, 1), -S.wheelLock, S.wheelLock);
    this.spin = S.spin * foot * clamp((degrees - 5) / 20, 0, 1);
    const near = clamp((v.speed - 3) / 2, 0, 1);
    this.mix = Math.min(near, this.mix + dt / (c.analog ? STICK.fadeIn : S.fadeIn));
  }
}
