/**
 * The ghost module on its own.
 *
 *   /demos/ghost.html                 follow the ghost: it pulls away, brakes for a bend, comes back
 *   ?d=60&brake=1                     hold it 60 m ahead, braking
 *   ?rain=0.5 &mist=0.2 &gain=0.25    weather, exposure
 *   ?set=real                         the real track, road, lighting, renderer and camera effects
 *      &s=300                         where on the course the camera stands
 *   ?hud=0  ?ghost=0
 */
import type { CameraState, FrameContext, GhostState, Pose, TrackFrame, VehicleInfo, VehicleState } from '../core/types';
import { createGhost, type GhostModule } from './index';

const query = new URLSearchParams(location.search);
const num = (k: string, fallback: number): number => (query.has(k) ? Number(query.get(k)) : fallback);
const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
const hud = document.querySelector<HTMLDivElement>('#hud')!;

const info = { bodyHalfExtents: [0.825, 0.6, 2.165], wheelRadius: 0.295 } as unknown as VehicleInfo;
const CG = 0.5;
/** What the page shows; `window.__demo` changes it from the console or a script. */
const view = {
  d: query.has('d') ? num('d', 60) : null,
  brake: num('brake', 0),
  speed: num('v', query.has('d') ? 0 : 20),
  lane: num('lane', 1.7),
  ghostLane: num('glane', 1.7),
};

type DemoFrame = FrameContext & { ghost: GhostState };
const newPose = (): Pose => ({ position: [0, 0, 0], orientation: [0, 0, 0, 1] });
const frame = {
  dt: 1 / 60,
  vehicle: { s: 0, speed: view.speed } as unknown as VehicleState,
  pose: newPose(),
  camera: {
    position: [0, 0, 0], orientation: [0, 0, 0, 1], fovY: (64 * Math.PI) / 180, velocity: [0, 0, 0], angularVelocity: [0, 0, 0], shutter: 0.6, shake: 0,
  } as CameraState,
  env: { rain: num('rain', 0.5), mist: num('mist', 0.2), enclosed: 0, wiper: 0, wiperDirection: 0, time: 0 },
  controls: { steer: 0, throttle: 0, brake: 0, handbrake: 0, shiftUp: false, shiftDown: false, analog: false },
  ghost: { pose: newPose(), brake: num('brake', 0), visible: query.get('ghost') !== '0' },
} as DemoFrame;

/** Anything that knows where the road is. */
type Place = (s: number, d: number, out: Pose) => void;

let travelled = num('s', query.get('set') === 'real' ? 200 : 20);

/** Gap and brake over a 24 s loop: away, hard on the brakes, then the player catches up. */
function script(t: number): { gap: number; brake: number } {
  if (view.d !== null) return { gap: view.d, brake: view.brake };
  const u = t % 24;
  if (u < 11) return { gap: 9 + 151 * (u / 11) ** 1.4, brake: 0 };
  if (u < 14) return { gap: 160 - 58 * ((u - 11) / 3), brake: Math.min(1, (u - 11) * 4) };
  // Close, then a slow last few metres until the player is past it.
  const v = (u - 14) / 10;
  return { gap: 90 * (1 - v) ** 2 + 12 * (1 - v) - 8 * v, brake: u < 15 ? 0.4 : 0 };
}

const EYE = [-0.36, 0.65, 0.16] as const;
const pitch = (num('pitch', -3) * Math.PI) / 180;

function advance(dt: number, place: Place): void {
  frame.dt = dt;
  frame.env.time += dt;
  travelled += view.speed * dt;
  frame.vehicle.s = travelled;
  place(travelled, view.lane, frame.pose);
  const { gap, brake } = script(frame.env.time);
  place(travelled + gap, view.ghostLane, frame.ghost.pose);
  frame.ghost.brake = brake;
  const [x, y, z, w] = frame.pose.orientation;
  const p = frame.camera.position;
  // Eye position, turned with the car.
  const tx = 2 * (y * EYE[2] - z * EYE[1]);
  const ty = 2 * (z * EYE[0] - x * EYE[2]);
  const tz = 2 * (x * EYE[1] - y * EYE[0]);
  p[0] = frame.pose.position[0] + EYE[0] + w * tx + (y * tz - z * ty);
  p[1] = frame.pose.position[1] + EYE[1] + w * ty + (z * tx - x * tz);
  p[2] = frame.pose.position[2] + EYE[2] + w * tz + (x * ty - y * tx);
  const sp = Math.sin(pitch / 2);
  const cp = Math.cos(pitch / 2);
  const o = frame.camera.orientation;
  o[0] = x * cp + w * sp;
  o[1] = y * cp + z * sp;
  o[2] = z * cp - y * sp;
  o[3] = w * cp - x * sp;
}

const show = (ghost: GhostModule, draws: string): void => {
  if (query.get('hud') === '0') return;
  const s = ghost.state;
  hud.textContent = `ghost ${s.distance.toFixed(0)} m  shown ${s.shown.toFixed(2)}  sight ${s.clear.toFixed(2)}  brake ${frame.ghost.brake.toFixed(2)}\n${draws}`;
};

if (query.get('set') === 'real') await real();
else await simple();

// ---------------------------------------------------------------------------

async function simple(): Promise<void> {
  const [{ buildSimpleSet }, { poseHeadlights }] = await Promise.all([import('./demo-set'), import('../lighting')]);
  const set = await buildSimpleSet(canvas, num('gain', 0.25));
  const ghost = await createGhost();
  set.scene.add(ghost.root);
  run(set.place, ghost, () => {
    poseHeadlights(frame.pose, info);
    ghost.update(frame);
    set.draw(frame);
    return `${set.drawCalls()} draws in the whole demo`;
  });
}

async function real(): Promise<void> {
  const [{ createTrack }, { createRoad }, { createLighting }, { createRenderer, neutralFrame }, { createBodycamEffects }] = await Promise.all([
    import('../track'), import('../road'), import('../lighting'), import('../render'), import('../post'),
  ]);
  const { Quaternion, Matrix4, Vector3, Mesh, BufferGeometry, BufferAttribute, MeshStandardNodeMaterial, Group } = await import('three/webgpu');
  frame.vehicle = Object.assign(neutralFrame().vehicle, { speed: view.speed });
  const track = createTrack();
  const geometry = track.buildGeometry();
  const renderer = await createRenderer(canvas, { scale: num('scale', 0.75) });
  const post = createBodycamEffects();
  if (query.get('post') !== '0') renderer.setEffects(post.build);

  // Everything beside the road, in plain grey: enough to see corners and barriers hide the ghost.
  const plain = new MeshStandardNodeMaterial({ color: 0x4a4a48, roughness: 0.7, side: 2 });
  const rest = new Group();
  for (const m of geometry.meshes) {
    if (['road', 'kerb', 'shoulder'].includes(m.material)) continue;
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(m.positions, 3));
    g.setAttribute('normal', new BufferAttribute(m.normals, 3));
    g.setIndex(new BufferAttribute(m.indices, 1));
    rest.add(new Mesh(g, plain));
  }
  const ghost = await createGhost({ track });
  const modules = [await createLighting({ track, geometry, info }), await createRoad({ track, geometry }), { root: rest, update() {}, dispose() {} }, ghost];
  for (const m of modules) renderer.add(m);

  const f: TrackFrame = {
    s: 0, position: [0, 0, 0], tangent: [0, 0, -1], right: [1, 0, 0], up: [0, 1, 0], halfWidth: 4, leftLimit: -5, rightLimit: 5,
    leftBarrier: 'none', rightBarrier: 'none', curvature: 0, grade: 0, bank: 0,
  };
  const basis = new Matrix4();
  const q = new Quaternion();
  const [r, u, b] = [new Vector3(), new Vector3(), new Vector3()];
  const place: Place = (s, d, out) => {
    const at = ((s % track.length) + track.length) % track.length;
    track.frameAt(at, f);
    track.toWorld(at, d, out.position);
    r.fromArray(f.right);
    u.fromArray(f.up);
    b.fromArray(f.tangent).negate();
    q.setFromRotationMatrix(basis.makeBasis(r, u, b));
    out.position[0] += u.x * CG;
    out.position[1] += u.y * CG;
    out.position[2] += u.z * CG;
    out.orientation[0] = q.x;
    out.orientation[1] = q.y;
    out.orientation[2] = q.z;
    out.orientation[3] = q.w;
  };
  advance(1 / 60, place);
  for (const m of modules) m.update(frame);
  await renderer.warmup(frame);
  post.settle();
  run(place, ghost, () => {
    for (const m of modules) m.update(frame);
    post.update(frame);
    renderer.render(frame);
    return `real set: ${renderer.stats().drawCalls} draws`;
  });
}

function run(place: Place, ghost: GhostModule, draw: () => string): void {
  let last = performance.now();
  let n = 0;
  const tick = (now: number): void => {
    const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
    last = now;
    advance(dt, place);
    const text = draw();
    if (n++ % 15 === 0) show(ghost, text);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  const go = (s: number): void => void (travelled = s);
  Object.assign(window, { __demo: { view, frame, ghost, go } });
}
