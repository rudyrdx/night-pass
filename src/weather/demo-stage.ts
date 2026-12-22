/**
 * A minimal night road for the weather demo: a straight, wet lane with a wall, a
 * rail, two sodium lamps, a tunnel, and black shapes where the cabin will be.
 */
import {
  BoxGeometry, BufferGeometry, Color, Float32BufferAttribute, Group, InstancedMesh, Matrix4, Mesh, MeshBasicNodeMaterial, MeshStandardNodeMaterial,
  PlaneGeometry, Shape, ShapeGeometry, type Node,
} from 'three/webgpu';
import { Fn, float, mx_noise_float, positionWorld, vec2, vec3 } from 'three/tsl';
import { SIDE, WINDSCREEN, windscreenPoint } from '../car/layout';
import type { LightInstance, SurfaceSample, Track, TrackFrame, TrackGeometry, Vec3 } from '../core/types';

const LENGTH = 1600;
const HALF = 4;
export const TUNNEL: [number, number] = [420, 560];
const LAMPS = [70, 104, 300, 334, TUNNEL[1] + 9];

/** s runs along world -Z from the origin. */
export function demoTrack(): Track {
  const lights: LightInstance[] = LAMPS.map((s, i) => ({ kind: 'streetLamp', position: [i % 2 ? -5 : 5, 8, -s] as Vec3, color: [1, 0.39, 0.02] as Vec3, intensity: 4000, s }));
  for (let s = TUNNEL[0] + 5; s < TUNNEL[1]; s += 10) lights.push({ kind: 'tunnelLamp', position: [0, 5, -s], color: [1, 0.39, 0.02], intensity: 2000, s });
  const geometry: TrackGeometry = { meshes: [], props: [], lights };
  return {
    id: 'weather-demo', name: 'Weather demo', length: LENGTH, closed: false, gridS: 0, startS: 0, finishS: LENGTH, sectorS: [],
    zones: [{ kind: 'tunnel', startS: TUNNEL[0], endS: TUNNEL[1] }],
    sampleSurface(x: number, z: number, out: SurfaceSample): SurfaceSample {
      out.height = 0; out.normal[0] = 0; out.normal[1] = 1; out.normal[2] = 0; out.kind = 'asphalt'; out.wetness = 0.6; out.grip = 0.7;
      out.rollingResistance = 0.012; out.roughness = 0.2; out.s = -z; out.d = x; out.onRoad = Math.abs(x) < HALF;
      return out;
    },
    frameAt(s: number, out: TrackFrame): TrackFrame {
      out.s = s;
      out.position[0] = 0; out.position[1] = 0; out.position[2] = -s;
      out.tangent[0] = 0; out.tangent[1] = 0; out.tangent[2] = -1;
      out.right[0] = 1; out.right[1] = 0; out.right[2] = 0;
      out.up[0] = 0; out.up[1] = 1; out.up[2] = 0;
      out.halfWidth = HALF; out.leftLimit = -5.5; out.rightLimit = 5.5;
      return out;
    },
    toWorld(s: number, d: number, out: Vec3): Vec3 {
      out[0] = d; out[1] = 0; out[2] = -s;
      return out;
    },
    buildGeometry: () => geometry,
  };
}

export function buildStage(track: Track): Group {
  const g = new Group();
  const p = positionWorld;
  const road = new MeshStandardNodeMaterial();
  road.colorNode = Fn(() => {
    const n = mx_noise_float(p.xz.mul(38)).mul(0.35).add(mx_noise_float(p.xz.mul(0.6)).mul(0.25)).add(1);
    const edge = p.x.abs().sub(3.7).abs().smoothstep(0.08, 0.06);
    const dash = p.x.abs().smoothstep(0.08, 0.06).mul(p.z.div(9).fract().smoothstep(0.35, 0.36));
    const worn = mx_noise_float(p.xz.mul(9)).mul(0.4).add(0.6);
    return vec3(n.mul(0.05)).add(edge.max(dash).mul(worn).mul(0.35));
  })() as unknown as Node<'vec3'>;
  road.roughnessNode = Fn(() => {
    const puddle = mx_noise_float(p.xz.mul(vec2(0.55, 0.16))).add(p.x.abs().sub(1.6).abs().mul(-0.5)).smoothstep(-0.1, 0.35);
    return float(0.42).sub(puddle.mul(0.32)).add(mx_noise_float(p.xz.mul(21)).mul(0.05));
  })() as unknown as Node<'float'>;
  const plane = new Mesh(new PlaneGeometry(11.2, LENGTH + 80), road);
  plane.rotation.x = -Math.PI / 2;
  plane.position.z = -LENGTH / 2;
  g.add(plane);

  const concrete = new MeshStandardNodeMaterial({ roughness: 0.6 });
  concrete.colorNode = Fn(() => {
    const n = mx_noise_float(vec3(p.z.mul(0.7), p.y.mul(2), 1)).mul(0.3).add(mx_noise_float(vec3(p.z.mul(9), p.y.mul(1.2), 3)).mul(0.25)).add(1);
    return vec3(n.mul(0.2)).mul(p.z.div(6).fract().smoothstep(0, 0.012));
  })() as unknown as Node<'vec3'>;
  const wall = new Mesh(new BoxGeometry(0.4, 1, LENGTH), concrete);
  wall.position.set(5.7, 0.5, -LENGTH / 2);
  g.add(wall);

  const m = new Matrix4();
  const metal = new MeshStandardNodeMaterial({ color: 0x9a9a9a, roughness: 0.45, metalness: 0.2 });
  const rail = new Mesh(new BoxGeometry(0.06, 0.3, LENGTH), metal);
  rail.position.set(-5.4, 0.62, -LENGTH / 2);
  g.add(rail);
  const posts = new InstancedMesh(new BoxGeometry(0.1, 0.8, 0.12), metal, 400);
  for (let i = 0; i < 400; i++) posts.setMatrixAt(i, m.makeTranslation(-5.5, 0.4, -i * 4));
  posts.frustumCulled = false;
  g.add(posts);

  // Reflectors: small, very bright when the beam finds them.
  const dots = new InstancedMesh(new BoxGeometry(0.05, 0.12, 0.02), new MeshBasicNodeMaterial({ color: new Color(9, 9, 8) }), 64);
  for (let i = 0; i < 64; i++) dots.setMatrixAt(i, m.makeTranslation(i % 2 ? 5.45 : -5.3, 0.75, -20 - Math.floor(i / 2) * 25));
  dots.frustumCulled = false;
  g.add(dots);

  // Trees or rock: dark verticals beyond the road that only a lamp touches.
  const bank = new MeshStandardNodeMaterial({ roughness: 0.8 });
  bank.colorNode = Fn(() => vec3(mx_noise_float(p.mul(1.3)).mul(0.02).add(0.03)))() as unknown as Node<'vec3'>;
  for (const side of [-1, 1]) {
    const b = new Mesh(new PlaneGeometry(LENGTH, 14, 1, 1), bank);
    b.rotation.y = side * -Math.PI / 2;
    b.position.set(side * 19, 5, -LENGTH / 2);
    g.add(b);
  }

  const face = new MeshBasicNodeMaterial();
  face.colorNode = vec3(2.027, 0.791, 0.043).mul(9000);
  const lights = track.buildGeometry().lights;
  const heads = new InstancedMesh(new BoxGeometry(0.3, 0.12, 0.6), face, lights.length);
  const poles = new InstancedMesh(new BoxGeometry(0.12, 8, 0.12), metal, lights.length);
  lights.forEach((l, i) => {
    heads.setMatrixAt(i, m.makeTranslation(l.position[0], l.position[1], l.position[2]));
    const street = l.kind === 'streetLamp';
    poles.setMatrixAt(i, street ? m.makeTranslation(l.position[0] * 1.35, 4, l.position[2]) : m.makeTranslation(0, -20, 0));
  });
  heads.frustumCulled = poles.frustumCulled = false;
  g.add(heads, poles);

  // Tunnel: portal face and tube.
  const len = TUNNEL[1] - TUNNEL[0];
  const midZ = -(TUNNEL[0] + TUNNEL[1]) / 2;
  const tube = (w: number, h: number, x: number, y: number) => {
    const t = new Mesh(new BoxGeometry(w, h, len), concrete);
    t.position.set(x, y, midZ);
    g.add(t);
  };
  tube(0.6, 6, -6, 3);
  tube(0.6, 6, 6, 3);
  tube(12.6, 0.6, 0, 6);
  for (const [w, h, x, y] of [[8, 14, -10, 6], [8, 14, 10, 6], [12, 6, 0, 9]] as const) {
    const q = new Mesh(new BoxGeometry(w, h, 0.8), concrete);
    q.position.set(x, y, -TUNNEL[0]);
    g.add(q);
  }

  // The far valley: a few points of light.
  const far = new InstancedMesh(new BoxGeometry(2.5, 2.5, 2.5), new MeshBasicNodeMaterial({ color: new Color(8, 5, 2) }), 40);
  for (let i = 0; i < 40; i++) far.setMatrixAt(i, m.makeTranslation(-900 + ((i * 797) % 1800), 24 + ((i * 37) % 30), -LENGTH - 900));
  far.frustumCulled = false;
  g.add(far);
  return g;
}

/** Everything that is not glass, as flat black shapes in the body frame. */
export function buildCabinStandIn(): Group {
  const g = new Group();
  const black = new MeshBasicNodeMaterial({ color: 0x000000, side: 2 });
  const a: Vec3 = [0, 0, 0];
  const tris: number[] = [];
  const quad = (p0: Vec3, p1: Vec3, p2: Vec3, p3: Vec3) => tris.push(...p0, ...p1, ...p2, ...p0, ...p2, ...p3);
  const at = (s: number, t: number): Vec3 => [...windscreenPoint(s, t, a)] as Vec3;
  const W = WINDSCREEN;
  // Pillars and header around the windscreen.
  for (const side of [-1, 1]) {
    const lo = at(side, 0);
    const hi = at(side, 1);
    quad(lo, hi, [side * SIDE.x1, SIDE.y1, SIDE.front[1]], [side * SIDE.x0, SIDE.y0, SIDE.front[0]]);
    // Rear pillar and the body behind the front door glass.
    quad([side * SIDE.x0, SIDE.y0, SIDE.bPillar[0]], [side * SIDE.x1, SIDE.y1, SIDE.bPillar[1]], [side * SIDE.x1, SIDE.y1, 1.2], [side * SIDE.x0, SIDE.y0, 1.2]);
    quad([side * 0.76, -0.6, -1], [side * 0.76, SIDE.y0, -0.95], [side * SIDE.x0, SIDE.y0, 1.2], [side * 0.76, -0.6, 1.2]);
  }
  quad(at(-1, 1), at(1, 1), [SIDE.x1, SIDE.y1 + 0.05, 1.2], [-SIDE.x1, SIDE.y1 + 0.05, 1.2]);
  quad(at(-1, 0.97), at(1, 0.97), [SIDE.x1, SIDE.y1 + 0.03, 0.2], [-SIDE.x1, SIDE.y1 + 0.03, 0.2]);
  // Dash.
  quad([-0.8, W.origin[1] - 0.02, -0.82], [0.8, W.origin[1] - 0.02, -0.82], [0.8, 0.41, -0.42], [-0.8, 0.41, -0.42]);
  quad([-0.8, 0.41, -0.42], [0.8, 0.41, -0.42], [0.8, -0.4, -0.3], [-0.8, -0.4, -0.3]);
  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(tris, 3));
  g.add(new Mesh(geo, black));
  // Bonnet, dark paint.
  const bonnet = new Mesh(new BoxGeometry(1.5, 0.05, 1.15), new MeshStandardNodeMaterial({ color: 0x080808, roughness: 0.3 }));
  bonnet.position.set(0, 0.36, -1.45);
  g.add(bonnet);
  const hood = new Shape();
  hood.absarc(0, 0, 0.17, 0, Math.PI);
  const binnacle = new Mesh(new ShapeGeometry(hood), black);
  binnacle.position.set(-0.36, 0.4, -0.5);
  g.add(binnacle);
  return g;
}
