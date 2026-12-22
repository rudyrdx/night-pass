/**
 * Every texture on a flat panel, lit from the upper left. Owner: textures.
 * demos/textures.html        dry
 * demos/textures.html?wet    darker and glossier, as the game will show them
 * demos/textures.html?flat   colour maps shown directly, unlit: what the measured albedo refers to
 */
import {
  Color,
  Mesh,
  MeshBasicNodeMaterial,
  MeshStandardNodeMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  SpotLight,
  Vector3,
  WebGPURenderer,
} from 'three/webgpu';
import { GENERATED_IDS, TEXTURE_IDS, loadGenerated, loadManifest, loadPBR, loadSky, preloadAll } from './index';

const query = new URLSearchParams(location.search);
const wet = query.has('wet');
const flat = query.has('flat');
const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
const labels = document.querySelector('#labels')!;
const renderer = new WebGPURenderer({ canvas, antialias: true });
await renderer.init();
renderer.setSize(innerWidth, innerHeight, false);

const t0 = performance.now();
await preloadAll({ renderer });
const loadMs = performance.now() - t0;
const uploaded = { count: renderer.info.memory.textures, bytes: renderer.info.memory.texturesSize };
const manifest = await loadManifest();

const scene = new Scene();
scene.background = new Color(0x050505);
scene.environment = await loadSky('kloppenheim_07_puresky');
scene.environmentIntensity = 0.25;
const camera = new PerspectiveCamera(40, innerWidth / innerHeight, 0.1, 100);
camera.position.set(0, 0, 11.6);
camera.updateMatrixWorld();

const COLS = 5;
const SIZE = 2.35;
const GAP = 0.25;
/** uv in metres, so that every surface shows at its real size. */
const metres = new PlaneGeometry(SIZE, SIZE);
const unit = new PlaneGeometry(SIZE, SIZE);

function place(mesh: Mesh, index: number, text: string): void {
  const x = ((index % COLS) - (COLS - 1) / 2) * (SIZE + GAP);
  const y = (1 - Math.floor(index / COLS)) * (SIZE + GAP);
  mesh.position.set(x, y, 0);
  scene.add(mesh);
  const p = new Vector3(x - SIZE / 2, y + SIZE / 2, 0).project(camera);
  const label = document.createElement('div');
  label.textContent = text;
  label.style.whiteSpace = 'pre';
  label.style.left = `${((p.x + 1) / 2) * innerWidth + 4}px`;
  label.style.top = `${((1 - p.y) / 2) * innerHeight + 3}px`;
  labels.append(label);
}

let index = 0;
for (const id of TEXTURE_IDS) {
  const t = await loadPBR(id);
  const geometry = metres.clone();
  const uv = geometry.attributes.uv!;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) * SIZE) / t.sizeM[0], (uv.getY(i) * SIZE) / t.sizeM[1]);
  const lit = new MeshStandardNodeMaterial({
    map: t.map,
    normalMap: t.normalMap,
    aoMap: t.armMap,
    roughnessMap: t.armMap,
    metalnessMap: t.armMap,
    metalness: 1,
    roughness: wet ? 0.45 : 1,
    color: wet ? 0x9a9a9a : 0xffffff,
  });
  const { role, albedo } = manifest.textures[id];
  const text = `${id} (${role}, ${t.sizeM[0]} m)\nalbedo ${albedo.mean.toFixed(3)}${albedo.flag ? `, ${albedo.flag}` : ''}`;
  place(new Mesh(geometry, flat ? new MeshBasicNodeMaterial({ map: t.map }) : lit), index++, text);
}
for (const id of GENERATED_IDS) {
  place(new Mesh(unit, new MeshBasicNodeMaterial({ map: await loadGenerated(id) })), index++, id);
}

const lamp = new SpotLight(0xffe2b8, 900, 0, 0.9, 0.5);
lamp.position.set(-7, 6, 5);
lamp.target.position.set(0.5, 0, 0);
scene.add(lamp, lamp.target);

renderer.render(scene, camera);
renderer.setAnimationLoop(() => renderer.render(scene, camera));

const info = {
  loadMs: Math.round(loadMs),
  uploadedTextures: uploaded.count,
  uploadedMB: +(uploaded.bytes / 1e6).toFixed(1),
  materials: index,
};
Object.assign(window, { __textures: info });
document.querySelector('#info')!.textContent = JSON.stringify(info);
