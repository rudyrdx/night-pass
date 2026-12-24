/**
 * The road: wet asphalt, puddles, markings, kerbs, gravel verge and reflective
 * studs. Draws the TrackGeometry meshes whose material is `road`, `kerb` or
 * `shoulder` and the studs in `geometry.props`.
 *
 *   const road = await createRoad({ track, geometry });
 *   scene.add(road.root);
 *   road.update(frame);
 *
 * Lit by whatever lights are in the scene. At most 11 draws and 3 materials.
 */
import { Group, Mesh, type Material } from 'three/webgpu';
import type { SceneModule } from '../core/scene';
import type { FrameContext, Track, TrackGeometry } from '../core/types';
import type { YardTrack } from '../track-yard';
import { blankFrame, groups, mergeRoad, mergeVerge } from './geometry';
import { buildMarkTable, lanesAt } from './marks';
import { buildPatchTable, inventCutouts, inventPatches, patchesFromMeshes } from './patches';
import { createRoadSurface, roadUniforms } from './roadSurface';
import { createStuds, STUD_CI } from './studs';
import { buildSurfaceMap, MAP_COLUMNS } from './surfaceMap';
import { loadRoadTextures, type RoadTextures } from './textures';
import { createVergeSurface } from './vergeSurface';
import { roadReflections } from '../reflections';
import { mirrorAmount, type MirrorSource, mouth, skyGlow, WetSurfaceMaterial } from './wetMaterial';

export interface RoadDeps {
  track: Pick<Track, 'length' | 'startS' | 'zones' | 'frameAt' | 'roadStyle'>;
  geometry: TrackGeometry;
}

export interface RoadOptions {
  /** 0 dry .. 1 soaked. Default 0.75. */
  wetness?: number;
  /** Real reflections; see MirrorSource in wetMaterial.ts. Left out: the shared ones of src/reflections. Null: none, at no cost. */
  mirror?: MirrorSource | null;
}

export type { MirrorSource } from './wetMaterial';

export interface RoadStats {
  draws: number;
  materials: number;
  triangles: number;
  studs: number;
  patches: number;
  /** Crossings, stop lines and arrows found in the props. */
  marks: number;
  textureBytes: number;
  photographic: boolean;
}

export interface RoadModule extends SceneModule {
  /** Look settings, live. */
  readonly uniforms: typeof roadUniforms & typeof skyGlow & { studBrightness: typeof STUD_CI; mirrorAmount: typeof mirrorAmount };
  stats(): RoadStats;
}

/**
 * Ids to preload through src/assets: none. This module repacks `asphalt_02` and `gravel_stones` into two
 * compact textures of its own at load (52 MB in all), so the full sets need not be on the GPU for the road.
 */
export const ROAD_TEXTURE_IDS: readonly string[] = [];

const ROAD_DRAWS = 6;
const VERGE_DRAWS = 4;
const NO_LIGHT: readonly number[] = [0, 0, 0];

/** The practice yard has no road: its ground is one sheet of concrete, see apron.ts. */
async function createYardGround(tex: RoadTextures, ground: YardTrack['ground'], geometry: TrackGeometry, options: RoadOptions): Promise<RoadModule> {
  const { createApron } = await import('./apron');
  const root = new Group();
  root.name = 'road';
  roadUniforms.wetness.value = options.wetness ?? 0.75;
  mouth.color.value.setRGB(0, 0, 0);
  const mirror = options.mirror === undefined ? roadReflections.mirror : options.mirror;
  const apron = createApron(geometry.meshes.filter((m) => m.material === 'road'), ground, tex);
  const material = new WetSurfaceMaterial('wet concrete', apron.surface, mirror);
  const mesh = new Mesh(apron.geometry, material);
  mesh.name = 'road apron';
  mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false;
  root.add(mesh);
  const forget = mirror === roadReflections.mirror ? roadReflections.addSurface(mesh) : null;
  return {
    root,
    uniforms: { ...roadUniforms, ...skyGlow, studBrightness: STUD_CI, mirrorAmount },
    update(frame: FrameContext): void {
      roadUniforms.time.value = frame.env.time % 3600;
      roadUniforms.rain.value = frame.env.rain;
    },
    stats: () => ({ draws: 1, materials: 1, triangles: apron.triangles, studs: 0, patches: 0, marks: 0, textureBytes: tex.bytes, photographic: tex.photographic }),
    dispose(): void {
      forget?.();
      apron.geometry.dispose();
      material.dispose();
      for (const t of [tex.detail, tex.gravel, tex.noise, tex.cracks, tex.ripples, apron.water]) t.dispose();
      root.clear();
    },
  };
}

export async function createRoad(deps: RoadDeps, options: RoadOptions = {}): Promise<RoadModule> {
  const { track, geometry } = deps;
  const tex = await loadRoadTextures();
  const yard = (track as Partial<YardTrack>).ground;
  if (yard) return createYardGround(tex, yard, geometry, options);
  const root = new Group();
  root.name = 'road';
  roadUniforms.wetness.value = options.wetness ?? 0.75;
  roadUniforms.startS.value = track.startS;

  const roads = geometry.meshes.filter((m) => m.material === 'road' && m.indices.length > 0);
  const verges = geometry.meshes.filter((m) => (m.material === 'shoulder' || m.material === 'kerb') && m.indices.length > 0);
  const vertexColors = roads.length > 0 && roads.every((m) => m.colors);
  const f = blankFrame();
  const halfWidthAt = (s: number): number => track.frameAt(s, f).halfWidth;
  // Patches change grip, so invented ones are only for courses that carry no surface colours at all.
  const patches = vertexColors ? patchesFromMeshes(roads, halfWidthAt) : inventPatches(track.length, 3.6, 17);
  // The second row holds saw-cuts of timing loops, or invented cut-outs on courses without colours.
  const loops = geometry.props.filter((p) => p.kind === 'timing_loop').map((p) => ({ s0: p.s - 0.02, s1: p.s + 0.02, d0: -20, d1: 20 }));
  const patchTable = vertexColors && !loops.length
    ? buildPatchTable(track.length, patches)
    : buildPatchTable(track.length, patches, vertexColors ? loops : inventCutouts(track.length, 3.4, 29));

  const map = vertexColors ? buildSurfaceMap(roads, track.length) : null;

  // A track that says how its road is marked gets lanes, crossings, stop lines and arrows; see marks.ts.
  const style = track.roadStyle ?? null;
  const marks = style ? buildMarkTable(track, style, geometry.props) : null;
  const lanes = style ? (hw: number) => lanesAt(style, hw) : undefined;

  // The shared reflections cost the shader next to nothing while they are switched off (level 'off').
  const mirror = options.mirror === undefined ? roadReflections.mirror : options.mirror;
  const forget: (() => void)[] = [];

  const materials: Material[] = [];
  let triangles = 0;
  let draws = 0;
  const add = (g: ReturnType<typeof mergeRoad>, m: Material, name: string): void => {
    const mesh = new Mesh(g.geometry, m);
    mesh.name = name;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    root.add(mesh);
    triangles += g.triangles;
    draws++;
  };

  if (roads.length > 0) {
    const surface = createRoadSurface(tex, patchTable, {
      map,
      timingLoops: loops.length > 0,
      city: style ? { style, marks: marks?.texture ?? null } : null,
    });
    const m = new WetSurfaceMaterial('wet road', surface, mirror);
    materials.push(m);
    groups(roads, ROAD_DRAWS).forEach((g, i) => add(mergeRoad(g, track, lanes), m, `road ${i}`));
    if (mirror === roadReflections.mirror) for (const c of root.children) forget.push(roadReflections.addSurface(c as Mesh));
  }
  if (verges.length > 0) {
    const m = new WetSurfaceMaterial('road verge', createVergeSurface(tex, { city: !!style }));
    materials.push(m);
    // Kerbs and shoulders of the same stretch end up in the same draw.
    const byPlace = [...verges].sort((a, b) => firstS(a.uvs, a.positions) - firstS(b.uvs, b.positions));
    groups(byPlace, VERGE_DRAWS).forEach((g, i) => add(mergeVerge(g, track), m, `verge ${i}`));
  }
  // Tunnel mouths, for the reflection on the wet road before them.
  const mouths = track.zones
    .filter((z) => z.kind !== 'bridge')
    .map((z) => {
      const m = track.frameAt(z.startS, blankFrame());
      // The lit wall has the colour of the lamps behind the mouth. No lamps, no glow.
      const rgb: [number, number, number] = [0, 0, 0];
      for (const l of geometry.lights) if (l.s > z.startS && l.s < Math.min(z.endS, z.startS + 60)) l.color.forEach((c, i) => (rgb[i]! += c * l.intensity));
      const lum = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
      return { rgb: rgb.map((c) => (lum > 0 ? c / lum : 0)), s: z.startS, half: (m.rightLimit - m.leftLimit) / 2, offset: (m.rightLimit + m.leftLimit) / 2, frame: m };
    });
  const aimAtMouth = (s: number): void => {
    let near = Infinity;
    let rgb: readonly number[] = NO_LIGHT;
    for (const m of mouths) {
      let ahead = m.s - s;
      if (ahead < 0) ahead += track.length;
      if (ahead >= near) continue;
      near = ahead;
      rgb = m.rgb;
      const f = m.frame;
      mouth.centre.value.set(f.position[0] + f.right[0] * m.offset, f.position[1], f.position[2] + f.right[2] * m.offset);
      mouth.inward.value.set(f.tangent[0], f.tangent[1], f.tangent[2]);
      mouth.right.value.set(f.right[0], f.right[1], f.right[2]);
      mouth.size.value.x = m.half;
    }
    // Lower wall of a lit tunnel: about 5 cd/m². Out of sight round the bend beyond 130 m.
    const k = 5 * Math.min(1, Math.max(0, (130 - near) / 50));
    mouth.color.value.setRGB(rgb[0]! * k, rgb[1]! * k, rgb[2]! * k);
  };

  const studs = createStuds(geometry.props);
  if (studs) {
    root.add(studs.mesh);
    materials.push(studs.material);
    triangles += studs.triangles;
    draws++;
  }

  return {
    root,
    uniforms: { ...roadUniforms, ...skyGlow, studBrightness: STUD_CI, mirrorAmount },
    update(frame: FrameContext): void {
      roadUniforms.time.value = frame.env.time % 3600;
      roadUniforms.rain.value = frame.env.rain;
      aimAtMouth(frame.vehicle.s);
    },
    stats: () => ({
      draws,
      materials: materials.length,
      triangles,
      studs: studs?.count ?? 0,
      patches: patches.length,
      marks: marks?.count ?? 0,
      textureBytes: tex.bytes + (map ? map.rows * MAP_COLUMNS * 4 : 0),
      photographic: tex.photographic,
    }),
    dispose(): void {
      for (const f of forget) f();
      for (const c of root.children) (c as Mesh).geometry?.dispose();
      for (const m of materials) m.dispose();
      for (const t of [tex.detail, tex.gravel, tex.noise, tex.cracks, tex.ripples, patchTable]) t.dispose();
      map?.texture.dispose();
      marks?.texture.dispose();
      root.clear();
    },
  };
}

/** Rough position along the course, for sorting only. */
function firstS(uvs: Float32Array, positions: Float32Array): number {
  return uvs.length >= 2 ? Math.max(uvs[0]!, uvs[1]!) : (positions[2] ?? 0);
}
