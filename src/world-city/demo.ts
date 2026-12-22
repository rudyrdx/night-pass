/**
 * The city from the driver's eye, through the real render and post chain.
 *
 *   /demos/world-city.html?view=deck | canyon | boulevard | mouth | sky | wall | street
 *   &s=1234 &d=1.5       stand there instead       &yaw=20 &pitch=-3   turn the head, degrees (+ left, + up)
 *   &v=20                drive, m/s                &t=12               hold the clock
 *   &rain=0.5 &mist=0.2  weather                   &glass=1            sit in the real cabin behind the wet windscreen
 *   &only=1              this module without road and lamps
 *   &hud=0               hide the text
 */
import type { Node, Scene } from 'three/webgpu';
import { computeHeadlights, createHeadlightState } from '../core/headlights';
import { qFromHeadingPitchRoll, qmul, qrotate } from '../core/math';
import type { SceneModule } from '../core/scene';
import type { FrameContext, Quat, TrackGeometry, Vec3, VehicleInfo } from '../core/types';
import { createLighting } from '../lighting';
import { createBodycamEffects } from '../post';
import { createRenderer, neutralFrame } from '../render';
import { createRoad } from '../road';
import { createCityTrack } from '../track-city';
import { createWeather } from '../weather';
import { createCityWorld } from './index';
import { blankFrame } from './lamps';

const query = new URLSearchParams(location.search);
const num = (name: string, fallback: number): number => Number(query.get(name) ?? fallback);
const on = (name: string): boolean => query.has(name) && query.get(name) !== '0';
const view = query.get('view') ?? 'canyon';
const hud = document.querySelector<HTMLDivElement>('#hud')!;
const DEG = Math.PI / 180;
const info = { bodyHalfExtents: [0.82, 0.5, 2.15], wheelRadius: 0.3 } as unknown as VehicleInfo;
const EYE: Vec3 = [-0.36, 0.65, 0.1];
const CG = 0.5;

const track = createCityTrack();
const geometry: TrackGeometry = track.buildGeometry();
const f = blankFrame();

/** The place where the most of `test` is gathered within 60 m ahead. */
function densest(test: (kind: string) => boolean, fallback: number): number {
  const at = geometry.props.filter((p) => test(p.kind)).map((p) => p.s);
  let best = fallback;
  let most = 0;
  for (const s of at) {
    const n = at.filter((q) => q > s && q < s + 60).length;
    if (n > most) {
      most = n;
      best = s - 8;
    }
  }
  return best;
}

function spot(): { s: number; yaw?: number; pitch?: number } {
  const zone = (kind: string) => track.zones.find((z) => z.kind === kind);
  const deck = zone('bridge');
  const firstSign = Math.min(...geometry.props.filter((p) => /^sign_/.test(p.kind)).map((p) => p.s));
  switch (view) {
    case 'deck': {
      const g = geometry.props.find((p) => /^gantry/.test(p.kind) && deck && p.s > deck.startS && p.s < deck.endS);
      return { s: (g?.s ?? (deck ? deck.startS + 60 : 600)) - 55 };
    }
    case 'boulevard':
      return { s: densest((k) => /^sign_(stack|blade)/.test(k), 120) + 30 };
    case 'mouth':
      return { s: (zone('tunnel')?.startS ?? 300) - 38 };
    case 'wall':
      return { s: densest((k) => /^sign_/.test(k), 120) + 12, yaw: 62, pitch: 4 };
    case 'sky':
      return { s: (deck ? (deck.startS + deck.endS) / 2 : 600), yaw: 24, pitch: 9 };
    case 'street':
      return { s: densest((k) => /^shop/.test(k), 60), yaw: -34 };
    default:
      return { s: Math.max(0, (Number.isFinite(firstSign) ? densest((k) => /^sign_/.test(k), firstSign) : 60) - 25) };
  }
}

const chosen = spot();
let s = query.has('s') ? num('s', 0) : (chosen.s + track.length) % track.length;
const speed = num('v', 0);

const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
const renderer = await createRenderer(canvas, { scale: num('scale', 0.75) });
const world = await createCityWorld({ track, geometry, map: 'city' });
const modules: SceneModule[] = [];
if (!on('only')) {
  modules.push(await createLighting({ track, geometry, info }));
  try {
    modules.push(await createRoad({ track, geometry }));
  } catch (error) {
    console.warn('world-city demo: road module not usable', error);
  }
}
modules.push(world);
if (on('glass')) {
  const { createCabin } = await import('../car');
  const { createVehicleSim } = await import('../sim');
  modules.push(await createCabin({ info: createVehicleSim(track).info }));
}
for (const m of modules) renderer.add(m);
const weather = await createWeather({ track, nodes: renderer.nodes });
if (on('glass')) weather.install(renderer);
else {
  renderer.add(weather.module);
  (renderer.scene as unknown as Scene & { fogNode: Node | null }).fogNode = weather.fogNode;
}
modules.push(weather.module);
const post = createBodycamEffects();
renderer.setEffects(post.build);

const frame: FrameContext = neutralFrame();
frame.env.mist = num('mist', 0.2);
frame.env.rain = num('rain', 0.45);
frame.ignition = { state: 'running', time: 100 };
const lamps = createHeadlightState();
lamps.on = query.get('beams') !== '0';
const head: Quat = [0, 0, 0, 1];
const eye: Vec3 = [0, 0, 0];

function place(): void {
  track.frameAt(s, f);
  const d = num('d', 1.6);
  const p = frame.pose.position;
  for (let k = 0; k < 3; k++) p[k] = f.position[k]! + f.right[k]! * d + f.up[k]! * CG;
  const heading = Math.atan2(-f.tangent[0], -f.tangent[2]);
  qFromHeadingPitchRoll(frame.pose.orientation, heading, Math.asin(f.tangent[1]), -f.bank);
  qrotate(eye, frame.pose.orientation, EYE);
  const c = frame.camera;
  for (let k = 0; k < 3; k++) c.position[k] = p[k]! + eye[k]!;
  qFromHeadingPitchRoll(head, num('yaw', chosen.yaw ?? 0) * DEG, num('pitch', chosen.pitch ?? -3) * DEG, 0);
  qmul(c.orientation, frame.pose.orientation, head);
  c.fovY = num('fov', 64) * DEG;
  frame.vehicle.s = s;
  frame.vehicle.d = d;
  frame.vehicle.speed = speed;
  frame.vehicle.localVelocity[2] = -speed;
  const inside = track.zones.some((z) => z.kind === 'tunnel' && s > z.startS && s < z.endS);
  frame.env.enclosed = inside ? 1 : 0;
  const sweep = (frame.env.time * 0.75) % 1;
  frame.env.wiper = Math.sin(sweep * Math.PI);
  frame.env.wiperDirection = sweep < 0.5 ? 1 : -1;
  frame.headlights = computeHeadlights(frame.pose, info, lamps);
}
place();
for (const m of modules) m.update(frame);
await renderer.warmup(frame);
post.settle();

let last = performance.now();
let n = 0;
function tick(now: number): void {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  s = (s + speed * dt) % track.length;
  frame.dt = dt;
  frame.env.time = query.has('t') ? num('t', 0) : frame.env.time + dt;
  place();
  for (const m of modules) m.update(frame);
  post.update(frame);
  renderer.render(frame);
  if (n++ % 30 === 2 && query.get('hud') !== '0') hud.textContent = `${view}  s ${s.toFixed(0)}  draws ${renderer.stats().sceneDrawCalls}`;
  Object.assign(window, { __frames: n });
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

Object.assign(window, {
  __world: () => ({ track: track.id, s, ...world.stats(), sceneDraws: renderer.stats().sceneDrawCalls }),
  /** Most objects of this module in view at once, looking ahead from every 10 m. */
  __lap: async () => {
    const { Frustum, Matrix4 } = await import('three/webgpu');
    const cam = renderer.camera;
    let most = 0;
    let at = 0;
    let sum = 0;
    let count = 0;
    const back = s;
    for (s = 0; s < track.length; s += 10) {
      place();
      cam.position.fromArray(frame.camera.position);
      cam.quaternion.fromArray(frame.camera.orientation);
      cam.updateMatrixWorld();
      const fr = new Frustum().setFromProjectionMatrix(new Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse), cam.coordinateSystem, cam.reversedDepth);
      let shown = 0;
      world.root.traverse((o) => {
        const m = o as unknown as { isMesh?: boolean; frustumCulled: boolean };
        if (m.isMesh && (!m.frustumCulled || fr.intersectsObject(o))) shown++;
      });
      sum += shown;
      count++;
      if (shown > most) {
        most = shown;
        at = s;
      }
    }
    s = back;
    place();
    return { most, at, mean: sum / count };
  },
});
