/** Where the solid things of the city are. Shared by the meshes, the buildings, the props and the lamps. */
import type { Vec3 } from '../core/types';
import { smoothstep } from '../track/math';
import { Area, segment, type PlacedSegment } from './course';
import type { CitySampler } from './sampler';
import { zoneDepth, type CityMarks, type CityTables } from './surface';

/** Height of the ground the city stands on. Streets lie a little above it. */
export const GROUND = -0.35;
/** Clear height inside the underpass, and the slab over it. */
export const CEILING = 4.9;
export const LID = 0.5;
/** Depth of the deck's box girder below the road, and how far it stands out past the limit. */
export const SLAB = 1.5;
export const PARAPET = 0.42;
export const PARAPET_HEIGHT = 1;
export const BARRIER_HEIGHT = 0.85;
/** Beside the canal the wall is low enough to see the water over it. */
const QUAY_HEIGHT = 0.45;
/** Ground-floor front of the canyon: up to here it follows the pavement exactly. */
export const FRONT_HEIGHT = 4.3;

/** What stands at the limit. */
export const enum Edge {
  /** Expressway and ramps: concrete parapet with a slab or a retaining wall under it. */
  Parapet = 0,
  /** Streets: low concrete barrier behind the pavement. */
  Barrier = 1,
  /** Canyon: a continuous ground-floor building front. */
  Front = 2,
  /** Underpass, open part: retaining wall up to street level and a parapet. */
  Cutting = 3,
  /** Underpass, covered part: the tube is the wall. */
  Tube = 4,
}

const EDGE_OF: Record<Area, Edge> = {
  [Area.Deck]: Edge.Parapet,
  [Area.Ramp]: Edge.Parapet,
  [Area.Canyon]: Edge.Front,
  [Area.Underpass]: Edge.Cutting,
  [Area.Boulevard]: Edge.Barrier,
  [Area.Street]: Edge.Barrier,
};

export interface Canal {
  startS: number;
  endS: number;
  /** Between these offsets from the centreline of the street beside it (both negative: on its left). */
  near: number;
  far: number;
  water: number;
}

export class Shape {
  private readonly p: Vec3 = [0, 0, 0];
  readonly length: number;
  readonly canal: Canal;

  constructor(
    readonly t: CityTables,
    readonly q: CitySampler,
    readonly marks: CityMarks,
    readonly seed: number,
  ) {
    this.length = t.c.length;
    const street = this.segment('depot street');
    this.canal = { startS: street.startS + 22, endS: street.endS - 34, near: -7.2, far: -20.4, water: -0.75 };
  }

  segment(name: string): PlacedSegment {
    return segment(this.t.c, name);
  }

  middle(name: string): number {
    const p = this.segment(name);
    return (p.startS + p.endS) / 2;
  }

  row(s: number): number {
    return this.q.rowOf(this.q.wrap(s));
  }

  at(table: Float64Array, s: number): number {
    return this.q.at(table, this.q.wrap(s));
  }

  area(s: number): Area {
    return this.t.area[this.row(s)]!;
  }

  edge(s: number): Edge {
    if (zoneDepth(this.marks.tunnel, this.q.wrap(s), this.length) > 0) return Edge.Tube;
    return EDGE_OF[this.area(s)];
  }

  /** Distance from the centreline to the solid limit on one side (-1 left, +1 right). */
  limit(side: number, s: number): number {
    return side < 0 ? -this.at(this.t.leftLimit, s) : this.at(this.t.rightLimit, s);
  }

  /** Height of the concrete barrier beside a street. */
  barrierHeight(side: number, s: number): number {
    const w = this.q.wrap(s);
    if (side > 0 || w < this.canal.startS || w > this.canal.endS) return BARRIER_HEIGHT;
    const k = smoothstep(0, 6, Math.min(w - this.canal.startS, this.canal.endS - w));
    return BARRIER_HEIGHT + (QUAY_HEIGHT - BARRIER_HEIGHT) * k;
  }

  surfaceY(s: number, d: number): number {
    return this.q.toWorld(s, d, this.p)[1];
  }

  /** World point at (s, d) with a given height. */
  place(s: number, d: number, y: number, out: Vec3): Vec3 {
    this.q.toWorld(s, 0, this.p);
    out[0] = this.p[0] - d * this.q.tz;
    out[1] = y;
    out[2] = this.p[2] + d * this.q.tx;
    return out;
  }

  /** Yaw that turns a prop's local +Z against the direction of travel, to face the arriving driver. */
  yawAt(s: number): number {
    this.q.toWorld(s, 0, this.p);
    return Math.atan2(-this.q.tx, -this.q.tz);
  }

  /**
   * Is this point of the plan over the canal, or within `pad` metres of it?
   * Measured from the straight street beside it, whichever road is nearer.
   */
  inCanal(x: number, z: number, pad: number): boolean {
    const { startS, endS, near, far } = this.canal;
    this.q.toWorld(startS, 0, this.p);
    const { tx, tz } = this.q;
    const dx = x - this.p[0];
    const dz = z - this.p[2];
    const along = dx * tx + dz * tz;
    const d = dz * tx - dx * tz;
    return along > -pad && along < endS - startS + pad && d < near + pad && d > far - pad;
  }

  /** Metres between a point of the plan and the nearest solid limit; negative on the road. */
  clearance(x: number, z: number): number {
    this.q.project(x, z);
    const { s, d } = this.q;
    return Math.abs(d) - this.limit(d < 0 ? -1 : 1, s);
  }
}
