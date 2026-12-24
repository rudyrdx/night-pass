/** Small synthetic tracks for the simulation checks. Not the game's course. */
import type { BarrierKind, SurfaceSample, Track, TrackFrame, Vec3 } from '../../src/core/types.ts';

export interface StraightOptions {
  grip?: number | ((s: number, d: number) => number);
  /** Rise over run along the direction of travel. */
  grade?: number;
  /** Cross slope: + when the right side is lower. */
  cross?: number;
  /** Distance from the centreline to the walls. */
  wall?: number;
  roughness?: number;
  barrier?: BarrierKind;
  /** Added height, metres. */
  bump?: (s: number) => number;
}

/** An endless straight along world -Z with s = -z, d = x. */
export function straight(o: StraightOptions = {}): Track {
  const grade = o.grade ?? 0;
  const cross = o.cross ?? 0;
  const wall = o.wall ?? 5000;
  const barrier = o.barrier ?? 'wall';
  const gripAt = typeof o.grip === 'function' ? o.grip : () => (o.grip as number | undefined) ?? 1;
  const bump = o.bump;
  const heightAt = (x: number, z: number) => -z * grade - x * cross + (bump ? bump(-z) : 0);
  return {
    id: 'straight',
    name: 'straight',
    length: 1e6,
    closed: false,
    gridS: 0,
    startS: 0,
    finishS: 1e6,
    sectorS: [],
    zones: [],
    sampleSurface(x, z, out) {
      let slope = grade;
      if (bump) slope += (bump(-z + 0.05) - bump(-z - 0.05)) / 0.1;
      const l = 1 / Math.sqrt(1 + slope * slope + cross * cross);
      out.height = heightAt(x, z);
      out.normal[0] = cross * l;
      out.normal[1] = l;
      out.normal[2] = slope * l;
      out.kind = 'asphalt';
      out.s = -z;
      out.d = x;
      out.grip = gripAt(-z, x);
      out.wetness = out.grip < 0.9 ? 0.5 : 0;
      out.rollingResistance = 0.012;
      out.roughness = o.roughness ?? 0.2;
      out.onRoad = true;
      return out;
    },
    frameAt(s, out) {
      const lt = 1 / Math.hypot(1, grade);
      const lr = 1 / Math.hypot(1, cross);
      out.s = s;
      set(out.position, 0, heightAt(0, -s), -s);
      set(out.tangent, 0, grade * lt, -lt);
      set(out.right, lr, -cross * lr, 0);
      const ln = 1 / Math.sqrt(1 + grade * grade + cross * cross);
      set(out.up, cross * ln, ln, grade * ln);
      out.halfWidth = Math.min(5, wall);
      out.leftLimit = -wall;
      out.rightLimit = wall;
      out.leftBarrier = out.rightBarrier = barrier;
      out.curvature = 0;
      out.grade = grade;
      out.bank = Math.atan(cross);
      return out;
    },
    toWorld(s, d, out) {
      return set(out, d, heightAt(d, -s), -s);
    },
    buildGeometry: () => ({ meshes: [], props: [], lights: [] }),
  };
}

function set(v: Vec3, x: number, y: number, z: number): Vec3 {
  v[0] = x;
  v[1] = y;
  v[2] = z;
  return v;
}

/**
 * The same road going up or down along its middle line, bends and all: `grade` metres per metre on top of what it has,
 * + uphill, and `height`, what that has added up to at s.
 */
export function sloped(track: Track, grade: (s: number) => number, height: (s: number) => number): Track {
  const f: TrackFrame = { ...scratch, position: [0, 0, 0], tangent: [0, 0, -1], right: [1, 0, 0], up: [0, 1, 0] };
  return {
    ...track,
    sampleSurface(x, z, out, hint) {
      track.sampleSurface(x, z, out, hint);
      track.frameAt(out.s, f);
      const g = grade(out.s) / Math.max(0.25, 1 - f.curvature * out.d) / Math.hypot(f.tangent[0], f.tangent[2]);
      const n = out.normal;
      const nx = n[0] / n[1] - g * f.tangent[0];
      const nz = n[2] / n[1] - g * f.tangent[2];
      const l = 1 / Math.sqrt(nx * nx + 1 + nz * nz);
      out.height += height(out.s);
      set(n, nx * l, l, nz * l);
      return out;
    },
    frameAt(s, out) {
      track.frameAt(s, out);
      const t = out.tangent;
      const flat = Math.hypot(t[0], t[2]);
      const slope = t[1] / flat + grade(out.s);
      const l = 1 / Math.hypot(1, slope);
      out.position[1] += height(out.s);
      set(t, (t[0] / flat) * l, slope * l, (t[2] / flat) * l);
      out.grade += grade(out.s);
      return out;
    },
    toWorld(s, d, out) {
      track.toWorld(s, d, out);
      out[1] += height(track.frameAt(s, f).s);
      return out;
    },
  };
}

/** [length, curvature] pieces; + curvature bends right. Flat. */
export type Piece = [length: number, curvature: number];

/** A flat course of straights and arcs with walls, open-ended or closed by its own geometry. */
export function arcs(pieces: Piece[], o: { grip?: number; wall?: number; closed?: boolean; roughness?: number } = {}): Track {
  const wall = o.wall ?? 6;
  const starts: number[] = [];
  const px: number[] = [];
  const pz: number[] = [];
  const ph: number[] = []; // direction of travel, angle to the right of -Z
  let s = 0;
  let x = 0;
  let z = 0;
  let h = 0;
  for (const [len, k] of pieces) {
    starts.push(s);
    px.push(x);
    pz.push(z);
    ph.push(h);
    if (k === 0) {
      x += Math.sin(h) * len;
      z -= Math.cos(h) * len;
    } else {
      const h2 = h + len * k;
      x += (Math.cos(h) - Math.cos(h2)) / k;
      z += (Math.sin(h) - Math.sin(h2)) / k;
      h = h2;
    }
    s += len;
  }
  const length = s;
  const n = pieces.length;
  const find = (at: number) => {
    let i = n - 1;
    while (i > 0 && at < starts[i]!) i--;
    return i;
  };
  const wrap = (v: number) => (o.closed ? ((v % length) + length) % length : v);
  // scratch for the local solution
  let bestS = 0;
  let bestD = 0;
  const local = (i: number, wx: number, wz: number) => {
    const [len, k] = pieces[i]!;
    const h0 = ph[i]!;
    const dx = wx - px[i]!;
    const dz = wz - pz[i]!;
    const along = dx * Math.sin(h0) - dz * Math.cos(h0);
    const side = dx * Math.cos(h0) + dz * Math.sin(h0);
    if (k === 0) {
      bestS = along;
      bestD = side;
    } else {
      // centre of the arc sits at side = 1/k
      const r = 1 / k;
      const toC = r - side;
      const a = Math.atan2(along, toC * Math.sign(k));
      bestS = a * Math.abs(r);
      bestD = r - Math.sign(k) * Math.hypot(along, toC);
    }
    const lo = i === 0 && !o.closed ? -1e9 : 0;
    const hi = i === n - 1 && !o.closed ? 1e9 : len;
    return bestS < lo ? lo - bestS : bestS > hi ? bestS - hi : 0;
  };
  return {
    id: 'arcs',
    name: 'arcs',
    length,
    closed: o.closed ?? false,
    gridS: 5,
    startS: 5,
    finishS: length - 5,
    sectorS: [],
    zones: [],
    sampleSurface(wx, wz, out, hint) {
      const at = find(wrap(hint ?? 0));
      let miss = Infinity;
      let S = 0;
      let D = 0;
      for (let q = -1; q <= 1; q++) {
        let i = at + q;
        if (i < 0 || i >= n) {
          if (!o.closed) continue;
          i = (i + n) % n;
        }
        const m = local(i, wx, wz);
        if (m < miss - 1e-9 || (m === miss && Math.abs(bestD) < Math.abs(D))) {
          miss = m;
          S = starts[i]! + bestS;
          D = bestD;
        }
      }
      out.height = 0;
      set(out.normal, 0, 1, 0);
      out.kind = 'asphalt';
      out.grip = o.grip ?? 1;
      out.wetness = out.grip < 0.9 ? 0.5 : 0;
      out.rollingResistance = 0.012;
      out.roughness = o.roughness ?? 0.2;
      out.s = wrap(S);
      out.d = D;
      out.onRoad = Math.abs(D) < wall - 0.5;
      return out;
    },
    frameAt(at, out) {
      const v = wrap(at);
      const i = find(v);
      const k = pieces[i]![1];
      const t = v - starts[i]!;
      const h0 = ph[i]!;
      const h1 = h0 + t * k;
      if (k === 0) set(out.position, px[i]! + Math.sin(h0) * t, 0, pz[i]! - Math.cos(h0) * t);
      else set(out.position, px[i]! + (Math.cos(h0) - Math.cos(h1)) / k, 0, pz[i]! + (Math.sin(h0) - Math.sin(h1)) / k);
      out.s = v;
      set(out.tangent, Math.sin(h1), 0, -Math.cos(h1));
      set(out.right, Math.cos(h1), 0, Math.sin(h1));
      set(out.up, 0, 1, 0);
      out.halfWidth = wall - 0.5;
      out.leftLimit = -wall;
      out.rightLimit = wall;
      out.leftBarrier = 'guardrail';
      out.rightBarrier = 'wall';
      out.curvature = k;
      out.grade = 0;
      out.bank = 0;
      return out;
    },
    toWorld(at, d, out) {
      const f = this.frameAt(at, scratch);
      return set(out, f.position[0] + f.right[0] * d, 0, f.position[2] + f.right[2] * d);
    },
    buildGeometry: () => ({ meshes: [], props: [], lights: [] }),
  };
}

const scratch: TrackFrame = {
  s: 0,
  position: [0, 0, 0],
  tangent: [0, 0, -1],
  right: [1, 0, 0],
  up: [0, 1, 0],
  halfWidth: 0,
  leftLimit: 0,
  rightLimit: 0,
  leftBarrier: 'none',
  rightBarrier: 'none',
  curvature: 0,
  grade: 0,
  bank: 0,
};

export function newSample(): SurfaceSample {
  return {
    height: 0,
    normal: [0, 1, 0],
    kind: 'asphalt',
    wetness: 0,
    grip: 1,
    rollingResistance: 0,
    roughness: 0,
    s: 0,
    d: 0,
    onRoad: true,
  };
}


/**
 * A small closed lap: two hairpins, a chicane and medium bends. The two halves
 * mirror each other through the centre, so it closes exactly.
 */
export function circuit(grip = 0.8, wall = 5.5): Track {
  const q = Math.PI / 2;
  const half: Piece[] = [
    [160, 0],
    [40, 1 / 60],
    [40, -1 / 60],
    [40, -1 / 60],
    [40, 1 / 60],
    [120, 0],
    [35 * q, 1 / 35],
    [50, 0],
    [14 * q, 1 / 14],
  ];
  return arcs([...half, ...half], { grip, wall, closed: true });
}
