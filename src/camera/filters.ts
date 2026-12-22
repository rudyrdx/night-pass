/**
 * Filters solved exactly instead of stepped. The input is taken to run in a
 * straight line from its previous value to the new one over the frame, so the
 * result is the same at any frame rate and no frame length can make it blow up.
 */

/** Second-order spring following a target. damping 1 = settles without bouncing. */
export class Spring {
  x = 0;
  v = 0;
  private target = 0;
  private readonly omega: number;
  private readonly damping: number;

  constructor(omega: number, damping = 1) {
    this.omega = omega;
    this.damping = damping;
  }

  /** Jump to a resting state at `value`. */
  snap(value: number): void {
    this.x = value;
    this.v = 0;
    this.target = value;
  }

  /** For a target that is an average over the frame, not its value at the end. */
  stepHeld(target: number, dt: number): number {
    this.target = target;
    return this.step(target, dt);
  }

  step(target: number, dt: number): number {
    const w = this.omega;
    const z = this.damping;
    const rate = (target - this.target) / dt;
    const lag = (2 * z * rate) / w;
    // Deviation from the steady response to a ramp; it decays on its own.
    const y0 = this.x - (this.target - lag);
    const v0 = this.v - rate;
    let y: number;
    let vy: number;
    if (z >= 1) {
      const e = Math.exp(-w * dt);
      const c = v0 + w * y0;
      y = (y0 + c * dt) * e;
      vy = (v0 - w * c * dt) * e;
    } else {
      const wd = w * Math.sqrt(1 - z * z);
      const e = Math.exp(-z * w * dt);
      const cos = Math.cos(wd * dt);
      const sin = Math.sin(wd * dt);
      const b = (v0 + z * w * y0) / wd;
      y = e * (y0 * cos + b * sin);
      vy = e * (v0 * cos - ((z * w * v0 + w * w * y0) / wd) * sin);
    }
    this.x = y + target - lag;
    this.v = vy + rate;
    this.target = target;
    return this.x;
  }
}

/** First-order low-pass with time constant `time`. */
export class LowPass {
  x = 0;
  private target = 0;
  private readonly time: number;

  constructor(time: number) {
    this.time = time;
  }

  snap(value: number): void {
    this.x = value;
    this.target = value;
  }

  step(target: number, dt: number): number {
    const lag = ((target - this.target) / dt) * this.time;
    const y = this.x - (this.target - lag);
    this.x = y * Math.exp(-dt / this.time) + target - lag;
    this.target = target;
    return this.x;
  }
}

/** Leaves small values alone and never exceeds ±limit. Smooth everywhere. */
export function softClip(x: number, limit: number): number {
  const r = x / limit;
  const r2 = r * r;
  // Beyond this the result is the limit to within rounding, and r2 * r2 could overflow.
  if (r2 > 1e12) return x > 0 ? limit : -limit;
  return x / Math.sqrt(Math.sqrt(1 + r2 * r2));
}

export function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

export function smoothstep(from: number, to: number, x: number): number {
  const t = clamp((x - from) / (to - from), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Replaces NaN and infinities, which would otherwise stay in a filter for good. */
export function finite(x: number): number {
  return Number.isFinite(x) ? x : 0;
}
