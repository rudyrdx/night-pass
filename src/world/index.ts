/**
 * The world beside the road: walls, rails, tunnels, rock, ground, signs, marker
 * posts, reflectors, vegetation, lamp fittings, sky, ridges and valley lights.
 *
 *   const world = await createWorld({ track, geometry });
 *   scene.add(world.root);
 *   world.update(frame);
 *
 * Draws every TrackGeometry mesh except `road`, `kerb` and `shoulder`. Adds no
 * lights. Nine materials, all made here. Luminance in cd/m2.
 */
import { Group, Mesh, SphereGeometry, type BufferGeometry, type Object3D } from 'three/webgpu';
import type { SceneModule } from '../core/scene';
import type { FrameContext, Track, TrackGeometry } from '../core/types';
import { createCardAtlas } from './cards';
import { addTownLights, blankFrame, buildLamps, GlowBuilder } from './lamps';
import { createWorldMaterials, type WorldMaterials } from './materials';
import { groupStatics, type StaticSlot } from './prepare';
import { buildProps, type PropReport } from './props';
import { createSignAtlas } from './signs';
import { loadWorldTextures } from './textures';
import { dressTunnels } from './tunnels';
import { buildVerge } from './verge';

export { WORLD_TEXTURE_IDS } from './textures';

export interface WorldDeps {
  track: Track;
  geometry: TrackGeometry;
}

export interface WorldOptions {
  /** 0 dry .. 1 soaked. Default 0.8. */
  wetness?: number;
}

export interface WorldStats {
  /** Objects in total: the most draw calls the module can ever cost. */
  objects: number;
  materials: number;
  triangles: number;
  instances: number;
  props: PropReport;
  /** Texture sets that would not load and are replaced by a generated surface. */
  missingTextures: string[];
  /** Number of meshes per static slot. */
  statics: Record<string, number>;
}

export interface WorldModule extends SceneModule {
  readonly materials: WorldMaterials;
  stats(): WorldStats;
}

/** Diagonal of a joined piece in plan, metres: larger = fewer draws, coarser culling. */
const SPAN: Record<StaticSlot, number> = { concrete: 330, tunnel: 200, metal: 330, rock: 300, terrain: 260 };

/** Roadside plants are drawn this far from the camera, metres. */
const VERGE_REACH = 180;

export async function createWorld(deps: WorldDeps, options: WorldOptions = {}): Promise<WorldModule> {
  const { track, geometry } = deps;
  const textures = await loadWorldTextures();
  const signs = createSignAtlas();
  const cards = createCardAtlas();
  const glow = new GlowBuilder();
  const valley = findValley(track);
  const townGlow = addTownLights(glow, valley, valley.floor);
  const materials = createWorldMaterials(textures, signs, cards, townGlow);
  materials.wetness.value = options.wetness ?? 0.8;

  const root = new Group();
  root.name = 'world';
  const statics: Record<string, number> = {};
  const add = (g: BufferGeometry, slot: StaticSlot | 'glow' | 'sky' | 'card', name: string): Mesh => {
    const mesh = new Mesh(g, materials[slot]);
    mesh.name = name;
    mesh.matrixAutoUpdate = false;
    root.add(mesh);
    return mesh;
  };

  const dressing = dressTunnels(track, geometry);
  for (const g of groupStatics([...geometry.meshes, ...dressing.concrete], track, SPAN)) {
    add(g.geometry, g.slot, `${g.slot} x${g.chunks}`);
    statics[g.slot] = (statics[g.slot] ?? 0) + 1;
  }

  for (const g of dressing.trays) add(g, 'metal', 'tunnel cable trays');

  const props = buildProps(geometry.props, track, materials, glow);
  for (const o of props.objects) root.add(o);

  const verge: Mesh[] = [];
  for (const g of buildVerge(track, geometry)) {
    const mesh = add(g, 'card', 'verge');
    // The lamps are nearly where the eye is, so the shadow of grass is hidden behind the grass: not worth drawing.
    mesh.userData.headlightShadow = false;
    verge.push(mesh);
  }

  const mastFoot = geometry.props.find((p) => p.kind === 'mast')?.position ?? null;
  for (const g of buildLamps(geometry.lights, track, glow, mastFoot)) add(g, 'metal', 'lamp fittings');

  add(glow.build(), 'glow', 'lamp glass and far lights').frustumCulled = false;

  const dome = add(new SphereGeometry(50, 24, 16), 'sky', 'sky');
  dome.frustumCulled = false;
  dome.renderOrder = -1000;
  dome.matrixAutoUpdate = true;

  return {
    root,
    materials,
    update(frame: FrameContext): void {
      const p = frame.camera.position;
      dome.position.set(p[0], p[1], p[2]);
      materials.time.value = frame.env.time;
      // Neither the beam nor a lamp shows grass this far off, and the course winds back into view all the time.
      for (const mesh of verge) {
        const { center: c, radius } = mesh.geometry.boundingSphere!;
        const reach = radius + VERGE_REACH;
        mesh.visible = (c.x - p[0]) ** 2 + (c.y - p[1]) ** 2 + (c.z - p[2]) ** 2 < reach * reach;
      }
    },
    stats(): WorldStats {
      let triangles = 0;
      let instances = 0;
      let objects = 0;
      root.traverse((o: Object3D) => {
        const m = o as Mesh & { count?: number };
        if (!m.isMesh) return;
        objects++;
        const corners = m.geometry.index?.count ?? m.geometry.getAttribute('position').count;
        triangles += (corners / 3) * (m.count ?? 1);
        instances += m.count ?? 0;
      });
      return {
        objects,
        materials: materials.list.length,
        triangles,
        instances,
        props: props.report,
        missingTextures: textures.missing,
        statics,
      };
    },
    dispose(): void {
      root.traverse((o: Object3D) => {
        const m = o as Mesh & { dispose?: () => void };
        if (!m.isMesh) return;
        m.geometry.dispose();
        m.dispose?.();
      });
      for (const m of materials.list) m.dispose();
      signs.dispose();
      cards.dispose();
      townGlow.dispose();
      textures.dispose();
      root.removeFromParent();
    },
  };
}

/** The open side of the mountain: where the guard rails are, there is a drop behind them. */
function findValley(track: Track): { x: number; z: number; floor: number } {
  const f = blankFrame();
  let x = 0;
  let z = 0;
  let low = Infinity;
  for (let s = 0; s < track.length; s += 10) {
    track.frameAt(s, f);
    low = Math.min(low, f.position[1]);
    for (const side of [-1, 1] as const) {
      if ((side < 0 ? f.leftBarrier : f.rightBarrier) !== 'guardrail') continue;
      x += f.right[0] * side;
      z += f.right[2] * side;
    }
  }
  const l = Math.hypot(x, z);
  return l > 1e-3 ? { x: x / l, z: z / l, floor: low - 260 } : { x: 0, z: -1, floor: low - 260 };
}
