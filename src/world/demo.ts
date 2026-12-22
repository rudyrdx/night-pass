/**
 * Stand-alone view of the world module, from the driver's eye.
 *
 *   /demos/world.html?view=wall | rail | mouth | inside | lamp | valley | sign | beacon | exit | phone | sky | beside | out
 *   &t=0.7        hold the clock at that second (beacon phase)
 *   &s=1234      stand at that distance along the course instead
 *   &d=1.5       lateral position       &yaw=20 &pitch=-3   turn the head, degrees (+ left, + up)
 *   &v=20        drive, m/s             &ev=2   exposure value (visual-spec.md section 1)
 *   &road=0      grey stand-in instead of the road module
 *   &full=1      the real render and post modules instead of the small rig here
 *   &hud=0       hide the text
 */
import {
  BufferAttribute, BufferGeometry, Frustum, Group, Matrix4, Mesh, MeshStandardNodeMaterial, NoToneMapping, PerspectiveCamera, RenderPipeline, Scene, WebGPURenderer,
  type Node, type Object3D,
} from 'three/webgpu';
import { float, hash, pass, sRGBTransferOETF, screenCoordinate, uniform, vec3, vec4 } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { computeHeadlights, createHeadlightState } from '../core/headlights';
import { qFromHeadingPitchRoll, qmul, qrotate } from '../core/math';
import type { SceneModule } from '../core/scene';
import type { FrameContext, Quat, TrackGeometry, Vec3, VehicleInfo } from '../core/types';
import { createLighting } from '../lighting';
import { neutralFrame } from '../render/neutralFrame';
import { createTrack } from '../track';
import { createWorld } from './index';
import { blankFrame } from './lamps';

const query = new URLSearchParams(location.search);
const num = (name: string, fallback: number): number => Number(query.get(name) ?? fallback);
const view = query.get('view') ?? 'rail';
const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
const hud = document.querySelector<HTMLDivElement>('#hud')!;
const DEG = Math.PI / 180;

const info = { bodyHalfExtents: [0.82, 0.5, 2.15], wheelRadius: 0.3 } as unknown as VehicleInfo;
const EYE: Vec3 = [-0.36, 0.65, 0.25];
const CG = 0.5;

const track = createTrack();
const geometry = track.buildGeometry();
const f = blankFrame();

// ------------------------------------------------------------------ where to stand

interface Spot {
  s: number;
  yaw?: number;
  ev: number;
}

function find(test: (s: number) => number): number {
  let best = -Infinity;
  let at = 0;
  for (let s = 0; s < track.length; s += 2) {
    track.frameAt(s, f);
    const v = test(s);
    if (v > best) {
      best = v;
      at = s;
    }
  }
  return at;
}
const inZone = (s: number, margin: number): boolean => track.zones.some((z) => s > z.startS - margin && s < z.endS + margin);
const curveAhead = (s: number, m: number): number => {
  track.frameAt((s + m) % track.length, f);
  return f.curvature;
};

function spot(): Spot {
  const tunnel = track.zones.find((z) => z.kind === 'tunnel');
  switch (view) {
    case 'wall':
      return {
        s: find((s) => (f.leftBarrier === 'wall' || f.rightBarrier === 'wall') && !inZone(s, 60) ? 1 - Math.abs(f.curvature) * 100 - Math.abs(curveAhead(s, 40)) * 60 : -9),
        ev: 2,
      };
    case 'mouth':
      return { s: (tunnel?.startS ?? 40) - 34, ev: 3.3 };
    case 'inside':
      return { s: tunnel ? tunnel.startS + 45 : 0, ev: 4.5 };
    case 'lamp': {
      const lamp = geometry.lights.find((l) => !/tunnel|beacon/i.test(l.kind));
      return { s: (lamp?.s ?? 30) - 24, ev: 3.3 };
    }
    case 'beacon': {
      // From across the course, looking at the mast.
      const b = geometry.lights.find((l) => /beacon/i.test(l.kind))!;
      const at = find(() => -Math.abs(Math.hypot(f.position[0] - b.position[0], f.position[2] - b.position[2]) - num('far', 420)));
      track.frameAt(at, f);
      const toward = Math.atan2(-(b.position[0] - f.position[0]), -(b.position[2] - f.position[2]));
      const heading = Math.atan2(-f.tangent[0], -f.tangent[2]);
      return { s: at, yaw: (toward - heading) / DEG, ev: 2 };
    }
    case 'exit': {
      const p = geometry.props.find((q) => q.kind === 'tunnel_exit_sign')!;
      return { s: p.s - 9, yaw: -14, ev: 4.5 };
    }
    case 'beside': {
      // Close to a wall on the left, looking out of the side window.
      const at = find((q) => (f.leftBarrier === 'wall' && !inZone(q, 60) ? 1 - Math.abs(f.curvature) * 100 : -9));
      return { s: at, yaw: 58, ev: 2 };
    }
    case 'out':
      // Leaving the last tunnel: the camera is still exposed for its lamps.
      return { s: (track.zones.filter((z) => z.kind === 'tunnel').at(-1)?.endS ?? 60) - 40, ev: 4.5 };
    case 'sky':
      return { s: find(() => (f.rightBarrier === 'guardrail' && !inZone(f.s, 40) ? -Math.abs(f.curvature) : -9)), yaw: -40, ev: 2 };
    case 'phone': {
      const p = geometry.props.find((q) => q.kind === 'tunnel_phone')!;
      return { s: p.s - 8, yaw: 24, ev: 4.5 };
    }
    case 'sign': {
      const p = geometry.props.find((q) => /brak|sign|warn/i.test(q.kind));
      return { s: (p?.s ?? 40) - 38, ev: 2 };
    }
    case 'valley':
      return {
        s: find(() => (f.rightBarrier === 'guardrail' ? f.position[1] * 0.01 : -9)),
        yaw: -62,
        ev: 1.5,
      };
    default: {
      // A bend ahead whose outside is a guard rail.
      const s = find((q) => {
        if (inZone(q, 60)) return -9;
        const outer = f.curvature > 0 ? f.leftBarrier : f.rightBarrier;
        const k = Math.abs(f.curvature);
        const lit = geometry.lights.some((l) => Math.abs(l.s - q) < 90 && !/beacon/.test(l.kind));
        return outer === 'guardrail' && k < 0.035 && !lit ? k * 30 : -9;
      });
      return { s: s - 34, ev: 2 };
    }
  }
}

const chosen = spot();
let s = query.has('s') ? num('s', 0) : (chosen.s + track.length) % track.length;
const ev = num('ev', chosen.ev);
const speed = num('v', 0);

// ------------------------------------------------------------------ modules

const lighting = await createLighting({ track, geometry, info }, { haze: query.get('haze') !== '0' });
const world = await createWorld({ track, geometry });
const modules: SceneModule[] = [lighting, world];
const roadModule = query.get('road') === '0' ? null : await loadRoad(geometry);
modules.push(roadModule ?? greyRoad(geometry));

async function loadRoad(g: TrackGeometry): Promise<SceneModule | null> {
  try {
    const { createRoad } = await import('../road');
    return await createRoad({ track, geometry: g });
  } catch (error) {
    console.warn('world demo: road module not usable, grey stand-in instead', error);
    return null;
  }
}

function greyRoad(g: TrackGeometry): SceneModule {
  const root = new Group();
  const m = new MeshStandardNodeMaterial({ roughness: 0.45, metalness: 0 });
  m.colorNode = vec3(0.05);
  for (const b of g.meshes) {
    if (!['road', 'kerb', 'shoulder'].includes(b.material)) continue;
    const q = new BufferGeometry();
    q.setAttribute('position', new BufferAttribute(b.positions, 3));
    q.setAttribute('normal', new BufferAttribute(b.normals, 3));
    q.setIndex(new BufferAttribute(b.indices, 1));
    root.add(new Mesh(q, m));
  }
  return { root, update() {}, dispose() {} };
}

// ------------------------------------------------------------------ frame

const frame: FrameContext = neutralFrame();
frame.env.mist = num('mist', 0.15);
const lamps = createHeadlightState();
lamps.on = query.get('beams') !== '0';
const head: Quat = [0, 0, 0, 1];
const eye: Vec3 = [0, 0, 0];

function place(): void {
  track.frameAt(s, f);
  const d = num('d', 1.3);
  const p = frame.pose.position;
  for (let k = 0; k < 3; k++) p[k] = f.position[k]! + f.right[k]! * d + f.up[k]! * CG;
  const heading = Math.atan2(-f.tangent[0], -f.tangent[2]);
  qFromHeadingPitchRoll(frame.pose.orientation, heading, Math.asin(f.tangent[1]), -f.bank);
  qrotate(eye, frame.pose.orientation, EYE);
  const c = frame.camera;
  for (let k = 0; k < 3; k++) c.position[k] = p[k]! + eye[k]!;
  qFromHeadingPitchRoll(head, num('yaw', chosen.yaw ?? 0) * DEG, num('pitch', -3) * DEG, 0);
  qmul(c.orientation, frame.pose.orientation, head);
  c.fovY = num('fov', 64) * DEG;
  frame.vehicle.s = s;
  frame.vehicle.d = d;
  frame.vehicle.speed = speed;
  frame.env.enclosed = inZone(s, 0) ? 1 : 0;
  frame.headlights = computeHeadlights(frame.pose, info, lamps);
}
place();

// ------------------------------------------------------------------ drawing

/** Most objects of this module in view at once, looking ahead from every 10 m of the lap. */
let lapDraws: () => { most: number; at: number; mean: number } = () => ({ most: 0, at: 0, mean: 0 });
let draw: () => void;
let info2: () => string;

if (query.get('full') === '1') {
  const { createRenderer } = await import('../render');
  const { createBodycamEffects } = await import('../post');
  const r = await createRenderer(canvas);
  for (const m of modules) r.add(m);
  const post = createBodycamEffects();
  r.setEffects(post.build);
  await r.warmup(frame);
  post.settle();
  draw = () => {
    post.update(frame);
    r.render(frame);
  };
  info2 = () => `scene draws ${r.stats().sceneDrawCalls}  triangles ${r.stats().triangles}`;
} else {
  const renderer = new WebGPURenderer({ canvas, antialias: false, reversedDepthBuffer: true });
  await renderer.init();
  renderer.toneMapping = NoToneMapping;
  const scene = new Scene();
  for (const m of modules) scene.add(m.root);
  const camera = new PerspectiveCamera(64, 1, 0.05, 6000);
  const pipeline = new RenderPipeline(renderer);
  const seed = uniform(0);
  const picture = pass(scene, camera);
  const image = picture.getTextureNode('output') as unknown as Node<'vec4'>;
  // Lens glow, exposure, short hard shoulder, lifted black: the visual spec in a few lines.
  const lit = image.rgb.min(20000).add((bloom(image.min(vec4(3000)), 0.012, 0.55, 0) as unknown as Node<'vec4'>).rgb);
  const x = lit.mul(1 / (1.2 * Math.pow(2, ev))) as unknown as Node<'vec3'>;
  const grain = hash(screenCoordinate.x.floor().add(screenCoordinate.y.floor().mul(1931)).add(seed.mul(7919).floor())).sub(0.5);
  const noisy = x.add(grain.mul(x.mul(0.0025).add(0.000025).sqrt()).mul(0.9)).max(0);
  const shoulder = float(0.7).add(noisy.sub(0.7).div(0.3).tanh().mul(0.3));
  const y = noisy.lessThanEqual(0.7).select(noisy, shoulder) as unknown as Node<'vec3'>;
  pipeline.outputNode = vec4((sRGBTransferOETF(y) as unknown as Node<'vec3'>).mul(0.96).add(0.04), 1);
  pipeline.outputColorTransform = false;
  const resize = (): void => {
    renderer.setPixelRatio(1);
    renderer.setSize(innerWidth, innerHeight, false);
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
  };
  addEventListener('resize', resize);
  resize();
  draw = () => {
    camera.position.fromArray(frame.camera.position);
    camera.quaternion.fromArray(frame.camera.orientation);
    seed.value = (seed.value + 0.618) % 1;
    pipeline.render();
  };
  lapDraws = () => {
    const back = s;
    let most = 0;
    let at = 0;
    let sum = 0;
    let n = 0;
    for (s = 0; s < track.length; s += 10) {
      place();
      camera.position.fromArray(frame.camera.position);
      camera.quaternion.fromArray(frame.camera.orientation);
      camera.updateMatrixWorld();
      const seen = visibleIn(camera);
      let shown = 0;
      world.root.traverse((o: Object3D) => {
        if ((o as Mesh).isMesh && seen(o as Mesh)) shown++;
      });
      sum += shown;
      n++;
      if (shown > most) {
        most = shown;
        at = s;
      }
    }
    s = back;
    place();
    return { most, at, mean: sum / n };
  };
  // Counted for the world module alone, by drawing it once without the others.
  info2 = () => {
    let shown = 0;
    let total = 0;
    camera.updateMatrixWorld();
    const seen = visibleIn(camera);
    world.root.traverse((o: Object3D) => {
      if (!(o as Mesh).isMesh) return;
      total++;
      if (seen(o as Mesh)) shown++;
    });
    return `world draws in view ${shown} of ${total}   whole frame ${renderer.info.render.drawCalls} draws, ${renderer.info.render.triangles} triangles`;
  };
}

function visibleIn(camera: PerspectiveCamera): (m: Mesh) => boolean {
  const frustum = new Frustum().setFromProjectionMatrix(
    new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
    camera.coordinateSystem,
    camera.reversedDepth,
  );
  return (m) => !m.frustumCulled || frustum.intersectsObject(m);
}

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
  draw();
  Object.assign(window, { __frames: n });
  if (n++ % 30 === 2 && query.get('hud') !== '0') hud.textContent = `${view}  s ${s.toFixed(0)}  EV ${ev}\n${info2()}`;
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);
const kinds: Record<string, number> = {};
for (const p of geometry.props) kinds[p.kind] = (kinds[p.kind] ?? 0) + 1;
Object.assign(window, { __world: () => ({ ...world.stats(), info: info2(), kinds, lap: lapDraws() }) });
