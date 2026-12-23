/**
 * The yard on paper: a round apron of old concrete, 524 m across, with a light mast in the middle. Everything that
 * stands or is painted on it is placed here, in metres: x to the east, z to the south, the mast at 0, 0.
 * Compass angles in degrees, clockwise from north (world -Z).
 */

/** The concrete ends here; wet grass, then the solid edge: concrete blocks with a fence on them. */
export const PAVED = 262;
export const EDGE = 275;
/** Concrete foot of the mast: the one solid thing on the apron. */
export const MAST_FOOT = 1.5;

/** Bays of concrete, metres. */
export const BAY = 7.5;

export interface Spot {
  x: number;
  z: number;
  /** Compass angle, degrees. */
  heading: number;
}

export interface StationPlan {
  id: string;
  /** Painted on its board and shown in the camera text. */
  name: string;
  /** Where a return puts the car, and how fast it is going then, km/h. */
  start: Spot & { kmh: number };
}

export interface BendPlan {
  id: string;
  name: string;
  /** Second line of the board. */
  note: string;
  map: 'mountain' | 'city';
  /** The bend's name in that map's course. */
  segment: string;
  /** Start of the lane in. */
  at: Spot;
  /** Speed at the start of the lane, km/h. */
  kmh: number;
  /**
   * Distance from the middle of the real road to its solid limit on each side, every 10 m from `wallsFrom`.
   * Typed in, because working them out builds the whole other map; a test compares them with it.
   */
  wallsFrom: number;
  left: readonly number[];
  right: readonly number[];
}

/** Painted circle to drive, and the cones just inside it. */
export const CIRCLES = [
  { radius: 30, cones: 25.5 },
  { radius: 15, cones: 11 },
] as const;

/** Two circles side by side; the line crosses over between them. */
export const EIGHT = { x: -122, z: 6, radius: 22, apart: 60, cones: 17 } as const;

export const BENDS: readonly BendPlan[] = [
  {
    id: 'hairpin',
    name: 'Hairpin',
    note: 'Mountain R16',
    map: 'mountain',
    segment: 'hairpin 1',
    at: { x: -112, z: -152, heading: 90 },
    kmh: 90,
    wallsFrom: -40,
    left: [4.41, 4.71, 4.84, 4.85, 5.28, 5.72, 5.82, 5.84, 5.78, 5.56, 4.85, 4.67, 4.72, 4.79, 4.79],
    right: [4.41, 4.7, 4.83, 4.83, 4.83, 4.92, 5.02, 5.04, 4.98, 4.86, 4.76, 4.7, 4.69, 4.69, 4.7],
  },
  {
    id: 'sweeper',
    name: 'Sweeper',
    note: 'Mountain R45',
    map: 'mountain',
    segment: 'T11',
    at: { x: -82, z: 156, heading: 90 },
    kmh: 100,
    wallsFrom: -60,
    left: [4.84, 4.71, 4.65, 4.69, 4.78, 4.81, 4.72, 4.68, 4.73, 4.76, 4.78, 4.78, 4.78, 4.78, 4.76, 4.71, 4.68, 4.7, 4.72, 4.72, 4.72],
    right: [4.85, 4.79, 4.78, 4.76, 4.71, 4.69, 4.98, 5.23, 5.28, 5.31, 5.33, 5.33, 5.33, 5.33, 5.31, 5.26, 5.21, 4.94, 4.84, 4.84, 4.84],
  },
  {
    id: 'corner',
    name: 'Right angle',
    note: 'City R14',
    map: 'city',
    segment: 'market corner',
    at: { x: 152, z: -130, heading: 180 },
    kmh: 80,
    wallsFrom: -10,
    left: [5.65, 5.72, 5.85, 5.82, 5.29, 4.72, 4.65],
    right: [5.65, 5.72, 5.85, 5.82, 5.29, 4.72, 4.65],
  },
];

/** Half the width of a lane between its cones: more than twice the real road. */
export const LANE_HALF = 11;

/** In the order they are numbered on the boards. The bends follow. */
export const OPEN_STATIONS: readonly StationPlan[] = [
  { id: 'circle', name: 'Circle', start: { x: 30, z: 84, heading: 0, kmh: 55 } },
  { id: 'eight', name: 'Eight', start: { x: -100, z: 94, heading: 0, kmh: 50 } },
];

/** Masts round the edge, compass angle and distance from the middle. They stand on the grass behind the blocks. */
export const EDGE_MASTS = [20, 72, 124, 170, 214, 262, 316] as const;
export const MAST_HEIGHT = 24;
export const EDGE_MAST_RADIUS = EDGE + 4;
