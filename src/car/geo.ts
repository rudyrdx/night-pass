/**
 * Small modelling kit: lofts, sweeps and rounded outlines, merged into one
 * geometry whose vertices carry their own material values. That is what lets
 * the whole cabin be one draw call and one material.
 *
 * Vertex attributes of a finished part:
 *   position, normal
 *   uv      metres, projected along the dominant axis (for the grain texture)
 *   color   linear albedo
 *   surf    x roughness, y grain strength, z 1 = outside the car, w specular strength
 */
import { BufferAttribute, BufferGeometry, Matrix4, Vector3 } from 'three/webgpu';
import { mergeGeometries, mergeVertices, toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Vec3 } from '../core/types';

export type P2 = readonly [number, number];
export type Ring = Vec3[];

export interface Surf {
  color: Vec3;
  rough: number;
  grain?: number;
  outside?: boolean;
  spec?: number;
}

export interface LoftOptions {
  /** The rings are closed curves (default true). */
  closedRing?: boolean;
  /** The last ring joins the first (default false). */
  closedPath?: boolean;
  /** Fill the first / last ring with a fan. */
  capStart?: boolean;
  capEnd?: boolean;
}

/** Skin a series of rings that all have the same number of points. */
export function loft(rings: Ring[], o: LoftOptions = {}): BufferGeometry {
  const closedRing = o.closedRing ?? true;
  const n = rings[0]!.length;
  const m = rings.length;
  const pos: number[] = [];
  for (const r of rings) for (const p of r) pos.push(p[0], p[1], p[2]);
  const idx: number[] = [];
  const nr = closedRing ? n : n - 1;
  const mr = o.closedPath ? m : m - 1;
  for (let i = 0; i < mr; i++) {
    const a0 = i * n;
    const b0 = ((i + 1) % m) * n;
    for (let j = 0; j < nr; j++) {
      const k = (j + 1) % n;
      idx.push(a0 + j, b0 + j, b0 + k, a0 + j, b0 + k, a0 + k);
    }
  }
  const cap = (ring: number, flip: boolean): void => {
    const c = pos.length / 3;
    let x = 0, y = 0, z = 0;
    for (const p of rings[ring]!) {
      x += p[0] / n;
      y += p[1] / n;
      z += p[2] / n;
    }
    pos.push(x, y, z);
    for (let j = 0; j < n; j++) {
      const k = (j + 1) % n;
      if (flip) idx.push(c, ring * n + k, ring * n + j);
      else idx.push(c, ring * n + j, ring * n + k);
    }
  };
  if (o.capStart) cap(0, false);
  if (o.capEnd) cap(m - 1, true);
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setIndex(idx);
  return g;
}

/** Rounded rectangle, counter-clockwise, centred on the origin. `crown` lifts the middle of the top edge. */
export function roundedRect(hw: number, hh: number, r: number, seg = 5, crown = 0, edge = 4): P2[] {
  const out: P2[] = [];
  const corners: [number, number, number][] = [
    [hw - r, hh - r, 0],
    [-hw + r, hh - r, Math.PI / 2],
    [-hw + r, -hh + r, Math.PI],
    [hw - r, -hh + r, 1.5 * Math.PI],
  ];
  for (let c = 0; c < 4; c++) {
    const [cx, cy, a0] = corners[c]!;
    for (let i = 0; i <= seg; i++) {
      const a = a0 + (i / seg) * (Math.PI / 2);
      out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
    // Extra points along the straight edge so that crowns and bends stay smooth.
    const [nx, ny, na] = corners[(c + 1) % 4]!;
    const last = out[out.length - 1]!;
    const first: P2 = [nx + r * Math.cos(na), ny + r * Math.sin(na)];
    for (let i = 1; i < edge; i++) {
      const t = i / edge;
      out.push([last[0] + (first[0] - last[0]) * t, last[1] + (first[1] - last[1]) * t]);
    }
  }
  if (crown !== 0) return out.map(([x, y]) => [x, y + (y > 0 ? crown * (1 - (x / hw) ** 2) * (y / hh) : 0)] as const);
  return out;
}

/** Polygon with rounded corners, subdivided along its edges. Points in order; same orientation as given. */
export function roundedPolygon(pts: readonly P2[], radii: readonly number[], seg = 7, edgeStep = 0.05): P2[] {
  const out: P2[] = [];
  const n = pts.length;
  const starts: P2[] = [];
  const ends: P2[] = [];
  const arcs: P2[][] = [];
  for (let i = 0; i < n; i++) {
    const p = pts[i]!, a = pts[(i + n - 1) % n]!, b = pts[(i + 1) % n]!;
    const ua = unit2(a[0] - p[0], a[1] - p[1]);
    const ub = unit2(b[0] - p[0], b[1] - p[1]);
    const r = radii[i]!;
    const s: P2 = [p[0] + ua[0] * r, p[1] + ua[1] * r];
    const e: P2 = [p[0] + ub[0] * r, p[1] + ub[1] * r];
    const arc: P2[] = [];
    for (let k = 0; k <= seg; k++) {
      const t = k / seg, u = 1 - t;
      arc.push([u * u * s[0] + 2 * u * t * p[0] + t * t * e[0], u * u * s[1] + 2 * u * t * p[1] + t * t * e[1]]);
    }
    starts.push(s);
    ends.push(e);
    arcs.push(arc);
  }
  for (let i = 0; i < n; i++) {
    out.push(...arcs[i]!);
    const e = ends[i]!, s = starts[(i + 1) % n]!;
    const d = Math.hypot(s[0] - e[0], s[1] - e[1]);
    const k = Math.max(1, Math.round(d / edgeStep));
    for (let j = 1; j < k; j++) out.push([e[0] + ((s[0] - e[0]) * j) / k, e[1] + ((s[1] - e[1]) * j) / k]);
  }
  return out;
}

const unit2 = (x: number, y: number): P2 => {
  const l = Math.hypot(x, y) || 1;
  return [x / l, y / l];
};

export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add3 = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const norm = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/**
 * A strip of trim that follows a closed outline drawn on a surface: window
 * frames, pillars, bezels. `profile(ox, oy)` gets the outward direction in the
 * outline's own 2D space and returns [outward, towards the cabin] pairs.
 */
export function frameOnSurface(
  outline: readonly P2[],
  surface: (p: P2) => Vec3,
  inside: Vec3,
  profile: (ox: number, oy: number) => readonly P2[],
): BufferGeometry {
  const n = outline.length;
  let area = 0;
  for (let i = 0; i < n; i++) {
    const a = outline[i]!, b = outline[(i + 1) % n]!;
    area += a[0] * b[1] - b[0] * a[1];
  }
  const flip = area > 0 ? 1 : -1;
  const rings: Ring[] = [];
  for (let i = 0; i < n; i++) {
    const p = outline[i]!, a = outline[(i + n - 1) % n]!, b = outline[(i + 1) % n]!;
    const t = unit2(b[0] - a[0], b[1] - a[1]);
    const o: P2 = [t[1] * flip, -t[0] * flip];
    const P = surface(p);
    const O = norm(sub(surface([p[0] + o[0] * 1e-3, p[1] + o[1] * 1e-3]), P));
    const T = norm(sub(surface([p[0] + t[0] * 1e-3, p[1] + t[1] * 1e-3]), P));
    let N = norm(cross(T, O));
    if (dot(N, sub(inside, P)) < 0) N = [-N[0], -N[1], -N[2]];
    rings.push(profile(o[0], o[1]).map(([u, v]) => add3(add3(P, O, u), N, v)));
  }
  return loft(rings, { closedRing: false, closedPath: true });
}

/** Round tube with a varying radius along a path. */
export function tube(path: readonly Vec3[], radius: number | ((t: number) => number), sides = 10, squash = 1): BufferGeometry {
  const rings: Ring[] = [];
  let side: Vec3 = [1, 0, 0];
  for (let i = 0; i < path.length; i++) {
    const p = path[i]!;
    const T = norm(sub(path[Math.min(i + 1, path.length - 1)]!, path[Math.max(i - 1, 0)]!));
    let S = sub(side, [T[0] * dot(side, T), T[1] * dot(side, T), T[2] * dot(side, T)]);
    if (Math.hypot(S[0], S[1], S[2]) < 1e-3) S = Math.abs(T[1]) < 0.9 ? cross([0, 1, 0], T) : cross([0, 0, 1], T);
    S = norm(S);
    side = S;
    const U = cross(T, S);
    const r = typeof radius === 'number' ? radius : radius(i / (path.length - 1));
    const ring: Ring = [];
    for (let j = 0; j < sides; j++) {
      const a = (j / sides) * Math.PI * 2;
      ring.push(add3(add3(p, S, r * Math.cos(a)), U, r * squash * Math.sin(a)));
    }
    rings.push(ring);
  }
  return loft(rings, { capStart: true, capEnd: true });
}

/** Solid of revolution about +Z from [radius, z] pairs. */
export function turned(profile: readonly P2[], sides = 28): BufferGeometry {
  const rings: Ring[] = profile.map(([r, z]) => {
    const ring: Ring = [];
    for (let j = 0; j < sides; j++) {
      const a = (j / sides) * Math.PI * 2;
      ring.push([r * Math.cos(a), r * Math.sin(a), z]);
    }
    return ring;
  });
  return loft(rings, { capStart: true, capEnd: true });
}

/** Put a 2D outline at height z of a local plane. */
export const ringAt = (outline: readonly P2[], z: number, dx = 0, dy = 0): Ring => outline.map(([x, y]) => [x + dx, y + dy, z]);

/** Block with rounded edges: outline extruded along +Z with a bevel at the front. */
export function pad(hw: number, hh: number, r: number, depth: number, bevel: number, dome = 0): BufferGeometry {
  const rr = (inset: number): P2[] => roundedRect(hw - inset, hh - inset, Math.max(0.0005, r - inset * 0.6), 4, 0, 3);
  const rings: Ring[] = [
    ringAt(rr(0), -depth),
    ringAt(rr(0), -bevel),
    ringAt(rr(bevel * 0.3), -bevel * 0.3),
    ringAt(rr(bevel), 0),
  ];
  if (dome > 0) {
    rings.push(ringAt(rr(Math.min(hw, hh) * 0.45), dome * 0.75));
    rings.push(ringAt(rr(Math.min(hw, hh) * 0.85), dome));
  }
  return loft(rings, { capEnd: true });
}

export class PartBuilder {
  private readonly parts: BufferGeometry[] = [];

  add(geometry: BufferGeometry, surf: Surf, crease = 0.6, matrix?: Matrix4): this {
    let g = geometry;
    if (matrix) g.applyMatrix4(matrix);
    g = toCreasedNormals(g, crease);
    const count = g.getAttribute('position').count;
    const position = g.getAttribute('position');
    const uv = new Float32Array(count * 2);
    const color = new Float32Array(count * 3);
    const s = new Float32Array(count * 4);
    const a = new Vector3(), b = new Vector3(), c = new Vector3();
    for (let i = 0; i < count; i += 3) {
      a.fromBufferAttribute(position, i);
      b.fromBufferAttribute(position, i + 1).sub(a);
      c.fromBufferAttribute(position, i + 2).sub(a);
      b.cross(c);
      const nx = Math.abs(b.x), ny = Math.abs(b.y), nz = Math.abs(b.z);
      for (let k = i; k < i + 3; k++) {
        const x = position.getX(k), y = position.getY(k), z = position.getZ(k);
        uv[k * 2] = nx > ny && nx > nz ? z : x;
        uv[k * 2 + 1] = ny > nx && ny > nz ? z : y;
      }
    }
    for (let i = 0; i < count; i++) {
      color.set(surf.color, i * 3);
      s[i * 4] = surf.rough;
      s[i * 4 + 1] = surf.grain ?? 0;
      s[i * 4 + 2] = surf.outside ? 1 : 0;
      s[i * 4 + 3] = surf.spec ?? 1;
    }
    g.deleteAttribute('uv');
    g.setAttribute('uv', new BufferAttribute(uv, 2));
    g.setAttribute('color', new BufferAttribute(color, 3));
    g.setAttribute('surf', new BufferAttribute(s, 4));
    this.parts.push(g);
    return this;
  }

  build(name: string): BufferGeometry {
    const merged = mergeVertices(mergeGeometries(this.parts, false), 1e-5);
    merged.name = name;
    merged.computeBoundingSphere();
    this.parts.length = 0;
    return merged;
  }
}

/** Local frame: +Z is the face the driver looks at. Yaw about +Y, then lean back by `tilt`. */
export function facing(centre: Vec3, yaw: number, tilt: number, roll = 0): Matrix4 {
  const m = new Matrix4().makeRotationY(yaw);
  m.multiply(new Matrix4().makeRotationX(-tilt));
  if (roll) m.multiply(new Matrix4().makeRotationZ(roll));
  m.setPosition(centre[0], centre[1], centre[2]);
  return m;
}
