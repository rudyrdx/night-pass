/**
 * The city beside the road: buildings, signs, expressway structure, street
 * furniture, steam, canal, sky and far skyline.
 *
 *   const world = await createCityWorld({ track, geometry });
 *   scene.add(world.root);
 *   world.update(frame);
 *
 * Draws every TrackGeometry mesh except `road`, `kerb` and `shoulder`. Adds no
 * lights. Nine materials, all made here. Luminance in cd/m2.
 */
import { Group, Mesh, SphereGeometry, Vector3, type BufferGeometry, type Material, type Object3D } from 'three/webgpu';
import type { QualityLevel } from '../core/project';
import type { SceneModule } from '../core/scene';
import type { CityGeometry } from '../track-city';
import type { FrameContext, PropInstance, Track, TrackGeometry } from '../core/types';
import { blinkLevel, hazeDensity } from '../lighting/shared';
import { createSignAtlas } from './atlas';
import { dressBuildings } from './dress';
import { createFacadeMaterial } from './facade';
import { PartBuilder } from './geo';
import { createGlowMaterial, GLOW, GlowBuilder } from './glow';
import { blankFrame, buildLamps } from './lamps';
import { createNoiseTexture, rng } from './noise';
import { COLOURS, scaled } from './palette';
import { buildingPiece, ConcreteBuilder, join, pieceFromGeometry, pieceFromTrack, slotOf, type Piece, type Slot } from './pieces';
import { buildProps, type PropReport } from './props';
import { createRoomTexture } from './rooms';
import { createShading } from './shading';
import { bakeSignLight } from './signlight';
import { createRetroMaterial, createSignMaterial } from './signs';
import { createSkyMaterial } from './sky';
import { createSkyline } from './skyline';
import { createConcreteMaterial, createDecalMaterial, createMetalMaterial, createWaterMaterial } from './surfaces';
import { loadCityTextures } from './textures';

export { WORLD_TEXTURE_IDS } from './textures';

export interface CityWorldDeps {
  track: Track;
  geometry: TrackGeometry;
  /** Handed over by the assembler; this module only draws the city. */
  map?: string;
  quality?: QualityLevel;
}

export interface CityWorldStats {
  /** Objects in total: the most draw calls the module can ever cost. */
  objects: number;
  /** Materials on at least one object. */
  materials: number;
  triangles: number;
  instances: number;
  props: PropReport;
  lights: Record<string, number>;
  /** Joined meshes per material. */
  joined: Record<string, number>;
  missingTextures: string[];
}

export interface CityWorldModule extends SceneModule {
  /** 0 dry .. 1 soaked. */
  readonly wetness: { value: number };
  stats(): CityWorldStats;
}

/** Stretches of the lap that signs and built parts are split into for culling. */
const SECTORS = 8;

/** Everything this module makes itself, before materials: needs no graphics card, so tests/scenery can look at it. */
export function buildParts(track: Track, geometry: TrackGeometry) {
  const glow = new GlowBuilder();
  const parts = Array.from({ length: SECTORS * 2 }, () => new PartBuilder());
  const casts = Array.from({ length: SECTORS * 2 }, () => new ConcreteBuilder());
  const sector = (s: number): number => Math.min(parts.length - 1, Math.max(0, Math.floor((s / track.length) * parts.length)));

  const frameAt = blankFrame();
  const roadHeight = (s: number): number => track.frameAt(s, frameAt).position[1];
  const dressing = dressBuildings((geometry as Partial<CityGeometry>).buildings ?? [], roadHeight);
  const props = buildProps([...geometry.props, ...dressing], {
    track,
    glow,
    signals: geometry.lights.filter((l) => l.kind === 'signal_flash'),
    partAt: (s) => parts[sector(s)]!,
    concreteAt: (s) => casts[sector(s)]!,
    sectors: SECTORS,
  });
  const lamps: Record<string, number> = {};
  buildLamps(geometry.lights, geometry.props, track, glow, (s) => parts[sector(s)]!, lamps);
  return { glow, parts, casts, props, lamps };
}

export async function createCityWorld(deps: CityWorldDeps): Promise<CityWorldModule> {
  const { track, geometry } = deps;
  const textures = await loadCityTextures();
  const noise = createNoiseTexture();
  const atlas = createSignAtlas();
  const rooms = createRoomTexture();
  const skyline = createSkyline();

  // Parts first: they say where the signs shine, and that is baked into every material.
  const { glow, parts, casts, props, lamps } = buildParts(track, geometry);

  const signLight = bakeSignLight(props.sources);
  const shading = createShading(noise, signLight);
  const sky = createSkyMaterial(skyline.texture, shading);
  const signMaterial = createSignMaterial(atlas, shading);
  const retroMaterial = createRetroMaterial(atlas, shading);
  const glowMaterial = createGlowMaterial(shading);
  const materials: Record<Slot, Material> = {
    facade: createFacadeMaterial(textures, rooms, shading),
    concrete: createConcreteMaterial(textures, shading),
    metal: createMetalMaterial(textures, shading),
    decal: createDecalMaterial(textures, shading),
    water: createWaterMaterial(skyline.texture, shading),
  };

  const root = new Group();
  root.name = 'world-city';
  const add = (g: BufferGeometry, material: Material, name: string): Mesh => {
    const mesh = new Mesh(g, material);
    mesh.name = name;
    mesh.matrixAutoUpdate = false;
    root.add(mesh);
    return mesh;
  };

  const pieces: Piece[] = [];
  for (const m of geometry.meshes) {
    const slot = slotOf(m);
    if (slot && m.indices.length) pieces.push(pieceFromTrack(m, slot, track));
  }
  parts.forEach((b, i) => {
    if (b.vertexCount) pieces.push(pieceFromGeometry(b.build(), ((i + 0.5) / parts.length) * track.length));
  });
  casts.forEach((b, i) => {
    const p = b.piece(((i + 0.5) / casts.length) * track.length);
    if (p) pieces.push(p);
  });
  for (const p of geometry.props) if (p.kind === 'sky_tower') pieces.push(skyTower(p, glow));
  warningLights(pieces, glow);

  const joined: Record<string, number> = {};
  for (const j of join(pieces)) {
    const mesh = add(j.geometry, materials[j.slot], `${j.slot} x${j.pieces}`);
    if (j.slot === 'decal') mesh.renderOrder = 1;
    // Only what stands beside the road throws a shadow worth its draw call.
    mesh.userData.headlightShadow = j.slot === 'concrete' || j.slot === 'metal';
    joined[j.slot] = (joined[j.slot] ?? 0) + 1;
  }
  for (const mesh of props.meshes(signMaterial, retroMaterial)) {
    mesh.userData.headlightShadow = false;
    root.add(mesh);
  }

  farTraffic(track, glow);
  const lights = add(glow.build(), glowMaterial, 'lamp glass, steam and far lights');
  lights.frustumCulled = false;
  lights.renderOrder = 2;

  sky.brightSide.value.copy(brightSide(props.sources, track));
  const dome = add(new SphereGeometry(50, 32, 20), sky.material, 'sky');
  dome.frustumCulled = false;
  dome.renderOrder = -1000;
  dome.matrixAutoUpdate = true;

  const all = [...Object.values(materials), signMaterial, retroMaterial, glowMaterial, sky.material];

  return {
    root,
    wetness: shading.wetness,
    update(frame: FrameContext): void {
      const p = frame.camera.position;
      dome.position.set(p[0], p[1], p[2]);
      shading.time.value = frame.env.time % 3600;
      shading.signals.value.set(blinkLevel(frame.env.time, 1), blinkLevel(frame.env.time, 2));
      shading.density.value = hazeDensity(frame.env.mist, frame.env.rain);
    },
    stats(): CityWorldStats {
      let triangles = 0;
      let instances = 0;
      let objects = 0;
      const used = new Set<Material>();
      root.traverse((o: Object3D) => {
        const m = o as Mesh & { count?: number };
        if (!m.isMesh) return;
        objects++;
        used.add(m.material as Material);
        triangles += ((m.geometry.index?.count ?? m.geometry.getAttribute('position').count) / 3) * (m.count ?? 1);
        instances += m.count ?? 0;
      });
      return { objects, materials: used.size, triangles, instances, props: props.report, lights: lamps, joined, missingTextures: textures.missing };
    },
    dispose(): void {
      root.traverse((o: Object3D) => {
        const m = o as Mesh & { dispose?: () => void };
        if (!m.isMesh) return;
        m.geometry.dispose();
        m.dispose?.();
      });
      for (const m of all) m.dispose();
      for (const t of [noise, atlas, rooms, skyline.texture, signLight.texture]) t.dispose();
      textures.dispose();
      root.removeFromParent();
    },
  };
}

/** The landmark: 320 m of dark tower with a violet strip up one corner and red lights on top. */
function skyTower(p: PropInstance, glow: GlowBuilder): Piece {
  const [x, y, z] = p.position;
  const h = 320;
  const w = 46;
  const c = Math.cos(p.yaw);
  const s = Math.sin(p.yaw);
  const at = (lx: number, ly: number, lz: number): Vector3 => new Vector3(x + lx * c + lz * s, y + ly, z - lx * s + lz * c);
  const e = w / 2 + 0.15;
  const violet = scaled([...COLOURS.violet], 1500);
  glow.surface([at(e, 14, e), at(e, 14, e - 1.4), at(e, h, e - 1.4), at(e, h, e)], violet);
  glow.surface([at(e, 14, e), at(e - 1.4, 14, e), at(e - 1.4, h, e), at(e, h, e)], violet);
  for (const [lx, lz] of [[-e, -e], [e, -e], [e, e], [-e, e]] as const) {
    const q = at(lx, h + 1.5, lz);
    glow.point(q.x, q.y, q.z, 0.6, [4.2 * 60, 0.13 * 60, 0.02 * 60], GLOW.beacon);
  }
  return buildingPiece(x, y, z, w, h, w, p.yaw, 0.37, 0.14, 1, p.s);
}

/** Red lamps on the roofs of the tallest buildings among the track's meshes. */
function warningLights(pieces: readonly Piece[], glow: GlowBuilder): void {
  const roofs = new Map<string, { x0: number; x1: number; z0: number; z1: number; y: number }>();
  pieces.forEach((p, i) => {
    if (p.slot !== 'facade') return;
    const seed = p.extra.aSeed!.data;
    for (let k = 0; k < p.position.length / 3; k++) {
      const key = `${i}:${seed[k * 4]!.toFixed(4)}`;
      const r = roofs.get(key) ?? { x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity, y: -Infinity };
      r.x0 = Math.min(r.x0, p.position[k * 3]!);
      r.x1 = Math.max(r.x1, p.position[k * 3]!);
      r.z0 = Math.min(r.z0, p.position[k * 3 + 2]!);
      r.z1 = Math.max(r.z1, p.position[k * 3 + 2]!);
      r.y = Math.max(r.y, p.position[k * 3 + 1]!);
      roofs.set(key, r);
    }
  });
  for (const r of roofs.values()) {
    if (r.y < 95 || r.y > 300) continue;
    const x = (r.x0 + r.x1) / 2;
    const z = (r.z0 + r.z1) / 2;
    glow.point(x, r.y + 2.5, z, 0.45, [4.2 * 45, 0.13 * 45, 0.02 * 45], GLOW.beacon);
    glow.point(x, r.y + 2.5, z, 4, [4.2 * 0.9, 0.13 * 0.9, 0.02 * 0.9], GLOW.beaconHalo);
  }
}

/** A few lights crossing high between the towers, kilometres away: slow, small, never explained. */
function farTraffic(track: Track, glow: GlowBuilder): void {
  const r = rng(5);
  const o: [number, number, number] = [0, 0, 0];
  track.toWorld(track.length * 0.5, 0, o);
  for (let i = 0; i < 14; i++) {
    const a = r() * Math.PI * 2;
    const far = 260 + r() * 520;
    const along = a + Math.PI / 2 + (r() - 0.5) * 0.6;
    const trip = 420 + r() * 500;
    const white = r() < 0.6;
    glow.point(o[0] + Math.cos(a) * far, 95 + r() * 90, o[2] + Math.sin(a) * far, 0.5, scaled([...(white ? COLOURS.cold : COLOURS.red)], white ? 420 : 260), GLOW.mover, [
      Math.cos(along) * trip, (r() - 0.5) * 30, Math.sin(along) * trip, 38 + r() * 50,
    ]);
  }
}

/** Horizontal direction from the middle of the course to its brightest signs. */
function brightSide(sources: readonly { position: [number, number, number]; intensity: number }[], track: Track): Vector3 {
  const o: [number, number, number] = [0, 0, 0];
  const mid = new Vector3();
  for (let k = 0; k < 16; k++) {
    track.toWorld((k / 16) * track.length, 0, o);
    mid.add(new Vector3(o[0], 0, o[2]).multiplyScalar(1 / 16));
  }
  const v = new Vector3();
  for (const s of sources) v.add(new Vector3(s.position[0] - mid.x, 0, s.position[2] - mid.z).multiplyScalar(s.intensity));
  return v.lengthSq() > 1 ? v.normalize() : v.set(0, 0, -1);
}
