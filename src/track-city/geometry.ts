/** Turns the baked tables into triangle meshes. Buildings are placed in buildings.ts, props and lamps in props.ts. */
import type { MeshBuffers, Vec3 } from '../core/types';
import { MeshBuilder, Grid, type Vertex } from '../track/mesh';
import { hash2 } from '../track/math';
import type { Building } from './buildings';
import { puddleDepth } from '../track/sampler';
import { CEILING, Edge, FRONT_HEIGHT, GROUND, LID, PARAPET, PARAPET_HEIGHT, SLAB, type Shape } from './shape';
import { HAZARDS, KERB_WIDTH, type Hazard, type HazardKind } from './surface';

/** Quads across the paved width. */
export const ROAD_ACROSS = 22;
/** Longest stretch of road one mesh covers, metres. */
const CHUNK_MAX = 148;
/** Decals float this far above the surface. The renderer should add a depth offset. */
export const DECAL_LIFT = 0.006;

/** Red vertex colour of the decal meshes: what the piece is. Green is a random number per piece. */
export const DECAL_CODE: Readonly<Record<HazardKind, number>> = { zebra: 0, hatch: 0.5, cover: 0, grate: 0.25, rail: 0.5, joint: 0.75 };

type Fill = (s: number, col: number, v: Vertex) => void;

const p: Vec3 = [0, 0, 0];

function put(v: Vertex, q: Vec3): void {
  v.x = q[0];
  v.y = q[1];
  v.z = q[2];
}

class Builder {
  private readonly meshes = new Map<string, MeshBuilder>();
  readonly chunks: number;
  readonly chunk: number;

  constructor(readonly shape: Shape) {
    this.chunks = Math.ceil(shape.length / CHUNK_MAX);
    this.chunk = shape.length / this.chunks;
  }

  mesh(material: string, s: number): MeshBuilder {
    const k = ((Math.floor(s / this.chunk) % this.chunks) + this.chunks) % this.chunks;
    const name = `${material}_${k}`;
    let m = this.meshes.get(name);
    if (!m) this.meshes.set(name, (m = new MeshBuilder(name, material)));
    return m;
  }

  all(): MeshBuffers[] {
    return [...this.meshes.values()].filter((m) => m.i.length > 0).map((m) => m.build());
  }

  /** Rows from a to b (b may pass the end of the lap): finer in bends, always on chunk borders. */
  rows(a: number, b: number, straight: number, bend: number): number[] {
    const { c } = this.shape.t;
    const out = [a];
    let s = a;
    while (s < b - 1e-6) {
      const border = (Math.floor(s / this.chunk + 1e-9) + 1) * this.chunk;
      const i = this.shape.row(s);
      const tight = Math.max(Math.abs(c.curvature[i]!), Math.abs(c.curvature[(i + 4) % c.count]!)) > 1 / 450;
      let next = s + (tight ? bend : straight);
      if (next > border - 0.4) next = border;
      if (next > b - 0.4) next = b;
      s = next;
      out.push(s);
    }
    return out;
  }

  /** A strip that follows the road, split into chunks. `sAxis` says which texture coordinate is s. */
  strip(material: string, rows: number[], cols: number, fill: Fill, flip: boolean, sAxis: 'u' | 'v', colours = false): void {
    const g = new Grid(rows.length, cols, (r, c, v) => fill(rows[r]!, c, v), flip);
    let from = 0;
    for (let r = 1; r < rows.length; r++) {
      const border = Math.abs(rows[r]! / this.chunk - Math.round(rows[r]! / this.chunk)) < 1e-9;
      if (!border && r !== rows.length - 1) continue;
      const mid = (rows[from]! + rows[r]!) / 2;
      const shift = Math.floor(mid / this.shape.length) * this.shape.length;
      g.append(this.mesh(material, mid), from, r, shift, sAxis, colours);
      from = r;
    }
  }

  /** Stretches [a, b] of constant key around the lap, in order; b may pass the end of the lap. */
  runs(key: (s: number) => number): { a: number; b: number; key: number }[] {
    const n = this.shape.t.c.count;
    const step = this.shape.t.c.step;
    const keys = Array.from({ length: n }, (_, i) => key(i * step + step / 2));
    let first = keys.findIndex((k, i) => k !== keys[(i + n - 1) % n]);
    if (first < 0) return [{ a: 0, b: this.shape.length, key: keys[0]! }];
    const out: { a: number; b: number; key: number }[] = [];
    const end = first + n;
    while (first < end) {
      let j = first;
      while (j < end && keys[j % n] === keys[first % n]) j++;
      out.push({ a: first * step, b: j * step, key: keys[first % n]! });
      first = j;
    }
    return out;
  }

  /** Flat quad, corners counter-clockwise seen from its front. Texture: metres along its sides. */
  quad(m: MeshBuilder, a: Vec3, b: Vec3, c: Vec3, d: Vec3, uv: [number, number, number, number], colour?: Vec3): void {
    // From the diagonals, so that a corner drawn together to a point does no harm.
    const ux = c[0] - a[0], uy = c[1] - a[1], uz = c[2] - a[2];
    const wx = d[0] - b[0], wy = d[1] - b[1], wz = d[2] - b[2];
    const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    const l = Math.hypot(nx, ny, nz) || 1;
    const base = m.count;
    const [u0, v0, u1, v1] = uv;
    [a, b, c, d].forEach((q, k) => {
      m.p.push(q[0], q[1], q[2]);
      m.n.push(nx / l, ny / l, nz / l);
      m.uv.push(k === 0 || k === 3 ? u0 : u1, k < 2 ? v0 : v1);
      if (colour) m.c.push(colour[0], colour[1], colour[2]);
    });
    m.i.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  /** Upright box: centre of its foot, half sizes along `yaw`'s x and z axes. `hung`: it has air under it. */
  box(m: MeshBuilder, x: number, y: number, z: number, hx: number, h: number, hz: number, yaw: number, colour?: Vec3, hung = false): void {
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    const at = (lx: number, ly: number, lz: number): Vec3 => [x + lx * c + lz * s, y + ly, z - lx * s + lz * c];
    const side = (x0: number, z0: number, x1: number, z1: number, u: number, w: number): void =>
      this.quad(m, at(x0, 0, z0), at(x1, 0, z1), at(x1, h, z1), at(x0, h, z0), [u, 0, u + w, h], colour);
    side(-hx, hz, hx, hz, 0, 2 * hx);
    side(hx, hz, hx, -hz, 2 * hx, 2 * hz);
    side(hx, -hz, -hx, -hz, 2 * hx + 2 * hz, 2 * hx);
    side(-hx, -hz, -hx, hz, 4 * hx + 2 * hz, 2 * hz);
    this.quad(m, at(-hx, h, hz), at(hx, h, hz), at(hx, h, -hz), at(-hx, h, -hz), [0, 0, 2 * hx, 2 * hz], colour);
    if (hung) this.quad(m, at(-hx, 0, -hz), at(hx, 0, -hz), at(hx, 0, hz), at(-hx, 0, hz), [0, 0, 2 * hx, 2 * hz], colour);
  }
}

export function buildMeshes(shape: Shape, buildings: readonly Building[]): MeshBuffers[] {
  const b = new Builder(shape);
  road(b);
  for (const side of [-1, 1]) {
    pavement(b, side);
    edges(b, side);
  }
  deck(b);
  underpass(b);
  canal(b);
  ground(b);
  for (const h of shape.t.hazards) decal(b, h);
  for (const q of buildings) {
    b.box(b.mesh('facade', q.s), q.x, q.y, q.z, q.width / 2, q.height, q.depth / 2, q.yaw, [q.seed, q.lit, q.tower ? 1 : 0]);
  }
  return b.all();
}

function road(b: Builder): void {
  const { q, t } = b.shape;
  b.strip(
    'road',
    b.rows(0, b.shape.length, 2, 1),
    ROAD_ACROSS + 1,
    (s, c, v) => {
      const f = c / ROAD_ACROSS;
      const w = q.wrap(s);
      const d = (f * 2 - 1) * q.at(t.halfWidth, w);
      put(v, q.toWorld(s, d, p));
      v.u = f;
      v.v = s;
      v.r = puddleDepth(q.water);
      v.g = q.patched(w, d) ? 1 : 0;
      v.b = Math.min(1, Math.max(0, q.polish));
    },
    false,
    'v',
    true,
  );
}

/** Kerb stone and pavement, or the plain gutter of the deck and the underpass. */
function pavement(b: Builder, side: number): void {
  const { shape } = b;
  const { q, t } = shape;
  const lay = (cols: number, over: (s: number, k: number) => number): void =>
    b.strip(
      'concrete',
      b.rows(0, shape.length, 2, 1),
      cols,
      (s, c, v) => {
        const o = over(s, side > 0 ? c : cols - 1 - c);
        put(v, q.toWorld(s, side * (shape.at(t.halfWidth, s) + o), p));
        v.u = o;
        v.v = s;
      },
      false,
      'v',
    );
  lay(2, (_s, k) => k * KERB_WIDTH);
  lay(3, (s, k) => {
    const end = shape.limit(side, s) - shape.at(t.halfWidth, s) + 0.05;
    return KERB_WIDTH + (end - KERB_WIDTH) * (k / 2);
  });
}

/** Cross-section of something that runs along the limit: [distance behind it, height]. Hard edges at every point. */
type Profile = (s: number) => readonly (readonly [number, number])[];

/** Heights are above `base`; the outline runs from the road side over the top to the back. */
function run(b: Builder, side: number, material: string, rows: number[], profile: Profile, base: (s: number) => number, colour?: (s: number) => Vec3): void {
  const { shape } = b;
  const n = profile(rows[0]!).length;
  let along = 0;
  for (let k = 0; k + 1 < n; k++) {
    const [o0, h0] = profile(rows[0]!)[k]!;
    const [o1, h1] = profile(rows[0]!)[k + 1]!;
    const offset = along;
    along += Math.hypot(o1 - o0, h1 - h0);
    b.strip(
      material,
      rows,
      2,
      (s, c, v) => {
        const [o, h] = profile(s)[k + c]!;
        put(v, shape.place(s, side * (shape.limit(side, s) + o), base(s) + h, p));
        v.u = s;
        // A face's texture runs up the wall in metres.
        v.v = k === 0 ? h : offset + c * Math.hypot(o1 - o0, h1 - h0);
        if (colour) [v.r, v.g, v.b] = colour(s);
      },
      side < 0,
      'u',
      colour !== undefined,
    );
  }
}

/** Closes the end of a profile with a flat face looking along the road (`dir` = -1 back, +1 ahead). */
function cap(b: Builder, side: number, material: string, s: number, dir: 1 | -1, outline: readonly (readonly [number, number])[], base: number, colour?: Vec3): void {
  const { shape } = b;
  const inside = s - dir * 0.02;
  const lim = shape.limit(side, s);
  // Down past the road's edge, so that nothing shows under it.
  const foot = Math.min(...outline.map((o) => o[1])) - 0.5;
  const m = b.mesh(material, inside);
  for (let k = 0; k + 1 < outline.length; k++) {
    const [o0, h0] = outline[k]!;
    const [o1, h1] = outline[k + 1]!;
    if (Math.abs(o1 - o0) < 1e-6) continue;
    const at = (o: number, h: number): Vec3 => shape.place(s, side * (lim + o), base + h, [0, 0, 0]);
    const q: [Vec3, Vec3, Vec3, Vec3] = [at(o0, foot), at(o1, foot), at(o1, h1), at(o0, h0)];
    const [A, B, C, D] = side * dir < 0 ? q : [q[1], q[0], q[3], q[2]];
    b.quad(m, A, B, C, D, [o0, foot, o1, Math.max(h0, h1)], colour);
  }
}

/** Width of one shop in the canyon's ground-floor fronts, and how deep the fronts are, metres. */
const SHOP = 13;
const FRONT_DEPTH = 1.2;

/** Seed, share of lit windows and tower flag of one shop. */
function frontColour(shape: Shape, side: number, s: number): Vec3 {
  const k = Math.floor(shape.q.wrap(s) / SHOP);
  return [hash2(k, side, shape.seed + 77), 0.2, 0];
}

function edges(b: Builder, side: number): void {
  const { shape } = b;
  const foot = (s: number): number => shape.surfaceY(s, side * shape.limit(side, s));
  /** Down to just below the ground, from the foot. */
  const buried = (s: number): number => GROUND - 0.4 - foot(s);
  const ends = (material: string, r: { a: number; b: number }, outline: (s: number) => readonly (readonly [number, number])[], colour?: (s: number) => Vec3): void => {
    for (const [s, dir] of [[r.a, -1], [r.b, 1]] as const) {
      if (shape.edge(s - 0.1) === shape.edge(s + 0.1)) continue; // only the deck begins or ends here, the parapet runs on
      cap(b, side, material, s, dir, outline(s), foot(s), colour?.(s - dir * 0.1));
    }
  };
  for (const r of b.runs((s) => shape.edge(s) * 2 + (slabAt(shape, s) ? 1 : 0))) {
    const kind: Edge = r.key >> 1;
    const rows = b.rows(r.a, r.b, 4, 1);
    if (kind === Edge.Parapet) {
      const top = PARAPET_HEIGHT;
      // The outer face is the girder's side where the road stands on columns, a retaining wall below that.
      const down = (s: number): number => ((r.key & 1) === 1 ? -SLAB : Math.min(0, buried(s)));
      run(b, side, 'concrete', rows, (s) => [[0, -0.1], [0, 0.08], [0.13, 0.33], [0.2, top], [PARAPET, top], [PARAPET, down(s)]], foot);
      ends('concrete', r, () => [[0, 0], [0.13, 0.33], [0.2, top], [PARAPET, top]]);
    } else if (kind === Edge.Barrier) {
      const h = (s: number): number => shape.barrierHeight(side, s);
      run(b, side, 'concrete', rows, (s) => [[0, -0.1], [0.04, h(s)], [0.26, h(s)], [0.3, buried(s)]], foot);
      ends('concrete', r, (s) => [[0, 0], [0.04, h(s)], [0.26, h(s)], [0.3, 0]]);
    } else if (kind === Edge.Front) {
      const outline = [[0, 0], [0, FRONT_HEIGHT], [FRONT_DEPTH, FRONT_HEIGHT]] as const;
      // One strip per shop, so that its colour does not blend into the next.
      let a = r.a;
      while (a < r.b - 0.01) {
        const e = Math.min(r.b, (Math.floor(a / SHOP + 1e-6) + 1) * SHOP);
        const colour = frontColour(shape, side, (a + e) / 2);
        run(b, side, 'facade', b.rows(a, e, 4, 1), (s) => [[0, -0.1], [0, FRONT_HEIGHT], [FRONT_DEPTH, FRONT_HEIGHT], [FRONT_DEPTH, buried(s)]], foot, () => colour);
        a = e;
      }
      ends('facade', r, () => outline, (s) => frontColour(shape, side, s));
    } else if (kind === Edge.Cutting) {
      const h = (s: number): number => Math.max(0, GROUND - foot(s)) + PARAPET_HEIGHT;
      run(b, side, 'concrete', rows, (s) => [[0, -0.1], [0, h(s)], [0.35, h(s)], [0.35, buried(s)]], foot);
      ends('concrete', r, (s) => [[0, 0], [0, h(s)], [0.35, h(s)]]);
    }
  }
}

/** Does the road stand on columns here, with air under it? */
export function slabAt(shape: Shape, s: number): boolean {
  return shape.edge(s) === Edge.Parapet && shape.surfaceY(s, 0) > 5.2;
}

/** Underside of the girder and the piers that carry it. */
function deck(b: Builder): void {
  const { shape } = b;
  for (const r of b.runs((s) => (slabAt(shape, s) ? 1 : 0))) {
    if (r.key === 0) continue;
    b.strip(
      'concrete',
      b.rows(r.a, r.b, 4, 1), // the rows of the parapet, so that the seam between them is closed
      2,
      (s, c, v) => {
        const side = c === 0 ? -1 : 1;
        const d = side * (shape.limit(side, s) + PARAPET);
        const y = shape.surfaceY(s, side * shape.limit(side, s)) - SLAB;
        put(v, shape.place(s, d, y, p));
        v.u = d;
        v.v = s;
      },
      true,
      'v',
    );
    // A pier every 30 m: a flat column under a wide crosshead.
    const n = Math.max(1, Math.round((r.b - r.a) / 30));
    for (let k = 0; k < n; k++) {
      const s = r.a + ((k + 0.5) * (r.b - r.a)) / n;
      const top = shape.surfaceY(s, 0) - SLAB;
      const yaw = shape.yawAt(s);
      shape.place(s, 0, 0, p);
      const [x, , z] = p;
      const m = b.mesh('concrete', s);
      b.box(m, x, GROUND - 0.3, z, 1.5, top - 0.9 - GROUND + 0.3, 0.8, yaw);
      b.box(m, x, top - 1.1, z, 4.6, 1.02, 1, yaw, undefined, true);
    }
  }
}

/** The tube's upper corners are cut off by this much. */
const CHAMFER = 0.5;

function underpass(b: Builder): void {
  const { shape } = b;
  const { startS, endS } = shape.marks.tunnel;
  const walls = 4;
  const across = 6;
  const cols = walls * 2 + across - 1;
  const rows = b.rows(startS, endS, 3, 2);
  b.strip(
    'tunnel',
    rows,
    cols,
    (s, c, v) => {
      const y0 = shape.surfaceY(s, 0);
      const l = -shape.limit(-1, s);
      const r = shape.limit(1, s);
      const chamfer = CHAMFER;
      let d: number;
      let h: number;
      let u: number;
      const spring = CEILING - chamfer;
      if (c < walls) {
        d = l;
        h = shape.surfaceY(s, l) - y0 - 0.05;
        h += (spring - h) * (c / (walls - 1));
        u = h;
      } else if (c >= cols - walls) {
        d = r;
        h = shape.surfaceY(s, r) - y0 - 0.05;
        h += (spring - h) * ((cols - 1 - c) / (walls - 1));
        u = 2 * spring + (r - l) - h;
      } else {
        const f = (c - walls) / (across - 2);
        d = l + chamfer + (r - l - 2 * chamfer) * f;
        h = CEILING;
        u = spring + chamfer + (r - l - 2 * chamfer) * f;
      }
      put(v, shape.place(s, d, y0 + h, p));
      v.u = u;
      v.v = s;
      v.r = Math.min(1, Math.max(0, h / 6));
      v.g = 0;
      v.b = 0;
    },
    true,
    'v',
    true,
  );
  // The lid: a low deck over the tube, with a kerb-like fascia each side.
  const top = (s: number): number => Math.max(GROUND + 0.12, shape.surfaceY(s, 0) + CEILING + LID);
  const half = (side: number, s: number): number => side * (shape.limit(side, s) + 0.6);
  b.strip(
    'concrete',
    rows,
    2,
    (s, c, v) => {
      const d = half(c === 0 ? -1 : 1, s);
      put(v, shape.place(s, d, top(s), p));
      v.u = d;
      v.v = s;
    },
    false,
    'v',
  );
  for (const side of [-1, 1]) {
    b.strip(
      'concrete',
      rows,
      2,
      (s, c, v) => {
        const y = c === 0 ? GROUND - 0.3 : top(s);
        put(v, shape.place(s, half(side, s), y, p));
        v.u = s;
        v.v = y - GROUND;
      },
      side > 0,
      'u',
    );
  }
  // Portal beams, from the ceiling to a parapet above the lid.
  for (const [s, dir] of [[startS, -1], [endS, 1]] as const) {
    const m = b.mesh('concrete', s - dir * 0.02);
    const y0 = shape.surfaceY(s, 0) + CEILING;
    const y1 = top(s) + 0.9;
    const at = (d: number, y: number, back: number): Vec3 => {
      const q = shape.place(s, d, y, [0, 0, 0]);
      q[0] -= back * dir * shape.q.tx;
      q[2] -= back * dir * shape.q.tz;
      return q;
    };
    const l = half(-1, s);
    const r = half(1, s);
    const face = (d0: number, d1: number, ya: number, yb: number, back: number, look: number): void => {
      const [a, z] = look < 0 ? [d0, d1] : [d1, d0];
      b.quad(m, at(a, ya, back), at(z, ya, back), at(z, yb, back), at(a, yb, back), [0, ya - y0, d1 - d0, yb - y0]);
    };
    // The opening has the tube's cut corners, so nothing hangs into it.
    const wl = -shape.limit(-1, s);
    const wr = shape.limit(1, s);
    face(l, wl, y0 - 2, y1, 0, dir);
    face(wr, r, y0 - 2, y1, 0, dir);
    face(wl + CHAMFER, wr - CHAMFER, y0, y1, 0, dir);
    for (const [wall, inner] of [[wl, wl + CHAMFER], [wr, wr - CHAMFER]] as const) {
      const at4: [Vec3, Vec3, Vec3, Vec3] = [at(wall, y0 - CHAMFER, 0), at(inner, y0, 0), at(inner, y1, 0), at(wall, y1, 0)];
      const [e, f, g, h] = (inner > wall) === dir < 0 ? at4 : ([at4[1], at4[0], at4[3], at4[2]] as const);
      b.quad(m, e, f, g, h, [0, -CHAMFER, CHAMFER, y1 - y0]);
    }
    face(l, r, y1 - 0.9, y1, 0.4, -dir);
    const [a, z] = dir < 0 ? [l, r] : [r, l];
    b.quad(m, at(a, y1, 0), at(z, y1, 0), at(z, y1, 0.4), at(a, y1, 0.4), [0, 0, r - l, 0.4]);
  }
}

/** Black water beside the depot street, close under the edge of its quays. */
function canal(b: Builder): void {
  const { shape } = b;
  const { startS, endS, near, far, water } = shape.canal;
  const rows = b.rows(startS, endS, 12, 6);
  const top = GROUND + 0.05;
  const flat = (d0: number, d1: number, y: number, material: string): void =>
    b.strip(material, rows, 2, (s, c, v) => {
      const d = c === 0 ? d0 : d1;
      put(v, shape.place(s, d, y, p));
      v.u = d;
      v.v = s;
    }, false, 'v');
  const wall = (d: number, flip: boolean): void =>
    b.strip('concrete', rows, 2, (s, c, v) => {
      const y = c === 0 ? water - 0.5 : top;
      put(v, shape.place(s, d, y, p));
      v.u = s;
      v.v = y - water;
    }, flip, 'u');
  flat(far, near, water, 'water');
  wall(near, false);
  wall(far, true);
  flat(near, near + 0.5, top, 'concrete');
  flat(far - 0.5, far, top, 'concrete');
  for (const [s, dir] of [[startS, 1], [endS, -1]] as const) {
    const at = (d: number, y: number): Vec3 => shape.place(s, d, y, [0, 0, 0]);
    const [a, z] = dir > 0 ? [near, far] : [far, near];
    b.quad(b.mesh('concrete', s + dir * 0.02), at(a, water - 0.5), at(z, water - 0.5), at(z, top), at(a, top), [0, 0, near - far, top - water]);
  }
}

const CELL = 12;
/** How far the ground reaches past the course, metres. */
const APRON = 150;

/** One flat sheet at street level, with holes where the road or the canal goes below it. */
function ground(b: Builder): void {
  const { shape } = b;
  const { c } = shape.t;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (let i = 0; i < c.count; i += 8) {
    x0 = Math.min(x0, c.x[i]!);
    x1 = Math.max(x1, c.x[i]!);
    z0 = Math.min(z0, c.z[i]!);
    z1 = Math.max(z1, c.z[i]!);
  }
  const sunk = (x: number, z: number): boolean => {
    // The quays reach half a metre back from the water and lie over the edge of the hole.
    if (shape.inCanal(x, z, 0.1)) return true;
    shape.q.project(x, z);
    const { s, d } = shape.q;
    // Over the tube as well: near its mouths the ceiling is above street level, and the lid covers the hole.
    const edge = shape.edge(s);
    return (edge === Edge.Cutting || edge === Edge.Tube) && Math.abs(d) < shape.limit(d < 0 ? -1 : 1, s) + 0.4;
  };
  const cell = (m: MeshBuilder, x: number, z: number, size: number): void => {
    let open = false;
    let clear = true;
    const steps = size > 3 ? 4 : 2;
    for (let i = 0; i <= steps; i++) {
      for (let j = 0; j <= steps; j++) {
        if (sunk(x + (size * i) / steps, z + (size * j) / steps)) clear = false;
        else open = true;
      }
    }
    if (!clear && size > 1) {
      if (open) for (const [i, j] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) cell(m, x + (i * size) / 2, z + (j * size) / 2, size / 2);
      return;
    }
    if (!clear) return;
    const y = GROUND;
    b.quad(m, [x, y, z + size], [x + size, y, z + size], [x + size, y, z], [x, y, z], [x, z + size, x + size, z]);
  };
  for (let x = Math.floor((x0 - APRON) / CELL) * CELL; x < x1 + APRON; x += CELL) {
    for (let z = Math.floor((z0 - APRON) / CELL) * CELL; z < z1 + APRON; z += CELL) {
      shape.q.project(x + CELL / 2, z + CELL / 2);
      if (Math.abs(shape.q.d) > APRON) continue;
      cell(b.mesh('concrete', shape.q.s), x, z, CELL);
    }
  }
}

/** A thin piece of paint or metal lying on the road, cut to the outline the tyres feel. */
function decal(b: Builder, h: Hazard): void {
  const { shape } = b;
  const { slot } = HAZARDS[h.kind];
  const mid = (h.s0 + h.s1) / 2;
  const m = b.mesh(slot, mid);
  const colour: Vec3 = [DECAL_CODE[h.kind], hash2(Math.round(h.s0 * 4), Math.round(h.a0 * 8), shape.seed + 3), 0];
  if (h.round) {
    const n = 16;
    const r = (h.s1 - h.s0) / 2;
    const d = (h.a0 + h.b0) / 2;
    const base = m.count;
    for (let k = 0; k <= n; k++) {
      const a = (k / n) * Math.PI * 2;
      const ds = k === n ? 0 : r * Math.cos(a);
      const dd = k === n ? 0 : r * Math.sin(a);
      shape.q.toWorld(mid + ds, d + dd, p);
      m.p.push(p[0], p[1] + DECAL_LIFT, p[2]);
      m.n.push(0, 1, 0);
      m.uv.push(dd, ds);
      m.c.push(...colour);
    }
    for (let k = 0; k < n; k++) m.i.push(base + n, base + k, base + ((k + 1) % n));
    return;
  }
  const rows = Math.max(1, Math.ceil(h.s1 - h.s0)) + 1;
  const cols = Math.max(1, Math.ceil((h.b0 - h.a0) / 0.5)) + 1;
  // Long things are textured by s, short ones from their own corner.
  const long = h.kind === 'rail' || h.kind === 'grate';
  new Grid(rows, cols, (r, c, v) => {
    const f = r / (rows - 1);
    const s = h.s0 + (h.s1 - h.s0) * f;
    const a = h.a0 + (h.a1 - h.a0) * f;
    const e = h.b0 + (h.b1 - h.b0) * f;
    const d = a + ((e - a) * c) / (cols - 1);
    put(v, shape.q.toWorld(s, d, p));
    v.y += DECAL_LIFT;
    v.u = h.kind === 'joint' || h.kind === 'hatch' ? d : d - a;
    v.v = long ? s : s - h.s0;
    [v.r, v.g, v.b] = colour;
  }).append(m, 0, rows - 1, 0, 'none', true);
}
