/** A stand-in night road for judging the picture: lit asphalt, small bright lamps, grey shapes, dark cabin. */
import {
  BoxGeometry, CanvasTexture, CylinderGeometry, Group, InstancedMesh, Matrix4, Mesh, MeshBasicNodeMaterial, MeshStandardNodeMaterial,
  Object3D, PlaneGeometry, PointLight, Quaternion, RepeatWrapping, Scene, SphereGeometry, SpotLight, SRGBColorSpace, TextureLoader, TorusGeometry, Vector3, Euler,
} from 'three/webgpu';
import type { Texture } from 'three/webgpu';
import { neutralFrame } from '../../render/neutralFrame';
import type { FrameContext } from '../../core/types';

const LAMP_GAP = 38;
const LAMPS = 14;
// reference/visual-spec.md section 3, linear, unit luminance
const SODIUM = [2.027, 0.791, 0.043] as const;
const LED = [0.887, 1.009, 1.244] as const;
const HALOGEN = [1.292, 0.958, 0.56] as const;

export interface DemoScene {
  scene: Scene;
  /** Turns the camera to the left, radians. */
  look: number;
  /** Puts car, camera and lights where they are at time t, and fills the frame. */
  at(t: number, dt: number): FrameContext;
}

async function load(path: string, srgb: boolean, rx: number, ry: number): Promise<Texture> {
  const t = await new TextureLoader().loadAsync(path);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.repeat.set(rx, ry);
  t.anisotropy = 8;
  if (srgb) t.colorSpace = SRGBColorSpace;
  return t;
}

function dialTexture(): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d')!;
  g.fillStyle = '#000';
  g.fillRect(0, 0, 256, 256);
  g.strokeStyle = g.fillStyle = '#ff5a1e';
  g.lineWidth = 5;
  g.font = 'bold 24px sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  for (let i = 0; i <= 8; i++) {
    const a = Math.PI * (0.75 + (1.5 * i) / 8);
    const x = Math.cos(a);
    const y = Math.sin(a);
    g.beginPath();
    g.moveTo(128 + x * 118, 128 + y * 118);
    g.lineTo(128 + x * 100, 128 + y * 100);
    g.stroke();
    g.fillText(String(i), 128 + x * 78, 128 + y * 78);
  }
  g.lineWidth = 7;
  g.beginPath();
  g.moveTo(128, 128);
  g.lineTo(128 + 70, 128 - 60);
  g.stroke();
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  return t;
}

export async function createDemoScene(mist: number, rain: number, light: number): Promise<DemoScene> {
  const scene = new Scene();
  const tex = `${import.meta.env.BASE_URL}assets/textures/`;
  const LENGTH = 700;
  const [diff, nor, arm, cDiff, cNor] = await Promise.all([
    load(`${tex}asphalt_02/asphalt_02_diff_2k.jpg`, true, 3, LENGTH / 3),
    load(`${tex}asphalt_02/asphalt_02_nor_gl_2k.jpg`, false, 3, LENGTH / 3),
    load(`${tex}asphalt_02/asphalt_02_arm_2k.jpg`, false, 3, LENGTH / 3),
    load(`${tex}concrete_layers_02/concrete_layers_02_diff_1k.jpg`, true, 1, 1),
    load(`${tex}concrete_layers_02/concrete_layers_02_nor_gl_1k.jpg`, false, 1, 1),
  ]);

  const road = new Mesh(new PlaneGeometry(9, LENGTH), new MeshStandardNodeMaterial({ map: diff, normalMap: nor, roughnessMap: arm, roughness: 0.75 }));
  road.rotation.x = -Math.PI / 2;
  road.position.z = -LENGTH / 2 + 30;
  scene.add(road);
  const verge = new Mesh(new PlaneGeometry(80, LENGTH), new MeshStandardNodeMaterial({ color: 0x1c1f16, roughness: 1 }));
  verge.rotation.x = -Math.PI / 2;
  verge.position.set(0, -0.05, road.position.z);
  scene.add(verge);

  const m = new Matrix4();
  const instanced = (geometry: BoxGeometry | CylinderGeometry | SphereGeometry, material: MeshStandardNodeMaterial | MeshBasicNodeMaterial, places: [number, number, number, number?][]): void => {
    const mesh = new InstancedMesh(geometry, material, places.length);
    places.forEach(([x, y, z, yaw = 0], i) => mesh.setMatrixAt(i, m.compose(new Vector3(x, y, z), new Quaternion().setFromEuler(new Euler(0, yaw, 0)), new Vector3(1, 1, 1))));
    mesh.frustumCulled = false;
    scene.add(mesh);
  };
  const glowing = (color: readonly [number, number, number], luminance: number) => {
    const mat = new MeshBasicNodeMaterial();
    mat.color.setRGB(...color).multiplyScalar(luminance);
    return mat;
  };
  const paint = new MeshStandardNodeMaterial({ color: 0xb8b8b0, roughness: 0.55 });
  const lines: [number, number, number][] = [];
  for (let z = 20; z > -LENGTH + 40; z -= 9) lines.push([0, 0.004, z]);
  instanced(new BoxGeometry(0.12, 0.004, 3), paint, lines);
  instanced(new BoxGeometry(0.14, 0.004, LENGTH), paint, [[-4.1, 0.004, road.position.z], [4.1, 0.004, road.position.z]]);

  const concrete = new MeshStandardNodeMaterial({ map: cDiff, normalMap: cNor, roughness: 0.9 });
  const blocks: [number, number, number, number?][] = [];
  for (let i = 0; i < 60; i++) blocks.push([5.4, 0.4, 10 - i * 3.1, 0.02 * Math.sin(i * 3)]);
  for (let i = 0; i < 12; i++) blocks.push([-6.2 - (i % 3), 0.4, -20 - i * 17, i]);
  instanced(new BoxGeometry(0.5, 0.8, 3), concrete, blocks);
  // A lit wall close to the driver's window, from 250 m on.
  const near: [number, number, number][] = [];
  for (let i = 0; i < 40; i++) near.push([-4.75, 1.4, -250 - i * 3]);
  instanced(new BoxGeometry(0.3, 2.8, 2.98), concrete, near);
  const posts: [number, number, number][] = [];
  for (let i = 0; i < 40; i++) posts.push([-4.9, 0.5, -i * 12]);
  instanced(new BoxGeometry(0.1, 1, 0.05), new MeshStandardNodeMaterial({ color: 0xc8c8c8, roughness: 0.6 }), posts);
  instanced(new BoxGeometry(0.06, 0.12, 0.06), glowing([4, 0.2, 0.02], 6), posts.map(([x, , z]) => [x, 0.85, z + 0.02]));

  const lampAt = (i: number): [number, number, number] => [i % 2 ? 6.4 : -6.4, 6.2, -14 - i * LAMP_GAP];
  const dark = new MeshStandardNodeMaterial({ color: 0x30322f, roughness: 0.8 });
  instanced(new CylinderGeometry(0.06, 0.1, 6.4, 8), dark, Array.from({ length: LAMPS }, (_, i) => [lampAt(i)[0] * 1.05, 3.2, lampAt(i)[2]]));
  instanced(new SphereGeometry(0.2, 12, 8), glowing(SODIUM, 20000), Array.from({ length: LAMPS }, (_, i) => lampAt(i)).filter((_, i) => i % 3 !== 1));
  instanced(new SphereGeometry(0.14, 12, 8), glowing(LED, 60000), Array.from({ length: LAMPS }, (_, i) => lampAt(i)).filter((_, i) => i % 3 === 1));
  instanced(new SphereGeometry(0.4, 8, 6), glowing(SODIUM, 40), [[-60, 22, -420], [-52, 21, -430], [40, 34, -520], [74, 30, -500]]);
  const lampLights = Array.from({ length: 4 }, () => new PointLight(0xffffff, 2600 * light, 60, 2));
  scene.add(...lampLights);

  // --- car
  const car = new Group();
  scene.add(car);
  // Unlit: there are no shadows here, and lamps shining through the roof would spoil the black cabin.
  const trim = new MeshBasicNodeMaterial();
  trim.color.setRGB(0.01, 0.01, 0.011);
  const add = (o: Object3D, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): void => {
    o.position.set(x, y, z);
    o.rotation.set(rx, ry, rz);
    car.add(o);
  };
  add(new Mesh(new BoxGeometry(1.7, 0.3, 0.5), trim), 0.35, 0.72, -0.75);
  add(new Mesh(new BoxGeometry(0.5, 0.12, 0.3), trim), 0, 0.92, -0.68);
  add(new Mesh(new BoxGeometry(0.07, 1.1, 0.07), trim), -0.68, 1.25, -0.78, 0.5, 0, -0.12);
  add(new Mesh(new BoxGeometry(0.09, 0.95, 0.09), trim), 1.3, 1.25, -0.72, 0.5, 0, 0.12);
  add(new Mesh(new BoxGeometry(2.2, 0.08, 1.2), trim), 0.37, 1.62, 0.05);
  add(new Mesh(new BoxGeometry(0.06, 0.75, 1.6), trim), -0.62, 0.5, 0.0);
  add(new Mesh(new BoxGeometry(0.24, 0.07, 0.03), trim), 0.37, 1.45, -0.42);
  add(new Mesh(new TorusGeometry(0.18, 0.014, 10, 48), trim), 0, 0.86, -0.42, -0.4);
  const dial = new MeshBasicNodeMaterial({ map: dialTexture() });
  dial.color.multiplyScalar(14);
  add(new Mesh(new PlaneGeometry(0.11, 0.11), dial), -0.065, 0.885, -0.525, -0.25);
  add(new Mesh(new PlaneGeometry(0.11, 0.11), dial), 0.065, 0.885, -0.525, -0.25);
  for (const x of [-0.3, 1.0]) {
    for (const [candela, angle, drop] of [[24000, 0.14, 0.9], [5000, 0.45, 2.6]] as const) {
      const spot = new SpotLight(0xffffff, candela * light, 160, angle, 1, 2);
      spot.color.setRGB(...HALOGEN);
      spot.position.set(x, 0.62, -1.9);
      spot.target.position.set(x + 0.6, 0.62 - drop, -26);
      car.add(spot, spot.target);
    }
  }

  const frame = neutralFrame();
  frame.env.mist = mist;
  frame.env.rain = rain;
  frame.camera.shutter = 1;
  frame.camera.fovY = 1.117; // 64 degrees
  const SPEED = 26;
  const q = new Quaternion();
  const qCar = new Quaternion();
  const e = new Euler(0, 0, 0, 'YXZ');
  const eye = new Vector3();
  const waves = [[0.006, 23, 0.4], [0.004, 41, 1.7], [0.012, 6.3, 0.9]] as const;
  const wobble = (t: number, shift: number): [number, number] => {
    let v = 0;
    let d = 0;
    for (const [a, w, p] of waves) {
      v += a * Math.sin(w * t + p + shift);
      d += a * w * Math.cos(w * t + p + shift);
    }
    return [v, d];
  };

  const demo: DemoScene = {
    scene,
    look: 0,
    at(t, dt) {
      const yaw = 0.05 * Math.sin(t * 0.9);
      const yawRate = 0.045 * Math.cos(t * 0.9);
      const x = -1.7 + 0.35 * Math.sin(t * 0.7);
      car.position.set(x, 0.015 * Math.sin(t * 13), -SPEED * t);
      qCar.setFromAxisAngle(new Vector3(0, 1, 0), yaw);
      car.quaternion.copy(qCar);

      const [px, dpx] = wobble(t, 0);
      const [py, dpy] = wobble(t, 2.1);
      const [pz, dpz] = wobble(t, 4.4);
      e.set(px * 0.8 - 0.06, py * 0.6 - 0.02 + demo.look, pz * 0.5);
      q.copy(qCar).multiply(new Quaternion().setFromEuler(e));
      eye.set(0.01 * Math.sin(t * 9), 1.18 + 0.006 * Math.sin(t * 17), 0.02).applyQuaternion(qCar).add(car.position);

      const nearest = Math.max(0, Math.floor((SPEED * t - 14) / LAMP_GAP));
      lampLights.forEach((l, i) => {
        const [lx, ly, lz] = lampAt(Math.min(LAMPS - 1, nearest + i));
        l.position.set(lx * 0.93, ly - 0.3, lz);
        const [cr, cg, cb] = (nearest + i) % 3 === 1 ? LED : SODIUM;
        l.color.setRGB(cr, cg, cb);
      });

      frame.dt = dt;
      frame.env.time = t;
      frame.vehicle.speed = SPEED;
      frame.vehicle.angularVelocity[1] = yawRate;
      frame.camera.position[0] = eye.x;
      frame.camera.position[1] = eye.y;
      frame.camera.position[2] = eye.z;
      frame.camera.orientation[0] = q.x;
      frame.camera.orientation[1] = q.y;
      frame.camera.orientation[2] = q.z;
      frame.camera.orientation[3] = q.w;
      frame.camera.angularVelocity[0] = dpx * 0.8;
      frame.camera.angularVelocity[1] = yawRate + dpy * 0.6;
      frame.camera.angularVelocity[2] = dpz * 0.5;
      return frame;
    },
  };
  return demo;
}
