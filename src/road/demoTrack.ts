/** A 300 m ribbon with one bend, for the demo page only. Implements just what createRoad needs. */
import type { LightInstance, MeshBuffers, PropInstance, RoadStyle, Track, TrackFrame, TrackGeometry, Vec3 } from '../core/types';

const LENGTH = 300;
const BEND: [number, number, number] = [110, 200, 1 / 75]; // from s, to s, curvature (right)
const STEP = 1;

interface Spine {
  x: number;
  z: number;
  h: number;
}

export interface DemoCourse {
  track: Pick<Track, 'length' | 'startS' | 'zones' | 'frameAt' | 'toWorld' | 'roadStyle'>;
  geometry: TrackGeometry;
}

const gauss = (x: number, w: number): number => Math.exp(-((x / w) ** 2));

/** `style` turns the ribbon into a city street with a crossing, stop lines and arrows. */
export function createDemoCourse(lampS: number, withColours: boolean, style?: RoadStyle): DemoCourse {
  const HW = style ? style.lanes * 1.75 : 3.6;
  const spine: Spine[] = [{ x: 0, z: 0, h: 0 }];
  for (let i = 1; i <= LENGTH / STEP; i++) {
    const p = spine[i - 1]!;
    const s = i * STEP;
    const k = s > BEND[0] && s < BEND[1] ? -BEND[2] : 0;
    const h = p.h + k * STEP;
    spine.push({ x: p.x - Math.sin((p.h + h) / 2) * STEP, z: p.z - Math.cos((p.h + h) / 2) * STEP, h });
  }
  const at = (s: number): Spine => {
    const f = Math.min(LENGTH, Math.max(0, s)) / STEP;
    const i = Math.min(spine.length - 2, Math.floor(f));
    const t = f - i;
    const a = spine[i]!;
    const b = spine[i + 1]!;
    return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, h: a.h + (b.h - a.h) * t };
  };
  const ruts = (d: number): number => gauss(Math.abs(d) - 1.1, 0.3) + gauss(Math.abs(d) - 2.55, 0.3);
  const height = (s: number, d: number): number =>
    0.02 * Math.sin(s / 9.2) + 0.012 * Math.sin(s / 3.7 + 1) - 0.0052 * d * d + 0.004 * Math.sin(s / 2.3 + d * 1.1) - 0.006 * ruts(d);
  const world = (s: number, d: number, y: number, out: Vec3): Vec3 => {
    const p = at(s);
    out[0] = p.x + Math.cos(p.h) * d;
    out[1] = y;
    out[2] = p.z - Math.sin(p.h) * d;
    return out;
  };
  const normal = (s: number, d: number, f: (s: number, d: number) => number, out: Vec3): Vec3 => {
    const e = 0.1;
    const gs = (f(s + e, d) - f(s - e, d)) / (2 * e);
    const gd = (f(s, d + e) - f(s, d - e)) / (2 * e);
    const p = at(s);
    const nx = -(gs * -Math.sin(p.h) + gd * Math.cos(p.h));
    const nz = -(gs * -Math.cos(p.h) - gd * Math.sin(p.h));
    const l = 1 / Math.hypot(nx, 1, nz);
    out[0] = nx * l;
    out[1] = l;
    out[2] = nz * l;
    return out;
  };

  // Same meaning as the real track's colours: puddle depth, repair patch, polish.
  const puddles: [number, number, number, number][] = [
    [27, -2.5, 3.2, 0.6], [34, 1.2, 5, 0.7], [47, -1.0, 6, 0.75], [60, 2.6, 4, 0.8], [72, -2.7, 7, 0.7],
    [92, 1.0, 5, 0.6], [120, 3.0, 9, 0.8], [150, 3.1, 7, 0.7], [178, 2.6, 6, 0.8], [215, -1.2, 6, 0.6], [240, 2.4, 5, 0.7],
  ];
  const patches: [number, number, number, number][] = [[31, 39, -3.1, -0.6], [66, 69, 0.4, 2.2], [98, 112, 0.2, 3.2], [205, 209, -2.6, -0.7]];
  const colour = (s: number, d: number): Vec3 => {
    let water = 0;
    for (const [ps, pd, hl, hw] of puddles) {
      const q = 1 - ((s - ps) / hl) ** 2 - ((d - pd) / hw) ** 2;
      if (q > 0) water = Math.max(water, Math.min(1, q / 0.4));
    }
    const patched = patches.some(([a, b, c, e]) => s >= a && s <= b && d >= c && d <= e);
    return [water, patched ? 1 : 0, Math.min(1, ruts(d) * (0.7 + 0.3 * Math.sin(s / 17)))];
  };

  const strip = (name: string, material: string, s0: number, s1: number, ds: number[], y: (s: number, d: number) => number, road: boolean): MeshBuffers => {
    const p: number[] = [], n: number[] = [], uv: number[] = [], idx: number[] = [], c: number[] = [];
    const v: Vec3 = [0, 0, 0];
    const rows = Math.round(s1 - s0);
    for (let i = 0; i <= rows; i++) {
      const s = s0 + ((s1 - s0) * i) / rows;
      for (const d of ds) {
        p.push(...world(s, d, y(s, d), v));
        n.push(...normal(s, d, y, v));
        uv.push(road ? (d / HW + 1) / 2 : Math.abs(d) - HW, s); // as the track does: distance from the paved edge
        if (road && withColours) c.push(...colour(s, d));
      }
    }
    const w = ds.length;
    for (let i = 0; i < rows; i++)
      for (let j = 0; j + 1 < w; j++) {
        const a = i * w + j;
        idx.push(a, a + 1, a + w + 1, a, a + w + 1, a + w);
      }
    return {
      name, material,
      positions: Float32Array.from(p), normals: Float32Array.from(n), uvs: Float32Array.from(uv), indices: Uint32Array.from(idx),
      ...(c.length ? { colors: Float32Array.from(c) } : {}),
    };
  };
  const span = (a: number, b: number, n: number): number[] => Array.from({ length: n + 1 }, (_, i) => a + ((b - a) * i) / n);
  const verge = (s: number, d: number): number =>
    height(s, Math.sign(d) * HW) - 0.02 - (Math.abs(d) - HW) * 0.04 + 0.012 * Math.sin(s * 0.9 + d * 2) * Math.min(1, (Math.abs(d) - HW) * 2);
  const kerb = (s: number, d: number): number => height(s, HW) + Math.min(1, (d - HW) / 0.45) * 0.045;

  const meshes = [
    strip('road', 'road', 0, LENGTH, span(-HW, HW, 24), height, true),
    strip('shoulder_l', 'shoulder', 0, LENGTH, span(-HW - 3, -HW, 6), verge, false),
    strip('shoulder_r', 'shoulder', 0, LENGTH, span(HW, HW + 3, 6), verge, false),
    strip('kerb_r', 'kerb', BEND[0] + 12, BEND[1] - 12, [HW, HW + 0.45, HW + 0.6], kerb, false),
  ];
  const props: PropInstance[] = [];
  for (let s = 6.5; s < LENGTH; s += 9)
    for (const d of [0, -HW + 0.02, HW - 0.02]) {
      const v: Vec3 = [0, 0, 0];
      world(s, d, height(s, d), v);
      props.push({ kind: d === 0 ? 'stud_centre' : 'stud_edge', position: v, yaw: at(s).h, scale: 1, s, d });
    }
  if (style) {
    props.length = 0;
    const lane = (HW * 2) / style.lanes;
    const put = (kind: string, s: number, d: number): void => void props.push({ kind, position: world(s, d, height(s, d), [0, 0, 0]), yaw: at(s).h, scale: 1, s, d });
    put('crossing', 62, 0);
    for (let i = 0; i < style.lanes; i++) {
      const d = -HW + (i + 0.5) * lane;
      put('stopLine', 57.5, d);
      put(['arrowLeft', 'arrowStraight', 'arrowStraightRight'][i % 3]!, 40, d);
    }
  }
  const lights: LightInstance[] = [];
  if (lampS >= 0) lights.push({ kind: 'street', position: world(lampS, 2.1, 8, [0, 0, 0]), color: [1, 0.39, 0.02], intensity: 4000, s: lampS });

  const frameAt = (s: number, out: TrackFrame): TrackFrame => {
    const p = at(s);
    out.s = s;
    world(s, 0, height(s, 0), out.position);
    out.tangent = [-Math.sin(p.h), 0, -Math.cos(p.h)];
    out.right = [Math.cos(p.h), 0, -Math.sin(p.h)];
    out.up = [0, 1, 0];
    out.halfWidth = HW;
    out.leftLimit = -HW - 3;
    out.rightLimit = HW + 3;
    return out;
  };
  return {
    track: { ...(style ? { roadStyle: style } : {}), length: LENGTH, startS: -100, zones: [], frameAt, toWorld: (s, d, out) => world(s, d, height(s, d), out) },
    geometry: { meshes, props, lights },
  };
}
