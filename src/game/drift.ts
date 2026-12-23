/**
 * The drift score of the Arcade car. It only watches; it changes nothing about how the car drives.
 *
 * - Every metre driven sideways pays: more for more angle, more for more speed. On a lap every metre of the course
 *   pays once, so going round in circles or up and down the same stretch brings nothing.
 * - Slides that follow each other are a chain: the other way at once, or the next one soon after the car has come
 *   straight. Every link raises the multiplier by one.
 * - A slide that comes straight again is banked. A touch of a wall, a spin, or stopping sideways loses it, and the
 *   chain with it. After a wall the car has to come straight before anything counts again.
 *
 * What a slide is stands in ./slides. Everything that can be tuned is in SCORE.
 */
import { clamp } from '../core/math';
import type { VehicleState } from '../core/types';
import type { DriftStatus } from './api';
import { hashNumbers } from './maths';
import { SLIDE, SlideWatch } from './slides';

const DEG = Math.PI / 180;

export const SCORE = {
  /** Points for a metre at `fullAngle` and `usualSpeed`. */
  perMetre: 10,
  /** Pays nothing at SLIDE.from, one share at this angle, and goes on rising in a straight line up to `mostAngle` shares. Radians. */
  fullAngle: 40 * DEG,
  mostAngle: 1.5,
  /**
   * One share at this speed. Half of that is for the speed, so twice as fast pays one and a half: a hairpin is worth
   * a slide too. Nothing under `leastSpeed`. m/s.
   */
  usualSpeed: 60 / 3.6,
  forSpeed: 0.5,
  leastSpeed: 18 / 3.6,
  /** A slide to one side is worth something from here, points before the multiplier. Less scores nothing and links nothing. */
  least: 60,
  /** The next slide has to begin this soon after the car has come straight to be linked, seconds. */
  linkTime: 2,
  mostChain: 5,
  /** This long after the last touch of a wall, and straight, the car can score again, seconds. */
  wallRest: 0.5,
} as const;

/** Changes with every number above: a best total made under other rules is not one to beat. */
export const SCORE_RULES = hashNumbers([...Object.values(SCORE), ...Object.values(SLIDE)]);

export const newDriftStatus = (): DriftStatus => ({ active: false, angle: 0, points: 0, chain: 1, lap: 0, best: null, last: null });

/** What a metre pays, before the multiplier. `angle` in radians without a sign, `speed` in m/s. */
export function payPerMetre(angle: number, speed: number): number {
  if (speed < SCORE.leastSpeed) return 0;
  const sideways = clamp((angle - SLIDE.from) / (SCORE.fullAngle - SLIDE.from), 0, SCORE.mostAngle);
  const fast = 1 + SCORE.forSpeed * (speed / SCORE.usualSpeed - 1);
  return SCORE.perMetre * sideways * fast;
}

/** Metres of the course reached for the first time. */
export class Progress {
  private furthest = 0;

  start(distance: number): void {
    this.furthest = distance;
  }

  /** `way` is how far the car moved: the course cannot have gone by much faster, whatever its measure says at a kink. */
  reach(distance: number, way: number): number {
    const more = distance - this.furthest;
    if (more <= 0) return 0;
    this.furthest = distance;
    return Math.min(more, 2 * way);
  }
}

export class DriftScore {
  private readonly slide = new SlideWatch();
  /** Of the slide going on: with the multiplier, and what its present side has earned without it. */
  private total = 0;
  private side = 0;
  private earned = 0;
  /** The present side continues a chain, and has not raised the multiplier for it yet. */
  private linked = false;
  /** Seconds left in which a new slide is linked. */
  private link = 0;
  private sinceWall = Infinity;
  /** A wall was touched: nothing counts until the car is straight and clear of it. */
  private spoiled = false;

  constructor(readonly status: DriftStatus = newDriftStatus()) {}

  /** The car was put somewhere: the slide going on was cut off, neither banked nor lost. */
  placed(): void {
    this.slide.cut();
    this.drop();
    this.sinceWall = Infinity;
    this.spoiled = false;
    this.status.angle = 0;
    this.status.last = null;
  }

  /** A new run or another car: everything begins again. */
  reset(): void {
    this.placed();
    this.status.lap = 0;
  }

  /** The total begins again. A slide going on is not cut: it counts for the lap in which it ends. */
  newLap(): void {
    this.status.lap = 0;
  }

  /**
   * Once per simulation step, after it. `metres` are those that can pay, `touching` says that the car had anything to
   * do with a wall. True when a slide worth something has just ended: `status.last` says how.
   */
  step(car: VehicleState, metres: number, touching: boolean, dt: number): boolean {
    const { status, slide } = this;
    const change = slide.step(car, dt);
    status.angle = slide.sliding ? slide.angle / DEG : 0;

    if (touching) {
      this.sinceWall = 0;
      this.spoiled = true;
      return this.finish(false);
    }
    this.sinceWall += dt;
    if (this.spoiled) {
      if (!slide.sliding && this.sinceWall > SCORE.wallRest) this.spoiled = false;
      return false;
    }
    if (change === 'spin') return this.finish(false);
    if (change === 'end') return this.finish(!slide.stopped);

    if (!status.active) this.link = Math.max(0, this.link - dt);
    if (!slide.sliding) {
      if (this.link === 0) status.chain = 1;
      return false;
    }
    if (change === 'begin') {
      this.side = 0;
      this.total = 0;
    }
    const angle = Math.abs(slide.angle);
    if (angle >= SLIDE.from && Math.sign(slide.angle) !== this.side) {
      // A new slide, or the other way in the one going on. A short swing the other way first does not break a link.
      this.linked = this.side === 0 ? this.link > 0 : this.linked || this.earned >= SCORE.least;
      this.side = Math.sign(slide.angle);
      this.earned = 0;
    }
    const pay = metres * payPerMetre(angle, slide.speed);
    this.earned += pay;
    if (this.linked && this.earned >= SCORE.least) {
      this.linked = false;
      status.chain = Math.min(SCORE.mostChain, status.chain + 1);
    }
    this.total += pay * status.chain;
    if (this.earned >= SCORE.least) status.active = true;
    if (status.active) status.points = Math.round(this.total);
    return false;
  }

  private finish(kept: boolean): boolean {
    const { status } = this;
    const { active, points, chain } = status;
    this.total = this.earned = this.side = 0;
    status.active = false;
    status.points = 0;
    if (kept && active) this.link = SCORE.linkTime;
    if (!kept) this.link = 0;
    status.chain = this.link > 0 ? chain : 1;
    if (!active) return false;
    if (kept) status.lap += points;
    status.last = { points, kept };
    return true;
  }

  private drop(): void {
    this.total = this.earned = this.side = this.link = 0;
    this.linked = false;
    this.status.active = false;
    this.status.points = 0;
    this.status.chain = 1;
  }
}
