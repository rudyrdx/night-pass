/**
 * The game without pictures: a map of the course seen from above, the car, the
 * ghost and the clock. Add ?autopilot to let it drive itself.
 */
import { createStubCameraRig } from '../core/stubs/camera';
import { createStubSim } from '../core/stubs/sim';
import { createStubTrack } from '../core/stubs/track';
import type { Pose, Track, Vec3, VehicleInfo, VehicleSim } from '../core/types';
import { headingOf } from '../core/math';
import { createInput } from '../input';
import type { CameraRig } from './api';
import { Autopilot } from './autopilot';
import { createGame } from './index';
import { newTrackFrame } from './maths';

const loaders = import.meta.glob(['../track/index.ts', '../sim/index.ts', '../camera/index.ts']);
async function load<T>(module: string, name: string, fallback: T): Promise<T> {
  try {
    return ((await loaders[`../${module}/index.ts`]!()) as Record<string, T>)[name] ?? fallback;
  } catch (error) {
    console.warn(`Using the stand-in for ${module}`, error);
    return fallback;
  }
}

const createTrack = await load<() => Track>('track', 'createTrack', createStubTrack);
const createSim = await load<(track: Track) => VehicleSim>('sim', 'createVehicleSim', createStubSim);
const createCamera = await load<(info: VehicleInfo, track: Track) => CameraRig>(
  'camera',
  'createCameraRig',
  createStubCameraRig,
);

const track = createTrack();
const sim = createSim(track);
const game = createGame({
  track,
  sim,
  input: createInput(window),
  camera: createCamera(sim.info, track),
});
const { line } = new Autopilot(track, sim.info);

const canvas = document.querySelector('canvas')!;
const text = document.querySelector('pre')!;
const pen = canvas.getContext('2d')!;
let last = '';

/** The driving line, coloured by planned speed: red is slow, green is fast. */
const points: { x: number; z: number; colour: string }[] = [];
const box = { x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity };
for (let i = 0; i < line.count; i++) {
  const p: Vec3 = [0, 0, 0];
  track.toWorld(i * line.step, line.offset[i]!, p);
  points.push({ x: p[0], z: p[2], colour: `hsl(${Math.min(130, line.speed[i]! * 3)} 80% 50%)` });
  box.x0 = Math.min(box.x0, p[0]);
  box.x1 = Math.max(box.x1, p[0]);
  box.z0 = Math.min(box.z0, p[2]);
  box.z1 = Math.max(box.z1, p[2]);
}

const clock = (t: number | null) =>
  t === null ? '--:--.---' : `${Math.floor(t / 60)}:${(t % 60).toFixed(3).padStart(6, '0')}`;
const signed = (t: number | null) => (t === null ? '' : (t < 0 ? '' : '+') + t.toFixed(2));

function drawMap(): void {
  const { innerWidth: w, innerHeight: h, devicePixelRatio: dpr } = window;
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
    canvas.width = w * dpr;
    canvas.height = h * dpr;
  }
  // The whole course on the left, the surroundings of the car on the right.
  pen.setTransform(dpr, 0, 0, dpr, 0, 0);
  pen.clearRect(0, 0, w, h);
  const all = Math.min((w * 0.5 - 60) / (box.x1 - box.x0), (h - 260) / (box.z1 - box.z0));
  plot(w * 0.27, h * 0.58, all, (box.x0 + box.x1) / 2, (box.z0 + box.z1) / 2, 3);
  pen.save();
  pen.beginPath();
  pen.rect(w * 0.55, 40, w * 0.43, h - 80);
  pen.clip();
  const [x, , z] = game.frame.pose.position;
  plot(w * 0.765, h * 0.5, 7, x, z, 2);
  pen.restore();
  pen.strokeStyle = '#333a40';
  pen.strokeRect(w * 0.55, 40, w * 0.43, h - 80);
}

function plot(cx: number, cy: number, scale: number, x: number, z: number, width: number): void {
  const px = (v: number) => cx + (v - x) * scale;
  const pz = (v: number) => cy + (v - z) * scale;
  if (scale > 2) {
    pen.strokeStyle = '#4a5258';
    pen.lineWidth = 1.5;
    for (const side of [-1, 1]) {
      pen.beginPath();
      for (let s = -140; s <= 140; s += 2) {
        const f = track.frameAt(wrap(sim.state.s + s), edge);
        const d = side * f.halfWidth;
        pen.lineTo(px(f.position[0] + f.right[0] * d), pz(f.position[2] + f.right[2] * d));
      }
      pen.stroke();
    }
  }
  pen.lineWidth = width;
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    pen.strokeStyle = a.colour;
    pen.beginPath();
    pen.moveTo(px(a.x), pz(a.z));
    pen.lineTo(px(b.x), pz(b.z));
    pen.stroke();
  }
  const car = (pose: Pose, colour: string) => {
    pen.save();
    pen.translate(px(pose.position[0]), pz(pose.position[2]));
    pen.rotate(-headingOf(pose.orientation));
    pen.fillStyle = colour;
    const long = Math.max(12, 4.3 * scale);
    const wide = Math.max(7, 1.65 * scale);
    pen.fillRect(-wide / 2, -long / 2, wide, long);
    pen.fillStyle = '#101214';
    pen.fillRect(-wide / 2 + 1, -long / 2 + long * 0.2, wide - 2, long * 0.12);
    pen.restore();
  };
  if (game.ghost.visible) car(game.ghost.pose, game.ghost.brake > 0.1 ? '#ff3b30' : '#8a2020');
  car(game.frame.pose, '#f4f6f8');
}

const edge = newTrackFrame();
const wrap = (s: number) => ((s % track.length) + track.length) % track.length;

function write(): void {
  const { lap, best, driver, frame } = game;
  const { vehicle, env } = frame;
  text.textContent = [
    `REC ${String(lap.clip).padStart(4, '0')}   ${driver}${game.paused ? '   PAUSED' : ''}`,
    `lap ${lap.number}   ${clock(lap.time)}  ${signed(lap.delta)}${lap.valid ? '' : '  does not count'}`,
    `splits  ${lap.splits.map(clock).join('  ')}`,
    `best    ${clock(best.lap)}   sectors ${best.sectors.map(clock).join('  ')}`,
    `targets ${game.targets.map((t) => `${t.name} ${clock(t.time)}`).join('  ')}`,
    `${(vehicle.speed * 3.6).toFixed(0).padStart(3)} km/h  gear ${vehicle.gear}  ${vehicle.engine.rpm.toFixed(0)} rpm  s ${vehicle.s.toFixed(0)}  d ${vehicle.d.toFixed(2)}`,
    `rain ${env.rain.toFixed(2)}  enclosed ${env.enclosed.toFixed(2)}  wiper ${'|'.padStart(1 + Math.round(env.wiper * 20)).padEnd(21)}`,
    last,
  ].join('\n');
}

game.onEvent((e) => {
  if (e.type !== 'cut') last = JSON.stringify(e, (_, v) => (typeof v === 'number' ? +v.toFixed(3) : v));
});
game.onFrame(() => {
  drawMap();
  write();
});
window.addEventListener('keydown', (e) => {
  if (e.code === 'KeyO') game.setAutopilot(game.driver !== 'autopilot');
});
window.addEventListener('resize', drawMap);

game.run();
if (new URLSearchParams(location.search).has('autopilot')) game.setAutopilot(true);
else game.start();
