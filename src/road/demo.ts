/**
 * Stand-alone view of the road.
 *
 *   /demos/road.html                    300 m ribbon with a bend, standing at s = 20
 *   ?course=track&s=800                 the real circuit instead (course=city: the city)
 *   &mirror=1                           a made-up reflection source, to test the socket
 *   ?style=3                            a city road with 3 lanes, crossing, stop lines, arrows (&centre=double)
 *   &colours=0                          ribbon without surface colours (the module's own noise decides)
 *   &s=20 &d=-1.8                       where the car stands, metres
 *   &yaw=0 &pitch=-3 &fov=64 &eye=1.15  camera, degrees and metres
 *   &light=spot                         two plain spot lights instead of the game's beam
 *   &lamp=40                            the orange lamp, metres ahead (0 = none)
 *   &flat=20                            even light in lux from the whole sky: shows the material, not the scene
 *   &cabin=1                            black out what the dash and bonnet hide
 *   &ev=2 &grain=1                      camera exposure and sensor noise (visual-spec.md)
 *   &rain=0.6 &wet=0.75 &head=1 &v=0 (m/s) &studs=1 &high=0
 */
import {
  AmbientLight, BoxGeometry, Color, Mesh, MeshBasicNodeMaterial, NoToneMapping, PerspectiveCamera, PointLight, Quaternion, RenderPipeline, Scene, SpotLight,
  Vector3, WebGPURenderer, type Object3D,
} from 'three/webgpu';
import { Fn, float, hash, mrt, output, pass, screenCoordinate, screenUV, sRGBTransferOETF, step, uniform, vec3, vec4, velocity } from 'three/tsl';
import { traa } from 'three/examples/jsm/tsl/display/TRAANode.js';
import { bloom } from 'three/examples/jsm/tsl/display/BloomNode.js';
import { computeHeadlights, createHeadlightState } from '../core/headlights';
import type { FrameContext, Quat, RoadStyle, TrackFrame, Vec3, VehicleInfo } from '../core/types';
import { createDemoCourse } from './demoTrack';
import { blankFrame } from './geometry';
import { createRoad } from './index';
import type { N } from './wetMaterial';

const query = new URLSearchParams(location.search);
const num = (name: string, fallback: number): number => Number(query.get(name) ?? fallback);
const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
const hud = document.querySelector<HTMLDivElement>('#hud')!;

const renderer = new WebGPURenderer({ canvas, antialias: false, reversedDepthBuffer: true });
renderer.setPixelRatio(1);
renderer.toneMapping = NoToneMapping;
await renderer.init();

const scene = new Scene();
scene.background = new Color(0x000000);
const camera = new PerspectiveCamera(num('fov', 64), 1, 0.05, 4000);

const s0 = num('s', 20);
const d0 = num('d', -1.8);
const onTrack = query.get('course') === 'track' || query.get('course') === 'city';
const lampAhead = num('lamp', 40);
const style: RoadStyle | undefined = query.has('style')
  ? { lanes: num('style', 3), edgeLines: 'solid', centreLine: (query.get('centre') ?? 'double') as RoadStyle['centreLine'], laneLines: 'dashed' }
  : undefined;
let course = createDemoCourse(lampAhead > 0 ? s0 + lampAhead : -1, query.get('colours') !== '0', style);
if (onTrack) {
  const t = query.get('course') === 'city' ? (await import('../track-city')).createCityTrack() : (await import('../track')).createTrack();
  course = { track: t, geometry: t.buildGeometry() };
}
const { track, geometry } = course;
const info = { bodyHalfExtents: [0.76, 0.5, 2.01] } as unknown as VehicleInfo;

const road = await createRoad({ track, geometry }, {
  wetness: num('wet', 0.75),
  // Green up to 6 degrees above the horizon, sure of itself only there.
  mirror: num('mirror', 0) > 0 ? (dir: N) => vec4(0, 3, 0.5, step(dir.y, 0.1)) : null,
});
scene.add(road.root);
const studs = road.root.getObjectByName('road studs');
if (studs && query.get('studs') === '0') studs.visible = false;

for (const l of geometry.lights) {
  const bulbs = new MeshBasicNodeMaterial();
  const lum = 0.2126 * l.color[0] + 0.7152 * l.color[1] + 0.0722 * l.color[2];
  bulbs.colorNode = vec3(...l.color).mul(2500 / lum);
  const b = new Mesh(new BoxGeometry(0.42, 0.06, 0.2), bulbs);
  b.position.set(...l.position);
  scene.add(b);
}

const frame = {
  dt: 1 / 60,
  vehicle: { s: s0, speed: 0 },
  pose: { position: [0, 0, 0] as Vec3, orientation: [0, 0, 0, 1] as Quat },
  env: { rain: num('rain', 0.6), mist: num('mist', 0), enclosed: 0, wiper: 0, wiperDirection: 0, time: 0 },
  headlights: createHeadlightState(),
} as unknown as FrameContext;
frame.headlights!.on = num('head', 1) > 0;
frame.headlights!.highBeam = num('high', 0);

let lighting: { root: Object3D; update(f: FrameContext): void } | null = null;
const spots: SpotLight[] = [];
if (query.get('light') !== 'spot') {
  const { createLighting } = await import('../lighting');
  lighting = await createLighting({ track: onTrack ? (track as never) : null, geometry, info }, { haze: num('mist', 0) > 0 });
  scene.add(lighting.root);
} else {
  for (let i = 0; i < 2; i++) {
    const l = new SpotLight(new Color(1.292, 0.958, 0.56), num('head', 1) * 9000, 0, 0.42, 0.7, 2);
    scene.add(l, l.target);
    spots.push(l);
  }
  for (const g of geometry.lights) {
    const l = new PointLight(new Color(2.027, 0.791, 0.043), g.intensity, 0, 2);
    l.position.set(...g.position);
    scene.add(l);
  }
}

if (num('flat', 0) > 0) scene.add(new AmbientLight(0xffffff, num('flat', 0)));

// The camera of the visual spec, simplified: glow, exposure, noise, hard shoulder, lifted black.
const beauty = pass(scene, camera);
beauty.setMRT(mrt({ output, velocity }));
const pipeline = new RenderPipeline(renderer);
pipeline.outputColorTransform = false;
const steady = traa(beauty.getTextureNode('output'), beauty.getTextureNode('depth'), beauty.getTextureNode('velocity'), camera) as N;
const glow = bloom(steady, 0.035, 0.55, 5) as N;
const tick = uniform(0);
const exposure = 1 / (1.2 * 2 ** num('ev', 2));
const grain = num('grain', 1);
pipeline.outputNode = Fn(() => {
  const x = (query.get('glow') === '0' ? steady.rgb : steady.rgb.add(glow.rgb)).mul(exposure).toVar() as N;
  if (num('cabin', 1) > 0) {
    // Roughly what the dash, bonnet and wheel hide: spec section 15.
    const u = (screenUV as N).x.sub(0.45);
    const top = float(0.665).add(u.mul(u).mul(0.1));
    x.mulAssign(float(1).sub((screenUV as N).y.smoothstep(top, top.add(0.004))));
  }
  if (grain > 0) {
    const c = (screenCoordinate as N).xy.div(1.5).floor();
    const seed = c.x.add(c.y.mul(1931)).add(tick.mul(7919));
    const n = vec3(hash(seed), hash(seed.add(1e6)), hash(seed.add(2e6))).add(hash(seed.add(3e6))).sub(1) as N;
    x.addAssign(n.mul(x.dot(vec3(0.33)).max(0).mul(0.0018).add(0.000012).sqrt()).mul(0.9 * grain));
  }
  const over = x.sub(0.7).div(0.3).max(0) as N;
  const e2 = over.mul(2).exp();
  const shoulder = e2.sub(1).div(e2.add(1)).mul(0.3).add(0.7);
  const y = (step(0.7, x) as N).mix(x.max(0), shoulder.min(1));
  return vec4((sRGBTransferOETF(y) as N).mul(0.96).add(0.04), float(1));
})() as never;

const f: TrackFrame = blankFrame();
const q = new Quaternion();
const qPitch = new Quaternion();
const X = new Vector3(1, 0, 0);
const Y = new Vector3(0, 1, 0);
const p: Vec3 = [0, 0, 0];
const eye = num('eye', 1.15);
const speed = num('v', 0);
let s = s0;

function place(dt: number): void {
  s += speed * dt;
  if (s > track.length - 60) s = s0;
  track.frameAt(s, f);
  track.toWorld(s, d0, p);
  q.setFromAxisAngle(Y, Math.atan2(-f.tangent[0], -f.tangent[2])).multiply(qPitch.setFromAxisAngle(X, Math.asin(f.tangent[1])));
  frame.pose.position[0] = p[0];
  frame.pose.position[1] = p[1] + 0.53;
  frame.pose.position[2] = p[2];
  frame.pose.orientation[0] = q.x;
  frame.pose.orientation[1] = q.y;
  frame.pose.orientation[2] = q.z;
  frame.pose.orientation[3] = q.w;
  frame.vehicle.s = s;
  const h = computeHeadlights(frame.pose, info, frame.headlights!);
  camera.position.set(p[0], p[1] + eye, p[2]);
  camera.quaternion.copy(q);
  camera.rotateY((num('yaw', 0) * Math.PI) / 180);
  camera.rotateX((num('pitch', -3) * Math.PI) / 180);
  // The lights work part of the lamps out for the camera of the frame.
  camera.position.toArray(frame.camera.position);
  frame.camera.orientation = [camera.quaternion.x, camera.quaternion.y, camera.quaternion.z, camera.quaternion.w];
  spots.forEach((l, i) => {
    l.position.set(...(i ? h.right : h.left));
    l.target.position.set(l.position.x + h.direction[0] * 20, l.position.y + h.direction[1] * 20 - 1.6, l.position.z + h.direction[2] * 20);
  });
}

function resize(): void {
  renderer.setSize(innerWidth, innerHeight, false);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();
place(0);

let last = performance.now();
void renderer.setAnimationLoop((now: number) => {
  frame.dt = Math.min(0.1, (now - last) / 1000);
  frame.env.time = now / 1000;
  last = now;
  tick.value = (tick.value + 1) % 256;
  place(frame.dt);
  lighting?.update(frame);
  road.update(frame);
  pipeline.render();
  hud.textContent = query.get('hud') === '0' ? '' : `s ${s.toFixed(0)} m   ${JSON.stringify(road.stats())}`;
});
(window as unknown as { __road: unknown }).__road = { road, renderer, scene, camera };
