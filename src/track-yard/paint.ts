/** Everything painted or worn onto the concrete, as strokes along a line, and the thin mesh that carries them. */
import type { MeshBuffers } from '../core/types';
import { DEG, makeRng } from '../track/math';
import { CLOCK_IN, CLOCK_OUT, LANE_IN, type Bend, type LaneFrame } from './bend';
import type { Ground } from './ground';
import { CIRCLES, EIGHT } from './plan';

/** Read by the apron shader in src/road. */
export const STYLE = { white: 0, yellow: 1, rubber: 2, dashed: 3 } as const;
export type StyleCode = (typeof STYLE)[keyof typeof STYLE];

export interface Stroke {
  /** x, z. */
  points: readonly (readonly [number, number])[];
  /** Metres. */
  width: number;
  style: StyleCode;
}

type P = readonly [number, number];
const north = (deg: number): P => [Math.sin(deg * DEG), -Math.cos(deg * DEG)];

function arc(x: number, z: number, radius: number, from: number, to: number): P[] {
  const n = Math.max(2, Math.ceil((Math.abs(to - from) * DEG * radius) / 1.2));
  return Array.from({ length: n + 1 }, (_, i) => {
    const [a, b] = north(from + ((to - from) * i) / n);
    return [x + a * radius, z + b * radius] as const;
  });
}

/** Strokes of the few figures painted on the ground, on a grid 2 wide and 4 high, foot at 0, 0. */
const DIGITS: Record<string, readonly (readonly P[])[]> = {
  '0': [[[0, 0], [2, 0], [2, 4], [0, 4], [0, 0]]],
  '1': [[[1, 0], [1, 4]]],
  '3': [[[0, 0], [2, 0], [2, 4], [0, 4]], [[0.4, 2], [2, 2]]],
  '4': [[[1.6, 0], [1.6, 4]], [[1.6, 1.3], [0, 1.3], [0, 4]]],
  '5': [[[0, 0], [2, 0], [2, 2.2], [0, 2.2], [0, 4], [2, 4]]],
};

/** A number lying on the ground at (x, z), to be read by somebody looking along (tx, tz). */
function figures(text: string, x: number, z: number, tx: number, tz: number, high: number): Stroke[] {
  const k = high / 4;
  // Drawn out along the view, as figures on a road are.
  const wide = k * 0.75;
  const out: Stroke[] = [];
  const start = -((text.length * 3 - 1) * wide) / 2;
  [...text].forEach((c, i) => {
    for (const run of DIGITS[c] ?? []) {
      out.push({
        width: 0.2,
        style: STYLE.white,
        points: run.map(([a, b]) => {
          const across = start + (i * 3 + a) * wide;
          return [x - tz * across + tx * b * k, z + tx * across + tz * b * k] as const;
        }),
      });
    }
  });
  return out;
}

/**
 * Lines at 15, 30 and 45 degrees to the direction of travel, at a point of the circle: at that angle of slide the
 * bonnet points along the line. `turn` is +1 for driving round to the right, -1 to the left.
 */
function fan(at: number, radius: number, turn: 1 | -1): Stroke[] {
  const [px, pz] = north(at);
  const travel = at + 90 * turn;
  const out: Stroke[] = [];
  for (const angle of [15, 30, 45]) {
    const [a, b] = north(travel + angle * turn);
    const x = px * radius;
    const z = pz * radius;
    out.push({ width: 0.22, style: STYLE.yellow, points: [[x + a * 2.5, z + b * 2.5], [x + a * 13, z + b * 13]] });
    out.push(...figures(String(angle), x + a * 13.9, z + b * 13.9, a, b, 2.6));
  }
  return out;
}

/** The line of the eight: round one end, across, round the other end, back across. */
export function eightLine(): P[] {
  const { x, z, radius, apart } = EIGHT;
  const half = apart / 2;
  // Where the straight parts leave the circles, measured from the line through both centres.
  const lean = Math.acos(radius / half) / DEG;
  const top = arc(x, z - half, radius, 180 + lean, 540 - lean);
  const bottom = arc(x, z + half, radius, -lean, -360 + lean);
  return [...top, ...bottom, top[0]!];
}

function lane(bend: Bend): Stroke[] {
  const f: LaneFrame = { x: 0, z: 0, tx: 0, tz: 0, curvature: 0 };
  const at = (u: number, d: number): P => {
    bend.frameAt(u, f);
    return [f.x - f.tz * d, f.z + f.tx * d];
  };
  const along = (from: number, to: number, d: (u: number) => number): P[] => {
    const n = Math.ceil((to - from) / 1.5);
    return Array.from({ length: n + 1 }, (_, i) => {
      const u = from + ((to - from) * i) / n;
      return at(u, d(u));
    });
  };
  const across = (u: number): P[] => [at(u, -bend.wall(-1, u)), at(u, bend.wall(1, u))];
  return [
    // Where the real road has its walls: whoever stays between these two would not have touched them.
    { width: 0.28, style: STYLE.white, points: along(-LANE_IN + 6, bend.to - 6, (u) => -bend.wall(-1, u)) },
    { width: 0.28, style: STYLE.white, points: along(-LANE_IN + 6, bend.to - 6, (u) => bend.wall(1, u)) },
    { width: 0.12, style: STYLE.dashed, points: along(-LANE_IN + 6, bend.to - 6, () => 0) },
    { width: 0.7, style: STYLE.yellow, points: across(0) },
    { width: 0.28, style: STYLE.white, points: across(CLOCK_IN) },
    { width: 0.28, style: STYLE.white, points: across(bend.length + CLOCK_OUT) },
  ];
}

/** Two black lines, a car's width apart, that swing off a circle and fade. */
function skid(rnd: () => number, x: number, z: number, radius: number, from: number, sweep: number): Stroke[] {
  const wide = 0.7 + rnd() * 0.25;
  const grow = (rnd() - 0.4) * 5;
  return [-wide, wide].map((side) => {
    const n = Math.max(4, Math.ceil((Math.abs(sweep) * DEG * radius) / 1.6));
    return {
      width: 0.17 + rnd() * 0.07,
      style: STYLE.rubber,
      points: Array.from({ length: n + 1 }, (_, i) => {
        const t = i / n;
        const [a, b] = north(from + sweep * t);
        const r = radius + side + grow * t * t;
        return [x + a * r, z + b * r] as const;
      }),
    };
  });
}

export function paintYard(bends: readonly Bend[], seed: number): Stroke[] {
  const out: Stroke[] = [];
  const rnd = makeRng(seed + 40);
  // Rubber first: the paint lies in the same plane and is drawn over it.
  for (const { radius } of CIRCLES) for (let i = 0; i < radius / 3; i++) out.push(...skid(rnd, 0, 0, radius + (rnd() - 0.5) * 4, rnd() * 360, 25 + rnd() * 80));
  for (const end of [-1, 1]) {
    for (let i = 0; i < 6; i++) out.push(...skid(rnd, EIGHT.x, EIGHT.z + (end * EIGHT.apart) / 2, EIGHT.radius + (rnd() - 0.5) * 4, rnd() * 360, 30 + rnd() * 80));
  }
  // Older ones out on the open concrete, from whoever was here before.
  for (let i = 0; i < 26; i++) {
    const [a, b] = north(rnd() * 360);
    const r = 60 + rnd() * 170;
    out.push(...skid(rnd, a * r, b * r, 14 + rnd() * 30, rnd() * 360, 30 + rnd() * 90));
  }
  for (const { radius } of CIRCLES) out.push({ width: 0.25, style: STYLE.white, points: arc(0, 0, radius, 0, 360) });
  out.push(...fan(90, 30, -1), ...fan(270, 30, -1), ...fan(0, 30, 1), ...fan(180, 30, 1));
  out.push({ width: 0.25, style: STYLE.white, points: eightLine() });
  for (const b of bends) out.push(...lane(b));
  return out;
}

/** The mesh reaches this much further than the paint, so that the shader can draw the edge softly. */
const SKIRT = 0.22;
/** Above the concrete by STYLE, metres. Each strip hides what is under its whole width, so the one that must show lies on top. */
const LIFT = [0.01, 0.012, 0.006, 0.008] as const;

/**
 * Thin quads along every stroke. uv: metres across from the middle of the stroke, metres along it.
 * Colours: half width, STYLE code, length of the stroke. See src/road/apron.ts.
 */
export function paintMesh(strokes: readonly Stroke[], ground: Ground): MeshBuffers {
  const position: number[] = [];
  const normal: number[] = [];
  const uv: number[] = [];
  const color: number[] = [];
  const index: number[] = [];
  for (const s of strokes) {
    const p = s.points;
    const closed = p.length > 3 && Math.hypot(p[0]![0] - p.at(-1)![0], p[0]![1] - p.at(-1)![1]) < 0.01;
    const far = [0];
    for (let i = 1; i < p.length; i++) far.push(far[i - 1]! + Math.hypot(p[i]![0] - p[i - 1]![0], p[i]![1] - p[i - 1]![1]));
    const length = far.at(-1)!;
    const half = s.width / 2;
    const reach = half + SKIRT;
    const first = position.length / 3;
    for (let i = 0; i < p.length; i++) {
      const a = i > 0 ? p[i - 1]! : closed ? p.at(-2)! : p[0]!;
      const b = i < p.length - 1 ? p[i + 1]! : closed ? p[1]! : p.at(-1)!;
      let nx = -(b[1] - a[1]);
      let nz = b[0] - a[0];
      const l = Math.hypot(nx, nz) || 1;
      nx /= l;
      nz /= l;
      // At a corner the quads are widened to keep the width of the stroke.
      let k = 1;
      if (i > 0 && (i < p.length - 1 || closed)) {
        const cos = ((p[i]![0] - a[0]) * (b[0] - a[0]) + (p[i]![1] - a[1]) * (b[1] - a[1])) / (Math.hypot(p[i]![0] - a[0], p[i]![1] - a[1]) * l || 1);
        k = 1 / Math.max(0.5, cos);
      }
      // An open stroke also gets a skirt at both ends.
      const end = closed ? 0 : i === 0 ? -SKIRT : i === p.length - 1 ? SKIRT : 0;
      const x = p[i]![0] + nz * end;
      const z = p[i]![1] - nx * end;
      for (const side of [-1, 1]) {
        const vx = x + nx * reach * k * side;
        const vz = z + nz * reach * k * side;
        ground.evaluate(vx, vz);
        position.push(vx, ground.y + LIFT[s.style], vz);
        normal.push(0, 1, 0);
        uv.push(reach * side, far[i]! + end);
        // A closed line has no ends to round off.
        color.push(half, s.style, closed ? 1e6 : length);
      }
      if (i > 0) {
        const o = first + i * 2;
        for (const [a, b, c] of [[o - 2, o - 1, o], [o - 1, o + 1, o]] as const) {
          // On the inside of a sharp corner a quad folds over: turn what would lie face down.
          const up = (position[b * 3 + 2]! - position[a * 3 + 2]!) * (position[c * 3]! - position[a * 3]!) - (position[b * 3]! - position[a * 3]!) * (position[c * 3 + 2]! - position[a * 3 + 2]!);
          if (up >= 0) index.push(a, b, c);
          else index.push(a, c, b);
        }
      }
    }
  }
  return {
    name: 'apron paint',
    material: 'road',
    positions: new Float32Array(position),
    normals: new Float32Array(normal),
    uvs: new Float32Array(uv),
    colors: new Float32Array(color),
    indices: new Uint32Array(index),
  };
}

