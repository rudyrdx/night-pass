/** The city circuit, "Glass District". Entry point: `createCityTrack()`. */
import type { SurfaceSample, Track, TrackFrame, TrackGeometry, Vec3 } from '../core/types';
import { puddleDepth } from '../track/sampler';
import type { SurfaceCondition, TrackOptions } from '../track';
import { placeBuildings, type Building } from './buildings';
import { buildCourse } from './course';
import { buildMeshes } from './geometry';
import { furnish, reservedGround, type CityProp } from './props';
import { CitySampler } from './sampler';
import { Shape } from './shape';
import { GRID_S, ROAD_STYLE, START_S, buildTables, placeMarks, type Hazard } from './surface';

export { CITY_PROP_KINDS, SIGN_CELLS, SIGN_COLOURS, packSign, unpackSign, type CityProp } from './props';
export { DECAL_CODE, DECAL_LIFT } from './geometry';
export { HAZARDS, ROAD_MARKINGS, type Hazard, type HazardKind } from './surface';
export type { Building } from './buildings';
export type { SurfaceCondition } from '../track';

export interface CityGeometry extends TrackGeometry {
  props: CityProp[];
  /** The boxes behind the `facade` meshes, for anything that would rather instance them. Do not draw both. */
  buildings: Building[];
}

export interface CityTrack extends Track {
  /** Water, puddle, polish and patch at (s, d): what the road's vertex colours and the grip are both made from. */
  conditionAt(s: number, d: number, out: SurfaceCondition): SurfaceCondition;
  /** Every piece of paint and metal that is not part of the road's own lines, ascending by s0. */
  readonly hazards: readonly Hazard[];
  buildGeometry(): CityGeometry;
}

export function createCityTrack(opts: TrackOptions = {}): CityTrack {
  const wetness = Math.min(1, Math.max(0, opts.wetness ?? 0.5));
  const seed = opts.seed ?? 11;
  const course = buildCourse();
  const marks = placeMarks(course);
  const tables = buildTables(course, marks, seed, wetness);
  const sampler = new CitySampler(tables);
  const shape = new Shape(tables, sampler, marks, seed);
  let geometry: CityGeometry | null = null;
  const build = (): CityGeometry => {
    const buildings = placeBuildings(shape, reservedGround(shape));
    return { meshes: buildMeshes(shape, buildings), ...furnish(shape, buildings), buildings };
  };
  return {
    id: 'city',
    name: 'Glass District',
    length: course.c.length,
    closed: true,
    gridS: GRID_S,
    startS: START_S,
    finishS: START_S,
    sectorS: marks.sectorS,
    zones: tables.zones,
    roadStyle: ROAD_STYLE,
    hazards: tables.hazards,
    sampleSurface: (x: number, z: number, out: SurfaceSample, hintS?: number) => sampler.sampleSurface(x, z, out, hintS),
    frameAt: (s: number, out: TrackFrame) => sampler.frameAt(s, out),
    toWorld: (s: number, d: number, out: Vec3) => sampler.toWorld(s, d, out),
    conditionAt: (s: number, d: number, out: SurfaceCondition) => {
      const w = sampler.wrap(s);
      sampler.evaluate(w, d);
      out.wetness = sampler.water;
      out.puddle = puddleDepth(sampler.water);
      out.polish = sampler.polish;
      out.patch = sampler.patched(w, d) ? 1 : 0;
      return out;
    },
    buildGeometry: () => (geometry ??= build()),
  };
}
