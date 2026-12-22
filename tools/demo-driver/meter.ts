/** Measures a demo lap while it is driven: slides, angles, distance to the walls. */
import { headingOf } from '../../src/core/math';
import { SIM_DT, type Controls, type SimEvent, type Track, type VehicleSim } from '../../src/core/types';
import type { Bend } from '../../src/game/demo-driver';
import { mod, newTrackFrame } from '../../src/game/maths';
import { bodySlip, DEG, wallGap } from './rig';

/** A slide counts from this angle between nose and path, degrees, if it lasts this long, seconds. */
export const SLIDE_ANGLE = 15;
export const SLIDE_TIME = 0.6;
/** And a big one from here. */
export const BIG_ANGLE = 30;

export interface SlideCount {
  /** Seconds above SLIDE_ANGLE in one piece. */
  streak: number;
  /** Seconds above BIG_ANGLE in one piece. */
  big: number;
  /** Largest angle in the bend and the mean over its turn, degrees. */
  peak: number;
  mean: number;
  /** Share of the bend's turn driven at more than 12 degrees. */
  share: number;
}

export interface Sample {
  t: number;
  s: number;
  d: number;
  /** m/s */
  speed: number;
  /** Degrees, + = moving to the right of the nose. */
  slip: number;
  /** Compass angle of the nose, radians, + = right. */
  nose: number;
  gap: number;
  steer: number;
  throttle: number;
  brake: number;
  hand: number;
  gear: number;
  rpm: number;
  /** Steering wheel, degrees. */
  wheel: number;
}

export class LapMeter {
  time = 0;
  /** No barrier touched, never slower than walking pace. */
  clean = true;
  /** Smallest distance from a corner of the body to a barrier, metres, and where. */
  gap = Infinity;
  gapAt = 0;
  /** Largest angle anywhere, degrees. */
  peak = 0;
  /** Seconds above 12 degrees, anywhere. */
  sideways = 0;
  /** Largest speed the steering wheel is turned at, degrees a second. */
  hands = 0;
  readonly samples: Sample[] = [];

  private readonly rows: (SlideCount & { now: number; nowBig: number; turned: number })[];
  private readonly frame = newTrackFrame();
  private readonly events: SimEvent[] = [];
  private wheel = NaN;
  private count = 0;

  constructor(
    private readonly track: Track,
    private readonly sim: VehicleSim,
    private readonly bends: readonly Bend[],
  ) {
    this.rows = bends.map(() => ({ streak: 0, big: 0, peak: 0, mean: 0, share: 0, now: 0, nowBig: 0, turned: 0 }));
  }

  /** Call after every step of the simulation. */
  add(c: Controls): void {
    const { track, sim, frame } = this;
    const { length } = track;
    const v = sim.state;
    this.time += SIM_DT;
    sim.drainEvents(this.events);
    if (v.scrape > 0 || v.speed < 2 || this.events.some((e) => e.type === 'impact')) this.clean = false;
    this.events.length = 0;
    const slip = bodySlip(sim) / DEG;
    this.peak = Math.max(this.peak, Math.abs(slip));
    if (Math.abs(slip) > 12) this.sideways += SIM_DT;
    const gap = wallGap(track, sim);
    if (gap < this.gap) [this.gap, this.gapAt] = [gap, v.s];
    const wheel = v.steeringWheelAngle / DEG;
    if (!Number.isNaN(this.wheel)) this.hands = Math.max(this.hands, Math.abs(wheel - this.wheel) / SIM_DT);
    this.wheel = wheel;

    const turn = Math.abs(track.frameAt(v.s, frame).curvature) * v.speed;
    this.rows.forEach((row, b) => {
      const { start, end, side } = this.bends[b]!;
      const x = mod(v.s - start + length / 2, length) - length / 2;
      if (x < -20 || x > end - start + 20) return void (row.now = row.nowBig = 0);
      /** + = the nose points into the bend. */
      const angle = -side * slip;
      row.peak = Math.max(row.peak, angle);
      row.now = angle >= SLIDE_ANGLE ? row.now + SIM_DT : 0;
      row.streak = Math.max(row.streak, row.now);
      row.nowBig = angle >= BIG_ANGLE ? row.nowBig + SIM_DT : 0;
      row.big = Math.max(row.big, row.nowBig);
      if (x < 0 || x > end - start) return;
      row.turned += turn;
      if (angle > 12) row.share += turn;
      row.mean += turn * Math.max(0, angle);
    });
    if (this.count++ % 6 === 0) {
      this.samples.push({
        t: this.time, s: v.s, d: v.d, speed: v.speed, slip, nose: -headingOf(v.orientation), gap, steer: c.steer,
        throttle: c.throttle, brake: c.brake, hand: c.handbrake, gear: v.gear, rpm: v.engine.rpm, wheel,
      });
    }
  }

  get slides(): SlideCount[] {
    return this.rows.map(({ streak, big, peak, mean, share, turned }) => ({ streak, big, peak, mean: mean / turned, share: share / turned }));
  }

  /** Bends with a slide of BIG_ANGLE or more. */
  get bigCount(): number {
    return this.rows.filter((r) => r.big >= SLIDE_TIME).length;
  }

  /** Share of all the turning of the lap that is done at more than 12 degrees. */
  get sidewaysShare(): number {
    const sum = (f: (r: { share: number; turned: number }) => number) => this.rows.reduce((a, r) => a + f(r), 0);
    return sum((r) => r.share) / sum((r) => r.turned);
  }

  /** Bends with a slide anybody can see. */
  get slideCount(): number {
    return this.rows.filter((r) => r.streak >= SLIDE_TIME).length;
  }
}
