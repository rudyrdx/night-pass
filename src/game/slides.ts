/**
 * Tells when the car is sliding: one rule for the drift score (./drift) and for the numbers of a practice map
 * (./practice), so that both always mean the same slide.
 */
import type { VehicleState } from '../core/types';

const DEG = Math.PI / 180;

export const SLIDE = {
  /** Sideways by more than this it is a slide, radians. */
  from: 10 * DEG,
  /** Back under this for `rest` seconds it is over. */
  to: 6 * DEG,
  rest: 0.3,
  /** Slower than this nothing counts as sliding, m/s. */
  crawl: 3,
  /** Past this the car has gone round. */
  round: 90 * DEG,
} as const;

/** What a step did: 'end' is a slide that came straight again or to a stop, 'spin' one that went round. */
export type SlideChange = 'begin' | 'end' | 'spin' | null;

export class SlideWatch {
  /** Between where the car points and where it goes, radians, + = tail out to the left. 0 at a crawl. */
  angle = 0;
  /** Over the ground, m/s. */
  speed = 0;
  sliding = false;

  // Of the slide going on, or of the last one:
  /** Seconds, up to the last moment the car was sideways. */
  time = 0;
  /** Largest angle, without a sign. */
  top = 0;
  /** Speed at both ends. */
  speedIn = 0;
  speedOut = 0;
  /** It did not come straight: the car was still sideways when it had no speed left. */
  stopped = false;

  /** For how long the car has not been sideways any more. 0 while it is. */
  resting = 0;
  /** The nose has been in front since the car last went backwards: without that, coming round again is not a slide. */
  private facing = true;

  /** The car was put somewhere: what was going on did not end, it was cut off. */
  cut(): void {
    this.sliding = false;
    this.facing = true;
    this.angle = this.speed = this.resting = 0;
  }

  /** Once per simulation step, after it. */
  step(car: VehicleState, dt: number): SlideChange {
    const [across, , back] = car.localVelocity;
    const speed = Math.hypot(across, back);
    const signed = speed > SLIDE.crawl ? Math.atan2(-across, -back) + 0 : 0;
    const angle = Math.abs(signed);
    this.angle = signed;
    this.speed = speed;
    if (angle > SLIDE.round) this.facing = false;
    else if (angle < SLIDE.from) this.facing = true;

    let change: SlideChange = null;
    if (!this.sliding) {
      if (!this.facing || angle < SLIDE.from) return null;
      this.sliding = true;
      this.time = this.top = this.resting = 0;
      this.speedIn = this.speedOut = speed;
      this.stopped = false;
      change = 'begin';
    }
    this.time += dt;
    this.top = Math.max(this.top, angle);
    if (angle > SLIDE.to) {
      this.resting = 0;
      this.stopped = false;
      this.speedOut = speed;
      return angle > SLIDE.round ? this.end('spin') : change;
    }
    if (this.resting === 0) this.stopped = speed <= SLIDE.crawl;
    // The angle goes through nothing in a change of direction: that is still the same slide.
    this.resting += dt;
    return this.resting > SLIDE.rest ? this.end('end') : change;
  }

  private end(how: 'end' | 'spin'): SlideChange {
    this.sliding = false;
    this.time -= this.resting;
    this.resting = 0;
    return how;
  }
}
