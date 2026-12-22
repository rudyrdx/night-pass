/**
 * The camera alone: a grid, road edges, lamp posts and the outline of a cabin,
 * drawn as lines while a scripted car drives. Not part of the game.
 *
 *   demos/camera.html                      live; keys 0-9 set the intensity, mouse looks around
 *   demos/camera.html?sheet=8.0,0.1        twelve stills from t = 8.0 s, 0.1 s apart
 *   demos/camera.html?chart                the whole drive as curves, relative to the car
 *   &intensity=0.5 &mount=dash             any of the above at another intensity, from another mount (C cycles)
 */
import { CAMERA_MOUNTS, type CameraMount, type CameraState, type Controls, type Pose, type Quat, type Vec3 } from '../core/types';
import { createCameraRig } from './index';
import { SCRIPT_INFO, blankFrame, createScriptTrack, createScriptedDrive, createVehicleState } from './scripted';

const DEG = Math.PI / 180;
const query = new URLSearchParams(location.search);
const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
const text = document.querySelector<HTMLElement>('#text')!;
const g = canvas.getContext('2d')!;
canvas.width = innerWidth;
canvas.height = innerHeight;

const track = createScriptTrack([
  { length: 150, curvature: 0 },
  { length: 70, curvature: 1 / 50 },
  { length: 130, curvature: 0 },
  { length: 50, curvature: -1 / 18 },
  { length: 200, curvature: 0 },
  { length: 110, curvature: 1 / 70 },
  { length: 300, curvature: 0 },
]);
const hump = (s: number, from: number, length: number, height: number): number =>
  s > from && s < from + length ? (height / 2) * (1 - Math.cos(((s - from) / length) * 2 * Math.PI)) : 0;
const towards = (target: number, v: number, limit: number): number => Math.max(-limit, Math.min(limit, 4 * (target - v)));
const drive = createScriptedDrive(track, {
  startSpeed: 0,
  duration: 50,
  pedalTime: 0.04,
  accelerate: (t, s, v) =>
    t < 3 ? 0 : s < 90 ? 4 : s < 220 ? towards(19, v, 5) : s < 310 ? 3 : s < 400 ? towards(11, v, 8) : s < 560 ? 3.5 : s < 720 ? towards(23, v, 4) : 1,
  // The tail steps out in the third bend and is caught again.
  slide: (t) => (t > 26 && t < 29 ? 28 * DEG * Math.sin(((t - 26) / 3) * Math.PI) ** 2 : 0),
  roughness: (s) => (s % 60 < 25 ? 0.42 : 0.22),
  bump: (s) => hump(s, 60, 1.2, 0.025) + hump(s, 260, 0.8, 0.03),
  kerb: (s, left) => !left && s > 170 && s < 195,
});

const controls: Controls = { steer: 0, throttle: 0, brake: 0, handbrake: 0, shiftUp: false, shiftDown: false, analog: false };
const vehicle = createVehicleState();
const pose: Pose = { position: [0, 0, 0], orientation: [0, 0, 0, 1] };
const camera: CameraState = {
  position: [0, 0, 0],
  orientation: [0, 0, 0, 1],
  fovY: 1,
  velocity: [0, 0, 0],
  angularVelocity: [0, 0, 0],
  shutter: 1,
  shake: 0,
};
const newRig = () => {
  const made = createCameraRig(SCRIPT_INFO, track, { intensity: Number(query.get('intensity') ?? 0.75) });
  made.setMount((query.get('mount') ?? 'head') as CameraMount);
  return made;
};
let rig = newRig();

const turn = (q: Quat, v: Vec3, inverse: boolean): Vec3 => {
  const k = inverse ? -1 : 1;
  const [x, y, z, w] = [q[0] * k, q[1] * k, q[2] * k, q[3]];
  const tx = 2 * (y * v[2] - z * v[1]);
  const ty = 2 * (z * v[0] - x * v[2]);
  const tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + y * tz - z * ty, v[1] + w * ty + z * tx - x * tz, v[2] + w * tz + x * ty - y * tx];
};
const toCamera = (p: Vec3): Vec3 =>
  turn(camera.orientation, [p[0] - camera.position[0], p[1] - camera.position[1], p[2] - camera.position[2]], true);
const fromCar = (p: Vec3): Vec3 => {
  const r = turn(pose.orientation, p, false);
  return [r[0] + pose.position[0], r[1] + pose.position[1], r[2] + pose.position[2]];
};

/** Draws the scene for the present camera into a rectangle of the canvas. */
function draw(left: number, top: number, width: number, height: number): void {
  const scale = height / 2 / Math.tan(camera.fovY / 2);
  const line = (a: Vec3, b: Vec3): void => {
    let p = toCamera(a);
    let q = toCamera(b);
    const near = -0.05;
    if (p[2] > near && q[2] > near) return;
    if (p[2] > near) [p, q] = [q, p];
    if (q[2] > near) {
      const k = (near - p[2]) / (q[2] - p[2]);
      q = [p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k, near];
    }
    g.moveTo(left + width / 2 - (p[0] / p[2]) * scale, top + height / 2 + (p[1] / p[2]) * scale);
    g.lineTo(left + width / 2 - (q[0] / q[2]) * scale, top + height / 2 + (q[1] / q[2]) * scale);
  };
  const stroke = (colour: string, weight: number, lines: () => void): void => {
    g.beginPath();
    g.strokeStyle = colour;
    g.lineWidth = weight;
    lines();
    g.stroke();
  };
  g.save();
  g.beginPath();
  g.rect(left, top, width, height);
  g.clip();
  g.fillStyle = '#05070a';
  g.fillRect(left, top, width, height);

  const [cx, , cz] = camera.position;
  stroke('#16202a', 1, () => {
    const x0 = Math.round(cx / 5) * 5;
    const z0 = Math.round(cz / 5) * 5;
    for (let i = -100; i <= 100; i += 5) {
      line([x0 + i, 0, z0 - 100], [x0 + i, 0, z0 + 100]);
      line([x0 - 100, 0, z0 + i], [x0 + 100, 0, z0 + i]);
    }
    for (let i = 0; i < 48; i++) {
      const a = (i / 24) * Math.PI;
      const b = ((i + 1) / 24) * Math.PI;
      line([cx + 4000 * Math.cos(a), 0, cz + 4000 * Math.sin(a)], [cx + 4000 * Math.cos(b), 0, cz + 4000 * Math.sin(b)]);
    }
  });
  const at = (s: number, d: number, up = 0): Vec3 => {
    const p = track.toWorld(Math.max(0, Math.min(track.length, s)), d, [0, 0, 0]);
    p[1] += up;
    return p;
  };
  const from = Math.max(0, Math.floor(vehicle.s / 2) * 2 - 4);
  stroke('#c8ccd0', 1.5, () => {
    for (let s = from; s < from + 120; s += 2) for (const d of [-3.75, 3.75]) line(at(s, d), at(s + 2, d));
    for (let s = Math.ceil(from / 9) * 9; s < from + 120; s += 9) line(at(s, 0), at(s + 3, 0));
  });
  stroke('#e09a3c', 2, () => {
    for (let s = Math.ceil(from / 30) * 30; s < from + 200; s += 30) {
      line(at(s, 5), at(s, 5, 6));
      line(at(s, 5, 6), at(s, 3.5, 6));
    }
  });
  // Cabin outline, from the framing table of the visual spec.
  stroke('#5b6b78', 2, () => {
    const box = (points: Vec3[]): void => {
      for (let i = 1; i < points.length; i++) line(fromCar(points[i - 1]!), fromCar(points[i]!));
    };
    box([[-0.68, 0.4, -0.8], [-0.55, 0.72, -0.15], [0.55, 0.72, -0.15], [0.68, 0.4, -0.8], [-0.68, 0.4, -0.8]]);
    box([[-0.7, 0.36, -0.45], [0.7, 0.36, -0.45]]);
    const ring = (x: number, y: number, z: number, r: number, rake: number): void => {
      const points: Vec3[] = [];
      for (let i = 0; i <= 24; i++) {
        const a = (i / 12) * Math.PI;
        points.push([x + r * Math.cos(a), y + r * Math.sin(a) * Math.cos(rake), z - r * Math.sin(a) * Math.sin(rake)]);
      }
      box(points);
    };
    ring(-0.36, 0.28, -0.2, 0.19, 22 * DEG);
    ring(-0.42, 0.33, -0.45, 0.05, 0);
    ring(-0.3, 0.33, -0.45, 0.05, 0);
  });
  g.restore();
}

/** Yaw (+ right), pitch (+ up), roll in degrees and the eye's travel in millimetres, all relative to the car. */
function relative(): number[] {
  const local = (v: Vec3): Vec3 => turn(pose.orientation, turn(camera.orientation, v, false), true);
  const ahead = local([0, 0, -1]);
  const p = turn(
    pose.orientation,
    [camera.position[0] - pose.position[0], camera.position[1] - pose.position[1], camera.position[2] - pose.position[2]],
    true,
  );
  return [
    Math.atan2(ahead[0], -ahead[2]) / DEG,
    Math.asin(ahead[1]) / DEG,
    Math.atan2(local([1, 0, 0])[1], local([0, 1, 0])[1]) / DEG,
    (p[0] - rig.eye[0]) * 1000,
    (p[1] - rig.eye[1]) * 1000,
    (p[2] - rig.eye[2]) * 1000,
  ];
}

function advance(t: number, dt: number): void {
  drive.sample(t, vehicle, pose);
  rig.update(vehicle, pose, controls, dt, camera);
}

function sheet(from: number, gap: number): void {
  const [columns, rows] = [4, 3];
  const width = canvas.width / columns;
  const height = canvas.height / rows;
  let i = 0;
  for (let frame = 0; i < columns * rows; frame++) {
    const t = frame / 72;
    advance(t, 1 / 72);
    if (t + 1e-6 < from + i * gap) continue;
    const [left, top] = [(i % columns) * width, Math.floor(i / columns) * height];
    draw(left + 2, top + 2, width - 4, height - 4);
    g.fillStyle = '#9a9';
    g.fillText(`${t.toFixed(2)} s  s ${vehicle.s.toFixed(0)} m  ${(vehicle.speed * 3.6).toFixed(0)} km/h`, left + 10, top + 18);
    i++;
  }
}

function chart(): void {
  const names = ['yaw, deg', 'pitch, deg', 'roll, deg', 'x, mm', 'y, mm', 'z, mm', 'shake', 'speed, m/s'];
  const spans = [14, 5, 3, 45, 12, 45, 1, 30];
  const history: number[][] = [];
  for (let frame = 0; frame < drive.duration * 72; frame++) {
    advance(frame / 72, 1 / 72);
    history.push([...relative(), camera.shake, vehicle.speed]);
  }
  const row = canvas.height / names.length;
  names.forEach((name, k) => {
    const middle = row * (k + 0.5);
    g.strokeStyle = '#222c33';
    g.beginPath();
    g.moveTo(0, middle);
    g.lineTo(canvas.width, middle);
    g.stroke();
    g.strokeStyle = '#9fc7a8';
    g.beginPath();
    history.forEach((h, i) => g.lineTo((i / history.length) * canvas.width, middle - (h[k]! / spans[k]!) * row * 0.48));
    g.stroke();
    g.fillStyle = '#9a9';
    g.fillText(`${name}  (row is ±${spans[k]})`, 10, row * k + 14);
  });
}

function live(): void {
  let t = 0;
  let last = performance.now();
  addEventListener('mousemove', (e) => rig.look(e.movementX * 0.002, e.movementY * 0.002));
  addEventListener('keydown', (e) => {
    if (e.key >= '0' && e.key <= '9') rig.setIntensity(Number(e.key) / 9);
    if (e.key === 'c') rig.setMount(CAMERA_MOUNTS[(CAMERA_MOUNTS.indexOf(rig.mount) + 1) % CAMERA_MOUNTS.length]!);
  });
  const frame = (now: number): void => {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    t += dt;
    if (t > drive.duration) {
      t = 0;
      rig = newRig();
    }
    advance(t, dt);
    draw(0, 0, canvas.width, canvas.height);
    text.textContent = `${t.toFixed(1)} s   ${(vehicle.speed * 3.6).toFixed(0)} km/h   intensity ${rig.intensity.toFixed(2)}   shake ${camera.shake.toFixed(2)}`;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

const wanted = query.get('sheet');
if (wanted !== null) {
  const [from, gap] = wanted.split(',').map(Number);
  sheet(from || 0, gap || 0.1);
} else if (query.has('chart')) chart();
else live();
