/**
 * Stand-alone demo of the cabin: demos/car.html
 *
 *   ?view=ahead|left|dials|right|mirror|up|back|console|wheel   where the head looks
 *   (no t)          starts with the ignition sequence: standby 2 s, starter 0.7 s, idle, then drives off
 *   ?seq=2.3        start at this moment of that sequence   ?t=4.2  start this long after driving off
 *   &freeze=1       hold that moment
 *   ?exposure=1     brightness   ?fov=58   vertical field of view, degrees
 *   ?ghost=40        the best lap this many metres behind, as headlamps in the mirror (closes in when not frozen)
 *   ?tunnel=1  inside a tunnel   ?tunnel=60  left one this many metres ago
 *   ?mount=dash|bumper   the other two camera mounts
 *   ?brake=1  ?tc  ?kmh=115  ?tape=3  ?music=0   force one thing to look at it
 *   ?scale=0.75     render below canvas size (no temporal upscale here: a worst case for the dials)
 *
 * The road, the lamps and the drive are stand-ins; the headlight pattern is the real one.
 */
import {
  ACESFilmicToneMapping, AgXToneMapping, Color, DoubleSide, Mesh, MeshBasicNodeMaterial, PerspectiveCamera, PlaneGeometry, Quaternion, RenderPipeline, Scene,
  Vector3, WebGPURenderer, InstancedMesh, SphereGeometry, Matrix4, BoxGeometry,
} from 'three/webgpu';
import { exp, float, Fn, mix, mx_noise_float, pass, positionLocal, positionWorld, smoothstep, uniform, vec3, cameraPosition } from 'three/tsl';
import { bloom } from 'three/examples/jsm/tsl/display/BloomNode.js';
import type { CameraMount, FrameContext, LightInstance, Track, TrackFrame, Vec3, VehicleInfo, WheelState } from '../core/types';
import { computeHeadlights, createHeadlightState } from '../core/headlights';
import { headlightDirection, headlightIlluminance, headlights, poseHeadlights } from '../lighting/shared';
import { createCameraRig } from '../camera';
import { createCabin, DASHCAM_MOUNT, DRIVER_EYE } from './index';


type N = any;
const arg = new URLSearchParams(location.search);
const num = (k: string, d: number): number => (arg.has(k) ? Number(arg.get(k)) : d);

const info: VehicleInfo = {
  name: 'demo', mass: 1050, wheelbase: 2.55, trackFront: 1.42, trackRear: 1.42, wheelRadius: 0.3,
  wheelPositions: [[-0.71, -0.2, -1.22], [0.71, -0.2, -1.22], [-0.71, -0.2, 1.33], [0.71, -0.2, 1.33]],
  bodyHalfExtents: [0.83, 0.44, 2.15], cylinders: 4, idleRpm: 850, peakTorqueRpm: 4200, peakPowerRpm: 6000, limiterRpm: 6800,
  gearRatios: [3.7, 2.05, 1.38, 1.0, 0.82], reverseRatio: 3.6, finalDrive: 4.1, maxSteeringWheelAngle: 8,
};

const canvas = document.getElementById('c') as HTMLCanvasElement;
const renderer = new WebGPURenderer({ canvas, antialias: true });
await renderer.init();
renderer.highPrecision = true;
renderer.toneMapping = arg.get('tone') === 'aces' ? ACESFilmicToneMapping : AgXToneMapping;
renderer.toneMappingExposure = num('exposure', 0.16);
const scale = num('scale', 1);
renderer.setPixelRatio(scale);
renderer.setSize(innerWidth, innerHeight, false);

const scene = new Scene();
scene.background = new Color(0.0009, 0.001, 0.0014);
const cam = new PerspectiveCamera(num('fov', 58.7), innerWidth / innerHeight, 0.05, 3000);

// ---- lamps, road, rail ------------------------------------------------------
const SPACING = 32;
/** Four lamps, then five dark gaps: shows both a lit stretch and headlights only. */
const lit = (i: number): boolean => ((i % 9) + 9) % 9 < 4;
const lamps: LightInstance[] = [];
for (let i = -6; i < 200; i++) lamps.push({ kind: 'street', position: [i % 2 ? 5 : -5, 7.5, -i * SPACING - 12], color: [1, 0.46, 0.1], intensity: lit(i) ? 2600 : 0, s: 0 });

const carZ = uniform(0) as N;
const lampLight = (p: N): N => {
  // Nearest lamps of an endless row, evaluated analytically.
  const k = p.z.negate().sub(12).div(SPACING).round();
  const sum = vec3(0).toVar();
  for (const o of [-1, 0, 1]) {
    const i = k.add(o);
    const odd = i.mul(0.5).fract().greaterThan(0.25).select(float(5), float(-5));
    const on = i.div(9).fract().lessThan(3.5 / 9).select(float(1), float(0));
    const lp = vec3(odd, 7.5, i.mul(-SPACING).sub(12));
    const to = lp.sub(p);
    const d2 = to.dot(to);
    sum.addAssign(vec3(1, 0.46, 0.1).mul(on.mul(2600).div(d2).mul(to.y.div(d2.sqrt()).max(0))));
  }
  return sum;
};
const fog = (c: N): N => {
  const d = positionWorld.sub(cameraPosition).length();
  return mix(vec3(0.012, 0.011, 0.01), c, exp(d.mul(-0.012)));
};
const roadMat = new MeshBasicNodeMaterial();
roadMat.colorNode = Fn(() => {
  const p = positionWorld as N;
  const n = mx_noise_float(p.xz.mul(1.7)).mul(0.5).add(mx_noise_float(p.xz.mul(vec3(9, 7, 0).xy)).mul(0.35)).add(mx_noise_float(p.xz.mul(41)).mul(0.4)).toVar();
  const wet = smoothstep(-0.1, 0.5, mx_noise_float(p.xz.mul(vec3(0.5, 0.12, 0).xy)));
  const line = smoothstep(0.075, 0.06, p.x.abs().sub(3.1).abs()).add(smoothstep(0.075, 0.06, p.x.abs()).mul(smoothstep(0.32, 0.34, p.z.div(9).fract())));
  const albedo = mix(float(0.05).add(n.mul(0.03)), float(0.4), line.clamp(0, 1)).mul(mix(float(1), float(0.45), wet)).max(0.004);
  const E = headlightIlluminance(p) as N;
  const spread = (headlightDirection(p) as N).y.mul(0.8).add(0.14);
  return fog(E.mul(spread).add(lampLight(p).mul(1.3)).mul(albedo).div(Math.PI));
})() as N;
const road = new Mesh(new PlaneGeometry(60, 900).rotateX(-Math.PI / 2), roadMat);
scene.add(road);
const railMat = new MeshBasicNodeMaterial();
railMat.side = DoubleSide;
railMat.colorNode = Fn(() => {
  const p = positionWorld as N;
  const rib = p.y.sub(0.62).mul(38).sin().mul(0.3).add(0.6);
  return fog((headlightIlluminance(p) as N).mul(0.35).add(lampLight(p).mul(0.6)).mul(rib).mul(0.3).div(Math.PI));
})() as N;
for (const x of [-4.6, 4.6]) {
  const rail = new Mesh(new BoxGeometry(0.04, 0.3, 900), railMat);
  rail.position.set(x, 0.62, 0);
  scene.add(rail);
  rail.onBeforeRender = () => undefined;
  rail.userData.rail = true;
}
const lampMat = new MeshBasicNodeMaterial();
lampMat.colorNode = vec3(1, 0.5, 0.13).mul(2500) as N;
const bulbs = new InstancedMesh(new SphereGeometry(0.13, 12, 8), lampMat, lamps.length);
const postMat = new MeshBasicNodeMaterial();
postMat.colorNode = Fn(() => fog(lampLight(positionWorld).mul(0.02).add((headlightIlluminance(positionWorld) as N).mul(0.05))))() as N;
const posts = new InstancedMesh(new BoxGeometry(0.12, 7, 0.12), postMat, lamps.length);
const im = new Matrix4();
lamps.forEach((l, i) => {
  const k = l.intensity > 0 ? 1 : 0;
  bulbs.setMatrixAt(i, im.makeScale(k, k, k).setPosition(...l.position));
  posts.setMatrixAt(i, im.makeScale(k, 1.08, k).setPosition(l.position[0] + Math.sign(l.position[0]) * 1.2, 3.7, l.position[2]));
});
bulbs.frustumCulled = posts.frustumCulled = false;
scene.add(bulbs, posts);
void positionLocal;

// ---- the cabin ----------------------------------------------------------------
const cabin = await createCabin({ info, lamps });
scene.add(cabin.root);

const wheelState = (): WheelState => ({
  position: [0, 0, 0], contact: [0, 0, 0], grounded: true, compression: 0.1, compressionRate: 0, angularVelocity: 0, rotation: 0, steerAngle: 0, slipRatio: 0,
  slipAngle: 0, load: 2600, fx: 0, fy: 0, slide: 0, slideSpeed: 0, surface: 'asphalt', roughness: 0.3, wetness: 0.5,
});
const frame: FrameContext = {
  dt: 1 / 60,
  vehicle: {
    time: 0, position: [0, 0, 0], orientation: [0, 0, 0, 1], velocity: [0, 0, 0], angularVelocity: [0, 0, 0], localVelocity: [0, 0, 0], speed: 0,
    localAcceleration: [0, 0, 0], engine: { rpm: 900, throttle: 0, load: 0, torque: 0, limiter: false, running: true }, gear: 3, shifting: false, clutch: 1,
    steeringWheelAngle: 0, steerInput: 0, brake: 0, handbrake: 0, absActive: false, tcActive: false,
    wheels: [wheelState(), wheelState(), wheelState(), wheelState()], s: 0, d: 0, onRoad: true, scrape: 0, scrapeBarrier: 'none',
  },
  pose: { position: [0, 0.5, 0], orientation: [0, 0, 0, 1] },
  camera: { position: [0, 0, 0], orientation: [0, 0, 0, 1], fovY: 1, velocity: [0, 0, 0], angularVelocity: [0, 0, 0], shutter: 0.5, shake: 0 },
  env: { rain: num('rain', 0.4), mist: 0.35, enclosed: num('enclosed', 0), wiper: 0, wiperDirection: 0, time: 0 },
  ghost: { visible: arg.has('ghost'), pose: { position: [0, 0.5, 0], orientation: [0, 0, 0, 1] }, brake: 0 },
  ignition: { state: 'running', time: 60 },
  headlights: createHeadlightState(),
  controls: { steer: 0, throttle: 0, brake: 0, handbrake: 0, shiftUp: false, shiftDown: false, analog: false },
};

const VIEWS: Record<string, [number, number, number?]> = {
  // On top of what the camera module does: yaw (+ left), pitch (+ up), field of view factor.
  ahead: [0, 0], left: [0.7, -0.06], dials: [0, -0.4, 0.62], right: [-0.75, -0.04], mirror: [-0.62, 0.13, 0.55], up: [-0.3, 0.5], back: [2.6, 0.03], console: [-0.55, -0.48, 0.7],
  wheel: [0, -0.6], door: [0.6, -0.17, 0.4],
};
const view = VIEWS[arg.get('view') ?? 'ahead'] ?? VIEWS.ahead!;

const q = new Quaternion(), qh = new Quaternion(), X = new Vector3(1, 0, 0), Y = new Vector3(0, 1, 0), Z = new Vector3(0, 0, 1);
const freeze = arg.has('freeze');
/** ?mount=head|dash|bumper */
const MOUNTS: Record<string, Vec3> = { head: DRIVER_EYE, dash: DASHCAM_MOUNT, bumper: [0, -0.02, -2.2] };

// A flat straight, as far as the camera module can tell.
const flat = {
  id: 'flat', name: 'flat', length: 100000, closed: false, gridS: 0, startS: 0, finishS: 100000, sectorS: [], zones: [],
  frameAt: (s: number, out: TrackFrame): TrackFrame => {
    out.s = s;
    out.position[0] = out.position[1] = 0;
    out.position[2] = -s;
    return out;
  },
} as unknown as Track;
const mountName = (arg.get('mount') ?? 'head') as CameraMount;
const mount = MOUNTS[mountName] ?? DRIVER_EYE;
const rig = createCameraRig(info, flat, {
  framing: { eyeOffset: [mount[0] - DRIVER_EYE[0], mount[1] - DRIVER_EYE[1], mount[2] - DRIVER_EYE[2]] },
  ...(arg.has('still') ? { intensity: 0 } : {}),
});
const V0 = num('speed', 21);

/** Seconds of standby, of cranking, and of idling before the car moves off. */
const STANDBY = 2, CRANK = 0.7, IDLE = 1.6;
const OFF = STANDBY + CRANK + IDLE;
let pz = 0;
/** With ?tunnel=N: how far down the road the tunnel ends, so that it lies N metres behind at the frozen moment. */
let tunnelExit = 0;

function drive(clock: number, dt: number): void {
  const v = frame.vehicle;
  const ign = frame.ignition!;
  ign.state = clock < STANDBY ? 'standby' : clock < STANDBY + CRANK ? 'cranking' : 'running';
  ign.time = clock - (ign.state === 'standby' ? 0 : ign.state === 'cranking' ? STANDBY : STANDBY + CRANK);
  v.engine.running = ign.state === 'running';
  const t = Math.max(0, clock - OFF);
  const go = Math.min(1, t / 4);
  const steer = go * (0.55 * Math.sin(t * 0.9) + 0.25 * Math.sin(t * 2.3 + 1));
  const speed = go * (V0 + 5 * Math.sin(t * 0.35));
  v.time = frame.env.time = clock;
  frame.dt = dt;
  v.speed = arg.has('kmh') && t > 0 ? num('kmh', 0) / 3.6 : speed;
  v.steeringWheelAngle = num('steer', steer * 1.1);
  v.localAcceleration[0] = steer * 7;
  v.localAcceleration[1] = go * 0.8 * Math.sin(t * 13);
  v.localAcceleration[2] = t > 0 && t < 4 ? -4.5 : go * -5 * 0.35 * Math.cos(t * 0.35);
  // Second and third gear, changing every few seconds.
  const phase = (t % 7) / 7;
  v.gear = phase < 0.5 ? 2 : 3;
  v.shifting = Math.abs(phase - 0.5) < 0.02 || phase < 0.02;
  v.engine.rpm = arg.has('rpm') ? num('rpm', 0) : !v.engine.running ? 0 : t === 0 ? 870 : 900 * (1 - go) + 60 * (speed / (2 * Math.PI * info.wheelRadius)) * info.finalDrive * info.gearRatios[v.gear - 1]!;
  v.handbrake = num('handbrake', 0);
  v.absActive = arg.has('abs');
  v.tcActive = arg.has('tc') || (t % 9 > 4 && t % 9 < 4.9);
  v.brake = arg.has('brake') ? num('brake', 0) : t > 0 && t % 9 > 7.6 ? 0.8 : 0;
  Object.assign(frame, { music: { playing: arg.get('music') !== '0', track: num('tape', 1 + Math.floor(clock / 12)) - 1, count: 12 } });
  // A tunnel comes by every so often, for the mirrors only (the demo road has none).
  const inTunnel = arg.has('tunnel') ? num('tunnel', 0) <= 1 || -pz < tunnelExit : false;
  frame.env.enclosed = inTunnel ? 1 : num('enclosed', 0);
  if (arg.has('tunnel')) v.d = 1.5;
  const w = arg.has('wiper') ? num('wiper', 0) : t === 0 ? 0 : 0.5 - 0.5 * Math.cos(Math.min(1, (t % 2.4) / 1.5) * 2 * Math.PI);
  frame.env.wiper = w;
  pz -= v.speed * dt;
  const roll = steer * 0.03, pitch = 0.006 * Math.sin(t * 5);
  q.setFromAxisAngle(Z, roll).multiply(qh.setFromAxisAngle(X, pitch));
  frame.pose.position[0] = 1.5 + 0.4 * Math.sin(t * 0.9 - 0.6);
  frame.pose.position[1] = 0.5 + 0.008 * Math.sin(t * 9);
  frame.pose.position[2] = pz;
  frame.pose.orientation[0] = q.x;
  frame.pose.orientation[1] = q.y;
  frame.pose.orientation[2] = q.z;
  frame.pose.orientation[3] = q.w;
  // The best lap, somewhere behind; its lead over us shrinks and grows.
  const gap = num('ghost', 40) * (freeze ? 1 : 0.55 + 0.45 * Math.cos(t * 0.3));
  const g = frame.ghost!.pose;
  g.position[0] = 1.5 + 0.5 * Math.sin(t * 0.7);
  g.position[1] = 0.5;
  g.position[2] = pz + gap;
  // Head: the real camera module, then the glance this picture asks for.
  v.s = -pz;
  v.position[0] = frame.pose.position[0];
  v.position[1] = frame.pose.position[1];
  v.position[2] = pz;
  v.velocity[2] = -v.speed;
  v.localVelocity[2] = -v.speed;
  for (let i = 0; i < 4; i++) v.orientation[i] = frame.pose.orientation[i]!;
  frame.camera.mount = mountName;
  const c = rig.update(v, frame.pose, frame.controls, Math.max(dt, 1e-4), frame.camera);
  cam.position.set(...c.position);
  cam.quaternion.set(...c.orientation).multiply(qh.setFromAxisAngle(Y, view[0])).multiply(qh.setFromAxisAngle(X, view[1]));
  if (!arg.has('fov')) {
    const f = (c.fovY * 180) / Math.PI * (view[2] ?? 1);
    if (Math.abs(f - cam.fov) > 1e-3) {
      cam.fov = f;
      cam.updateProjectionMatrix();
    }
  }
  road.position.z = pz - 380;
  carZ.value = pz;
  computeHeadlights(frame.pose, info, frame.headlights!, ign);
  poseHeadlights(frame.pose, info);
  headlights.intensity.value = frame.headlights!.supply ?? 1;
  cabin.update(frame);
}
cam.fov = num('fov', 58.7) * (view[2] ?? 1);
cam.updateProjectionMatrix();
scene.traverse((o) => {
  if (o.userData.rail) o.matrixAutoUpdate = true;
});

let pipeline: RenderPipeline | null = null;
if (!arg.has('nopost')) {
  pipeline = new RenderPipeline(renderer);
  const scenePass = pass(scene, cam);
  const colour = scenePass.getTextureNode();
  pipeline.outputNode = colour.add(bloom(colour, 0.22, 0.35, 0.9)) as N;
}

let t = arg.has('seq') ? num('seq', 0) : arg.has('t') ? OFF + num('t', 0) : 0;
const from = Math.max(0, t - 12);
if (num('tunnel', 0) > 1) {
  // Dry run to learn where the car will be.
  for (let s = from; s < t; s += 1 / 60) drive(s, 1 / 60);
  tunnelExit = -pz - num('tunnel', 0);
  pz = 0;
}
for (let s = from; s < t; s += 1 / 60) drive(s, 1 / 60);
drive(t, 1 / 60);
// Put the car at a known place among the lamps for repeatable pictures.
if (arg.has('z')) pz = -num('z', 0);
let last = performance.now();
renderer.setAnimationLoop(() => {
  const now = performance.now();
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (!freeze) t += dt;
  drive(t, freeze ? 0 : dt);
  for (const o of scene.children) if (o.userData.rail) o.position.z = frame.pose.position[2] - 380;
  if (pipeline) pipeline.render();
  else renderer.render(scene, cam);
});
addEventListener('resize', () => {
  renderer.setSize(innerWidth, innerHeight, false);
  cam.aspect = innerWidth / innerHeight;
  cam.updateProjectionMatrix();
});
Object.assign(window, { __cabin: cabin, __frame: frame, __renderer: renderer });
