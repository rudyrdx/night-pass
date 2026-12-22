import { clamp, headingOf } from '../core/math';
import type {
  Controls,
  SurfaceSample,
  Track,
  VehicleInfo,
  VehicleState,
  Vec3,
} from '../core/types';
import { mod, newTrackFrame } from './maths';

const G = 9.81;
/** Spacing of the driving line, metres. */
const STEP = 5;
/** Sideways grip of the car on clean dry asphalt, in g. */
const TYRE_GRIP = 0.92;
/** Fastest speed worth planning for, m/s. */
const TOP_SPEED = 62;
/** Deceleration at full pedal if nothing locks, m/s². */
const FULL_BRAKE = 12;
/** Deceleration off the throttle without touching the brake, m/s². */
const ENGINE_BRAKING = 0.6;
/** Free road kept between the car and the edge, metres. */
const EDGE_MARGIN = 0.5;
/** Largest angle asked of the front tyres, radians: about the peak of a damp road. */
const MAX_FRONT_SLIP = 0.13;

/** Angle between nose and path that is normal in a fast bend, radians. */
const EASY_SLIP = 0.05;

export interface AutopilotOptions {
  /** Share of the available grip to use, 0..1. */
  pace?: number;
  /**
   * Keep braking into the bends, as far as the grip left over from cornering allows (default). False:
   * all braking is done before the car turns in, which is how somebody drives who knows no technique.
   */
  brakeIntoBends?: boolean;
}

export const newSurfaceSample = (): SurfaceSample => ({
  height: 0,
  normal: [0, 1, 0],
  kind: 'asphalt',
  wetness: 0,
  grip: 1,
  rollingResistance: 0,
  roughness: 0,
  s: 0,
  d: 0,
  onRoad: true,
});

/** The path the autopilot follows and how fast it may go at each point of it. */
export interface DrivingLine {
  step: number;
  count: number;
  /** Lateral offset from the centreline, metres. */
  offset: Float64Array;
  /** Curvature of the line itself, + right. */
  curvature: Float64Array;
  /** m/s */
  speed: Float64Array;
  /** Planned slowing down because of a bend ahead, m/s², + = braking. */
  braking: Float64Array;
}

/**
 * Finds the smoothest path that stays on the road, then the fastest speed the
 * grip allows along it: first the limit of each bend, then backwards so that
 * every bend can be braked for.
 */
export function planLine(
  track: Track,
  info: VehicleInfo,
  pace: number,
  brakeIntoBends = true,
): DrivingLine {
  const count = Math.round(track.length / STEP);
  const step = track.length / count;
  const near = (i: number) => (track.closed ? mod(i, count) : clamp(i, 0, count - 1));

  const cx = new Float64Array(count);
  const cz = new Float64Array(count);
  const nx = new Float64Array(count);
  const nz = new Float64Array(count);
  const room = new Float64Array(count);
  const grade = new Float64Array(count);
  const bank = new Float64Array(count);
  const f = newTrackFrame();
  const halfCar = info.bodyHalfExtents[0];
  for (let i = 0; i < count; i++) {
    track.frameAt(i * step, f);
    cx[i] = f.position[0];
    cz[i] = f.position[2];
    const n = Math.hypot(f.right[0], f.right[2]);
    nx[i] = f.right[0] / n;
    nz[i] = f.right[2] / n;
    room[i] = Math.max(
      0,
      Math.min(f.halfWidth, f.rightLimit, -f.leftLimit) - halfCar - EDGE_MARGIN,
    );
    grade[i] = f.grade;
    bank[i] = f.bank;
  }

  // Each point moves sideways to where the squared bending of its neighbourhood is
  // least. Every other point first, because long shapes settle faster that way.
  const offset = new Float64Array(count);
  const x = (i: number) => cx[i]! + nx[i]! * offset[i]!;
  const z = (i: number) => cz[i]! + nz[i]! * offset[i]!;
  const relax = (stride: number, rounds: number) => {
    for (let round = 0; round < rounds; round++) {
      for (let i = 0; i < count - stride + 1; i += stride) {
        const a = near(i - 2 * stride);
        const b = near(i - stride);
        const c = near(i + stride);
        const e = near(i + 2 * stride);
        const gx = cx[i]! - (4 * (x(b) + x(c)) - x(a) - x(e)) / 6;
        const gz = cz[i]! - (4 * (z(b) + z(c)) - z(a) - z(e)) / 6;
        offset[i] = clamp(-(nx[i]! * gx + nz[i]! * gz), -room[i]!, room[i]!);
      }
    }
  };
  relax(2, 1500);
  for (let i = 1; i < count; i += 2) offset[i] = (offset[i - 1]! + offset[near(i + 1)]!) / 2;
  relax(1, 1000);

  const raw = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    const a = near(i - 1);
    const c = near(i + 1);
    const ux = x(i) - x(a);
    const uz = z(i) - z(a);
    const vx = x(c) - x(i);
    const vz = z(c) - z(i);
    const wx = x(c) - x(a);
    const wz = z(c) - z(a);
    const size = Math.hypot(ux, uz) * Math.hypot(vx, vz) * Math.hypot(wx, wz);
    // Seen from above with z towards the viewer, a right turn is positive.
    raw[i] = size > 0 ? (2 * (ux * vz - uz * vx)) / size : 0;
  }
  const curvature = raw.map((k, i) => (raw[near(i - 1)]! + 2 * k + raw[near(i + 1)]!) / 4);

  // Tyres hold a share `mu` of the weight on them, and at speed a crest takes weight away.
  const mu = new Float64Array(count);
  const speed = new Float64Array(count);
  const crest = grade.map((_, i) => (grade[near(i + 1)]! - grade[near(i - 1)]!) / (2 * step));
  const point: Vec3 = [0, 0, 0];
  const surface = newSurfaceSample();
  for (let i = 0; i < count; i++) {
    let grip = Infinity;
    for (const side of [-0.7, 0.7]) {
      track.toWorld(i * step, offset[i]! + side, point);
      grip = Math.min(grip, track.sampleSurface(point[0], point[2], surface, i * step).grip);
    }
    mu[i] = pace * TYRE_GRIP * grip;
    const k = curvature[i]!;
    // Banking towards the inside carries part of the load.
    const banked = G * Math.sin(bank[i]!) * Math.sign(k);
    const need = Math.abs(k) - mu[i]! * crest[i]!;
    const limit = need > 1e-5 ? Math.sqrt(Math.max(1, mu[i]! * G + banked) / need) : TOP_SPEED;
    speed[i] = Math.min(TOP_SPEED, limit);
  }

  const braking = new Float64Array(count);
  for (let n = track.closed ? 2 * count : count - 1; n-- > 0; ) {
    const i = near(n);
    const next = speed[near(n + 1)]!;
    const hold = mu[i]! * Math.max(0.2 * G, G + Math.min(0, crest[i]!) * next * next);
    const side = Math.min(1, (next * next * Math.abs(curvature[i]!)) / hold);
    const pedal =
      brakeIntoBends || side < 0.3 ? 0.8 * hold * Math.sqrt(1 - side * side) : ENGINE_BRAKING;
    const slow = Math.max(0.5, pedal + G * grade[i]!);
    const reach = Math.sqrt(next * next + 2 * slow * step);
    if (reach < speed[i]!) speed[i] = reach;
    braking[i] = Math.max(0, (speed[i]! * speed[i]! - next * next) / (2 * step));
  }

  return { step, count, offset, curvature, speed, braking };
}

/**
 * Drives the car round the circuit through the same `Controls` a player has.
 * It proves the course can be driven and gives other modules a repeatable lap.
 */
export class Autopilot {
  readonly line: DrivingLine;
  /** The car is facing the wrong way or has stopped moving: put it back on the road. */
  stuck = false;

  private readonly frame = newTrackFrame();
  /** Road-wheel angle at full steer, learned while driving. */
  private lock = 0.58;
  private steer = 0;
  private stuckFor = 0;
  private sinceShift = 0;

  constructor(
    private readonly track: Track,
    private readonly info: VehicleInfo,
    options: AutopilotOptions = {},
  ) {
    this.line = planLine(track, info, options.pace ?? 0.85, options.brakeIntoBends);
  }

  /** Forget what happened before the car was moved. */
  reset(): void {
    this.steer = 0;
    this.stuckFor = 0;
    this.sinceShift = 0;
    this.stuck = false;
  }

  private at(values: Float64Array, s: number): number {
    const { step, count } = this.line;
    const p = s / step;
    const i = Math.floor(p);
    const t = p - i;
    if (!this.track.closed) {
      const last = count - 1;
      return values[clamp(i, 0, last)]! * (1 - t) + values[clamp(i + 1, 0, last)]! * t;
    }
    return values[mod(i, count)]! * (1 - t) + values[mod(i + 1, count)]! * t;
  }

  /** `dt` is the length of the coming step. `manualGears` when the car does not shift by itself. */
  drive(v: VehicleState, dt: number, manualGears: boolean, out: Controls): Controls {
    const { line, info } = this;
    const speed = Math.max(0, v.speed);
    const s = v.s;

    // Where the car is and where it is going, relative to the line.
    const f = this.track.frameAt(s, this.frame);
    const roadHeading = Math.atan2(-f.tangent[0], -f.tangent[2]);
    const slope =
      (this.at(line.offset, s + 2) - this.at(line.offset, s - 2)) / 4 / (1 - f.curvature * v.d);
    const nose = wrapAngle(roadHeading - headingOf(v.orientation));
    const sideways = speed > 3 ? Math.atan2(v.localVelocity[0], speed) : 0;
    const course = nose + sideways - Math.atan(slope);
    const error = v.d - this.at(line.offset, s);

    // Ask for the curvature that brings it back over about 0.7 s of driving.
    const reach = Math.max(6, 0.7 * speed);
    const wanted =
      this.at(line.curvature, s + 0.12 * speed) -
      clamp(error, -3, 3) / (reach * reach) -
      (1.8 * Math.sin(course)) / reach;

    // Geometry, a little understeer, and a correction from the measured yaw rate.
    const yawRate = -v.angularVelocity[1];
    let angle =
      Math.atan(info.wheelbase * wanted) +
      0.0016 * speed * speed * wanted +
      (speed > 3 ? 0.12 * (speed * wanted - yawRate) : 0);
    if (speed > 5) {
      const travel = Math.atan2(v.localVelocity[0] + 0.5 * info.wheelbase * yawRate, speed);
      angle = clamp(angle, travel - MAX_FRONT_SLIP, travel + MAX_FRONT_SLIP);
    }
    const actual = (v.wheels[0].steerAngle + v.wheels[1].steerAngle) / 2;
    // The sim limits stick steering by speed (full stick is the grip-limit angle, about 0.05 rad at
    // 150 km/h), so the road-wheel angle per unit of steer is read directly each step. The old slow
    // estimate with a 0.2 rad floor made the autopilot steer a quarter of what it meant to at speed.
    if (Math.abs(v.steerInput) > 0.02) this.lock = clamp(actual / v.steerInput, 0.02, 0.9);
    this.steer = round(clamp(angle / this.lock, -1, 1));

    // Speed.
    const target = this.at(line.speed, s + 0.15 * speed);
    const slowing = this.at(line.braking, s + 0.1 * speed);
    const over = speed - target;
    let throttle = clamp(0.35 - 0.4 * over, 0, 1);
    let brake = 0;
    if (over > -0.5 && slowing > 1) {
      throttle = 0;
      brake = clamp(slowing / FULL_BRAKE + 0.12 * over, 0, 1);
    } else if (over > 1) {
      brake = clamp(0.1 * over, 0, 1);
    }
    // The tail is coming round: weight on the nose makes it worse, so off the brake.
    brake *= clamp(1 - 15 * (Math.abs(sideways) - EASY_SLIP), 0, 1);
    const spin = Math.max(v.wheels[2].slide, v.wheels[3].slide);
    if (speed > 3 && spin > 0.9) throttle *= clamp(1 - 2 * (spin - 0.9), 0.15, 1);

    out.steer = this.steer;
    out.throttle = round(throttle);
    out.brake = round(brake);
    out.handbrake = 0;
    out.shiftUp = false;
    out.shiftDown = false;
    out.analog = true;

    this.sinceShift += dt;
    if (manualGears && !v.shifting && this.sinceShift > 0.6) {
      const { rpm } = v.engine;
      if (v.gear < 1 || (rpm > 0.95 * info.limiterRpm && v.gear < info.gearRatios.length)) {
        out.shiftUp = true;
      } else if (rpm < 0.45 * info.limiterRpm && v.gear > 1) {
        out.shiftDown = true;
      }
      if (out.shiftUp || out.shiftDown) this.sinceShift = 0;
    }

    this.stuckFor = speed < 1 || Math.abs(nose) > 1.9 ? this.stuckFor + dt : 0;
    this.stuck = this.stuckFor > 3;
    return out;
  }
}

/** Coarse enough to keep recordings short, far finer than a hand on the wheel. */
const round = (v: number): number => Math.round(v * 512) / 512;

function wrapAngle(a: number): number {
  return a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
}
