/** The circuit. Entry point of the track module: `createTrack()`. */
import type { SurfaceSample, Track, TrackFrame, TrackGeometry, TrackZone, Vec3 } from '../core/types';
import { ELEVATION, buildCentreline, buildElevation, type Centreline } from './course';
import { buildGeometry } from './geometry';
import { Sampler, puddleDepth } from './sampler';
import { Shape } from './shape';
import { GRID_S, START_S, buildTables } from './tables';
import { Terrain, designSides } from './terrain';

export { LANE_CENTRE, RUT_OFFSETS, ROAD_MARKINGS } from './tables';
export { asphaltGrip, puddleDepth } from './sampler';
export { PROP_KINDS } from './props';

export interface TrackOptions {
  /** 0 bone dry, 0.5 damp with puddles (default), 1 soaked. */
  wetness?: number;
  seed?: number;
}

/** State of the road surface at a point: a pure function of (s, d). */
export interface SurfaceCondition {
  /** 0 dry .. 0.4 damp .. 1 standing water. */
  wetness: number;
  /** 0 none .. 1 deepest. Same value as the road's red vertex colour. */
  puddle: number;
  /** 0 coarse .. 1 worn smooth by traffic. Same value as the blue vertex colour. */
  polish: number;
  /** 1 inside a repair patch. Same value as the green vertex colour. */
  patch: number;
}

/** The contract's Track plus the surface map behind it. */
export interface Circuit extends Track {
  /**
   * Where water stands and where the road is polished. sampleSurface (grip)
   * and the road's vertex colours are both computed from exactly this.
   */
  conditionAt(s: number, d: number, out: SurfaceCondition): SurfaceCondition;
}

export function createTrack(opts: TrackOptions = {}): Circuit {
  const wetness = Math.min(1, Math.max(0, opts.wetness ?? 0.5));
  const seed = opts.seed ?? 7;
  const c = buildCentreline();
  const elevation = buildElevation(c, ELEVATION, 90);
  const zones = placeZones(c);
  const ground = new Terrain(c, elevation, seed);
  const sides = designSides(c, ground, zones, seed);
  // Both splits lie on straights, well clear of the bends either side.
  const sectorS = [segmentStart(c, 'upper straight') + 86, segmentStart(c, 'west straight') + 76].map(Math.round);
  const tables = buildTables(c, elevation, zones, sides.limits, sectorS, seed, wetness);
  const sampler = new Sampler(tables);
  const shape = new Shape(tables, sampler, sides.left, sides.right, ground, seed);
  let geometry: TrackGeometry | null = null;
  return {
    id: 'night-pass',
    name: 'Night Pass',
    length: c.length,
    closed: true,
    gridS: GRID_S,
    startS: START_S,
    finishS: START_S,
    sectorS,
    zones,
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
    buildGeometry: () => (geometry ??= buildGeometry(shape)),
  };
}

function segmentStart(c: Centreline, name: string): number {
  const p = c.segments.find((q) => q.seg.name === name);
  if (!p) throw new Error(`no segment called ${name}`);
  return p.startS;
}

/** Tunnel 1 ends in the braking zone of hairpin 1; tunnel 2 bends with the long fast left-hander. */
function placeZones(c: Centreline): TrackZone[] {
  const a = segmentStart(c, 'hairpin 1') - 32;
  const b = segmentStart(c, 'top sweeper 2') + 26;
  return [
    { kind: 'tunnel', startS: Math.round(a - 153), endS: Math.round(a) },
    { kind: 'tunnel', startS: Math.round(b), endS: Math.round(b + 250) },
  ];
}
