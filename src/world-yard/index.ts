/**
 * What stands on and round the practice yard: cones, boards, light masts, blocks and fence along the edge, wet grass,
 * sheds, a tower and the sky.
 *
 *   const world = await createYardWorld({ track, geometry });
 *
 * The concrete with everything painted on it is the road module's (src/road/apron.ts), the light of the masts the
 * lighting module's. Seven draw calls, six materials.
 */
import { BufferAttribute, BufferGeometry, Group, Mesh, SphereGeometry, type Material, type Object3D } from 'three/webgpu';
import type { QualityLevel } from '../core/project';
import type { SceneModule } from '../core/scene';
import type { FrameContext, SurfaceSample, Track, TrackGeometry } from '../core/types';
import { hazeDensity } from '../lighting/shared';
import { EDGE, PAVED, type YardProp } from '../track-yard';
import { createNoiseTexture } from '../world-city/noise';
import { createPrints } from './boards';
import { createYardMaterials, LightBuilder } from './materials';
import { buildStructures } from './structures';
import { createThings } from './things';

export interface YardWorldDeps {
  track: Track;
  geometry: TrackGeometry;
  map?: string;
  quality?: QualityLevel;
}

export interface YardWorldModule extends SceneModule {
  stats(): { objects: number; materials: number; triangles: number; fallen: number };
}

/** How far the grass is drawn; beyond it the sky has its trees. */
const FIELD_TO = 620;
const RING_STEPS = 96;

export async function createYardWorld({ track, geometry }: YardWorldDeps): Promise<YardWorldModule> {
  const props = geometry.props as YardProp[];
  const ground: SurfaceSample = {
    height: 0, normal: [0, 1, 0], kind: 'asphalt', wetness: 0, grip: 1, rollingResistance: 0, roughness: 0, s: 0, d: 0, onRoad: true,
  };
  const heightAt = (x: number, z: number): number => track.sampleSurface(x, z, ground).height;

  const noise = createNoiseTexture();
  const prints = createPrints(props);
  const m = createYardMaterials(noise, prints);
  const root = new Group();
  root.name = 'world-yard';
  const add = (g: BufferGeometry, material: Material, name: string, shadow = false): Mesh => {
    const mesh = new Mesh(g, material);
    mesh.name = name;
    mesh.matrixAutoUpdate = false;
    mesh.userData.headlightShadow = shadow;
    root.add(mesh);
    return mesh;
  };

  const lights = new LightBuilder();
  add(buildStructures(props, lights, heightAt).build(), m.parts, 'masts, blocks and sheds', true);
  add(fieldMesh(heightAt), m.field, 'grass ground');
  const veil = add(fenceMesh(heightAt), m.fence, 'fence');
  veil.renderOrder = 1;
  const glass = add(lights.build(), m.glow, 'lamp glass and far lights');
  glass.frustumCulled = false;
  glass.renderOrder = 2;
  const dome = add(new SphereGeometry(50, 32, 16), m.sky, 'sky');
  dome.frustumCulled = false;
  dome.renderOrder = -1000;
  dome.matrixAutoUpdate = true;
  const things = createThings(props, m.board);
  root.add(...things.meshes);

  return {
    root,
    update(frame: FrameContext): void {
      const p = frame.camera.position;
      dome.position.set(p[0], p[1], p[2]);
      m.time.value = frame.env.time % 3600;
      m.density.value = hazeDensity(frame.env.mist, frame.env.rain);
      things.update(frame);
    },
    stats() {
      let triangles = 0;
      let objects = 0;
      const used = new Set<Material>();
      root.traverse((o: Object3D) => {
        const mesh = o as Mesh & { count?: number };
        if (!mesh.isMesh) return;
        objects++;
        used.add(mesh.material as Material);
        triangles += ((mesh.geometry.index?.count ?? mesh.geometry.getAttribute('position').count) / 3) * (mesh.count ?? 1);
      });
      return { objects, materials: used.size, triangles, fallen: things.fallen() };
    },
    dispose(): void {
      root.traverse((o: Object3D) => {
        const mesh = o as Mesh & { dispose?: () => void };
        if (!mesh.isMesh) return;
        mesh.geometry.dispose();
        mesh.dispose?.();
      });
      for (const x of [m.parts, m.board, m.field, m.fence, m.glow, m.sky]) x.dispose();
      noise.dispose();
      prints.dispose();
      root.removeFromParent();
    },
  };
}

/** Rings of grass from under the edge of the concrete out into the dark. */
function fieldMesh(heightAt: (x: number, z: number) => number): BufferGeometry {
  const radii = [PAVED - 1.5, PAVED + 1.2, PAVED + 6, EDGE, EDGE + 12, EDGE + 45, 400, 490, FIELD_TO];
  const pos: number[] = [];
  const nor: number[] = [];
  const idx: number[] = [];
  radii.forEach((r, k) => {
    for (let i = 0; i <= RING_STEPS * 2; i++) {
      const a = (i / (RING_STEPS * 2)) * 2 * Math.PI;
      const x = Math.sin(a) * r;
      const z = -Math.cos(a) * r;
      const near = Math.min(r, EDGE + 6) / r;
      // Tucked under the concrete, then as the tyres feel it, then falling gently away.
      const y = heightAt(x * near, z * near) - (k === 0 ? 0.12 : 0) - Math.max(0, r - EDGE - 6) * 0.012;
      pos.push(x, y, z);
      nor.push(0, 1, 0);
      if (k > 0 && i > 0) {
        const o = k * (RING_STEPS * 2 + 1) + i;
        const b = o - (RING_STEPS * 2 + 1);
        idx.push(b - 1, b, o - 1, o - 1, b, o);
      }
    }
  });
  return mesh(pos, nor, null, idx);
}

function fenceMesh(heightAt: (x: number, z: number) => number): BufferGeometry {
  const n = 144;
  const r = EDGE + 0.77;
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * 2 * Math.PI;
    const x = Math.sin(a) * r;
    const z = -Math.cos(a) * r;
    const y = heightAt(x, z);
    for (const h of [0.5, 2.6]) {
      pos.push(x, y + h, z);
      nor.push(-Math.sin(a), 0, Math.cos(a));
      uv.push(a * r, h);
    }
    if (i > 0) idx.push(i * 2 - 2, i * 2, i * 2 - 1, i * 2 - 1, i * 2, i * 2 + 1);
  }
  return mesh(pos, nor, uv, idx);
}

function mesh(pos: number[], nor: number[], uv: number[] | null, idx: number[]): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nor), 3));
  if (uv) g.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
  g.setIndex(new BufferAttribute(new Uint32Array(idx), 1));
  g.computeBoundingSphere();
  return g;
}
