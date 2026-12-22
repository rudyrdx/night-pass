/**
 * Daylight look at the raw city geometry, for judging shapes only. Same views
 * as tools/track/preview.ts; `node tools/track-city/look.mjs` takes many.
 *   ?s=100&d=0&h=1.2&ahead=25          from the driver's seat
 *   ?s=100&h=60&back=80&ahead=20       from the air
 * Road colours: blue = puddle, red = repair patch, bright = polished.
 */
import * as THREE from 'three/webgpu';
import { SIGN_COLOURS, createCityTrack, unpackSign } from '../../src/track-city';

const track = createCityTrack();
const geometry = track.buildGeometry();
const renderer = new THREE.WebGPURenderer({ antialias: true });
renderer.setSize(innerWidth, innerHeight);
document.body.append(renderer.domElement);
await renderer.init();
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x9fb4c4);
scene.fog = new THREE.Fog(0x9fb4c4, 200, 1100);
const camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.1, 4000);
scene.add(new THREE.HemisphereLight(0xdfeaff, 0x55504a, 1.6));
const sun = new THREE.DirectionalLight(0xfff2dd, 2.6);
sun.position.set(300, 500, 200);
scene.add(sun);

let triangles = 0;
for (const m of geometry.meshes) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(m.normals, 3));
  g.setIndex(new THREE.BufferAttribute(m.indices, 1));
  triangles += m.indices.length / 3;
  const n = m.positions.length / 3;
  const c = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const [r, gr, b] = m.colors ? [m.colors[i * 3]!, m.colors[i * 3 + 1]!, m.colors[i * 3 + 2]!] : [0, 0, 0];
    const u = m.uvs[i * 2]!;
    const v = m.uvs[i * 2 + 1]!;
    if (m.material === 'road') {
      const line = Math.abs(Math.min(u, 1 - u) - 0.028) < 0.012 ? 0.5 : 0;
      c.set([0.08 + 0.25 * gr + 0.14 * b + line, 0.08 + 0.14 * b + 0.15 * r + line, 0.09 + 0.14 * b + 0.75 * r + line], i * 3);
    } else if (m.material === 'facade') {
      const floor = v < 4.4 ? 0.7 : 1;
      c.set([(0.25 + 0.35 * r) * floor, (0.3 + 0.2 * r) * floor, (b > 0.5 ? 0.55 : 0.3) * floor], i * 3);
    } else {
      const flat: Record<string, number[]> = { concrete: [0.45, 0.45, 0.43], tunnel: [0.5, 0.42, 0.3], marking: [0.95, 0.95, 0.9], metal: [0.2, 0.45, 0.5], water: [0.02, 0.05, 0.1] };
      c.set(flat[m.material] ?? [1, 0, 1], i * 3);
    }
  }
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  const decal = m.material === 'marking' || m.material === 'metal';
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, polygonOffset: decal, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  scene.add(new THREE.Mesh(g, mat));
}

const box = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
const colourOf = (kind: string, variant?: number): THREE.Color => {
  if (variant !== undefined) {
    const [r, g, b] = SIGN_COLOURS[unpackSign(variant).colour]![1];
    const m = Math.max(r, g, b);
    return new THREE.Color(r / m, g / m, b / m);
  }
  return new THREE.Color(/chevron|brake/.test(kind) ? 0xffd23c : /Reflector|bollard|signal/.test(kind) ? 0xff2020 : /stud/.test(kind) ? 0xffffff : /flyover|viaduct|pillar|bridge/.test(kind) ? 0xa09a90 : 0x505860);
};
const one = new THREE.Matrix4();
const boxes: [THREE.Matrix4, THREE.Color][] = [];
for (const p of geometry.props) {
  if (p.kind === 'gantry' || p.kind === 'pedestrian_bridge') continue;
  const [w, h, d] = p.size;
  const lift = p.kind === 'flyover' || p.kind === 'viaduct' ? 6.1 : /chevron|brake/.test(p.kind) ? 0.9 : 0;
  one.compose(
    new THREE.Vector3(p.position[0], p.position[1] + lift, p.position[2]),
    new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), p.yaw),
    new THREE.Vector3(w, h, Math.max(d, 0.05)),
  );
  boxes.push([one.clone(), colourOf(p.kind, p.variant)]);
}
for (const p of geometry.props) {
  if (p.kind !== 'gantry' && p.kind !== 'pedestrian_bridge') continue;
  const [w, h, d] = p.size;
  const turn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), p.yaw);
  const add = (x: number, y: number, sx: number, sy: number): void => {
    const o = new THREE.Vector3(x, y, 0).applyQuaternion(turn).add(new THREE.Vector3(...p.position));
    boxes.push([new THREE.Matrix4().compose(o, turn, new THREE.Vector3(sx, sy, d)), colourOf(p.kind)]);
  };
  const clear = p.kind === 'gantry' ? h : 5.5;
  add(0, clear, w, 0.8);
  for (const x of [-w / 2, w / 2]) add(x, 0, 0.4, clear);
}
const inst = new THREE.InstancedMesh(box, new THREE.MeshLambertMaterial(), boxes.length);
boxes.forEach(([m, c], i) => {
  inst.setMatrixAt(i, m);
  inst.setColorAt(i, c);
});
inst.frustumCulled = false;
scene.add(inst);
for (const l of geometry.lights) {
  const ball = new THREE.Mesh(new THREE.SphereGeometry(0.25), new THREE.MeshBasicMaterial({ color: new THREE.Color(...l.color) }));
  ball.position.set(...l.position);
  scene.add(ball);
}

function view(params: string): void {
  const v = new URLSearchParams(params);
  const n = (k: string, d: number): number => Number(v.get(k) ?? d);
  const s = n('s', 60);
  const a = track.toWorld(s - n('back', 0), n('d', 0), [0, 0, 0]);
  const b = track.toWorld(s + n('ahead', 25), n('ld', 0), [0, 0, 0]);
  camera.position.set(a[0], a[1] + n('h', 1.2), a[2]);
  camera.lookAt(b[0], b[1] + n('lh', 1), b[2]);
  renderer.render(scene, camera);
}
view(location.search);
Object.assign(window, { __view: view, __info: { triangles, props: geometry.props.length, buildings: geometry.buildings.length } });
