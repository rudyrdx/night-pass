/**
 * The course: an ordered list of straights and bends, joined by clothoids so
 * that curvature is continuous everywhere, and closed exactly by adjusting the
 * lengths of the straights.
 *
 * Plan-view conventions: psi is the compass angle, clockwise seen from above,
 * 0 = world -Z. Tangent T = (sin psi, -cos psi) and right R = (cos psi, sin psi)
 * in (x, z). World heading (contract) = -psi.
 */
import { DEG, blurPeriodic } from './math';

export interface Straight {
  kind: 'straight';
  name: string;
  /** Wanted length, metres. Closing the loop changes it a little. */
  length: number;
}

export interface Bend {
  kind: 'bend';
  name: string;
  /** Centreline radius, metres. */
  radius: number;
  /** Degrees, + right, - left. Includes the clothoids. */
  angle: number;
  /** Length of the clothoid at each end, metres. */
  spiral: number;
}

export type Segment = Straight | Bend;

export interface PlacedSegment {
  seg: Segment;
  startS: number;
  endS: number;
}

export interface Centreline {
  /** Plan length, metres. */
  length: number;
  /** Number of table rows; row i is at s = i * step. */
  count: number;
  step: number;
  x: Float64Array;
  z: Float64Array;
  /** Tangent. The right vector is (-tz, tx). */
  tx: Float64Array;
  tz: Float64Array;
  curvature: Float64Array;
  /** Slope of the curvature between this row and the next. */
  dCurvature: Float64Array;
  segments: PlacedSegment[];
}

const S = (name: string, length: number): Straight => ({ kind: 'straight', name, length });
const B = (name: string, radius: number, angle: number, spiral: number): Bend => ({
  kind: 'bend',
  name,
  radius,
  angle,
  spiral,
});

export const COURSE_LENGTH = 3312;
export const START_PSI = 90;

export const COURSE: Segment[] = [
  S('start straight', 343),
  B('T1', 170, -55, 45),
  S('s1', 22),
  B('esses A1', 60, 30, 16),
  B('esses A2', 50, -72, 18),
  B('esses A3', 60, 38, 16),
  S('s2', 18),
  B('T5', 50, -100, 20),
  S('lower traverse', 185),
  B('hairpin 1', 16, 152, 13),
  S('s3', 71),
  B('mid sweeper', 230, -29, 45),
  S('s4', 26),
  B('hairpin 2', 15, -157, 13),
  S('upper straight', 331),
  B('top sweeper 1', 179, 30, 50),
  B('top sweeper 2', 230, -65, 55),
  S('s5', 61),
  B('T11', 45, -109, 22),
  S('west straight', 236),
  B('hairpin 3', 17, 158, 13),
  S('s6', 78),
  B('T13', 60, -74, 24),
  S('s7', 67),
  B('T14', 40, -107, 20),
];

interface Piece {
  s0: number;
  len: number;
  k0: number;
  k1: number;
}

function piecesOf(segs: Segment[]): { pieces: Piece[]; placed: PlacedSegment[]; length: number } {
  const pieces: Piece[] = [];
  const placed: PlacedSegment[] = [];
  let s = 0;
  const push = (len: number, k0: number, k1: number): void => {
    if (len <= 0) return;
    pieces.push({ s0: s, len, k0, k1 });
    s += len;
  };
  for (const seg of segs) {
    const start = s;
    if (seg.kind === 'straight') {
      push(seg.length, 0, 0);
    } else {
      const k = Math.sign(seg.angle) / seg.radius;
      const arc = Math.abs(seg.angle) * DEG * seg.radius - seg.spiral;
      if (arc < 0) throw new Error(`bend ${seg.name}: clothoids longer than the turn`);
      push(seg.spiral, 0, k);
      push(arc, k, k);
      push(seg.spiral, k, 0);
    }
    placed.push({ seg, startS: start, endS: s });
  }
  return { pieces, placed, length: s };
}

/** 4-point Gauss-Legendre nodes and weights on 0..1. */
const GX = [0.06943184420297371, 0.33000947820757187, 0.6699905217924281, 0.9305681557970262];
const GW = [0.17392742256872692, 0.32607257743127305, 0.32607257743127305, 0.17392742256872692];

function advance(p: Piece, u0: number, u1: number, psiStart: number, out: { x: number; z: number }): number {
  // psi inside the piece, measured from its start.
  const slope = (p.k1 - p.k0) / p.len;
  const psiAt = (u: number): number => psiStart + p.k0 * u + 0.5 * slope * u * u;
  const h = u1 - u0;
  for (let g = 0; g < 4; g++) {
    const a = psiAt(u0 + h * GX[g]!);
    out.x += h * GW[g]! * Math.sin(a);
    out.z -= h * GW[g]! * Math.cos(a);
  }
  return psiAt(u1);
}

function displacement(segs: Segment[]): { x: number; z: number; psi: number; length: number } {
  const { pieces, length } = piecesOf(segs);
  const out = { x: 0, z: 0 };
  let psi = START_PSI * DEG;
  for (const p of pieces) {
    const n = Math.max(1, Math.ceil(p.len / 4));
    const start = psi;
    for (let i = 0; i < n; i++) psi = advance(p, (p.len * i) / n, (p.len * (i + 1)) / n, start, out);
  }
  return { ...out, psi, length };
}

/**
 * Stretch the straights so the loop closes and is exactly `length` metres long,
 * moving each as little as possible (least squares; long straights give more).
 */
export function closeCourse(course: Segment[], length: number): Segment[] {
  const segs = course.map((s) => ({ ...s }));
  const free: { seg: Straight; row: [number, number, number]; w: number }[] = [];
  let psi = START_PSI;
  for (const s of segs) {
    if (s.kind === 'bend') psi += s.angle;
    else free.push({ seg: s, row: [Math.sin(psi * DEG), -Math.cos(psi * DEG), 1], w: s.length });
  }
  if (Math.abs(Math.abs(psi - START_PSI) - 360) > 1e-9) {
    throw new Error(`bends add up to ${psi - START_PSI} degrees, not 360`);
  }
  // Two rounds: the second only removes rounding.
  for (let round = 0; round < 2; round++) {
    const now = displacement(segs);
    const r = [-now.x, -now.z, length - now.length];
    const m = [0, 1, 2].map((i) => [0, 1, 2].map((j) => free.reduce((a, f) => a + f.w * f.row[i]! * f.row[j]!, 0)));
    const d = det3(m);
    const y = [0, 1, 2].map((k) => det3(m.map((row, i) => row.map((v, j) => (j === k ? r[i]! : v)))) / d);
    for (const f of free) f.seg.length += f.w * (f.row[0] * y[0]! + f.row[1] * y[1]! + f.row[2] * y[2]!);
  }
  return segs;
}

function det3(a: number[][]): number {
  return (
    a[0]![0]! * (a[1]![1]! * a[2]![2]! - a[1]![2]! * a[2]![1]!) -
    a[0]![1]! * (a[1]![0]! * a[2]![2]! - a[1]![2]! * a[2]![0]!) +
    a[0]![2]! * (a[1]![0]! * a[2]![1]! - a[1]![1]! * a[2]![0]!)
  );
}

export function buildCentreline(course: Segment[] = COURSE, length = COURSE_LENGTH, step = 0.5): Centreline {
  const segs = closeCourse(course, length);
  for (const s of segs) {
    if (s.kind === 'straight' && s.length < 5) throw new Error(`straight ${s.name} solved to ${s.length.toFixed(1)} m`);
  }
  const { pieces, placed } = piecesOf(segs);
  const count = Math.round(length / step);
  const c: Centreline = {
    length,
    count,
    step,
    x: new Float64Array(count),
    z: new Float64Array(count),
    tx: new Float64Array(count),
    tz: new Float64Array(count),
    curvature: new Float64Array(count),
    dCurvature: new Float64Array(count),
    segments: placed,
  };
  const pos = { x: 0, z: 0 };
  let pi = 0;
  let u = 0;
  let psiStart = START_PSI * DEG;
  let psi = psiStart;
  for (let i = 0; i < count; i++) {
    const p = pieces[pi]!;
    const slope = (p.k1 - p.k0) / p.len;
    c.x[i] = pos.x;
    c.z[i] = pos.z;
    c.tx[i] = Math.sin(psi);
    c.tz[i] = -Math.cos(psi);
    c.curvature[i] = p.k0 + slope * u;
    let left = step;
    while (left > 1e-12) {
      const q = pieces[pi]!;
      const room = q.len - u;
      const h = Math.min(room, left);
      psi = advance(q, u, u + h, psiStart, pos);
      u += h;
      left -= h;
      if (q.len - u < 1e-9) {
        if (pi + 1 >= pieces.length) break;
        pi++;
        u = 0;
        psiStart = psi;
      }
    }
  }
  for (let i = 0; i < count; i++) c.dCurvature[i] = (c.curvature[(i + 1) % count]! - c.curvature[i]!) / step;
  // Put the middle of the circuit at the world origin to keep Float32 meshes precise.
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < count; i++) {
    minX = Math.min(minX, c.x[i]!);
    maxX = Math.max(maxX, c.x[i]!);
    minZ = Math.min(minZ, c.z[i]!);
    maxZ = Math.max(maxZ, c.z[i]!);
  }
  const ox = Math.round((minX + maxX) / 2);
  const oz = Math.round((minZ + maxZ) / 2);
  for (let i = 0; i < count; i++) {
    c.x[i] = c.x[i]! - ox;
    c.z[i] = c.z[i]! - oz;
  }
  return c;
}

/** Smallest plan distance between two points of the course more than `minGap` metres apart along it. */
export function closestApproach(c: Centreline, minGap = 80): { distance: number; sA: number; sB: number } {
  const stride = Math.round(2 / c.step);
  const best = { distance: Infinity, sA: 0, sB: 0 };
  for (let i = 0; i < c.count; i += stride) {
    for (let j = i + stride; j < c.count; j += stride) {
      const gap = Math.min(j - i, c.count - (j - i)) * c.step;
      if (gap < minGap) continue;
      const d = Math.hypot(c.x[i]! - c.x[j]!, c.z[i]! - c.z[j]!);
      if (d < best.distance) {
        best.distance = d;
        best.sA = i * c.step;
        best.sB = j * c.step;
      }
    }
  }
  return best;
}

/** Elevation knots: [name of segment, fraction along it, metres]. Joined by straight grades, then blurred. */
export type ElevationKnot = [string, number, number];

export const ELEVATION: ElevationKnot[] = [
  ['start straight', 0.15, 0],
  ['start straight', 0.8, 3],
  ['T1', 0.6, 13],
  ['esses A2', 0.5, 27],
  ['T5', 0.5, 41],
  ['lower traverse', 0.9, 55],
  ['hairpin 1', 0.5, 58.5],
  ['mid sweeper', 0.5, 70],
  ['hairpin 2', 0.6, 81.5],
  ['upper straight', 0.45, 91.5],
  // The blind crest, right where the fast right-hander starts.
  ['upper straight', 0.985, 107],
  ['top sweeper 1', 1, 96],
  ['top sweeper 2', 0.9, 77.5],
  ['T11', 0.5, 63.5],
  ['west straight', 0.85, 38.5],
  ['hairpin 3', 0.5, 33],
  ['T13', 0.5, 20],
  ['T14', 0.4, 6],
];

export function buildElevation(c: Centreline, knots: ElevationKnot[], blurMetres: number): Float64Array {
  const pts = knots
    .map(([name, f, y]) => {
      const p = c.segments.find((q) => q.seg.name === name);
      if (!p) throw new Error(`elevation knot on unknown segment ${name}`);
      return { s: p.startS + (p.endS - p.startS) * f, y };
    })
    .sort((a, b) => a.s - b.s);
  const raw = new Float64Array(c.count);
  const n = pts.length;
  for (let i = 0; i < c.count; i++) {
    const s = i * c.step;
    let k = 0;
    while (k < n && pts[k]!.s <= s) k++;
    const a = pts[(k - 1 + n) % n]!;
    const b = pts[k % n]!;
    const sa = k === 0 ? a.s - c.length : a.s;
    const sb = k === n ? b.s + c.length : b.s;
    raw[i] = a.y + ((b.y - a.y) * (s - sa)) / (sb - sa);
  }
  return blurPeriodic(raw, Math.round(blurMetres / 6 / c.step), 3);
}
