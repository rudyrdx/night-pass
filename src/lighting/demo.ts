/**
 * Stand-alone view of the lighting module, drawn through the real render module.
 *
 *   /demos/lighting.html                a test road with street lamps and a tunnel, moving
 *   ?view=wall     a screen 25 m ahead of the lamps, seen from the driver's seat
 *   ?view=above    looking down on the pool
 *   ?view=side     from the verge, looking across the beam
 *   ?track=1       the real course with the road and world modules
 *   &z=120         stand still that many metres down the road (s on the real course)
 *   &v=20 speed in m/s  &high=1  &mist=0.3  &rain=0.5  &ev=2 fixed exposure  &wet=1  &haze=0  &beams=0
 *   &sweep=80,480  drive that stretch half a metre a frame and measure whether the light ever jumps
 *   &weather=1     add the weather module (real course only)
 *   &signs=1       line the test road with 60 coloured signs and four blinking signals
 *   &tour=1        real course only: draw calls at 24 places round the lap
 *   &quality=low|medium|high   headlight shadows
 *   &post=1        the real camera effects instead of the plain camera curve of the visual spec
 *
 * Keys: L high beam, M more mist, Space stop.
 */
import {
  BoxGeometry, Color, CylinderGeometry, Group, InstancedMesh, Matrix4, Mesh, MeshBasicNodeMaterial, MeshStandardNodeMaterial, Object3D,
  PlaneGeometry, Quaternion, Vector3, type Node,
} from 'three/webgpu';
import { Fn, float, normalWorld, positionWorld, screenUV, uniform, vec2, vec3, vec4 } from 'three/tsl';
import { computeHeadlights, createHeadlightState } from '../core/headlights';
import type { QualityLevel } from '../core/project';
import type { SceneModule } from '../core/scene';
import type { LightInstance, Track, TrackFrame, VehicleInfo } from '../core/types';
import type { EffectsBuilder, Vec4Node } from '../render/api';
import { createRenderer, neutralFrame } from '../render/index';
import { createLighting, headlightDirection, headlightIlluminance, SODIUM_RGB } from './index';

const query = new URLSearchParams(location.search);
const num = (name: string, fallback: number) => Number(query.get(name) ?? fallback);
const flag = (name: string) => query.has(name) && query.get(name) !== '0';
const view = query.get('view') ?? 'drive';

const info = { bodyHalfExtents: [0.82, 0.5, 2.2], wheelRadius: 0.3 } as unknown as VehicleInfo;
const CG = 0.52;
const EYE = new Vector3(-0.36, 0.66, 0.16);

const hud = document.querySelector<HTMLDivElement>('#hud')!;
const renderer = await createRenderer(document.querySelector<HTMLCanvasElement>('#view')!, { scale: num('scale', 0.75) });

const frame = neutralFrame();
frame.env.mist = num('mist', 0.25);
frame.env.rain = num('rain', 0);
frame.camera.fovY = (num('fov', 64) * Math.PI) / 180;
frame.camera.shutter = 0.5;

const LENGTH = 700;
const TUNNEL: [number, number] = [330, 470];
let lights: LightInstance[] = [];
let track: Track | null = null;

/** In update order: lighting first, as in the game. */
const modules: SceneModule[] = [];
const show = (m: SceneModule): void => {
  renderer.add(m);
  modules.push(m);
};

const still = (root: Object3D): SceneModule => ({ root, update() {}, dispose() {} });
const grey = (value: number, rough: number) =>
  new MeshStandardNodeMaterial({ color: new Color().setRGB(value, value, value), roughness: rough, metalness: 0 });

/** What the road module does properly: rough asphalt throws some of a grazing beam straight back. */
const throwBack = (material: MeshStandardNodeMaterial, coefficient: Node<'float'> | number) => {
  material.emissiveNode = headlightIlluminance(positionWorld).mul(coefficient as number) as Node<'vec3'>;
};

if (flag('track')) {
  const [{ createTrack }, { createRoad }, { createWorld }] = await Promise.all([import('../track'), import('../road'), import('../world')]);
  track = createTrack();
  const geometry = track.buildGeometry();
  lights = geometry.lights;
  if (query.get('road') !== '0') show(await createRoad({ track, geometry }));
  if (query.get('world') !== '0') show(await createWorld({ track, geometry }));
  if (flag('weather')) {
    const { createWeather } = await import('../weather');
    const weather = await createWeather({ track });
    weather.install(renderer);
    modules.push(weather.module);
  }
} else {
  show(still(testRoad()));
}

function testRoad(): Object3D {
  const set = new Group();
  const add = (mesh: Mesh, x: number, y: number, z: number) => {
    mesh.position.set(x, y, z);
    set.add(mesh);
    return mesh;
  };
  const mid = -LENGTH / 2 + 20;
  const road = grey(0.1, 0.85);
  if (flag('wet')) {
    // Damp road with smoother patches, only to judge lamp streaks.
    const p = positionWorld.xz;
    const patches = p.x.mul(1.1).add(p.y.mul(0.21).sin().mul(2)).sin().mul(p.y.mul(0.37).add(p.x).sin()).mul(0.5).add(0.5).smoothstep(0.35, 0.75).toVar();
    road.colorNode = vec4(vec3(patches.oneMinus().mul(0.025).add(0.04)), 1);
    road.roughnessNode = patches.mul(-0.3).add(0.5) as Node<'float'>;
    throwBack(road, patches.oneMinus().mul(0.005).add(0.002) as Node<'float'>);
  } else {
    throwBack(road, 0.015);
  }
  add(new Mesh(new PlaneGeometry(9, LENGTH).rotateX(-Math.PI / 2), road), 0, 0, mid);
  const verge = grey(0.1, 0.95);
  throwBack(verge, 0.02);
  add(new Mesh(new PlaneGeometry(60, LENGTH).rotateX(-Math.PI / 2), verge), 0, -0.05, mid);
  const line = grey(0.4, 0.6);
  throwBack(line, 0.1);
  for (const x of [-4.1, 4.1]) add(new Mesh(new BoxGeometry(0.12, 0.012, LENGTH), line), x, 0.004, mid);
  if (view === 'wall') {
    add(new Mesh(new PlaneGeometry(40, 16), grey(0.5, 1)), 0, 8, -2.14 - num('wall', 25));
    return set;
  }
  const concrete = grey(0.22, 0.6);
  for (const x of [-5.6, 5.6]) add(new Mesh(new BoxGeometry(0.25, 0.8, LENGTH), concrete), x, 0.4, mid);

  // Marker posts: white plastic with a retroreflective strip.
  const count = 28;
  const posts = new InstancedMesh(new BoxGeometry(0.12, 0.9, 0.05), grey(0.7, 0.5), count * 2);
  const strip = new MeshBasicNodeMaterial();
  strip.colorNode = headlightIlluminance(positionWorld).mul(normalWorld.dot(headlightDirection(positionWorld)).clamp().smoothstep(0.7, 1).mul(60)) as Node<'vec3'>;
  const strips = new InstancedMesh(new BoxGeometry(0.06, 0.18, 0.055), strip, count * 2);
  const m = new Matrix4();
  for (let i = 0; i < count * 2; i++) {
    const x = i % 2 ? 4.95 : -4.95;
    const z = -8 - (i >> 1) * 24;
    posts.setMatrixAt(i, m.makeTranslation(x, 0.45, z));
    strips.setMatrixAt(i, m.makeTranslation(x, 0.72, z));
  }
  set.add(posts, strips);
  if (query.get('lamps') === '0') return set;

  const metal = grey(0.35, 0.5);
  const face = new MeshBasicNodeMaterial();
  face.colorNode = vec3(...SODIUM_RGB).mul(20000) as Node<'vec3'>;
  const pole = new CylinderGeometry(0.06, 0.09, 8, 8);
  for (let s = 90; s < 320; s += 32) {
    add(new Mesh(pole, metal), 6.4, 4, -s);
    add(new Mesh(new BoxGeometry(2.4, 0.07, 0.07), metal), 5.3, 8, -s);
    add(new Mesh(new BoxGeometry(0.66, 0.14, 0.34), metal), 4.2, 8, -s);
    add(new Mesh(new BoxGeometry(0.6, 0.05, 0.3), face), 4.2, 7.91, -s);
    lights.push({ kind: 'street', position: [4.2, 7.88, -s], color: [1, 0.39, 0.02], intensity: 2200, s });
  }
  if (flag('signs')) {
    const colours: [number, number, number][] = [[3.47, 0.17, 1.91], [0.07, 1.23, 1.45], [0.3, 0.93, 3.73], [4.11, 0.16, 0.12], [0.07, 1.33, 0.47], [2.11, 0.38, 3.84]];
    for (let i = 0; i < 60; i++) {
      const c = colours[i % 6]!;
      const x = i % 2 ? 7.5 : -7.5;
      const y = 3 + (i % 5) * 1.1;
      const s = 12 + i * 2.6;
      const glass = new MeshBasicNodeMaterial();
      glass.colorNode = vec3(...c).mul(250) as Node<'vec3'>;
      add(new Mesh(new BoxGeometry(0.12, 1.6, 1.1), glass), x + (i % 2 ? 0.5 : -0.5), y, -s);
      lights.push({ kind: i % 7 ? 'sign_any' : 'something_new', position: [x, y, -s], color: c, intensity: 450 + 60 * (i % 20), s });
    }
    for (let i = 0; i < 4; i++) lights.push({ kind: 'signal_flash', position: [i % 2 ? 5 : -5, 3, -30 - i], color: [3.2, 0.42, 0.05], intensity: 300, s: 30 + i });
  }
  const len = TUNNEL[1] - TUNNEL[0];
  const centre = -(TUNNEL[0] + TUNNEL[1]) / 2;
  const wall = grey(0.4, 0.5);
  for (const x of [-5.4, 5.4]) add(new Mesh(new BoxGeometry(0.4, 5.6, len), wall), x, 2.8, centre);
  add(new Mesh(new BoxGeometry(11.2, 0.4, len), grey(0.12, 0.7)), 0, 5.6, centre);
  for (let s = TUNNEL[0] + 5; s < TUNNEL[1]; s += 10) {
    add(new Mesh(new BoxGeometry(0.3, 0.1, 0.6), face), 0, 5.15, -s);
    lights.push({ kind: 'tunnel', position: [0, 5.05, -s], color: [1, 0.39, 0.02], intensity: 2000, s });
  }
  return set;
}

// The real cabin, unless the view is from outside.
if (view !== 'above' && view !== 'side' && query.get('cabin') !== '0') {
  const { createCabin } = await import('../car');
  show(await createCabin({ info, lamps: lights }));
}

const lighting = await createLighting({ track, geometry: { lights }, info, quality: (query.get('quality') ?? 'high') as QualityLevel }, { haze: query.get('haze') !== '0' });
renderer.add(lighting);
modules.unshift(lighting);

// --- picture ----------------------------------------------------------------
const gain = uniform(0.208);
/** Visual spec section 14, no noise, no lens: the light itself has to look right first. */
const plain: EffectsBuilder = () => ({
  finish: (inputs) => {
    const image = Fn(() => {
      const r = screenUV.sub(0.5).mul(vec2(16 / 9, 1)).length().div(1.02);
      const x = inputs.color.sample(screenUV).rgb.mul(gain).mul(float(1).add(r.div(1.74).pow(2)).pow(-2)).toVar();
      const shoulder = x.sub(0.7).div(0.3).max(0).tanh().mul(0.3).add(0.7);
      return vec4(x.greaterThan(0.7).select(shoulder, x).max(0.0031), 1);
    });
    return image() as unknown as Vec4Node;
  },
});
let post: { build: EffectsBuilder; update(f: typeof frame): void } | null = null;
if (flag('post')) {
  const { createBodycamEffects } = await import('../post');
  post = createBodycamEffects();
}
renderer.setEffects(post ? post.build : plain);

// --- run ----------------------------------------------------------------------
let high = num('high', 0);
let speed = num('v', query.has('z') || view !== 'drive' ? 0 : 18);
let travelled = num('z', 0);
addEventListener('keydown', (e) => {
  if (e.code === 'KeyL') high = high ? 0 : 1;
  if (e.code === 'KeyM') frame.env.mist = (frame.env.mist + 0.2) % 1;
  if (e.code === 'Space') speed = speed ? 0 : 18;
});

const state = createHeadlightState();
const body = new Quaternion();
const look = new Quaternion();
const X = new Vector3(1, 0, 0);
const at = new Vector3();
const spot: TrackFrame = {
  s: 0, position: [0, 0, 0], tangent: [0, 0, -1], right: [1, 0, 0], up: [0, 1, 0], halfWidth: 4, leftLimit: -5, rightLimit: 5,
  leftBarrier: 'none', rightBarrier: 'none', curvature: 0, grade: 0, bank: 0,
};
const basis = new Matrix4();
const helper = new Object3D();

function place(): void {
  const length = track ? track.length : LENGTH - 80;
  travelled = (travelled + length) % length;
  const side = num('x', view === 'wall' ? 0 : 1.9);
  if (track) {
    track.frameAt(travelled, spot);
    const { position: p, right: r, up: u, tangent: t } = spot;
    at.set(p[0] + r[0] * side + u[0] * CG, p[1] + r[1] * side + u[1] * CG, p[2] + r[2] * side + u[2] * CG);
    basis.makeBasis(new Vector3(...r), new Vector3(...u), new Vector3(-t[0], -t[1], -t[2]));
    body.setFromRotationMatrix(basis);
  } else {
    at.set(side, CG, -travelled);
    body.identity();
  }
  body.multiply(look.setFromAxisAngle(X, num('pitch', 0) * (Math.PI / 180)));
  frame.pose.position = [at.x, at.y, at.z];
  frame.pose.orientation = [body.x, body.y, body.z, body.w];
  frame.vehicle.s = travelled;
  frame.vehicle.speed = speed;
  const zones = track ? track.zones.map((z) => [z.startS, z.endS] as const) : [TUNNEL];
  frame.env.enclosed = Math.max(0, ...zones.map(([a, b]) => Math.min(1, Math.max(0, Math.min(travelled - a, b - travelled) / 24 + 0.5))));
  if (view === 'above' || view === 'side') {
    helper.position.copy(at).add(view === 'above' ? new Vector3(0, 26, -14) : new Vector3(-6.5, 1.3, 3));
    helper.up.set(0, 1, 0);
    const target = at.clone().add(view === 'above' ? new Vector3(0, 0, -22) : new Vector3(0, 0.3, -13));
    basis.lookAt(helper.position, target, helper.up);
    look.setFromRotationMatrix(basis);
  } else {
    helper.position.copy(EYE).applyQuaternion(body).add(at);
    look.copy(body)
      .multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), num('yaw', 0) * (Math.PI / 180)))
      .multiply(new Quaternion().setFromAxisAngle(X, num('look', view === 'wall' ? -0.5 : -3) * (Math.PI / 180)));
  }
  frame.camera.position = helper.position.toArray();
  frame.camera.orientation = [look.x, look.y, look.z, look.w];
}

/** Roughly what the camera's automatic exposure would settle on (visual spec, section 1). */
function exposureValue(): number {
  let lux = 0;
  for (const lamp of lighting.field.lamps) {
    const d = Math.hypot(lamp.position[0] - at.x, lamp.position[1] - at.y, lamp.position[2] - at.z);
    if (d < lamp.profile.range * 1.5) lux += (0.2126 * lamp.rgb[0] + 0.7152 * lamp.rgb[1]) / (d * d + 4) * 0.7;
  }
  return Math.min(4.5, 2 + 0.55 * Math.log2(1 + lux / 3));
}

/**
 * A lamp that switches on or off changes most of the picture in one frame; a
 * post sliding past changes a few tiles. So: the median over 64 x 36 tiles of
 * how much the brightness bends from one frame to the next (second difference).
 */
const sweep = query.get('sweep')?.split(',').map(Number);
const tiles = new OffscreenCanvas(64, 36).getContext('2d', { willReadFrequently: true })!;
const history: Float32Array[] = [];
const sweepResult = { frames: 0, worst: 0, at: 0, typical: 0, done: false };
function measure(): void {
  tiles.drawImage(document.querySelector<HTMLCanvasElement>('#view')!, 0, 0, 64, 36);
  const { data } = tiles.getImageData(0, 0, 64, 36);
  history.push(Float32Array.from({ length: 64 * 36 }, (_, i) => 0.3 * data[i * 4]! + 0.59 * data[i * 4 + 1]! + 0.11 * data[i * 4 + 2]!));
  if (history.length < 4) return;
  history.shift();
  const [a, b, c] = history as [Float32Array, Float32Array, Float32Array];
  const lit = Array.from(b.keys()).filter((i) => b[i]! > 14);
  const bend = lit.map((i) => Math.abs(a[i]! - 2 * b[i]! + c[i]!)).sort((x, y) => x - y);
  const median = bend[bend.length >> 1] ?? 0;
  if (sweepResult.frames++ < 40) return; // the upscaler is still settling
  sweepResult.typical += median;
  if (median > sweepResult.worst) Object.assign(sweepResult, { worst: median, at: travelled });
}

/** ?tour=1: scene draw calls, shadow map included, at even steps round the course. */
const TOUR = 24;
const tour: number[] = [];

let last = performance.now();
let frames = 0;
let ev = num('ev', 2);
function tick(now: number): void {
  const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
  last = now;
  if (sweep && !sweepResult.done) travelled = sweep[0]! + sweepResult.frames * 0.5;
  else if (flag('tour') && track) travelled = (Math.min(TOUR - 1, tour.length) / TOUR) * track.length;
  else travelled += speed * dt;
  place();
  frame.dt = dt;
  frame.env.time += dt;
  state.on = query.get('beams') !== '0';
  state.highBeam = high;
  frame.headlights = computeHeadlights(frame.pose, info, state);
  if (!query.has('ev')) ev += (exposureValue() - ev) * (frames < 5 ? 1 : 1 - Math.exp(-dt / 0.5));
  gain.value = 1 / (1.2 * 2 ** ev);
  post?.update(frame);
  for (const m of modules) m.update(frame);
  renderer.render(frame);
  if (sweep && !sweepResult.done) {
    measure();
    sweepResult.done = travelled >= sweep[1]!;
  }
  if (flag('tour') && tour.length < TOUR && frames % 6 === 5) tour.push(renderer.stats().sceneDrawCalls);
  if (frames++ % 20 === 0) {
    const r = renderer.stats();
    hud.textContent = `${view}  ${travelled.toFixed(0)} m  EV ${ev.toFixed(1)}  scene draws ${r.sceneDrawCalls}  materials ${r.materials}\n${JSON.stringify(sweep ? sweepResult : flag('tour') ? { shadowMap: lighting.stats().shadowMap, draws: tour } : lighting.stats())}`;
  }
  requestAnimationFrame(tick);
}
place();
for (const m of modules) m.update(frame);
await renderer.warmup();
requestAnimationFrame(tick);
Object.assign(window, { __lighting: lighting, __renderer: renderer, __ready: true });
