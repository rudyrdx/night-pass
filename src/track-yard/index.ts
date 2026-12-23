/**
 * The practice yard: a flat round apron where the car can slide in any direction and meet nothing. Entry point:
 * `createYardTrack()`.
 *
 * TRACK COORDINATES. The game wants a closed course. This one is a loop that goes straight across the middle and one
 * and a half times round the edge; the straight is as wide as the whole apron, so nearly every point of the yard is
 * "on the straight" with a large d. Only within 25 m of the solid edge does a point belong to the way round the edge,
 * because there the barrier must be to the side of the course, and next to the mast to a small turn round its foot,
 * for the same reason. A place (x, z) has exactly one s and d; nobody follows the loop.
 */
import type { MeshBuffers, StartPose, SurfaceSample, Track, TrackFrame, TrackGeometry, Vec3 } from '../core/types';
import { buildCentreline } from '../track/course';
import { DEG, TAU } from '../track/math';
import { buildCourse } from '../track-city/course';
import { Bend } from './bend';
import { furnish, type YardProp } from './furniture';
import { CELL, Ground } from './ground';
import { paintMesh, paintYard } from './paint';
import { BENDS, EDGE, MAST_FOOT, OPEN_STATIONS, PAVED } from './plan';
import { createSurroundings, type Surroundings } from './surroundings';

export { Bend, CLOCK_IN, CLOCK_OUT, LANE_IN, type LaneFrame, type LanePoint } from './bend';
export { YARD_PROP_KINDS, type YardProp } from './furniture';
export { CELL as GROUND_CELL, HALF as GROUND_HALF, NODES as GROUND_NODES } from './ground';
export { STYLE } from './paint';
export { BAY, EDGE, LANE_HALF, MAST_FOOT, MAST_HEIGHT, PAVED } from './plan';
export type { Surroundings } from './surroundings';

/** A place on the yard, a way to face (contract heading, radians, + left) and a speed in m/s. */
export interface Place {
  x: number;
  z: number;
  heading: number;
  speed: number;
}

export interface Station {
  id: string;
  name: string;
  start: Place;
}

/** What the game's practice tools need. */
export interface YardPlan {
  /** As numbered on the boards. */
  readonly stations: readonly Station[];
  readonly bends: readonly Bend[];
  /** Track coordinates of a place. */
  poseOf(place: Place): StartPose;
  /**
   * The simulation puts a car down facing along the course, and an open yard has no such direction. While `run`
   * runs, the course faces `heading` everywhere.
   */
  facing(heading: number, run: () => void): void;
}

export interface YardGeometry extends TrackGeometry {
  props: YardProp[];
}

export interface YardTrack extends Track {
  readonly yard: YardPlan;
  /** Water and polish by grid node, and how the shader finds them. See Ground. */
  readonly ground: Ground;
  /** The course as those see it who look along it from the car: see ./surroundings. */
  surroundings(vehicle: Parameters<typeof createSurroundings>[2]): Surroundings;
  buildGeometry(): YardGeometry;
}

/** Compass angle of the straight: across the usual ways to drive, so that the road's grain is felt in all of them. */
const AXIS = 37 * DEG;
/** Radii of the way round the edge and of the turn round the mast, and from where to where they are used. */
const RIM = PAVED - 4;
const RIM_FROM = EDGE - 25;
const FOOT = 6;
const FOOT_TO = 8.5;

const TX = Math.sin(AXIS);
const TZ = -Math.cos(AXIS);
/** Where the pieces of the loop begin: across to FOOT past the middle, round the mast, on across, round the edge. */
const S_FOOT = RIM + FOOT;
const S_ON = S_FOOT + TAU * FOOT;
const S_RIM = S_ON + RIM - FOOT;
const LENGTH = S_RIM + 1.5 * TAU * RIM;

export function createYardTrack(opts: { wetness?: number; seed?: number } = {}): YardTrack {
  const seed = opts.seed ?? 23;
  const mountain = buildCentreline();
  const city = buildCourse().c;
  const bends = BENDS.map((plan) => new Bend(plan, plan.map === 'city' ? city : mountain));
  const ground = new Ground(bends, seed, Math.min(1, Math.max(0, opts.wetness ?? 0.5)));

  /** Set only inside facing(). */
  let turned: number | null = null;

  const wrap = (s: number): number => {
    const r = s % LENGTH;
    return r < 0 ? r + LENGTH : r;
  };
  const turnFrom = (x: number, z: number): number => {
    const a = (Math.atan2(x, -z) - AXIS) % TAU;
    return a < 0 ? a + TAU : a;
  };

  function sampleSurface(x: number, z: number, out: SurfaceSample): SurfaceSample {
    ground.sample(x, z, out);
    const r = Math.sqrt(x * x + z * z);
    if (r > RIM_FROM) {
      out.s = S_RIM + turnFrom(x, z) * RIM;
      out.d = RIM - r;
    } else if (r < FOOT_TO) {
      out.s = S_FOOT + turnFrom(x, z) * FOOT;
      out.d = FOOT - r;
    } else {
      const along = x * TX + z * TZ;
      out.s = along < FOOT ? along + RIM : along - FOOT + S_ON;
      out.d = z * TX - x * TZ;
    }
    return out;
  }

  /** Middle line and direction at s, without heights. */
  const line = { x: 0, z: 0, tx: 0, tz: 0, half: 0, left: 0, right: 0, curvature: 0 };
  function follow(s: number): void {
    s = wrap(s);
    const round = s >= S_RIM ? RIM : s >= S_FOOT && s < S_ON ? FOOT : 0;
    if (round > 0) {
      const a = AXIS + (s - (round === RIM ? S_RIM : S_FOOT)) / round;
      line.x = Math.sin(a) * round;
      line.z = -Math.cos(a) * round;
      line.tx = Math.cos(a);
      line.tz = Math.sin(a);
      line.curvature = 1 / round;
      line.half = round === RIM ? PAVED - RIM : FOOT - MAST_FOOT;
      line.left = round - EDGE;
      line.right = round === RIM ? RIM : FOOT - MAST_FOOT;
      return;
    }
    const along = s < S_FOOT ? s - RIM : s - S_ON + FOOT;
    line.x = along * TX;
    line.z = along * TZ;
    line.tx = TX;
    line.tz = TZ;
    line.curvature = 0;
    line.half = Math.sqrt(PAVED * PAVED - along * along);
    line.right = Math.sqrt(EDGE * EDGE - along * along);
    line.left = -line.right;
  }

  function frameAt(s: number, out: TrackFrame): TrackFrame {
    follow(s);
    const { x, z } = line;
    let { tx, tz } = line;
    if (turned !== null) {
      tx = -Math.sin(turned);
      tz = -Math.cos(turned);
    }
    ground.evaluate(x, z);
    const { dx, dz } = ground;
    const slope = dx * tx + dz * tz;
    const n = 1 / Math.sqrt(1 + dx * dx + dz * dz);
    const t = 1 / Math.sqrt(1 + slope * slope);
    out.s = wrap(s);
    out.position[0] = x;
    out.position[1] = ground.y;
    out.position[2] = z;
    const T = out.tangent;
    const U = out.up;
    T[0] = tx * t;
    T[1] = slope * t;
    T[2] = tz * t;
    U[0] = -dx * n;
    U[1] = n;
    U[2] = -dz * n;
    out.right[0] = T[1] * U[2] - T[2] * U[1];
    out.right[1] = T[2] * U[0] - T[0] * U[2];
    out.right[2] = T[0] * U[1] - T[1] * U[0];
    out.halfWidth = line.half;
    out.leftLimit = line.left;
    out.rightLimit = line.right;
    out.leftBarrier = 'wall';
    out.rightBarrier = 'wall';
    out.curvature = line.curvature;
    out.grade = slope;
    out.bank = -Math.atan(dz * tx - dx * tz);
    return out;
  }

  function toWorld(s: number, d: number, out: Vec3): Vec3 {
    follow(s);
    out[0] = line.x - d * line.tz;
    out[2] = line.z + d * line.tx;
    ground.evaluate(out[0], out[2]);
    out[1] = ground.y;
    return out;
  }

  const place = (at: { x: number; z: number; heading: number }, kmh: number): Place => ({ x: at.x, z: at.z, heading: -at.heading * DEG, speed: kmh / 3.6 });
  const stations: Station[] = [
    ...OPEN_STATIONS.map(({ id, name, start }) => ({ id, name, start: place(start, start.kmh) })),
    ...BENDS.map((b) => ({ id: b.id, name: b.name, start: place(b.at, b.kmh) })),
  ];
  const here: SurfaceSample = {
    height: 0, normal: [0, 1, 0], kind: 'asphalt', wetness: 0, grip: 1, rollingResistance: 0, roughness: 0, s: 0, d: 0, onRoad: true,
  };
  const yard: YardPlan = {
    stations,
    bends,
    poseOf({ x, z, speed }) {
      sampleSurface(x, z, here);
      return { s: here.s, d: here.d, speed };
    },
    facing(heading, run) {
      turned = heading;
      try {
        run();
      } finally {
        turned = null;
      }
    },
  };

  let geometry: YardGeometry | null = null;
  const track: YardTrack = {
    id: 'yard',
    name: 'Practice yard',
    length: LENGTH,
    closed: true,
    gridS: 40,
    startS: 120,
    finishS: 120,
    sectorS: [],
    zones: [],
    yard,
    ground,
    sampleSurface,
    frameAt,
    toWorld,
    surroundings: (vehicle) => createSurroundings(track, bends, vehicle),
    buildGeometry: () => (geometry ??= { meshes: [paintMesh(paintYard(bends, seed), ground), groundMesh(ground)], ...furnish(bends, sampleSurface) }),
  };
  return track;
}

/** The concrete itself: a round net of square cells, cut to the edge of the paving. uv: world x, z in metres. */
function groundMesh(ground: Ground): MeshBuffers {
  const step = CELL * 2;
  const n = Math.ceil((PAVED + step) / step);
  const position: number[] = [];
  const normal: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  const id = new Map<number, number>();
  const vertex = (i: number, j: number): number => {
    const key = (j + n) * (2 * n + 1) + i + n;
    let v = id.get(key);
    if (v === undefined) {
      let x = i * step;
      let z = j * step;
      // The outermost corners are pulled in onto the round edge.
      const r = Math.hypot(x, z);
      if (r > PAVED) {
        x *= PAVED / r;
        z *= PAVED / r;
      }
      ground.evaluate(x, z);
      const k = 1 / Math.hypot(ground.dx, 1, ground.dz);
      v = position.length / 3;
      position.push(x, ground.y, z);
      normal.push(-ground.dx * k, k, -ground.dz * k);
      uv.push(x, z);
      id.set(key, v);
    }
    return v;
  };
  const inside = (i: number, j: number): boolean => Math.hypot(i * step, j * step) <= PAVED;
  for (let j = -n; j < n; j++) {
    for (let i = -n; i < n; i++) {
      if (!inside(i, j) && !inside(i + 1, j) && !inside(i, j + 1) && !inside(i + 1, j + 1)) continue;
      const a = vertex(i, j);
      const b = vertex(i + 1, j);
      const c = vertex(i, j + 1);
      const d = vertex(i + 1, j + 1);
      index.push(a, c, b, b, c, d);
    }
  }
  return {
    name: 'apron',
    material: 'road',
    positions: new Float32Array(position),
    normals: new Float32Array(normal),
    uvs: new Float32Array(uv),
    indices: new Uint32Array(index),
  };
}
