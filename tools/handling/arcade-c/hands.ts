/**
 * Scripted people for this folder's measurements: a reaction time, uneven timing, small misjudgements; keys or a stick.
 * On a stick they say where the thumb goes; the game's curve is put in between, as in the game.
 */
import { SIM_DT, type Controls, type VehicleState } from '../../../src/core/types.ts';
import { applyCurve, DEFAULT_PAD_SETTINGS } from '../../../src/input/pad.ts';

export const DT = SIM_DT;
export const DEG = 180 / Math.PI;
export const G = 9.81;
export const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);
export type Rnd = () => number;
export function random(seed: number): Rnd {
  let a = (seed * 2654435761) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** Bell-shaped, standard deviation 1, never beyond 3. */
export const bell = (r: Rnd): number => (r() + r() + r() - 1.5) * 2;

export interface Hands {
  name: string;
  /** Seconds from seeing to the finger moving, and how uneven that is. */
  react: number;
  jitter: number;
  /** Misjudged angle, degrees; place, metres. */
  angle: number;
  place: number;
  /** Shortest press, seconds. */
  tap: number;
}
export const HANDS: Record<string, Hands> = {
  ordinary: { name: 'ordinary', react: 0.2, jitter: 0.05, angle: 3, place: 0.3, tap: 0.08 },
  practised: { name: 'practised', react: 0.15, jitter: 0.025, angle: 1.5, place: 0.15, tap: 0.06 },
  perfect: { name: 'perfect', react: 0, jitter: 0, angle: 0, place: 0, tap: 0.03 },
};

export interface View {
  t: number;
  x: number;
  z: number;
  speed: number;
  /** Nose against the way the car goes, degrees, + = nose to the right (the slide of a right-hand bend). */
  nose: number;
  swing: number;
  course: number;
  turn: number;
}
export const turned = (a: number): number => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
export const noseOf = (s: VehicleState): number => {
  const v = s.localVelocity;
  return Math.hypot(v[0], v[2]) < 2 ? 0 : Math.atan2(-v[0], -v[2]) * DEG;
};

type Key = 'steer' | 'throttle' | 'brake' | 'handbrake';
interface Finger { now: number; wanted: number; since: number; due: { at: number; value: number }[] }

export class Player {
  readonly c: Controls;
  t = 0;
  presses = 0;
  private readonly past: View[] = [];
  private readonly f: Record<Key, Finger>;
  private errA = 0;
  private errD = 0;
  private errS = 0;
  private next = 0;
  private thumb = 0;
  private aim = { steer: 0, throttle: 0, brake: 0 };
  constructor(readonly h: Hands, readonly stick: boolean, readonly r: Rnd) {
    const f = (): Finger => ({ now: 0, wanted: 0, since: 9, due: [] });
    this.f = { steer: f(), throttle: f(), brake: f(), handbrake: f() };
    this.c = { steer: 0, throttle: 0, brake: 0, handbrake: 0, shiftUp: false, shiftDown: false, analog: stick };
  }
  look(s: VehicleState): void {
    const b = this.past[Math.max(0, this.past.length - 6)];
    const speed = Math.hypot(s.velocity[0], s.velocity[2]);
    const v: View = { t: this.t, x: s.position[0], z: s.position[2], speed, nose: noseOf(s), swing: 0, course: speed > 1 ? Math.atan2(s.velocity[0], -s.velocity[2]) : b?.course ?? 0, turn: 0 };
    if (b && v.t > b.t) {
      v.swing = (turned((v.nose - b.nose) / DEG) * DEG) / (v.t - b.t);
      v.turn = turned(v.course - b.course) / (v.t - b.t);
    }
    this.past.push(v);
    if (this.t >= this.next) {
      this.next = this.t + 0.3;
      this.errA = this.h.angle * bell(this.r);
      this.errD = this.h.place * bell(this.r);
      this.errS = 0.8 * this.h.jitter * bell(this.r);
    }
  }
  /** What he sees: `react` old less the unevenness that is added to each press. */
  view(): View {
    const v = this.past[Math.max(0, this.past.length - 1 - Math.round(this.age / DT))]!;
    return { ...v, nose: v.nose + this.errA };
  }
  get age(): number {
    return Math.max(0, this.h.react - this.h.jitter);
  }
  get misplaced(): number {
    return this.errD;
  }
  slip(): number {
    return this.h.jitter * bell(this.r);
  }
  /** `planned`: decided beforehand, no reaction. */
  press(key: Key, value: number, planned = false): void {
    if (this.stick && key !== 'handbrake') {
      this.aim[key] = value;
      return;
    }
    const f = this.f[key];
    if (key !== 'steer') value = value > 0.5 ? 1 : 0;
    else value = value > 0.5 ? 1 : value < -0.5 ? -1 : 0;
    if (value === f.wanted) return;
    f.wanted = value;
    if (f.due.length > 1) f.due.pop();
    f.due.push({ at: planned ? this.t : this.t + Math.max(0, this.h.jitter + this.slip()), value });
  }
  wanted(key: Key): number {
    return this.stick && key !== 'handbrake' ? this.aim[key] : this.f[key].wanted;
  }
  step(): Controls {
    for (const k of ['steer', 'throttle', 'brake', 'handbrake'] as const) {
      const f = this.f[k];
      f.since += DT;
      const n = f.due[0];
      if (!n || this.t < n.at || f.since < this.h.tap) continue;
      f.due.shift();
      if (n.value === f.now) continue;
      if (n.value !== 0 && k === 'steer') this.presses++;
      f.now = n.value;
      f.since = 0;
    }
    const c = this.c;
    c.handbrake = this.f.handbrake.now;
    if (this.stick) {
      const go = (was: number, to: number): number => was + clamp(to - was, -8 * DT, 8 * DT);
      this.thumb = clamp(go(this.thumb, this.aim.steer === 0 ? 0 : clamp(this.aim.steer + this.errS, -1, 1)), -1, 1);
      c.steer = applyCurve(DEFAULT_PAD_SETTINGS.steeringCurve, this.thumb);
      c.throttle = go(c.throttle, this.aim.throttle);
      c.brake = go(c.brake, this.aim.brake);
    } else {
      c.steer = this.f.steer.now;
      c.throttle = this.f.throttle.now;
      c.brake = this.f.brake.now;
    }
    this.t += DT;
    return c;
  }
}
