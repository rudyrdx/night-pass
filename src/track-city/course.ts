/**
 * The city loop ("Glass District"): segments, heights, and what kind of street
 * each segment is. The curve maths (clothoids, closing the loop, elevation
 * knots) is the mountain track's, imported from ../track/course.
 *
 * Height 0 is street level. The expressway deck runs 12 m above it, the
 * underpass 5.6 m below. No driven road lies over another one in plan view, so
 * a point (x, z) has one answer even without a hint.
 */
import {
  buildCentreline,
  buildElevation,
  type Bend,
  type Centreline,
  type ElevationKnot,
  type PlacedSegment,
  type Segment,
  type Straight,
} from '../track/course';

export type { Centreline, PlacedSegment, Segment };

export const enum Area {
  /** Elevated expressway between concrete parapets, on columns. */
  Deck = 0,
  /** Between the deck and the street: barriers, retaining walls below. */
  Ramp = 1,
  /** Two lanes between building fronts, hung with signs. */
  Canyon = 2,
  /** Two lanes below ground: an open cutting, then a tube. */
  Underpass = 3,
  /** The widest street: tram rails in the left lane, wide pavements. */
  Boulevard = 4,
  /** Two lanes, narrow pavements, concrete barriers. */
  Street = 5,
}

export const AREA_NAMES = ['deck', 'ramp', 'canyon', 'underpass', 'boulevard', 'street'] as const;

export interface CitySegment {
  seg: Segment;
  area: Area;
}

const S = (name: string, length: number, area: Area): CitySegment => ({
  seg: { kind: 'straight', name, length } satisfies Straight,
  area,
});
const B = (name: string, radius: number, angle: number, spiral: number, area: Area): CitySegment => ({
  seg: { kind: 'bend', name, radius, angle, spiral } satisfies Bend,
  area,
});

export const COURSE_LENGTH = 3100;
/** Row spacing of the tables, metres. */
export const STEP = 0.5;

export const CITY: CitySegment[] = [
  S('start straight', 370, Area.Deck),
  B('tower kink 1', 240, -24, 45, Area.Deck),
  S('tower gap', 60, Area.Deck),
  B('tower kink 2', 240, 24, 45, Area.Deck),
  S('deck end', 50, Area.Deck),
  B('expressway sweep', 105, 90, 45, Area.Deck),
  S('ramp down', 190, Area.Ramp),
  B('canyon 1', 55, -40, 16, Area.Canyon),
  S('canyon a', 16, Area.Canyon),
  B('canyon 2', 42, 78, 16, Area.Canyon),
  S('canyon b', 16, Area.Canyon),
  B('canyon 3', 55, -38, 16, Area.Canyon),
  S('sign street', 160, Area.Canyon),
  B('market corner', 14, 90, 9, Area.Canyon),
  S('underpass approach', 60, Area.Underpass),
  B('underpass bend', 130, -28, 30, Area.Underpass),
  S('underpass', 80, Area.Underpass),
  B('underpass exit', 110, 58, 30, Area.Underpass),
  S('boulevard', 450, Area.Boulevard),
  B('depot corner', 16, 60, 9, Area.Street),
  S('depot street', 215, Area.Street),
  B('flyover hairpin', 14, -180, 11, Area.Street),
  S('column street', 100, Area.Street),
  B('gate corner', 17, 90, 10, Area.Street),
  S('climb', 80, Area.Ramp),
  B('climb loop', 74, 180, 40, Area.Ramp),
];

/** [segment, fraction along it, metres]. */
export const ELEVATION: ElevationKnot[] = [
  ['start straight', 0.1, 12],
  ['start straight', 1, 12.2],
  ['tower gap', 0.5, 12.8],
  ['deck end', 0.5, 11.9],
  // Up to the crest at the top of the ramp, then the road falls away.
  ['expressway sweep', 0.45, 11.6],
  ['expressway sweep', 0.98, 12.4],
  ['canyon 1', 0.45, 0.4],
  ['canyon 2', 0.5, 0],
  ['market corner', 0.5, 0.3],
  ['underpass approach', 0.15, 0.1],
  ['underpass bend', 0.42, -5.7],
  ['underpass exit', 0.18, -5.7],
  ['underpass exit', 0.86, 0],
  ['boulevard', 0.45, 0.5],
  ['boulevard', 0.95, 0],
  ['flyover hairpin', 0.5, 0.2],
  ['gate corner', 0.8, 0.4],
  ['climb loop', 0.92, 11.7],
];

export interface CityCourse {
  c: Centreline;
  elevation: Float64Array;
  /** Area of each table row. */
  area: Uint8Array;
}

export function buildCourse(): CityCourse {
  const c = buildCentreline(CITY.map((q) => q.seg), COURSE_LENGTH, STEP);
  const area = new Uint8Array(c.count);
  c.segments.forEach((p, k) => {
    for (let i = Math.ceil(p.startS / c.step); i * c.step < p.endS && i < c.count; i++) area[i] = CITY[k]!.area;
  });
  return { c, elevation: buildElevation(c, ELEVATION, 60), area };
}

export function segment(c: Centreline, name: string): PlacedSegment {
  const p = c.segments.find((q) => q.seg.name === name);
  if (!p) throw new Error(`no segment called ${name}`);
  return p;
}
