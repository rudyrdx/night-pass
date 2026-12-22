/**
 * Stand-alone check of the render module.
 *   ?t=12        freeze at that time (the 60 frames before it are drawn, so the history is real)
 *   ?scale=0.75  internal scale          ?bare=1  no effects, no overlay
 *   ?still=1     camera does not move    ?debug=motion | depth
 *   ?far=2500    moves the whole scene that far from the origin (precision check)
 *   ?post=1      the real camera effects from src/post, sensor noise and auto exposure off, so flicker can be measured
 *   ?tune=clipMoving:1.4,keepOnReveal:5   upscaler tuning
 *   ?test=lamps  the director's hard case: a 20,000 cd/m² lamp at 40 m, a row of 1.5 px points, yaw 0.5 rad/s
 * Brightness is in cd/m² as in visual-spec.md.
 */
import {
  AdditiveBlending, BoxGeometry, Color, CylinderGeometry, Euler, Group, InstancedMesh, Matrix4, Mesh, MeshBasicNodeMaterial,
  MeshStandardNodeMaterial, PlaneGeometry, PointLight, Quaternion, SphereGeometry, SpotLight, Vector3,
} from 'three/webgpu';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import {
  float, Fn, fract, int, Loop, mix, mx_noise_float, normalView, positionWorld, screenUV, sin, smoothstep, step, uv, vec2, vec3, vec4,
} from 'three/tsl';
import type { SceneModule } from '../core/scene';
import type { FrameContext } from '../core/types';
import type { EffectsBuilder, OverlayBuilder } from './api';
import { createRenderer, neutralFrame } from './index';
import { installMeasure } from './measure';

const query = new URLSearchParams(location.search);
const flag = (k: string) => query.get(k) !== null && query.get(k) !== '0';
const FAR = Number(query.get('far') ?? 0);
const STILL = flag('still');
const SPEED = Number(query.get('speed') ?? 22);
const LAMP_TEST = query.get('test') === 'lamps';

const SODIUM = new Color(2.027, 0.791, 0.043);
const HALOGEN = new Color(1.292, 0.958, 0.56);

const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
const info = document.querySelector<HTMLElement>('#info')!;
const renderer = await createRenderer(canvas, { scale: Number(query.get('scale') ?? 0.75) });

for (const pair of (query.get('tune') ?? '').split(',').filter(Boolean)) {
  const [name, value] = pair.split(':');
  const { tuning } = (renderer as unknown as { upscaler: { tuning: Record<string, { value: number }> } }).upscaler;
  tuning[name!]!.value = Number(value);
}

// ---------------------------------------------------------------- scene
function makeRoad(): SceneModule {
  const root = new Group();
  root.position.x = FAR;

  const wet = new MeshStandardNodeMaterial();
  const xz = positionWorld.xz.sub(vec2(FAR, 0));
  const puddle = smoothstep(0.05, 0.35, mx_noise_float(xz.mul(0.35)));
  const grain = mx_noise_float(xz.mul(38)).mul(0.5).add(0.5);
  const dash = step(xz.x.abs(), 0.08).mul(step(fract(xz.y.div(6)), 0.5));
  const edge = step(xz.x.abs().sub(3.4).abs(), 0.06);
  wet.colorNode = mix(vec3(0.05).mul(grain.add(0.6)), vec3(0.5), dash.max(edge));
  wet.roughnessNode = mix(mix(float(0.35), float(0.6), grain), float(0.06), puddle);
  const ground = new Mesh(new PlaneGeometry(60, 1200), wet);
  ground.rotation.x = -Math.PI / 2;
  ground.position.z = -500;
  root.add(ground);

  const boxes = new InstancedMesh(new BoxGeometry(1, 1, 1), new MeshStandardNodeMaterial({ color: 0x8a8580, roughness: 0.8 }), 160);
  const m = new Matrix4();
  const q = new Quaternion();
  for (let i = 0; i < 160; i++) {
    const side = i % 2 ? 1 : -1;
    const h = 0.6 + ((i * 37) % 17) / 6;
    q.setFromEuler(new Euler(0, i * 0.7, 0));
    m.compose(new Vector3(side * (6 + ((i * 13) % 7)), h / 2, -i * 5), q, new Vector3(0.8, h, 0.8));
    boxes.setMatrixAt(i, m);
  }
  root.add(boxes);

  // Thin wires and railings: the hardest thing to keep still.
  const rail = new InstancedMesh(new BoxGeometry(0.04, 0.04, 1000), new MeshStandardNodeMaterial({ color: 0xb0b4b8, metalness: 0.7, roughness: 0.4 }), 4);
  for (let i = 0; i < 4; i++) rail.setMatrixAt(i, m.makeTranslation(i < 2 ? -4.4 : 4.4, i % 2 ? 0.55 : 0.85, -480));
  root.add(rail);

  const post = new InstancedMesh(new CylinderGeometry(0.05, 0.05, 6), new MeshStandardNodeMaterial({ color: 0x555555, roughness: 0.6 }), 24);
  const face = new MeshBasicNodeMaterial();
  face.colorNode = vec3(SODIUM.r, SODIUM.g, SODIUM.b).mul(20000);
  const bulbs = new InstancedMesh(new BoxGeometry(0.3, 0.1, 0.6), face, 24);
  const haloMaterial = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: AdditiveBlending });
  haloMaterial.userData.ownMotion = true; // it hangs on the lamp, not on the sky behind it
  haloMaterial.colorNode = vec3(SODIUM.r, SODIUM.g, SODIUM.b).mul(1.2);
  haloMaterial.opacityNode = normalView.z.clamp(0, 1).pow(6);
  const halos = new InstancedMesh(new SphereGeometry(1.4, 24, 16), haloMaterial, 24);
  for (let i = 0; i < 24; i++) {
    const x = i % 2 ? 5 : -5;
    post.setMatrixAt(i, m.makeTranslation(x, 3, -10 - i * 28));
    bulbs.setMatrixAt(i, m.makeTranslation(x * 0.8, 6, -10 - i * 28));
    halos.setMatrixAt(i, m.makeTranslation(x * 0.8, 6, -10 - i * 28));
  }
  root.add(post, bulbs, halos);
  const lamps: PointLight[] = [];
  for (let i = 0; i < 4; i++) {
    const l = new PointLight(SODIUM, 1500, 60, 2);
    lamps.push(l);
    root.add(l);
  }
  return {
    root,
    update(frame) {
      const first = Math.floor(Math.max(0, -frame.camera.position[2] - 14) / 28);
      lamps.forEach((l, i) => l.position.set((first + i) % 2 ? 4 : -4, 5.9, -10 - (first + i) * 28));
    },
    dispose() {},
  };
}

/** Moves with the camera, like the real cabin: a panel with fine text-like marks, and a pillar. */
function makeCabin(): SceneModule {
  const root = new Group();
  const panel = new MeshStandardNodeMaterial({ roughness: 0.7 });
  const g = uv().mul(vec2(60, 14));
  const marks = step(0.8, fract(g.x)).mul(step(0.35, fract(g.y)));
  panel.colorNode = mix(vec3(0.03), vec3(0.6), marks);
  panel.emissiveNode = vec3(2.3, 0.71, 0).mul(marks).mul(1.5);
  const dash = new Mesh(new BoxGeometry(1.5, 0.22, 0.05), panel);
  dash.position.set(0.15, 0.78, -0.75);
  dash.rotation.x = -0.4;
  const pillar = new Mesh(new BoxGeometry(0.07, 1.2, 0.07), new MeshStandardNodeMaterial({ color: 0x101010, roughness: 0.9 }));
  pillar.position.set(-0.62, 1.2, -0.7);
  pillar.rotation.z = -0.35;
  const beam = new SpotLight(HALOGEN, 15000, 200, 0.4, 0.7, 2);
  beam.position.set(0, 0.65, -1.4);
  beam.target.position.set(0, 0.0, -24);
  root.add(dash, pillar, beam, beam.target);
  return {
    root,
    update({ pose }) {
      root.position.set(...pose.position);
      root.quaternion.set(...pose.orientation);
    },
    dispose() {},
  };
}

/** The hard case from the visual director's note. */
function makeLampTest(): SceneModule {
  const root = new Group();
  root.position.x = FAR;
  const face = new MeshBasicNodeMaterial();
  face.colorNode = vec3(SODIUM.r, SODIUM.g, SODIUM.b).mul(20000);
  const lamp = new Mesh(new PlaneGeometry(0.3, 0.6), face);
  lamp.position.set(0, 3, -40);
  const dot = new MeshBasicNodeMaterial();
  dot.colorNode = vec3(1440);
  const size = 2 * 40 * Math.tan(0.5585) / 1080 * 1.5; // 1.5 output pixels at 40 m
  const dots = new InstancedMesh(new PlaneGeometry(size, size), dot, 40);
  const m = new Matrix4();
  for (let i = 0; i < 40; i++) dots.setMatrixAt(i, m.makeTranslation(-20 + i * 1.013, -0.5 + (i % 7) * 0.013, -40));
  root.add(lamp, dots);
  return { root, update() {}, dispose() {} };
}

/** Rain streaks: real geometry on the overlay layer, hidden behind near things by the scene's depth. */
function makeRain(): SceneModule {
  const count = 900;
  const material = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest: false, blending: AdditiveBlending });
  material.colorNode = vec3(0.35, 0.33, 0.28);
  material.opacityNode = step(1.5, renderer.nodes.viewDistance(screenUV)).mul(sin(uv().y.mul(Math.PI)));
  const mesh = new InstancedMesh(new PlaneGeometry(0.004, 0.28), material, count);
  mesh.frustumCulled = false;
  const m = new Matrix4();
  const seeds = Array.from({ length: count }, (_, i) => [((i * 0.7548) % 1) * 8 - 4, ((i * 0.5698) % 1) * 4, ((i * 0.3247) % 1) * 7 + 1.5] as const);
  return {
    root: mesh,
    update({ camera, env }) {
      for (let i = 0; i < count; i++) {
        const [x, y, z] = seeds[i]!;
        const drop = ((y - env.time * 5.5) % 4 + 4) % 4;
        mesh.setMatrixAt(i, m.makeTranslation(camera.position[0] + x, camera.position[1] + drop - 2, camera.position[2] - z));
      }
      mesh.instanceMatrix.needsUpdate = true;
    },
    dispose() {},
  };
}

// ---------------------------------------------------------------- plug-ins, in the smallest form that works
const effects: EffectsBuilder = ({ color: image, motion, u }) => {
  const blurred = Fn(() => {
    const at = uv();
    const smear = motion(at).mul(u.shutter).toConst();
    const total = vec3(0).toVar();
    Loop({ start: int(0), end: int(8) }, ({ i }) => {
      total.addAssign(image.sample(at.add(smear.mul(float(i).add(0.5).div(8).sub(0.5)))).rgb);
    });
    return vec4(total.div(8), 1);
  })();
  return { image: vec4(blurred.rgb.add(bloom(image, 0.02, 0.6, 5).rgb), 1) };
};

const glass: OverlayBuilder = ({ color: image, u }) => {
  const cell = uv().mul(vec2(u.outputSize.x.div(u.outputSize.y), 1)).mul(9);
  const local = fract(cell).sub(0.5);
  const inside = smoothstep(0.17, 0.13, local.length());
  const bent = uv().sub(local.mul(inside).mul(0.35));
  return vec4(mix(image.sample(uv()).rgb, image.sample(bent).rgb, inside), 1);
};

const debug = query.get('debug');
if (debug === 'motion') renderer.setEffects(({ motion }) => ({ finish: () => vec4(motion().mul(20).abs(), 0, 1) }));
else if (debug === 'depth') renderer.setEffects(({ viewDistance }) => ({ finish: () => vec4(vec3(viewDistance().log2().div(12.6)), 1) }));
const post = flag('post') ? (await import('../post/index')).createBodycamEffects() : null;
if (post) {
  post.params.noiseOn = 0;
  post.params.exposureOn = 0;
  renderer.setEffects(post.build);
}
const modules: SceneModule[] = LAMP_TEST ? [makeLampTest()] : [makeRoad(), makeCabin()];
if (debug === null && !flag('bare') && !LAMP_TEST) {
  renderer.setEffects(effects);
  renderer.addOverlay(glass);
  const rain = makeRain();
  renderer.add(rain, { layer: 'overlay' });
  modules.push(rain);
}
for (const m of modules) renderer.add(m);

// ---------------------------------------------------------------- flight
const frame = neutralFrame();
const rotation = new Quaternion();
const euler = new Euler(0, 0, 0, 'YXZ');
function place(f: FrameContext, t: number): void {
  const moving = STILL ? 0 : 1;
  const z = LAMP_TEST ? 0 : -t * SPEED * moving;
  const sway = LAMP_TEST ? 0 : Math.sin(t * 0.5) * 1.6 * moving;
  const yaw = LAMP_TEST ? Math.sin(t * 2) * 0.25 * moving : -Math.cos(t * 0.5) * 0.1 * moving;
  rotation.setFromEuler(euler.set(Math.sin(t * 7) * 0.004 * moving, yaw, 0)).toArray(f.pose.orientation);
  f.pose.position = [FAR + sway, 0, z];
  f.camera.position = [FAR + sway, 1.15, z];
  rotation.toArray(f.camera.orientation);
  f.camera.shutter = 0.5;
  f.camera.fovY = 1.117;
  f.env.time = t;
  f.vehicle.speed = SPEED;
  for (const m of modules) m.update(f);
  post?.update(f);
}

place(frame, 0);
await renderer.warmup(frame, (d, n) => { info.textContent = `warm-up ${d}/${n}`; });
info.textContent = '';

const DT = 1 / 72;
const stop = query.get('t');
const api = {
  renderer, frame, DT, ready: false,
  /** Draws the frames that lead up to time t and leaves the canvas on t. */
  runTo(t: number, frames = 60): void {
    for (let i = frames; i >= 0; i--) {
      place(frame, t - i * DT);
      if (i === frames) renderer.cut();
      frame.dt = DT;
      renderer.render(frame);
    }
  },
  drawAt(t: number): void {
    place(frame, t);
    renderer.render(frame);
  },
  /** Same image as runTo(t), but every sample taken at time t itself: the reference to compare with. */
  measure: null as unknown,
};
api.measure = installMeasure(renderer, api);
Object.assign(window, { __render: api });

if (stop !== null) {
  api.runTo(Number(stop));
  api.ready = true;
} else {
  let last = performance.now();
  const begin = last;
  let n = 0;
  const loop = (now: number) => {
    frame.dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    place(frame, ((now - begin) / 1000) % 28);
    renderer.render(frame);
    if (n++ % 30 === 0) {
      const s = renderer.stats();
      info.textContent = `${s.internalWidth}x${s.internalHeight} -> ${s.outputWidth}x${s.outputHeight}\n`
        + `draws ${s.drawCalls} (${s.sceneDrawCalls} scene)  tris ${s.triangles}  mats ${s.materials}\n`
        + `textures ${s.textures} / ${(s.textureBytes / 1048576).toFixed(0)} MB`;
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  api.ready = true;
}
