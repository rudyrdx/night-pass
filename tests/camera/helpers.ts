import { createCameraRig, type CameraRigOptions } from '../../src/camera';
import {
  SCRIPT_INFO,
  createScriptTrack,
  createScriptedDrive,
  createVehicleState,
  type DriveScript,
} from '../../src/camera/scripted';
import type { CameraMount, CameraState, Controls, DriveMode, Pose, Quat, Track, Vec3 } from '../../src/core/types';

export const DEG = Math.PI / 180;

export const IDLE: Controls = {
  steer: 0,
  throttle: 0,
  brake: 0,
  handbrake: 0,
  shiftUp: false,
  shiftDown: false,
  analog: false,
};

export const newPose = (): Pose => ({ position: [0, 0, 0], orientation: [0, 0, 0, 1] });

export const newCamera = (): CameraState => ({
  position: [0, 0, 0],
  orientation: [0, 0, 0, 1],
  fovY: 0,
  velocity: [0, 0, 0],
  angularVelocity: [0, 0, 0],
  shutter: 0,
  shake: 0,
});

/**
 * The camera as seen from the car: degrees (yaw + right, pitch + up, roll + top
 * to the left) and millimetres. `heading` and `carHeading` are in the world,
 * degrees, + right, continuous.
 */
export interface View {
  t: number;
  yaw: number;
  pitch: number;
  roll: number;
  x: number;
  y: number;
  z: number;
  fov: number;
  shake: number;
  heading: number;
  carHeading: number;
  /** Roll of the picture against the horizon, degrees. */
  tilt: number;
}

export const MOTION = ['yaw', 'pitch', 'roll', 'x', 'y', 'z'] as const;

export function multiply(a: Quat, b: Quat): Quat {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

export const conjugate = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];

export function rotate(q: Quat, v: Vec3): Vec3 {
  const r = multiply(multiply(q, [v[0], v[1], v[2], 0]), conjugate(q));
  return [r[0], r[1], r[2]];
}

const headingOf = (q: Quat): number => {
  const ahead = rotate(q, [0, 0, -1]);
  return Math.atan2(ahead[0], -ahead[2]) / DEG;
};

export function view(t: number, pose: Pose, camera: CameraState, eye: Readonly<Vec3>): View {
  const back = conjugate(pose.orientation);
  const q = multiply(back, camera.orientation);
  const ahead = rotate(q, [0, 0, -1]);
  const right = rotate(q, [1, 0, 0]);
  const up = rotate(q, [0, 1, 0]);
  const p = rotate(back, [
    camera.position[0] - pose.position[0],
    camera.position[1] - pose.position[1],
    camera.position[2] - pose.position[2],
  ]);
  return {
    t,
    yaw: Math.atan2(ahead[0], -ahead[2]) / DEG,
    pitch: Math.asin(ahead[1]) / DEG,
    roll: Math.atan2(right[1], up[1]) / DEG,
    x: (p[0] - eye[0]) * 1000,
    y: (p[1] - eye[1]) * 1000,
    z: (p[2] - eye[2]) * 1000,
    fov: camera.fovY / DEG,
    shake: camera.shake,
    tilt: Math.asin(rotate(camera.orientation, [1, 0, 0])[1]) / DEG,
    heading: headingOf(camera.orientation),
    carHeading: headingOf(pose.orientation),
  };
}

export interface RunOptions extends CameraRigOptions {
  hz?: number;
  mount?: CameraMount;
  drive?: DriveMode;
  /** Feed the car as the game loop does: 120 Hz steps, with the drawn pose interpolated one step behind. */
  stepped?: boolean;
}

/** Drives the script with the camera on board and returns one view per frame. */
export function run(track: Track, script: DriveScript, options: RunOptions = {}): View[] {
  const hz = options.hz ?? 72;
  const drive = createScriptedDrive(track, script);
  const vehicle = createVehicleState();
  const spare = createVehicleState();
  const scratch = newPose();
  const pose = newPose();
  const camera = newCamera();
  const rig = createCameraRig(SCRIPT_INFO, track, { intensity: 1, ...options });
  if (options.mount) rig.setMount(options.mount);
  const views: View[] = [];
  for (let i = 0; i <= Math.round(script.duration * hz); i++) {
    const t = i / hz;
    if (options.stepped) {
      drive.sample(Math.floor(t * 120 + 1e-6) / 120, vehicle, scratch);
      drive.sample(Math.max(0, t - 1 / 120), spare, pose);
    } else {
      drive.sample(t, vehicle, pose);
    }
    rig.update(vehicle, pose, IDLE, 1 / hz, camera, options.drive);
    const v = view(t, pose, camera, rig.eye);
    const last = views[views.length - 1];
    if (last) {
      v.heading = unwrap(v.heading, last.heading);
      v.carHeading = unwrap(v.carHeading, last.carHeading);
    }
    views.push(v);
  }
  return views;
}

const unwrap = (angle: number, near: number): number => angle - 360 * Math.round((angle - near) / 360);

/** Largest difference between two runs at the moments both have a frame. */
export function worstGap(a: View[], b: View[], key: keyof View, from = 0): number {
  const byTime = new Map(b.map((v) => [Math.round(v.t * 720), v]));
  let worst = 0;
  let matches = 0;
  for (const v of a) {
    const other = byTime.get(Math.round(v.t * 720));
    if (!other || v.t < from) continue;
    matches++;
    worst = Math.max(worst, Math.abs(v[key] - other[key]));
  }
  if (matches < 10) throw new Error('the two runs share no frame times');
  return worst;
}

export function largestStep(views: View[], key: keyof View): number {
  let worst = 0;
  for (let i = 1; i < views.length; i++) worst = Math.max(worst, Math.abs(views[i]![key] - views[i - 1]![key]));
  return worst;
}

export const range = (views: View[], key: keyof View): [number, number] => [
  Math.min(...views.map((v) => v[key])),
  Math.max(...views.map((v) => v[key])),
];

export const minus = (a: View[], b: View[], key: keyof View): number[] => a.map((v, i) => v[key] - b[i]![key]);

export const longStraight = createScriptTrack([{ length: 1500, curvature: 0 }]);

/** 150 m straight, a right-hander of 50 m radius, straight, a left hairpin of 18 m radius, straight. */
export const twoBends = createScriptTrack([
  { length: 150, curvature: 0 },
  { length: 70, curvature: 1 / 50 },
  { length: 130, curvature: 0 },
  { length: 50, curvature: -1 / 18 },
  { length: 300, curvature: 0 },
]);

/** Smooth hump of the given height and length starting at s = from. */
export const hump = (s: number, from: number, length: number, height: number): number =>
  s > from && s < from + length ? (height / 2) * (1 - Math.cos(((s - from) / length) * 2 * Math.PI)) : 0;

/** A foot on the pedals: works towards `target` m/s, no harder than `limit` m/s². */
const towards = (target: number, v: number, limit: number): number =>
  Math.max(-limit, Math.min(limit, 4 * (target - v)));

/** A lively but ordinary lap section: bends, braking, patched asphalt, bumps, a kerb. */
export const ordinary: DriveScript = {
  startSpeed: 21,
  duration: 24,
  pedalTime: 0.04,
  accelerate: (_t, s, v) =>
    s < 90 ? 2 : s < 220 ? towards(19, v, 4) : s < 310 ? 2.5 : s < 400 ? towards(11, v, 8) : 2.5,
  roughness: (s) => (s % 60 < 25 ? 0.42 : 0.22),
  bump: (s) => hump(s, 60, 1.2, 0.025) + hump(s, 260, 0.8, 0.03),
  kerb: (s, left) => !left && s > 170 && s < 195,
};

/** Runs into a wall: 7 m/s lost in 30 ms. */
export const crash: DriveScript = {
  startSpeed: 20,
  duration: 4,
  accelerate: (t) => (t > 2 && t < 2.03 ? -233 : 0),
};
