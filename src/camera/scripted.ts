/**
 * A stand-in road and a car that follows it on rails, for the camera's tests
 * and demo page. The car's state is a pure function of time, so the camera can
 * be fed exactly the same drive at any frame rate. Not used by the game.
 */
import type {
  Pose,
  SurfaceSample,
  Track,
  TrackFrame,
  TrackGeometry,
  Vec3,
  VehicleInfo,
  VehicleState,
  WheelState,
} from '../core/types';

export const SCRIPT_INFO: VehicleInfo = {
  name: 'scripted saloon',
  mass: 1050,
  wheelbase: 2.56,
  trackFront: 1.41,
  trackRear: 1.42,
  wheelRadius: 0.3,
  wheelPositions: [
    [-0.705, -0.22, -1.2],
    [0.705, -0.22, -1.2],
    [-0.71, -0.22, 1.36],
    [0.71, -0.22, 1.36],
  ],
  bodyHalfExtents: [0.82, 0.6, 2.15],
  cylinders: 4,
  idleRpm: 850,
  peakTorqueRpm: 4200,
  peakPowerRpm: 6000,
  limiterRpm: 6800,
  gearRatios: [3.72, 2.02, 1.32, 1, 0.8],
  reverseRatio: 3.4,
  finalDrive: 3.9,
  maxSteeringWheelAngle: 8,
};

const RIDE_HEIGHT = 0.52;

/** A length of road with one curvature (1/m, + right), eased in over `ease` metres. */
export interface RoadPiece {
  length: number;
  curvature: number;
}

const STEP = 0.25;

/** An open road made of straights and bends, flat unless a height function is given. */
export function createScriptTrack(
  pieces: readonly RoadPiece[],
  ease = 12,
  height: (s: number) => number = () => 0,
): Track {
  const length = pieces.reduce((sum, p) => sum + p.length, 0);
  const n = Math.ceil(length / STEP) + 2;
  const xs = new Float64Array(n);
  const zs = new Float64Array(n);
  const hs = new Float64Array(n);
  const ks = new Float64Array(n);
  const raw = (s: number): number => {
    let at = 0;
    for (const p of pieces) {
      at += p.length;
      if (s < at) return p.curvature;
    }
    return 0;
  };
  for (let i = 0; i < n; i++) {
    let k = 0;
    for (let j = 0; j < 24; j++) k += raw(i * STEP + ((j + 0.5) / 24 - 0.5) * ease);
    ks[i] = k / 24;
  }
  for (let i = 1; i < n; i++) {
    const turn = -0.5 * (ks[i - 1]! + ks[i]!) * STEP;
    const mid = hs[i - 1]! + turn / 2;
    hs[i] = hs[i - 1]! + turn;
    xs[i] = xs[i - 1]! - Math.sin(mid) * STEP;
    zs[i] = zs[i - 1]! - Math.cos(mid) * STEP;
  }
  const at = (table: Float64Array, s: number): number => {
    const f = Math.min(Math.max(s / STEP, 0), n - 1.001);
    const i = Math.floor(f);
    return table[i]! + (table[i + 1]! - table[i]!) * (f - i);
  };
  const track: Track = {
    id: 'script',
    name: 'scripted road',
    length,
    closed: false,
    gridS: 0,
    startS: 0,
    finishS: length,
    sectorS: [],
    zones: [],
    sampleSurface(_x: number, _z: number, out: SurfaceSample): SurfaceSample {
      return out;
    },
    frameAt(s: number, out: TrackFrame): TrackFrame {
      const h = at(hs, s);
      const grade = (height(s + 0.5) - height(s - 0.5)) / 1;
      const k = 1 / Math.sqrt(1 + grade * grade);
      out.s = s;
      out.position[0] = at(xs, s);
      out.position[1] = height(s);
      out.position[2] = at(zs, s);
      out.tangent[0] = -Math.sin(h) * k;
      out.tangent[1] = grade * k;
      out.tangent[2] = -Math.cos(h) * k;
      out.right[0] = Math.cos(h);
      out.right[1] = 0;
      out.right[2] = -Math.sin(h);
      out.up[0] = Math.sin(h) * grade * k;
      out.up[1] = k;
      out.up[2] = Math.cos(h) * grade * k;
      out.halfWidth = 3.75;
      out.leftLimit = -5;
      out.rightLimit = 5;
      out.curvature = at(ks, s);
      out.grade = grade;
      out.bank = 0;
      return out;
    },
    toWorld(s: number, d: number, out: Vec3): Vec3 {
      const h = at(hs, s);
      out[0] = at(xs, s) + Math.cos(h) * d;
      out[1] = height(s);
      out[2] = at(zs, s) - Math.sin(h) * d;
      return out;
    },
    buildGeometry(): TrackGeometry {
      return { meshes: [], props: [], lights: [] };
    },
  };
  return track;
}

export function createVehicleState(): VehicleState {
  const wheel = (): WheelState => ({
    position: [0, 0, 0],
    contact: [0, 0, 0],
    grounded: true,
    compression: 0.08,
    compressionRate: 0,
    angularVelocity: 0,
    rotation: 0,
    steerAngle: 0,
    slipRatio: 0,
    slipAngle: 0,
    load: 2600,
    fx: 0,
    fy: 0,
    slide: 0,
    slideSpeed: 0,
    surface: 'asphalt',
    roughness: 0,
    wetness: 0,
  });
  return {
    time: 0,
    position: [0, 0, 0],
    orientation: [0, 0, 0, 1],
    velocity: [0, 0, 0],
    angularVelocity: [0, 0, 0],
    localVelocity: [0, 0, 0],
    speed: 0,
    localAcceleration: [0, 0, 0],
    engine: { rpm: SCRIPT_INFO.idleRpm, throttle: 0, load: 0, torque: 0, limiter: false, running: true },
    gear: 1,
    shifting: false,
    clutch: 1,
    steeringWheelAngle: 0,
    steerInput: 0,
    brake: 0,
    handbrake: 0,
    absActive: false,
    tcActive: false,
    wheels: [wheel(), wheel(), wheel(), wheel()],
    s: 0,
    d: 0,
    onRoad: true,
    scrape: 0,
    scrapeBarrier: 'none',
  };
}

export interface DriveScript {
  startS?: number;
  startSpeed: number;
  /** Seconds. */
  duration: number;
  /** Forward acceleration at a time and place, m/s². */
  accelerate?: (t: number, s: number, v: number) => number;
  /** Seconds the car takes to answer a change of `accelerate`. Default 0: at once, as in a crash. */
  pedalTime?: number;
  /** How far the nose points into the bend beyond the direction of travel, radians, + right. */
  slide?: (t: number) => number;
  /** Road unevenness 0..1 at s. */
  roughness?: (s: number) => number;
  /** Height of a bump under the wheels on one side, metres. */
  bump?: (s: number, left: boolean) => number;
  kerb?: (s: number, left: boolean) => boolean;
  /** Flat paint, and the ribbed edge line. */
  paint?: (s: number, left: boolean) => boolean;
  line?: (s: number, left: boolean) => boolean;
}

export interface ScriptedDrive {
  readonly duration: number;
  /** Fills the whole vehicle state and the drawing pose for time t. */
  sample(t: number, vehicle: VehicleState, pose: Pose): void;
}

const FINE = 1 / 1920;

/** Drives along the centreline. The body leans about 4 degrees per g and dives about 2, as in the handling spec. */
export function createScriptedDrive(track: Track, script: DriveScript): ScriptedDrive {
  // A little longer than asked for, so rates at the very end are right too.
  const n = Math.ceil((script.duration + 0.1) / FINE);
  const ss = new Float64Array(n);
  const vs = new Float64Array(n);
  const as = new Float64Array(n);
  const rolls = new Float64Array(n);
  const pitches = new Float64Array(n);
  const f = track.frameAt(0, blankFrame());
  let s = script.startS ?? 0;
  let v = script.startSpeed;
  let roll = 0;
  let pitch = 0;
  let rollRate = 0;
  let pitchRate = 0;
  let a = 0;
  const w = 11;
  for (let i = 0; i < n; i++) {
    const wanted = script.accelerate?.(i * FINE, s, v) ?? 0;
    a += (wanted - a) * (script.pedalTime ? FINE / script.pedalTime : 1);
    if (v <= 0 && a < 0) a = 0;
    ss[i] = s;
    vs[i] = v;
    as[i] = a;
    rolls[i] = roll;
    pitches[i] = pitch;
    track.frameAt(s, f);
    rollRate += (w * w * (0.0071 * v * v * f.curvature - roll) - 0.8 * w * rollRate) * FINE;
    pitchRate += (w * w * (0.0033 * a - pitch) - 0.8 * w * pitchRate) * FINE;
    roll += rollRate * FINE;
    pitch += pitchRate * FINE;
    v = Math.max(0, v + a * FINE);
    s += v * FINE;
  }
  const at = (table: Float64Array, t: number): number => {
    const x = Math.min(Math.max(t / FINE, 0), n - 1.001);
    const i = Math.floor(x);
    return table[i]! + (table[i + 1]! - table[i]!) * (x - i);
  };
  const wheelbase = SCRIPT_INFO.wheelbase;

  const place = (t: number, pose: Pose): void => {
    track.frameAt(at(ss, t), f);
    const heading = Math.atan2(-f.tangent[0], -f.tangent[2]) - (script.slide?.(t) ?? 0);
    const tilt = Math.asin(f.tangent[1]) + at(pitches, t);
    const lean = at(rolls, t);
    pose.position[0] = f.position[0] + f.up[0] * RIDE_HEIGHT;
    pose.position[1] = f.position[1] + f.up[1] * RIDE_HEIGHT;
    pose.position[2] = f.position[2] + f.up[2] * RIDE_HEIGHT;
    const sy = Math.sin(heading / 2);
    const cy = Math.cos(heading / 2);
    const sx = Math.sin(tilt / 2);
    const cx = Math.cos(tilt / 2);
    const sz = Math.sin(lean / 2);
    const cz = Math.cos(lean / 2);
    pose.orientation[0] = cy * sx * cz + sy * cx * sz;
    pose.orientation[1] = sy * cx * cz - cy * sx * sz;
    pose.orientation[2] = cy * cx * sz - sy * sx * cz;
    pose.orientation[3] = cy * cx * cz + sy * sx * sz;
  };

  const before: Pose = { position: [0, 0, 0], orientation: [0, 0, 0, 1] };
  const after: Pose = { position: [0, 0, 0], orientation: [0, 0, 0, 1] };

  return {
    duration: script.duration,
    sample(t, vehicle, pose) {
      const h = 0.002;
      const from = Math.max(0, t - h);
      const span = t + h - from;
      place(from, before);
      place(t + h, after);
      for (let i = 0; i < 3; i++) vehicle.velocity[i] = (after.position[i]! - before.position[i]!) / span;
      spin(before, after, span, vehicle.angularVelocity);
      place(t, pose);
      const sNow = at(ss, t);
      const vNow = at(vs, t);
      track.frameAt(sNow, f);
      vehicle.time = t;
      vehicle.s = sNow;
      vehicle.d = 0;
      for (let i = 0; i < 3; i++) vehicle.position[i] = pose.position[i]!;
      for (let i = 0; i < 4; i++) vehicle.orientation[i] = pose.orientation[i]!;
      const slide = script.slide?.(t) ?? 0;
      // Travel direction in the body frame: the nose is turned right by `slide`.
      vehicle.localVelocity[0] = -Math.sin(slide) * vNow;
      vehicle.localVelocity[1] = 0;
      vehicle.localVelocity[2] = -Math.cos(slide) * vNow;
      vehicle.speed = Math.cos(slide) * vNow;
      const along = at(as, t);
      const across = vNow * vNow * f.curvature;
      vehicle.localAcceleration[0] = across * Math.cos(slide) - along * Math.sin(slide);
      vehicle.localAcceleration[1] = 0;
      vehicle.localAcceleration[2] = -along * Math.cos(slide) - across * Math.sin(slide);
      vehicle.engine.rpm = Math.max(SCRIPT_INFO.idleRpm, 2200 + ((vNow * 260) % 4300));
      if (vNow < 1) vehicle.engine.rpm = SCRIPT_INFO.idleRpm;
      vehicle.engine.load = along > 0 ? 0.9 : along < 0 ? -0.6 : 0.2;
      for (let i = 0; i < 4; i++) {
        const wheel = vehicle.wheels[i]!;
        const left = i % 2 === 0;
        const sw = sNow + (i < 2 ? 0.5 : -0.5) * wheelbase;
        const b = script.bump ? script.bump(sw, left) : 0;
        const ahead = script.bump ? script.bump(sw + vNow * h, left) : 0;
        const back = script.bump ? script.bump(sw - vNow * h, left) : 0;
        wheel.compression = 0.08 + b * 0.8;
        wheel.compressionRate = (0.8 * (ahead - back)) / (2 * h);
        wheel.roughness = script.roughness?.(sw) ?? 0;
        wheel.surface = script.kerb?.(sw, left) ? 'kerb' : 'asphalt';
        const line = script.line?.(sw, left) ?? false;
        if (line || script.paint?.(sw, left)) {
          wheel.surface = 'paint';
          // The values of src/track.
          wheel.roughness = line ? 0.9 : 0.12;
        }
      }
    },
  };
}

export function blankFrame(): TrackFrame {
  return {
    s: 0,
    position: [0, 0, 0],
    tangent: [0, 0, -1],
    right: [1, 0, 0],
    up: [0, 1, 0],
    halfWidth: 0,
    leftLimit: 0,
    rightLimit: 0,
    leftBarrier: 'none',
    rightBarrier: 'none',
    curvature: 0,
    grade: 0,
    bank: 0,
  };
}

function spin(a: Pose, b: Pose, dt: number, out: Vec3): void {
  const p = a.orientation;
  const q = b.orientation;
  const sign = p[0] * q[0] + p[1] * q[1] + p[2] * q[2] + p[3] * q[3] < 0 ? -2 / dt : 2 / dt;
  out[0] = sign * (-q[3] * p[0] + q[0] * p[3] - q[1] * p[2] + q[2] * p[1]);
  out[1] = sign * (-q[3] * p[1] + q[0] * p[2] + q[1] * p[3] - q[2] * p[0]);
  out[2] = sign * (-q[3] * p[2] - q[0] * p[1] + q[1] * p[0] + q[2] * p[3]);
}
