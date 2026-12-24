/**
 * Two cars that can drive through one another: how solid the other one is drawn, and which of it is not drawn at all.
 * Plain numbers in here, for the tests; ./opponent builds the same into its materials from the same constants.
 *
 * Points are in the frame of the player's own car: x right, y up, z back, metres from its centre of mass.
 */
import { REAR, SIDE, WINDSCREEN } from '../car/layout';
import type { Quat, Vec3 } from '../core/types';

type Placed = { readonly position: Readonly<Vec3>; readonly orientation: Readonly<Quat> };

export const GHOST = {
  /** Metres of air between the two bodies from which on the other car is solid, and how far one is in the other when it is thinnest. */
  solidFrom: 1.6,
  thinnestAt: -1.1,
  /** The share of it that is drawn then. */
  thinnest: 0.34,
  /** The light it has of its own when it is thinnest: colour, how much all over, how much along the outline and how narrow that is. */
  glow: [0.55, 0.82, 1],
  fill: 0.8,
  outline: 6,
  edge: 2,
  /** The share of it on surfaces seen from within the car. */
  within: 0.22,
  /** What comes closer to the eye than this thins out altogether, metres. Only the bumper camera has nothing around it. */
  nearGone: 0.15,
  nearWhole: 1.1,
  /** The glass bows out of the planes below, and a surface that lies on it is not wanted either. */
  margin: 0.05,
  /** Of what is left of the order of its parts behind the own bonnet, see `pushed`. */
  keep: 0.01,
} as const;

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Right, up and back of a car, from its orientation. */
function axes([x, y, z, w]: Readonly<Quat>): Vec3[] {
  return [
    [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w)],
    [2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w)],
    [2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y)],
  ];
}
const dot = (a: Readonly<Vec3>, b: Readonly<Vec3>): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/**
 * Air between two bodies of the same size, metres; below zero, how far they are in one another. Nose to tail and side by
 * side count alike, which the distance of the centres does not do. It has no jumps, however the cars turn.
 */
export function gap(a: Placed, b: Placed, half: Readonly<Vec3>): number {
  const apart: Vec3 = [b.position[0] - a.position[0], b.position[1] - a.position[1], b.position[2] - a.position[2]];
  const own = axes(a.orientation), other = axes(b.orientation);
  let most = -Infinity;
  for (const line of [...own, ...other]) {
    let reach = 0;
    for (let i = 0; i < 3; i++) reach += half[i]! * (Math.abs(dot(own[i]!, line)) + Math.abs(dot(other[i]!, line)));
    most = Math.max(most, Math.abs(dot(apart, line)) - reach);
  }
  return most;
}

/** The share of the other car that is drawn, 1 solid. */
export const solidity = (air: number): number =>
  GHOST.thinnest + (1 - GHOST.thinnest) * smooth(GHOST.thinnestAt, GHOST.solidFrom, air);

/** A plane, outward: a point is inside where nx x + ny y + nz z < d. */
export type Plane = readonly [nx: number, ny: number, nz: number, d: number];
const through = (nx: number, ny: number, nz: number, at: Readonly<Vec3>): Plane => {
  const n = Math.hypot(nx, ny, nz);
  return [nx / n, ny / n, nz / n, (nx * at[0] + ny * at[1] + nz * at[2]) / n + GHOST.margin];
};
const [, down, back] = WINDSCREEN.normal;
const lean = SIDE.x0 - SIDE.x1, rise = SIDE.y1 - SIDE.y0;
/** The glass around the driver and the roof over it. Below the glass the planes go on: there the own car hides everything. */
export const CABIN: readonly Plane[] = [
  through(0, -down, -back, WINDSCREEN.origin),
  through(rise, lean, 0, [SIDE.x0, SIDE.y0, 0]),
  through(-rise, lean, 0, [-SIDE.x0, SIDE.y0, 0]),
  through(0, REAR.z0 - REAR.z1, REAR.y1 - REAR.y0, [0, REAR.y0, REAR.z0]),
  through(0, 1, 0, [0, 0.89, 0]),
];

/** Whether this point is in the cabin, so that nothing of the other car is drawn there. */
export const inCabin = (p: Readonly<Vec3>): boolean => CABIN.every(([x, y, z, d]) => x * p[0] + y * p[1] + z * p[2] < d);

/** How much of a surface is left at this distance from the eye, 0..1. */
export const nearShare = (distance: number): number => smooth(GHOST.nearGone, GHOST.nearWhole, distance);

/**
 * Half the size of a box around all of the own car that can be seen from its seats, mirrors included, and the middle of
 * it. It ends well above the road, which lies half a metre under the centre of mass: whatever is put at its far end must
 * not end up under the road.
 */
export function around(half: Readonly<Vec3>): { size: Vec3; centre: Vec3 } {
  return { size: [1.05, 0.6, half[2]], centre: [0, 0.4, 0] };
}

/**
 * What the depth of a point is multiplied by, so that no part of the other car ever covers the own bonnet, pillars or
 * mirrors: a point in the box around the own car is taken for one at the far end of the box, behind all of them. The
 * parts of the other car keep their order. 1 outside the box, and it gets there without a step.
 */
export function pushed(eye: Readonly<Vec3>, p: Readonly<Vec3>, half: Readonly<Vec3>): number {
  const { size, centre } = around(half);
  let leaves = Infinity;
  for (let i = 0; i < 3; i++) {
    const way = p[i]! - eye[i]!;
    if (Math.abs(way) < 1e-6) continue;
    leaves = Math.min(leaves, (centre[i]! + Math.sign(way) * size[i]! - eye[i]!) / way);
  }
  return leaves > 1 && Number.isFinite(leaves) ? leaves - GHOST.keep * (leaves - 1) : 1;
}
