/**
 * Daylight look at the raw track geometry, for judging shapes only.
 *   /tools/track/preview.html?s=100&d=0&h=1.2&ahead=25          from the driver's seat
 *   /tools/track/preview.html?s=100&h=60&back=80&ahead=20       from the air
 *   /tools/track/preview.html?top=1                             the whole circuit
 * tools/track/look.mjs takes many views in one go through window.__view(query).
 * Road colours: blue = puddle, red = repair patch, bright = polished.
 */
import * as THREE from 'three/webgpu';
import { createTrack } from '../../src/track';

const q = new URLSearchParams(location.search);
const num = (k: string, v: number): number => Number(q.get(k) ?? v);
const track = createTrack({ wetness: num('wet', 0.5) });
const geometry = track.buildGeometry();

const renderer = new THREE.WebGPURenderer({ antialias: true });
renderer.setSize(innerWidth, innerHeight);
document.body.append(renderer.domElement);
await renderer.init();
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x9fb4c4);
const camera = new THREE.PerspectiveCamera(num('fov', 60), innerWidth / innerHeight, 0.1, 4000);
scene.add(new THREE.HemisphereLight(0xdfeaff, 0x55504a, 1.6));
const sun = new THREE.DirectionalLight(0xfff2dd, 2.6);
sun.position.set(300, 500, 200);
scene.add(sun);
scene.fog = new THREE.Fog(0x9fb4c4, 200, q.has('top') ? 5000 : 900);

const tint: Record<string, number> = {
  shoulder: 0x9b8f78, terrain: 0x5f7a45, rock: 0x7d756c, kerb: 0xc23b30, concrete: 0xb9b9b4, guardrail: 0xcfd6dc, post: 0x66707a, tunnel: 0xc9b48c,
};
const single = q.get('side') === 'double' ? THREE.DoubleSide : THREE.FrontSide;
let triangles = 0;
for (const m of geometry.meshes) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(m.normals, 3));
  g.setIndex(new THREE.BufferAttribute(m.indices, 1));
  triangles += m.indices.length / 3;
  let mat: THREE.Material;
  if (m.material === 'road') {
    const n = m.positions.length / 3;
    const c = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const [puddle, patch, polish] = [m.colors![i * 3]!, m.colors![i * 3 + 1]!, m.colors![i * 3 + 2]!];
      const u = m.uvs[i * 2]!;
      const line = Math.abs(Math.min(u, 1 - u) - 0.028) < 0.012 ? 0.5 : 0;
      c.set([0.1 + 0.25 * patch + 0.12 * polish + line, 0.1 + 0.12 * polish + 0.15 * puddle + line, 0.11 + 0.12 * polish + 0.75 * puddle + line], i * 3);
    }
    g.setAttribute('color', new THREE.BufferAttribute(c, 3));
    mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 });
  } else {
    mat = new THREE.MeshStandardMaterial({ color: tint[m.material] ?? 0xff00ff, roughness: 0.9, side: single });
  }
  scene.add(new THREE.Mesh(g, mat));
}

const size: Record<string, [number, number, number, number]> = {
  chevron: [0.72, 0.72, 0xffffff, 1.25], brake: [0.8, 0.8, 0xffd23c, 1.55], Sign: [0.95, 0.95, 0xff7a2a, 1.9], marker: [0.12, 1.05, 0xffffff, 0.52],
  Reflector: [0.07, 0.09, 0xff2020, 0], stud: [0.11, 0.05, 0xffffff, 0.02], lampPost: [0.15, 8, 0x444444, 4], mast: [0.6, 64, 0xaa2222, 32],
  pine: [3.2, 9.5, 0x2e4a2a, 4.7], tree: [3.4, 7, 0x44602f, 3.5], scrub: [1.8, 1.5, 0x56703a, 0.7], grass: [0.5, 0.55, 0x7c9450, 0.25], rock: [1, 1, 0x8b837a, 0.2],
  tunnel_exit: [0.6, 0.3, 0x20c050, 0], tunnel_phone: [0.9, 2, 0x2060ff, 1],
};
const plate = new THREE.PlaneGeometry(1, 1);
const buckets = new Map<string, THREE.Matrix4[]>();
for (const p of geometry.props) {
  const key = Object.keys(size).find((k) => p.kind.includes(k));
  if (!key) throw new Error(`no size for ${p.kind}`);
  const [w, h, , lift] = size[key]!;
  const m = new THREE.Matrix4().compose(
    new THREE.Vector3(p.position[0], p.position[1] + lift * p.scale, p.position[2]),
    new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), p.yaw),
    new THREE.Vector3(w * p.scale, h * p.scale, 1),
  );
  buckets.set(key, [...(buckets.get(key) ?? []), m]);
}
for (const [key, list] of buckets) {
  const flat = /pine|tree|scrub|grass|rock|lampPost|mast/.test(key);
  const inst = new THREE.InstancedMesh(plate, new THREE.MeshBasicMaterial({ color: size[key]![2], side: flat ? THREE.DoubleSide : THREE.FrontSide }), list.length);
  list.forEach((m, i) => inst.setMatrixAt(i, m));
  inst.frustumCulled = false;
  scene.add(inst);
}
for (const l of geometry.lights) {
  const ball = new THREE.Mesh(new THREE.SphereGeometry(0.2), new THREE.MeshBasicMaterial({ color: new THREE.Color(...l.color) }));
  ball.position.set(...l.position);
  scene.add(ball);
}

function view(params: string): void {
  const v = new URLSearchParams(params);
  const n = (k: string, d: number): number => Number(v.get(k) ?? d);
  if (v.has('top')) {
    camera.position.set(n('x', 0), n('h', 900), n('z', 420));
    camera.lookAt(n('x', 0), 40, n('z', 0) - 20);
  } else {
    const s = n('s', 60);
    const a = track.toWorld(s - n('back', 0), n('d', 0), [0, 0, 0]);
    const b = track.toWorld(s + n('ahead', 25), n('ld', 0), [0, 0, 0]);
    camera.position.set(a[0], a[1] + n('h', 1.2), a[2]);
    camera.lookAt(b[0], b[1] + n('lh', 1), b[2]);
  }
  renderer.render(scene, camera);
}
view(location.search);
Object.assign(window, { __view: view, __info: { triangles, props: geometry.props.length } });
