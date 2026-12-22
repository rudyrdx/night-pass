/**
 * Stand-in renderer and stand-in drawable modules. Plain three.js on the
 * WebGPURenderer with no effects: enough to see and drive the track. Each is
 * replaced by its real module as that module lands.
 */
import {
  ACESFilmicToneMapping,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  FogExp2,
  Group,
  HemisphereLight,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  PerspectiveCamera,
  Scene,
  SphereGeometry,
  SpotLight,
  TorusGeometry,
  WebGPURenderer,
} from 'three/webgpu';
import type { GameRenderer, SceneModule } from '../scene';
import type { FrameContext, RenderStats, TrackGeometry, VehicleInfo } from '../types';
import { STUB_EYE } from './camera';

export async function createStubRenderer(canvas: HTMLCanvasElement): Promise<GameRenderer> {
  const renderer = new WebGPURenderer({ canvas, antialias: true });
  await renderer.init();
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.7;
  const scene = new Scene();
  scene.background = new Color(0x020308);
  scene.fog = new FogExp2(0x04060a, 0.011);
  const camera = new PerspectiveCamera(58, 16 / 9, 0.05, 3000);
  scene.add(camera);

  let scale = 1;
  let outW = canvas.clientWidth || 1280;
  let outH = canvas.clientHeight || 720;
  let cpuMs = 0;
  const applySize = (): void => {
    renderer.setPixelRatio(scale);
    renderer.setSize(outW, outH, false);
    camera.aspect = outW / Math.max(1, outH);
    camera.updateProjectionMatrix();
  };
  applySize();

  const backend = (renderer as unknown as { backend?: { isWebGPUBackend?: boolean } }).backend?.isWebGPUBackend ? 'webgpu' : 'webgl2';

  return {
    scene: scene as unknown as GameRenderer['scene'],
    camera: camera as unknown as GameRenderer['camera'],
    renderer,
    add(module: SceneModule): void {
      scene.add(module.root as unknown as Object3D);
    },
    async warmup(): Promise<void> {
      await renderer.compileAsync(scene, camera);
    },
    render(frame: FrameContext): void {
      const t0 = performance.now();
      const c = frame.camera;
      camera.position.set(c.position[0], c.position[1], c.position[2]);
      camera.quaternion.set(c.orientation[0], c.orientation[1], c.orientation[2], c.orientation[3]);
      const fov = (c.fovY * 180) / Math.PI;
      if (Math.abs(fov - camera.fov) > 0.01) {
        camera.fov = fov;
        camera.updateProjectionMatrix();
      }
      renderer.render(scene, camera);
      cpuMs = performance.now() - t0;
    },
    resize(width: number, height: number): void {
      outW = width;
      outH = height;
      applySize();
    },
    setScale(s: number): void {
      scale = Math.min(1, Math.max(0.5, s));
      applySize();
    },
    stats(): RenderStats {
      const info = renderer.info.render;
      return {
        backend: backend + ' (stand-in renderer)',
        drawCalls: info.drawCalls,
        triangles: Math.round(info.triangles),
        internalWidth: Math.round(outW * scale),
        internalHeight: Math.round(outH * scale),
        outputWidth: outW,
        outputHeight: outH,
        scale,
        cpuMs,
        gpuMs: null,
      };
    },
    dispose(): void {
      void renderer.dispose();
    },
  };
}

const SLOT_COLOURS: Record<string, number> = {
  road: 0x1b1c1e,
  kerb: 0x7a2a22,
  shoulder: 0x2b2620,
  terrain: 0x0e140f,
  rock: 0x2a2826,
  concrete: 0x55565a,
  guardrail: 0x8b8f94,
  post: 0x6a6c70,
  sign: 0xd8d2c0,
  tunnel: 0x3a3a3c,
};
const ROAD_SLOTS = new Set(['road', 'kerb', 'shoulder']);

/**
 * Draws TrackGeometry with flat materials. `which` selects the slots the real
 * road module owns ('road'), everything else ('world'), or all of it.
 */
export function createStubSurfaces(geometry: TrackGeometry, which: 'road' | 'world'): SceneModule {
  const root = new Group();
  root.name = 'stub-' + which;
  const materials = new Map<string, MeshStandardMaterial>();
  const disposables: { dispose(): void }[] = [];
  for (const m of geometry.meshes) {
    if (ROAD_SLOTS.has(m.material) !== (which === 'road')) continue;
    let mat = materials.get(m.material);
    if (!mat) {
      mat = new MeshStandardMaterial({ color: SLOT_COLOURS[m.material] ?? 0x444444, roughness: m.material === 'road' ? 0.45 : 0.9, metalness: m.material === 'guardrail' ? 0.8 : 0 });
      materials.set(m.material, mat);
      disposables.push(mat);
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(m.positions, 3));
    g.setAttribute('normal', new BufferAttribute(m.normals, 3));
    g.setAttribute('uv', new BufferAttribute(m.uvs, 2));
    g.setIndex(new BufferAttribute(m.indices, 1));
    disposables.push(g);
    const mesh = new Mesh(g, mat);
    mesh.name = m.name;
    mesh.matrixAutoUpdate = false;
    root.add(mesh);
  }
  if (which === 'world') {
    const mx = new Matrix4();
    if (geometry.lights.length) {
      const g = new SphereGeometry(0.22, 8, 6);
      const mat = new MeshBasicMaterial({ color: 0xffa040 });
      const inst = new InstancedMesh(g, mat, geometry.lights.length);
      geometry.lights.forEach((l, i) => inst.setMatrixAt(i, mx.makeTranslation(l.position[0], l.position[1], l.position[2])));
      inst.frustumCulled = false;
      root.add(inst);
      disposables.push(g, mat);
    }
    if (geometry.props.length) {
      const g = new BoxGeometry(0.08, 1, 0.08);
      const mat = new MeshStandardMaterial({ color: 0xdddddd, roughness: 0.6 });
      const inst = new InstancedMesh(g, mat, geometry.props.length);
      geometry.props.forEach((p, i) => inst.setMatrixAt(i, mx.makeTranslation(p.position[0], p.position[1] + 0.5, p.position[2])));
      inst.frustumCulled = false;
      root.add(inst);
      disposables.push(g, mat);
    }
  }
  return {
    root: root as unknown as SceneModule['root'],
    update(): void {},
    dispose(): void {
      for (const d of disposables) d.dispose();
    },
  };
}

/** Two plain spot lights where FrameContext.headlights says the lamps are, plus a trace of sky light. */
export function createStubLighting(): SceneModule {
  const root = new Group();
  root.name = 'stub-lighting';
  root.add(new HemisphereLight(0x223040, 0x050505, 0.25));
  const lamps: SpotLight[] = [];
  for (let i = 0; i < 2; i++) {
    const lamp = new SpotLight(0xffe2b0, 2600, 220, 0.62, 0.7, 2);
    root.add(lamp);
    root.add(lamp.target);
    lamps.push(lamp);
  }
  return {
    root: root as unknown as SceneModule['root'],
    update(frame: FrameContext): void {
      const h = frame.headlights;
      if (!h) return;
      const pos = [h.left, h.right];
      for (let i = 0; i < 2; i++) {
        const lamp = lamps[i];
        const p = pos[i];
        // never toggle light.visible while driving (it recompiles every lit material)
        lamp.intensity = h.on ? 2600 * (1 + 2 * h.highBeam) : 0;
        lamp.position.set(p[0], p[1], p[2]);
        const dip = 0.035 * (1 - h.highBeam);
        lamp.target.position.set(p[0] + 10 * (h.direction[0] - dip * h.up[0]), p[1] + 10 * (h.direction[1] - dip * h.up[1]), p[2] + 10 * (h.direction[2] - dip * h.up[2]));
      }
    },
    dispose(): void {},
  };
}

/** A dark dashboard block and a steering wheel ring, so the stand-in view is not a floating camera. */
export function createStubCabin(_info: VehicleInfo): SceneModule {
  const root = new Group();
  root.name = 'stub-cabin';
  const dark = new MeshStandardMaterial({ color: 0x0b0b0c, roughness: 0.85 });
  const dashG = new BoxGeometry(1.5, 0.22, 0.55);
  const dash = new Mesh(dashG, dark);
  dash.position.set(0, STUB_EYE[1] - 0.3, STUB_EYE[2] - 0.95);
  root.add(dash);
  const wheelG = new TorusGeometry(0.18, 0.016, 8, 32);
  const wheel = new Mesh(wheelG, dark);
  wheel.position.set(STUB_EYE[0], STUB_EYE[1] - 0.24, STUB_EYE[2] - 0.5);
  wheel.rotation.x = -0.35;
  root.add(wheel);
  const spokeG = new BoxGeometry(0.34, 0.02, 0.02);
  const spoke = new Mesh(spokeG, dark);
  wheel.add(spoke);
  return {
    root: root as unknown as SceneModule['root'],
    update(frame: FrameContext): void {
      const p = frame.pose.position;
      const q = frame.pose.orientation;
      root.position.set(p[0], p[1], p[2]);
      root.quaternion.set(q[0], q[1], q[2], q[3]);
      // + steering = right = clockwise from the driver's seat = negative rotation about the column axis
      wheel.rotation.z = -frame.vehicle.steeringWheelAngle;
    },
    dispose(): void {
      dashG.dispose();
      wheelG.dispose();
      spokeG.dispose();
      dark.dispose();
    },
  };
}

/** Draws nothing. Stand-in for weather. */
export function createNoopModule(name: string): SceneModule {
  const root = new Group();
  root.name = 'stub-' + name;
  return {
    root: root as unknown as SceneModule['root'],
    update(): void {},
    dispose(): void {},
  };
}
