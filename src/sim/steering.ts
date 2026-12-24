import type { CarParams } from './params.ts';
import type { VehicleTransfer } from './checkpoint.ts';
import { clamp } from './drivetrain.ts';

const G = 9.81;

function smooth(x: number, a: number, b: number): number {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Turns on/off keys into a driver's hands and feet.
 *
 * A steer key answers at once with a small angle, which is all a tap ever gets,
 * and held on it goes quickly to the best slip angle the front tyres have on
 * this surface, not to full lock. With no key held the front wheels follow the
 * direction of travel, as caster does on a real car, so a released slide
 * straightens by itself. With the steering help at 0 a held key gets a limit
 * that depends on speed alone, and nothing gives way or unwinds for the player;
 * only the hold on a straight line stays, and that needs both keys up.
 */
export class DriverShaper {
  /** Mean road-wheel angle, radians, + right. */
  angle = 0;
  throttle = 0;
  brake = 0;
  handbrake = 0;
  /** Largest useful road-wheel angle right now. */
  limit = 0.6;
  /** 0..1: the player is steering against a slide. */
  counter = 0;
  /** 0..1, with the drift assist on: how near the slide is to going round. */
  guard = 0;
  /** The same for the throttle: how far to trim it, 0..1. */
  trim = 0;
  /** Seconds the rear wheels need to stop spinning, from the vehicle: they hold nothing until then. */
  spinning = 0;

  private held = 0;
  private lastKey = 0;
  /** With no key held: how far the car's path has turned since it last ran straight. */
  private strayed = 0;
  /** And how far sideways it is from that line, metres. */
  private offset = 0;
  private straight = false;
  private flick = false;
  private sinceHandbrake = 9;
  /** Time left in which the wheel still comes back fast after giving way. */
  private gaveWay = 0;
  /** This key press began as counter-steer against a slide. */
  private catching = false;
  /** Angle between the nose and the way the car is going, and its rate of change. */
  private travel = 0;
  private swing = 0;
  /** With the drift assist on: seconds since the slide a key was held against has ended. */
  private sinceCaught = 0;
  private readonly p: CarParams;

  constructor(p: CarParams) {
    this.p = p;
  }

  checkpoint(io: VehicleTransfer): void {
    io.driver(this, k => this[k]);
  }

  reset(): void {
    this.angle = this.throttle = this.brake = this.handbrake = 0;
    this.held = this.lastKey = this.counter = this.travel = this.swing = this.guard = this.trim = this.sinceCaught = 0;
    this.flick = this.catching = false;
    this.dropCourse();
    this.straight = true;
    this.sinceHandbrake = 9;
    this.gaveWay = 0;
    this.limit = this.p.maxRoadAngle;
  }

  pedals(dt: number, throttle: number, brake: number, handbrake: number, analog: boolean): void {
    if (analog) {
      this.throttle = clamp(throttle, 0, 1);
      this.brake = clamp(brake, 0, 1);
      this.handbrake = clamp(handbrake, 0, 1);
      return;
    }
    const p = this.p;
    this.throttle = approach(this.throttle, clamp(throttle, 0, 1), dt / p.throttleOn, dt / p.throttleOff);
    // The slow release is what makes trail braking possible on an on/off key. It is only
    // there while a steer key is held and the throttle is not: otherwise off means off.
    const off = this.lastKey !== 0 && throttle < 0.1 ? p.brakeOff : p.brakeOffStraight;
    this.brake = approach(this.brake, clamp(brake, 0, 1), dt / p.brakeOn, dt / off);
    this.handbrake = approach(this.handbrake, clamp(handbrake, 0, 1), dt / 0.05, dt / 0.08);
  }

  /** Forget the held course, after a knock or a slide. */
  dropCourse(): void {
    this.straight = false;
    this.strayed = this.offset = 0;
  }

  /** Brake pressure after easing for a held steer key. */
  brakeOut(analog: boolean, keep = this.p.brakeWithSteer): number {
    if (analog || this.lastKey === 0) return this.brake;
    const f = clamp(Math.abs(this.angle) / this.limit, 0, 1);
    return this.brake * (1 - (1 - keep) * f);
  }

  /**
   * The most a held key or stick asks for: a slip angle, not a wheel angle. This much past
   * the way the front wheels are already travelling is about all the front tyres can use on
   * this surface. It is large at first, and unwinds by itself as the car leans into the turn.
   * `side` and `turn`: front travel angle and yaw rate toward the steered side; `holds`: the
   * yaw rate the grip can sustain. Turning faster than that, the tail is on its way out, so
   * the wheel eases off before it gets there.
   */
  private slipLimit(side: number, turn: number, holds: number, peak: number, arcadeSteer = 0, flickBoost = 0): number {
    const p = this.p;
    if (arcadeSteer <= 0) return side + peak * (p.holdSlip - p.yawEase * clamp(turn / holds - 1, 0, 1));
    const hold = p.holdSlip * (1 + 0.08 * arcadeSteer) + flickBoost;
    const ease = p.yawEase * (1 - 0.12 * arcadeSteer);
    return side + peak * (hold - ease * clamp(turn / holds - 1, 0, 1));
  }

  /**
   * @param vf     forward speed, m/s
   * @param vr     sideways speed of the centre of mass, + right
   * @param yaw    yaw rate, + turning right
   * @param grip   surface grip under the front wheels
   * @param peak   front slip angle at the grip peak on this surface
   * @param help   Assists.steeringHelp: how fully the released wheel follows the travel direction
   * @param drift  Assists.driftAssist
   */
  steer(
    dt: number,
    input: number,
    analog: boolean,
    vf: number,
    vr: number,
    yaw: number,
    grip: number,
    peak: number,
    help: number,
    drift: boolean,
    arcadeSteer = 0,
  ): void {
    const p = this.p;
    const lock = p.maxRoadAngle;
    const speed = Math.abs(vf);
    const den = Math.max(speed, 4);
    // Direction of travel at each axle, relative to the car's nose.
    const front = vf > 1 ? Math.atan2(vr + p.cgToFront * yaw, den) : 0;
    const rear = vf > 1 ? Math.atan2(vr - p.cgToRear * yaw, den) : 0;
    const moving = smooth(speed, 2, 6);
    const travel = vf > 1 ? Math.atan2(vr, den) : 0;
    this.swing += ((travel - this.travel) / dt - this.swing) * 0.3;
    this.travel = travel;

    /** Which way the car slides: + = to the right of its nose. */
    const slide = travel < 0 ? -1 : 1;
    this.guard = this.trim = 0;
    // At walking pace a car may be turned round as anyone likes.
    const guarded = drift ? smooth(Math.hypot(vf, vr), 3, 6) : 0;

    this.sinceHandbrake = this.handbrake > 0.2 ? 0 : this.sinceHandbrake + dt;

    const key = input > 0.05 ? 1 : input < -0.05 ? -1 : 0;
    // The car travels toward the side the tail has stepped out to.
    const out = moving * clamp((Math.abs(rear) - 0.8 * peak) / peak, 0, 1);
    this.counter = key !== 0 && key > 0 === rear > 0 ? out : 0;

    const wheelbase = p.cgToFront + p.cgToRear;
    const fast = clamp((speed - 11) / 20, 0, 1);
    /** Wheel angle of the tightest curve the grip allows, and the yaw rate in it. */
    const tight = (wheelbase * 0.9 * grip * G) / Math.max(vf * vf, 1);
    const holds = (0.9 * grip * G) / Math.max(speed, 5);
    /** 0..1: how much the wheel may do by itself. Nothing with the driving aids off. */
    const aid = Math.min(1, help * 1.7);
    const base = Math.min(lock, tight + peak * (p.steerPeak + (p.steerPeakFast - p.steerPeak) * fast));
    if (analog) {
      // A stick: its position is a share of the same limit the keys have, so full
      // stick is the tightest useful angle at any speed. A hand is already smooth,
      // so there is only a light filter, no self-steering and nothing held or eased.
      const side = input < 0 ? -1 : 1;
      const against = rear * side > 0 ? front * side + peak * p.steerPeak : 0;
      // Kept at its stop for long, the limit becomes the one of a held key, or the car hunts.
      this.held = Math.abs(input) > 0.8 ? this.held + dt : 0;
      const steady = base + (this.slipLimit(front * side, yaw * side, holds, peak, arcadeSteer) - base) * smooth(this.held, 1, 2.2) * aid;
      this.limit = clamp(Math.max(steady, against), 0.01, lock);
      this.dropCourse();
      this.lastKey = key;
      let ask = clamp(input, -1, 1) * this.limit;
      if (guarded > 0) {
        // A stick can follow a slide by itself: only hands that are behind it get help, or behind the one that
        // follows on the other side when the car comes back too fast.
        const next = travel + this.swing * p.driftAhead < 0 ? -1 : 1;
        const behind = Math.min(lock, front * next) - ask * next;
        this.guard = guarded * this.watch(next, behind);
        // With the wheel at full opposite lock the foot is all there is left.
        const deep = travel * slide + this.swing * slide * p.driftBack;
        this.trim = Math.max(this.guard, guarded * smooth(deep, p.driftTrim, p.driftTrimFull));
        ask = this.catchSlide(ask, front, peak, next);
      }
      const step = ((ask - this.angle) * dt) / (p.stickLag + dt);
      const most = 1.5 + (p.crossRate - 1.5) * this.guard;
      this.angle += clamp(step, -most * dt, most * dt);
      return;
    }

    /** 0 during a handbrake turn and shortly after, when nothing may work against it. */
    const settled = clamp((this.sinceHandbrake - 0.8) / 0.4, 0, 1);
    const amount = Math.min(1, Math.abs(input));
    const slow = 0.6 + 0.4 * smooth(speed, 5, 9);
    let want: number;
    let rate: number;
    if (key === 0) {
      this.limit = base;
      // Point the wheels where the car is going: its centre, not the front axle,
      // which would leave the front tyres idle and let the tail swing back and forth.
      // In a real slide the wheel goes all the way.
      // Hands are slower than a slide, so they aim for where that direction will be shortly.
      want = (travel + this.swing * p.releaseLead) * moving * Math.min(1, help * (1 + p.releaseOut * out));
      // Once running straight, keep running straight: a puddle under one side or a
      // rough patch nudges the car, and no key tap is fine enough to correct that.
      if (Math.abs(travel) > 0.2) this.dropCourse();
      else if (!this.straight && Math.abs(yaw) < 0.03 && Math.abs(travel) < 0.03) this.straight = true;
      if (this.straight && vf > 0.5) {
        this.strayed += yaw * dt;
        const course = this.strayed + travel;
        this.offset += course * vf * dt;
        // Road-wheel angle per unit of sideways acceleration grows with speed; these
        // gains bring the car back to its line in about a second at any speed.
        const need = (p.cgToFront + p.cgToRear + 0.0016 * vf * vf) / vf;
        const hold = p.courseHold;
        // The car answers the wheel later at speed: correct more gently there.
        const calm = Math.min(1, 28 / vf);
        const back = course * Math.min(1, 4.2 * calm * need) + clamp((4.5 * calm * calm * this.offset * need) / vf, -0.04, 0.04);
        // Following the travel direction would undo this; it takes over in a real slide.
        want = want * smooth(Math.abs(travel), 0.02, 0.08) - clamp(back * hold, -0.07, 0.07);
      }
      // Straighten up: against what is left of the turn, so that the car stops turning when told to.
      want -= clamp(yaw * p.releaseYaw * moving, -0.05, 0.05) * (1 - out) * aid * settled;
      rate = (arcadeSteer > 0 ? p.releaseRate * (1 + 0.25 * arcadeSteer) : p.releaseRate) * slow;
      // Following a slide: let the wheel spin through the hands.
      rate += (1.2 - rate) * out;
      this.held = 0;
      this.catching = false;
    } else {
      this.dropCourse();
      if (key !== this.lastKey) {
        this.flick = this.lastKey !== 0 && this.held > 0.18;
        this.held = 0;
        this.catching = false;
      }
      this.held += dt;
      const side = front * key;
      // Against a slide the limit moves with the slide, so full opposite lock is always there.
      const opposite = side + peak * p.steerPeak;
      const plain = rear * key > 0 ? Math.max(base, opposite) : base;
      const flickBoost = arcadeSteer > 0 && this.flick ? 0.22 * arcadeSteer * clamp(1 - this.held / 0.35, 0, 1) : 0;
      let reach = plain + (this.slipLimit(side, yaw * key, holds, peak, arcadeSteer, flickBoost) - plain) * aid;
      if (this.counter > 0.15) this.catching = true;
      if (this.catching) {
        reach = Math.max(reach, opposite);
        // The catch has worked once the car swings back faster than the road grip
        // can turn it. From there more lock only throws it the other way, so the
        // limit closes in on the direction the front wheels are already travelling.
        const done = clamp(((yaw * key) / holds - 0.2) / 0.6, 0, 1);
        reach += (Math.max(0.01, side) - reach) * done * p.catchEase * aid;
      }
      if (drift && this.catching) reach = this.measured(dt, reach, base, side, peak, travel * key, this.swing * key);
      // A handbrake turn is thrown in and stays in.
      if (settled < 1) reach = Math.max(reach, base);
      this.limit = clamp(reach, 0.01, lock);
      let ask = this.limit;
      // Holding on too long: the tail is well past its best angle and still going.
      // The front gives up its share so that the car runs wide instead of round.
      // A handbrake turn is left alone, and so is anyone driving without aids.
      const past = clamp((-rear * key) / peak - 1.25, 0, 0.9) / 0.9;
      const yielding = past * p.holdEase * aid * settled;
      if (yielding > 0) {
        // As with a released wheel, aim for where the slide will be when the hands get there.
        const ahead = (front + this.swing * p.releaseLead * 1.5) * key;
        ask += (ahead + 0.9 * peak * (1 - yielding) - ask) * yielding;
        if (arcadeSteer > 0) ask = Math.max(ask, 0.2 * base * arcadeSteer);
        this.gaveWay = 0.8;
      } else this.gaveWay = Math.max(0, this.gaveWay - dt);
      // At once to a small angle, wait there for as long as a tap lasts, then on to the limit.
      const first = arcadeSteer > 0
        ? Math.min(ask, (p.turnFirst + 0.08 * arcadeSteer) * peak + (p.turnTight + 0.14 * arcadeSteer) * Math.min(tight, 0.35))
        : Math.min(ask, p.turnFirst * peak + p.turnTight * Math.min(tight, 0.25));
      const now = this.angle * key;
      const wait = p.turnWait * (1 + p.turnWaitFast * fast);
      const turnRate = arcadeSteer > 0 ? p.turnRate * (1 + 1.1 * arcadeSteer) : p.turnRate;
      const steerOn = arcadeSteer > 0 ? p.steerOn * (1 - 0.45 * arcadeSteer) : p.steerOn;
      const cross = arcadeSteer > 0 ? p.crossRate * (1 + 0.75 * arcadeSteer) : p.crossRate;
      const waiting = !this.flick && settled > 0 && this.held < wait;
      if (waiting && now < first + 0.002) want = key * first * amount;
      else want = key * ask * amount;
      const go = this.flick ? 1 : smooth(this.held, wait - 0.02, wait + p.turnBlend);
      rate = now < first ? turnRate * slow : waiting ? p.turnCreep : (Math.max(0.03, this.limit - first) / steerOn) * slow * Math.max(0.15, go);
      if (want * key < now) rate = Math.max(rate, arcadeSteer > 0 ? 0.8 + 0.6 * arcadeSteer : 0.8);
      if (now < -0.005) rate = Math.max(rate, cross);
      // Not fed in either.
      if (settled === 0) rate = Math.max(rate, 1.5);
      // Quick both ways: a wheel still turned out when the tail returns throws the car over.
      if (this.gaveWay > 0) rate = Math.max(rate, yielding > 0 ? 0.5 + yielding : 1.5);
      if (this.counter > 0) rate += Math.max(0, 1.5 - rate) * this.counter;
      else if (this.catching) rate = Math.max(rate, 1.2);
    }
    if (guarded > 0) this.guard = this.trim = guarded * this.watch(slide, null);
    if (this.guard > 0) {
      want = this.catchSlide(want, front, peak, slide);
      rate += Math.max(0, p.crossRate - rate) * this.guard;
    }
    const maxRate = arcadeSteer > 0 ? Math.max(1.5, p.crossRate) * (1 + 0.75 * arcadeSteer) : Math.max(1.5, p.crossRate);
    rate = Math.min(maxRate, rate);
    this.lastKey = key;
    want = clamp(want, -lock, lock);
    this.angle = approach(this.angle, want, dt * rate, dt * rate);
  }

  /**
   * Drift assist: how near the slide is to going round, 0..1. `behind`: how far a stick is behind the way the
   * front wheels travel, radians; null for keys, which cannot follow a slide.
   */
  private watch(slide: number, behind: number | null): number {
    const p = this.p;
    const angle = this.travel * slide;
    const growth = this.swing * slide;
    // Coming back it is let go early, so that the car is not snapped straight.
    const deep = smooth(angle + Math.min(0, growth) * p.driftBack - (behind === null ? 0 : p.driftStick), p.driftAngle, p.driftAngleFull);
    const soon = angle + growth * (p.driftAhead + this.spinning);
    let hands: number;
    if (behind === null) hands = smooth(angle, 0.03, 0.14);
    // Swinging back through straight ahead: a good hand has let the wheel go past the way the car travels by now.
    else if (angle < 0) hands = smooth(behind, 0, 0.05);
    else hands = smooth(soon + behind * p.driftHands, p.driftHandsFrom, p.driftHandsFull);
    return Math.max(deep, smooth(soon, p.driftFrom, p.driftFull) * hands);
  }

  /**
   * Drift assist, any input: with the slide on its way out of reach, turn the front wheels the way the car is
   * going and a little past it. Only ever more opposite lock than the player has, never less.
   */
  private catchSlide(want: number, front: number, peak: number, slide: number): number {
    if (this.guard === 0) return want;
    const past = Math.min(this.p.maxRoadAngle, front * slide + 0.8 * peak) * slide;
    const more = want + (past - want) * this.guard;
    return slide > 0 ? Math.max(want, more) : Math.min(want, more);
  }

  /**
   * Drift assist, keys: a held counter-steer key gives as much lock as the slide needs. All of it against a big
   * one; as the car comes back the wheel comes back with it, and once it runs straight the key slowly becomes an
   * ordinary turn the other way. `angle`, `growth`: the slide toward the key's side and how fast it grows.
   */
  private measured(
    dt: number,
    reach: number,
    base: number,
    side: number,
    peak: number,
    angle: number,
    growth: number,
  ): number {
    const p = this.p;
    const need = clamp((angle + growth * p.driftKeyAhead) / p.driftKey, -1, 1);
    this.sinceCaught = angle > 0.6 * peak ? 0 : this.sinceCaught + dt;
    const lock = side + peak * p.steerPeak * need;
    return lock + (Math.min(reach, base) - lock) * smooth(this.sinceCaught, 0.1, 0.8);
  }
}

export function approach(v: number, to: number, up: number, down: number): number {
  if (v < to) return v + up < to ? v + up : to;
  return v - down > to ? v - down : to;
}
