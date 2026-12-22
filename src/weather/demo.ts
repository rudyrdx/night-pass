/**
 * Weather on its own: a dark wet road, two sodium lamps, headlights, a tunnel.
 *
 * URL: speed (km/h), rain, mist, lane start (s), t = stop after so many seconds
 * (then window.__ready is true), wiper = 0 off, or a fixed cycle, ui=0, look (rad),
 * start (seconds before the first wiper stroke), high (0..1 main beam),
 * slip (rad, car points left of its path), lat (m/s2, + in a right-hand bend),
 * mount (head, dash, bumper),
 * puddle (s of a deep puddle), side (-1 left wheel, 1 right, 0 both).
 */
import { computeHeadlights, createHeadlightState } from '../core/headlights';
import { CAMERA_MOUNTS, type CameraMount, type FrameContext, type Vec3, type VehicleInfo } from '../core/types';
import { DRIVER_EYE } from '../car/layout';
import { createLighting } from '../lighting/index';
import { createRenderer, neutralFrame } from '../render/index';
import { buildCabinStandIn, buildStage, demoTrack, TUNNEL } from './demo-stage';
import { createWeather } from './index';

const q = new URLSearchParams(location.search);
const num = (key: string, fallback: number): number => Number(q.get(key) ?? fallback);
const knobs = { speed: num('speed', 60), rain: num('rain', 0.5), mist: num('mist', 0.15), wiper: num('wiper', 1), look: num('look', 0), high: num('high', 0), slip: num('slip', 0), lateral: num('lat', 0), exposure: num('ev', 2) };
/** A puddle 12 m long at this s, under the left (-1), right (1) or both (0) front wheels. */
const puddle = { s: num('puddle', -100), side: num('side', 0) };
/** Seconds before the first wiper stroke. */
const wipersFrom = num('start', 1);
/** Camera mounts in the body frame: the driver's head, a dashcam behind the glass, the front bumper. */
const MOUNTS: Record<CameraMount, Vec3> = { head: DRIVER_EYE, dash: [0, 0.72, -0.5], bumper: [0, 0.05, -2.2] };
const mount = CAMERA_MOUNTS.find((m) => m === q.get('mount')) ?? 'head';
const eye = MOUNTS[mount];
const stopAt = q.has('t') ? num('t', 10) : Infinity;

const info = {
  name: 'demo', mass: 1050, wheelbase: 2.55, trackFront: 1.42, trackRear: 1.42, wheelRadius: 0.3,
  wheelPositions: [[-0.71, -0.2, -1.25], [0.71, -0.2, -1.25], [-0.71, -0.2, 1.3], [0.71, -0.2, 1.3]],
  bodyHalfExtents: [0.83, 0.55, 2.15], cylinders: 4, idleRpm: 850, peakTorqueRpm: 3800, peakPowerRpm: 5800, limiterRpm: 6800,
  gearRatios: [3.6, 2.1, 1.4, 1, 0.8], reverseRatio: 3.4, finalDrive: 3.9, maxSteeringWheelAngle: 7,
} as VehicleInfo;

const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
const track = demoTrack();
const renderer = await createRenderer(canvas, { exposure: 1 / (1.2 * 2 ** knobs.exposure) });
const lighting = await createLighting({ track, geometry: track.buildGeometry(), info });
const weather = await createWeather({ track, nodes: renderer.nodes });

const frame: FrameContext = neutralFrame();
frame.headlights = createHeadlightState();
let s = num('s', 20);

const cabin = buildCabinStandIn();
renderer.add(lighting);
renderer.add({ root: buildStage(track), update: () => {}, dispose: () => {} });
renderer.add({ root: cabin, update: () => {}, dispose: () => {} });
weather.install(renderer);

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const SWEEP = 1.33;
let time = 0;

function advance(dt: number): void {
  time += dt;
  const v = knobs.speed / 3.6;
  s += v * dt;
  if (s > 1500) s = 20;
  const { vehicle, pose, camera, env } = frame;
  frame.dt = dt;
  vehicle.speed = v;
  vehicle.s = s;
  vehicle.velocity[2] = -v;
  // In a slide the car points `slip` radians to the left of where it travels.
  const yaw = knobs.slip;
  vehicle.localVelocity[0] = v * Math.sin(yaw);
  vehicle.localVelocity[2] = -v * Math.cos(yaw);
  vehicle.localAcceleration[0] = knobs.lateral;
  pose.orientation[1] = Math.sin(yaw / 2);
  pose.orientation[3] = Math.cos(yaw / 2);
  const bump = Math.sin(time * 23) * 0.0012 * Math.min(1, v / 10);
  pose.position[1] = 0.5 + bump;
  pose.position[2] = -s;
  pose.position[0] = 1.6;
  camera.position[0] = pose.position[0] + eye[0] * Math.cos(yaw) + eye[2] * Math.sin(yaw);
  camera.position[1] = 0.5 + eye[1] + bump * 0.4;
  camera.position[2] = -s + eye[2] * Math.cos(yaw) - eye[0] * Math.sin(yaw);
  camera.velocity[2] = -v;
  camera.fovY = (64 * Math.PI) / 180;
  camera.shutter = 1;
  // 3 degrees down, plus the look angle.
  const p = -0.052 / 2;
  const y = (knobs.look + yaw) / 2;
  camera.orientation[0] = Math.sin(p) * Math.cos(y);
  camera.orientation[1] = Math.cos(p) * Math.sin(y);
  camera.orientation[2] = -Math.sin(p) * Math.sin(y);
  camera.orientation[3] = Math.cos(p) * Math.cos(y);
  env.time = time;
  env.mist = knobs.mist;
  env.enclosed = smooth(TUNNEL[0] - 4, TUNNEL[0] + 14, s) * (1 - smooth(TUNNEL[1] - 14, TUNNEL[1] + 4, s));
  env.rain = knobs.rain * (1 - env.enclosed);
  // The engine starts, then the wipers: `start` seconds of undisturbed rain first.
  const running = time > wipersFrom;
  const phase = running ? ((time - wipersFrom) % SWEEP) / SWEEP : 0;
  env.wiper = knobs.wiper > 0 ? 0.5 - 0.5 * Math.cos(2 * Math.PI * phase) : 0;
  env.wiperDirection = knobs.wiper > 0 ? (phase < 0.5 ? 1 : -1) : 0;
  const wet = s > puddle.s && s < puddle.s + 12 ? 1 : 0.4;
  vehicle.wheels[0].wetness = puddle.side <= 0 ? wet : 0.4;
  vehicle.wheels[1].wetness = puddle.side >= 0 ? wet : 0.4;
  frame.headlights!.highBeam = knobs.high;
  computeHeadlights(pose, info, frame.headlights!);
  camera.mount = mount;
  cabin.visible = mount !== 'bumper';
  cabin.position.fromArray(pose.position);
  cabin.quaternion.fromArray(pose.orientation);
  lighting.update(frame);
  weather.module.update(frame);
}

advance(1 / 72);
await renderer.warmup(frame);

const w = window as unknown as Record<string, unknown>;
w.weather = weather;
w.renderer = renderer;
w.knobs = knobs;
w.stats = () => ({ ...renderer.stats(), ...weather.stats(), time, s });

const panel = document.querySelector<HTMLElement>('#panel')!;
if (q.get('ui') === '0' || stopAt < Infinity) panel.classList.add('off');
for (const [key, min, max] of [['speed', 0, 180], ['rain', 0, 1], ['mist', 0, 1], ['look', -1.6, 1.6], ['high', 0, 1], ['slip', -0.8, 0.8], ['lateral', -9, 9]] as const) {
  const row = document.createElement('div');
  const input = document.createElement('input');
  input.type = 'range';
  input.min = String(min);
  input.max = String(max);
  input.step = 'any';
  input.value = String(knobs[key]);
  const label = document.createElement('span');
  const show = () => (label.textContent = ` ${key} ${knobs[key].toFixed(2)}`);
  input.oninput = () => {
    knobs[key] = Number(input.value);
    show();
  };
  show();
  row.append(input, label);
  panel.append(row);
}

let last = performance.now();
function loop(now: number): void {
  if (stopAt < Infinity) {
    // Fixed steps, several per refresh: the same picture every time.
    for (let i = 0; i < 3 && time < stopAt; i++) {
      advance(1 / 72);
      renderer.render(frame);
    }
    if (time >= stopAt) {
      w.__ready = true;
      return;
    }
  } else {
    const dt = Math.min(0.05, (now - last) / 1000);
    advance(dt);
    renderer.render(frame);
  }
  last = now;
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);
