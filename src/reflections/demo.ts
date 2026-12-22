/**
 * Road reflections alone: a wet street with puddles, a row of lit sign boxes on the right, a lit wall on the left,
 * two tail-lights ahead, seen from the driver's eye. None of the signs is a lamp, so everything they do to the
 * road comes from this module. The road and the renderer are the game's own.
 *
 *   /demos/reflections.html
 *   ?level=off|low|high       default high
 *   &v=22                     speed, m/s (0 = parked)
 *   &s=12                     where to start, metres
 *   &stop=240                 draw exactly this many frames, 1/72 s each, then hold the picture
 *   &show=mirror|smear|streak the module's own textures instead of the picture
 *   &look=1                   the tape look of src/post, 0 = clean, none = no post at all
 *   &cabin=1                  a dashboard, a pillar and a mirror in the way
 *   &wet=0.75 &rain=0.6 &scale=0.75 &pitch=-3 &d=-1.8
 */
import { BoxGeometry, Color, Group, Mesh, MeshBasicNodeMaterial, MeshStandardNodeMaterial, SpotLight, Vector3, type Object3D } from 'three/webgpu';
import { float, floor, fract, hash, positionWorld, smoothstep, step, uv, vec2, vec3, vec4 } from 'three/tsl';
import type { SceneModule } from '../core/scene';
import type { TrackFrame, Vec3 } from '../core/types';
import { createBodycamEffects } from '../post';
import { createRenderer, neutralFrame } from '../render';
import { createRoad } from '../road';
import { createDemoCourse } from '../road/demoTrack';
import { roadReflections, type ReflectionLevel } from './index';
import type { N } from './trace';

const query = new URLSearchParams(location.search);
const num = (name: string, fallback: number): number => Number(query.get(name) ?? fallback);
const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
const hud = document.querySelector<HTMLDivElement>('#hud')!;

const game = await createRenderer(canvas, { scale: num('scale', 0.75) });
roadReflections.setLevel((query.get('level') ?? 'high') as ReflectionLevel);
const { track, geometry } = createDemoCourse(-1, true);
const road = await createRoad({ track: track as never, geometry }, { wetness: num('wet', 0.75) });
game.add(road);

// --- the street
const street = new Group();
const box = new BoxGeometry(1, 1, 1);
const f = { position: [0, 0, 0], tangent: [0, 0, -1], right: [1, 0, 0], up: [0, 1, 0] } as unknown as TrackFrame;
const place = (o: Object3D, s: number, d: number, y: number, size: Vec3): void => {
  track.frameAt(s, f);
  o.position.set(f.position[0] + f.right[0] * d, y, f.position[2] + f.right[2] * d);
  o.rotation.y = Math.atan2(-f.tangent[0], -f.tangent[2]);
  o.scale.set(...size);
  street.add(o);
};
const lit = (color: N): MeshBasicNodeMaterial => {
  const m = new MeshBasicNodeMaterial();
  m.colorNode = color;
  return m;
};
/** Colours of the city map's document, luminance 1; faces are 22 % white. */
const SIGNS: [Vec3, number][] = [
  [[3.47, 0.17, 1.91], 250], [[0.07, 1.23, 1.45], 250], [[1.29, 0.96, 0.56], 150], [[4.11, 0.16, 0.12], 200],
  [[0.3, 0.93, 3.73], 250], [[0.07, 1.33, 0.47], 150], [[2.11, 0.38, 3.84], 250], [[0.89, 1.01, 1.24], 150],
];
SIGNS.forEach(([c, light], i) => {
  const face = vec3(...c).mul(0.78).add(0.22).mul(light);
  // Bars of light with gaps, so that a mirror image can be told from a smear.
  const bars = step(0.18, fract((uv() as N).y.mul(5))).mul(step(0.08, (uv() as N).x)).mul(step((uv() as N).x, 0.92));
  const tall = i % 2 === 0;
  const m = lit(face.mul(float(bars).mul(0.95).add(0.05)));
  for (let k = 0; k < 3; k++) place(new Mesh(box, m), 26 + i * 11 + k * 88, 6.4, tall ? 5.5 : 3.6, tall ? [0.3, 5, 1.3] : [0.3, 1.1, 3.4]);
});
// Buildings behind the signs: dark, some windows lit.
const cell = floor(vec2(positionWorld.x.add(positionWorld.z).mul(0.4), positionWorld.y.mul(0.33)));
const pane = fract(vec2(positionWorld.x.add(positionWorld.z).mul(0.4), positionWorld.y.mul(0.33))).sub(0.5).abs();
const windows = step(0.8, hash((cell as N).x.add((cell as N).y.mul(57)).add(5000))).mul(step((pane as N).x, 0.32)).mul(step((pane as N).y, 0.3));
const block = lit(vec3(1.29, 0.96, 0.56).mul(float(windows).mul(14)).add(vec3(0.03, 0.03, 0.035)));
for (let k = 0; k < 13; k++) place(new Mesh(box, block), 20 + k * 22, 13, 9 + (k % 3) * 2, [10, 18 + (k % 3) * 4, 20]);
// The wall on the left: concrete washed with sodium light from fittings every 12 m.
const along = fract((positionWorld as N).z.div(12)).sub(0.5).mul(12);
const wash = along.div(2.6).pow(2).negate().exp().mul(smoothstep(-0.5, 4.2, (positionWorld as N).y));
const wall = lit(vec3(2.03, 0.79, 0.04).mul(float(wash).mul(5).add(0.08)));
const fitting = lit(vec3(2.03, 0.79, 0.04).mul(2500));
for (let k = 0; k < 24; k++) place(new Mesh(box, wall), 6 + k * 12, -5.6, 2.2, [0.4, 4.4, 12.4]);
for (let k = 0; k < 24; k++) place(new Mesh(box, fitting), 12 * k, -5.3, 4.2, [0.16, 0.12, 0.6]);
// A guard rail with posts in front of the signs: thin things in the way of the rays.
const steel = lit(vec3(0.09, 0.095, 0.1));
for (let k = 0; k < 68; k++) place(new Mesh(box, steel), k * 4, 4.3, 0.35, [0.1, 0.7, 0.1]);
for (let k = 0; k < 24; k++) place(new Mesh(box, steel), 6 + k * 12, 4.22, 0.6, [0.05, 0.28, 12.2]);
// Low cloud, lit from below.
const dome = lit(vec3(0.06, 0.045, 0.05).mul(float(1).sub(smoothstep(0, 900, (positionWorld as N).y)).mul(0.8).add(0.2)));
dome.side = 1; // BackSide
const sky = new Mesh(box, dome);
sky.scale.setScalar(4000);
street.add(sky);

// Two tail-lights that drive ahead of us.
const red = lit(vec3(4.11, 0.16, 0.12).mul(400));
const tail = new Group();
const lamps = [-0.6, 0.6].map((x) => {
  const m = new Mesh(box, red);
  m.scale.set(0.32, 0.14, 0.06);
  m.position.set(x, 0.75, 0);
  tail.add(m);
  return m;
});
const boot = new Mesh(box, lit(vec3(0.02)));
boot.scale.set(1.6, 1.1, 0.5);
boot.position.set(0, 0.75, -0.3);
tail.add(boot);
street.add(tail);

const cabin = new Group();
if (num('cabin', 0) > 0) {
  const dark = lit(vec3(0.004));
  const part = (x: number, y: number, z: number, sx: number, sy: number, sz: number, turn = 0): void => {
    const m = new Mesh(box, dark);
    m.position.set(x, y, z);
    m.scale.set(sx, sy, sz);
    m.rotation.z = turn;
    cabin.add(m);
  };
  part(0.3, -0.42, -0.9, 1.8, 0.45, 0.4);
  part(-0.52, 0.1, -0.75, 0.07, 1.2, 0.07, -0.35);
  part(0.42, 0.2, -0.6, 0.24, 0.07, 0.03);
  street.add(cabin);
}
// Dipped beam, roughly.
const beam = new SpotLight(new Color(1.292, 0.958, 0.56), 9000, 0, 0.42, 0.8, 2);
street.add(beam, beam.target);

const scenery: SceneModule = { root: street, update: () => undefined, dispose: () => undefined };
game.add(scenery);

const look = query.get('look') ?? '1';
const show = query.get('show');
const post = look === 'none' || show ? null : createBodycamEffects();
if (post) {
  post.params.look = Number(look);
  game.setEffects(post.build);
} else if (show) {
  const map = roadReflections.textures[show as 'mirror' | 'smear' | 'streak'];
  game.setEffects(() => vec4((map as N).rgb, 1));
}

const frame = neutralFrame();
const v = num('v', 22);
const lane = num('d', -1.8);
const stop = num('stop', 0);
const tilt = (num('pitch', -3) * Math.PI) / 180;
const ahead = new Vector3();
let s = num('s', 12);
let drawn = 0;

function step1(): void {
  const dt = 1 / 72;
  s += v * dt;
  if (s > 215) s = 12;
  track.frameAt(s, f);
  const at: Vec3 = [f.position[0] + f.right[0] * lane, f.position[1], f.position[2] + f.right[2] * lane];
  const yaw = Math.atan2(-f.tangent[0], -f.tangent[2]);
  const c = frame.camera;
  c.position = [at[0], at[1] + 1.15, at[2]];
  c.orientation = [Math.sin(tilt / 2) * Math.cos(yaw / 2), Math.cos(tilt / 2) * Math.sin(yaw / 2), -Math.sin(tilt / 2) * Math.sin(yaw / 2), Math.cos(tilt / 2) * Math.cos(yaw / 2)];
  c.velocity = [f.tangent[0] * v, f.tangent[1] * v, f.tangent[2] * v];
  c.shutter = 0.6;
  frame.pose.position = [at[0], at[1] + 0.53, at[2]];
  frame.pose.orientation = [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)];
  frame.vehicle.s = s;
  frame.vehicle.speed = v;
  frame.env.rain = num('rain', 0.6);
  frame.env.time += dt;
  frame.dt = dt;
  beam.position.set(at[0], at[1] + 0.65, at[2]).addScaledVector(ahead.set(...f.tangent), 1.8);
  beam.target.position.copy(beam.position).addScaledVector(ahead, 20).y -= 1.3;
  cabin.position.set(...c.position);
  cabin.rotation.y = yaw;
  const t = f.right;
  const own: Vec3 = [...t];
  track.frameAt(s + 21 + Math.sin(frame.env.time * 0.7) * 3, f);
  tail.position.set(f.position[0] + own[0] * lane, f.position[1], f.position[2] + own[2] * lane);
  tail.rotation.y = Math.atan2(-f.tangent[0], -f.tangent[2]);
  road.update(frame);
  post?.update(frame);
  game.render(frame);
  drawn++;
}

await game.warmup(frame);
// Not requestAnimationFrame when a fixed number of frames is asked for: the picture must not depend on the clock.
const w = window as unknown as Record<string, unknown>;
const next = (): Promise<unknown> => new Promise((done) => requestAnimationFrame(done));
w.__demo = { game, road, reflections: roadReflections, step: step1, lamps, frame, setLevel: (l: ReflectionLevel) => roadReflections.setLevel(l) };
while (stop === 0 || drawn < stop) {
  await next();
  step1();
  if (drawn % 30 === 0 && query.get('hud') !== '0') {
    const r = game.stats();
    hud.textContent = `${JSON.stringify(roadReflections.stats())}\nscene draws ${r.sceneDrawCalls}   gpu ${JSON.stringify(r.gpuPasses)}`;
  }
}
w.__held = true;
