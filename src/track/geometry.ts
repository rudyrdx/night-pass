/** Turns the baked tables into triangle meshes. Props and lamps are in props.ts. */
import type { TrackGeometry, Vec3 } from '../core/types';
import { Grid, MeshBuilder, type Vertex } from './mesh';
import { buildLights, buildProps } from './props';
import { puddleDepth } from './sampler';
import { CROWN_Y, LIP_BACK, LIP_DROP, SPRING, type Shape, WALL_THICKNESS } from './shape';
import { Barrier, KERB_WIDTH } from './tables';
import type { Side } from './terrain';

/** Metres of road per chunk; every mesh covers one chunk of one material. */
export const CHUNK_LENGTH = 144;
/** Quads across the paved width. */
export const ROAD_ACROSS = 20;

type Fill = (s: number, col: number, v: Vertex) => void;

class Builder {
  private readonly meshes = new Map<string, MeshBuilder>();
  private readonly chunks: number;
  private readonly length: number;

  constructor(readonly shape: Shape) {
    this.length = shape.t.c.length;
    this.chunks = Math.round(this.length / CHUNK_LENGTH);
  }

  mesh(material: string, s: number): MeshBuilder {
    const k = ((Math.floor(s / CHUNK_LENGTH) % this.chunks) + this.chunks) % this.chunks;
    const name = `${material}_${k}`;
    let m = this.meshes.get(name);
    if (!m) this.meshes.set(name, (m = new MeshBuilder(name, material)));
    return m;
  }

  all(): MeshBuilder[] {
    return [...this.meshes.values()].filter((m) => m.i.length > 0);
  }

  /** Rows from a to b (b may pass the end of the lap): finer in bends, always on chunk borders. */
  rows(a: number, b: number, straight: number, bend: number): number[] {
    const { c } = this.shape.t;
    const out = [a];
    let s = a;
    while (s < b - 1e-6) {
      const border = (Math.floor(s / CHUNK_LENGTH + 1e-9) + 1) * CHUNK_LENGTH;
      const i = this.shape.row(s);
      const j = (i + 4) % c.count;
      const tight = Math.max(Math.abs(c.curvature[i]!), Math.abs(c.curvature[j]!)) > 1 / 450;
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
      const border = Math.abs(rows[r]! / CHUNK_LENGTH - Math.round(rows[r]! / CHUNK_LENGTH)) < 1e-9;
      if (!border && r !== rows.length - 1) continue;
      const mid = (rows[from]! + rows[r]!) / 2;
      const shift = Math.floor(mid / this.length) * this.length;
      g.append(this.mesh(material, mid), from, r, shift, sAxis, colours);
      from = r;
    }
  }

  /** Stretches [a, b] of constant key around the lap, in order; b may pass the end of the lap. */
  runs(key: (row: number) => number): { a: number; b: number; key: number }[] {
    const n = this.shape.t.c.count;
    const step = this.shape.t.c.step;
    let first = -1;
    for (let i = 0; i < n; i++) {
      if (key(i) !== key((i + n - 1) % n)) {
        first = i;
        break;
      }
    }
    if (first < 0) return [{ a: 0, b: this.length, key: key(0) }];
    const out: { a: number; b: number; key: number }[] = [];
    let i = first;
    while (i < first + n) {
      const k = key(i % n);
      let j = i;
      while (j < first + n && key(j % n) === k) j++;
      out.push({ a: i * step, b: j * step, key: k });
      i = j;
    }
    return out;
  }
}

export function buildGeometry(shape: Shape): TrackGeometry {
  const b = new Builder(shape);
  road(b);
  for (const side of [shape.left, shape.right]) {
    kerbs(b, side);
    shoulders(b, side);
    barriers(b, side);
    terrain(b, side);
  }
  tunnels(b);
  return {
    meshes: b.all().map((m) => m.build()),
    props: buildProps(shape),
    lights: buildLights(shape),
  };
}

const p: Vec3 = [0, 0, 0];

function put(v: Vertex, q: Vec3): void {
  v.x = q[0];
  v.y = q[1];
  v.z = q[2];
}

function road(b: Builder): void {
  const { q, t } = b.shape;
  const rows = b.rows(0, t.c.length, 2, 1);
  b.strip(
    'road',
    rows,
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

/** Column offsets are measured outwards; the left side lists them the other way to keep faces up. */
function outward(side: Side, cols: number, c: number): number {
  return side.sign > 0 ? c : cols - 1 - c;
}

function kerbs(b: Builder, side: Side): void {
  const { shape } = b;
  const table = side.sign < 0 ? shape.t.kerbLeft : shape.t.kerbRight;
  const at = [0, 0.15, 0.3, 0.45, KERB_WIDTH, KERB_WIDTH + 0.12];
  const n = shape.t.c.count;
  for (const run of b.runs((i) => (table[i]! > 0 || table[(i + 1) % n]! > 0 ? 1 : 0))) {
    if (run.key === 0) continue;
    b.strip(
      'kerb',
      b.rows(run.a, run.b, 1, 0.75),
      at.length,
      (s, c, v) => {
        const over = at[outward(side, at.length, c)]!;
        put(v, shape.q.toWorld(s, side.sign * (shape.at(shape.t.halfWidth, s) + over), p));
        v.u = over;
        v.v = s;
      },
      false,
      'v',
    );
  }
}

function shoulders(b: Builder, side: Side): void {
  const { shape } = b;
  const { t } = shape;
  const kerb = side.sign < 0 ? t.kerbLeft : t.kerbRight;
  const n = t.c.count;
  const key = (i: number): number =>
    (kerb[i]! > 0 || kerb[(i + 1) % n]! > 0 ? 1 : 0) + 2 * side.barrier[i]! + 16 * t.tunnel[i]!;
  for (const run of b.runs(key)) {
    const hasKerb = (run.key & 1) === 1;
    const barrier = (run.key >> 1) & 7;
    const inTunnel = run.key >= 16;
    const from = hasKerb ? KERB_WIDTH + 0.12 : 0;
    const behind = inTunnel ? 0.02 : barrier === Barrier.Guardrail ? 0.52 : barrier === Barrier.Rock ? 0.4 : 0.1;
    const cols = 6;
    b.strip(
      inTunnel ? 'concrete' : 'shoulder',
      b.rows(run.a, run.b, 2, 1),
      cols,
      (s, c, v) => {
        const hw = shape.at(t.halfWidth, s);
        const k = outward(side, cols, c);
        const end = shape.at(side.limit, s) - hw + behind;
        const over = k === 1 && !hasKerb ? 0.15 : from + (end - from) * (k / (cols - 1));
        put(v, shape.q.toWorld(s, side.sign * (hw + over), p));
        v.u = over;
        v.v = s;
      },
      false,
      'v',
    );
  }
}

/** W-beam of a guard rail: [height, distance behind the limit]. */
const RAIL: readonly (readonly [number, number])[] = [
  [0.445, 0.055],
  [0.47, 0.005],
  [0.52, 0.005],
  [0.575, 0.08],
  [0.635, 0.08],
  [0.69, 0.005],
  [0.74, 0.005],
  [0.765, 0.055],
];

function barriers(b: Builder, side: Side): void {
  const { shape } = b;
  const { t } = shape;
  const sign = side.sign;
  const foot = (s: number): number => shape.surfaceY(s, sign * shape.at(side.limit, s));
  for (const run of b.runs((i) => side.barrier[i]! + 8 * t.tunnel[i]! + 16 * side.fill[i]!)) {
    if ((run.key & 8) !== 0) continue;
    const kind = run.key & 7;
    const fill = run.key >= 16;
    if (kind === Barrier.Rock) {
      const steps = 10;
      b.strip(
        'rock',
        b.rows(run.a, run.b, 1, 1),
        steps + 2,
        (s, c, v) => {
          // The last column folds back and down into the hill, so ground and rock always cross.
          const lip = c > steps ? 1 : 0;
          const t = Math.min(1, c / steps);
          const off = shape.rock(side, s, t) + lip * LIP_BACK;
          const y = shape.rockY - lip * LIP_DROP;
          put(v, shape.place(s, sign * (shape.at(side.limit, s) + off), y, p));
          v.u = s;
          v.v = t * shape.at(side.faceHeight, s) + lip;
        },
        sign < 0,
        'u',
      );
      capRock(b, side, run.a, run.b);
    } else if (kind === Barrier.Wall) {
      const rows = b.rows(run.a, run.b, 4, 1.5);
      const face = (off: number, bottom: (top: number) => number, flip: boolean): void =>
        b.strip(
          'concrete',
          rows,
          2,
          (s, c, v) => {
            const top = shape.at(side.faceHeight, s);
            const h = c === 0 ? bottom(top) : top;
            put(v, shape.place(s, sign * (shape.at(side.limit, s) + off), foot(s) + h, p));
            v.u = s;
            v.v = h;
          },
          flip,
          'u',
        );
      face(0, () => -0.25, sign < 0);
      face(WALL_THICKNESS, (top) => (fill ? top - 0.6 : -1), sign > 0);
      b.strip(
        'concrete',
        rows,
        2,
        (s, c, v) => {
          const off = (sign > 0 ? c : 1 - c) * WALL_THICKNESS;
          const h = shape.at(side.faceHeight, s);
          put(v, shape.place(s, sign * (shape.at(side.limit, s) + off), foot(s) + h, p));
          v.u = s;
          v.v = h + off;
        },
        false,
        'u',
      );
      capEnds(b, side, run.a, run.b, WALL_THICKNESS);
    } else if (kind === Barrier.Guardrail) {
      b.strip(
        'guardrail',
        b.rows(run.a, run.b, 4, 1),
        RAIL.length,
        (s, c, v) => {
          const [h, off] = RAIL[c]!;
          put(v, shape.place(s, sign * (shape.at(side.limit, s) + off), foot(s) + h, p));
          v.u = s;
          v.v = h;
        },
        sign < 0,
        'u',
      );
      let s = run.a + 0.6;
      while (s < run.b) {
        railPost(b, side, s, foot(s));
        s += Math.abs(t.c.curvature[shape.row(s)]!) > 1 / 70 ? 2 : 4;
      }
    }
  }
}

/** Close the end of a wall so it does not look like paper. */
function capEnds(b: Builder, side: Side, a: number, e: number, depth: number): void {
  const { shape } = b;
  for (const [s, dir] of [
    [a, -1],
    [e, 1],
  ] as const) {
    const lim = shape.at(side.limit, s);
    const y = shape.surfaceY(s, side.sign * lim);
    const h = shape.at(side.faceHeight, s);
    // Columns to the right and rows up make a face that looks back along the road.
    const g = new Grid(
      2,
      2,
      (r, c, v) => {
        const off = (side.sign > 0 ? c : 1 - c) * depth;
        put(v, shape.place(s, side.sign * (lim + off), y + (r === 0 ? -0.25 : h), p));
        v.u = off;
        v.v = r === 0 ? -0.25 : h;
      },
      dir > 0,
    );
    g.append(b.mesh('concrete', s - dir * 0.05), 0, 1);
  }
}

/** The same for rock: a flank that follows the broken outline and runs back under the hill. */
function capRock(b: Builder, side: Side, a: number, e: number): void {
  const { shape } = b;
  const rows = 11;
  for (const [s, dir] of [
    [a, -1],
    [e, 1],
  ] as const) {
    const lim = shape.at(side.limit, s);
    const back = shape.rock(side, s, 1) + LIP_BACK;
    const low = shape.rockY - LIP_DROP; // where the lip goes into the hill
    new Grid(
      rows,
      2,
      (r, c, v) => {
        const face = shape.rock(side, s, r / (rows - 1));
        const front = (side.sign > 0 ? c : 1 - c) === 0;
        const y = front ? shape.rockY : Math.min(shape.rockY, low);
        const off = front ? face : Math.max(back, face + 0.1);
        put(v, shape.place(s, side.sign * (lim + off), y, p));
        v.u = off;
        v.v = (r / (rows - 1)) * shape.at(side.faceHeight, s);
      },
      dir > 0,
    ).append(b.mesh('rock', s - dir * 0.05), 0, rows - 1);
  }
}

function railPost(b: Builder, side: Side, s: number, y: number): void {
  const { shape } = b;
  const m = b.mesh('post', s);
  const lim = shape.at(side.limit, s) + 0.09;
  const half = 0.05;
  const corners: Vec3[] = [];
  for (const h of [-0.5, 0.74]) {
    for (const [ds, off] of [[-half, 0], [half, 0], [half, 0.12], [-half, 0.12]] as const) {
      const v: Vec3 = [0, 0, 0];
      shape.place(s, side.sign * (lim + off), y + h, v);
      v[0] += ds * shape.q.tx;
      v[2] += ds * shape.q.tz;
      corners.push(v);
    }
  }
  const faces = [
    [0, 1, 5, 4],
    [1, 2, 6, 5],
    [2, 3, 7, 6],
    [3, 0, 4, 7],
    [4, 5, 6, 7],
  ];
  for (const f of faces) {
    const [i0, i1, i2, i3] = (side.sign > 0 ? [f[0], f[3], f[2], f[1]] : f) as [number, number, number, number];
    const A = corners[i0]!;
    const B = corners[i1]!;
    const D = corners[i3]!;
    const ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2];
    const wx = D[0] - A[0], wy = D[1] - A[1], wz = D[2] - A[2];
    const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    const l = Math.hypot(nx, ny, nz);
    const base = m.count;
    for (const k of [i0, i1, i2, i3]) {
      const c = corners[k]!;
      m.p.push(c[0], c[1], c[2]);
      m.n.push(nx / l, ny / l, nz / l);
      m.uv.push((k % 4) * 0.1, c[1] - y);
    }
    m.i.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
}

function terrain(b: Builder, side: Side): void {
  const { shape } = b;
  const { t } = shape;
  const cols = 13;
  for (const run of b.runs((i) => t.tunnel[i]! + 2 * side.barrier[i]! + 16 * side.fill[i]!)) {
    const covered = (run.key & 1) === 1;
    seam(b, side, run.a);
    b.strip(
      'terrain',
      // Behind rock the ground takes the same rows as the face, so it never shows in front of the broken top edge.
      ((run.key >> 1) & 7) === Barrier.Rock && !covered ? b.rows(run.a, run.b, 1, 1) : b.rows(run.a, run.b, 3, 2),
      cols,
      (s, c, v) => {
        const f = outward(side, cols, c) / (cols - 1);
        // Stay inside the run, so its very ends still use its own barrier.
        const e = Math.min(Math.max(s, run.a + 0.01), run.b - 0.01);
        const out = shape.outer(side, e);
        const near = covered ? 0 : shape.at(side.limit, e) + shape.inner(side, e);
        const dist = near + (out - near) * Math.pow(f, covered ? 1.3 : 1.7);
        if (covered) shape.coverPoint(side, e, dist, p);
        else shape.terrainPoint(side, e, dist, p);
        const y = p[1];
        put(v, shape.place(s, side.sign * dist, y, p));
        v.u = side.sign * dist;
        v.v = s;
      },
      false,
      'v',
    );
  }
}

/** Where the kind of barrier changes, the ground on either side starts at a different height: close the step. */
function seam(b: Builder, side: Side, s: number): void {
  const { shape } = b;
  const { t } = shape;
  const before = s - 0.01;
  const after = s + 0.01;
  if (t.tunnel[shape.row(before)] !== t.tunnel[shape.row(after)]) return; // the portal stands here
  // In front of its ground a rock face leans back: there the step goes down to the rock's foot.
  const near = (e: number): { d: number; y: number } => {
    const lim = shape.at(side.limit, e);
    const d = lim + shape.inner(side, e);
    const rock = side.barrier[shape.row(e)] === Barrier.Rock;
    return { d, y: rock ? shape.surfaceY(e, side.sign * lim) - 0.3 : shape.innerY };
  };
  const a = near(before);
  const z = near(after);
  const from = Math.min(a.d, z.d);
  const to = Math.min(Math.max(a.d, z.d) + 17, Math.max(from + 1, shape.outer(side, s)));
  const n = 24;
  const high = (e: number, own: { d: number; y: number }, d: number): number =>
    d <= own.d ? own.y : shape.terrainPoint(side, e, d, p)[1];
  for (const flip of [false, true]) {
    new Grid(
      2,
      n,
      (r, c, v) => {
        const d = from - 0.12 + (to - from) * Math.pow(outward(side, n, c) / (n - 1), 1.6);
        const y0 = high(before, a, d);
        const y1 = high(after, z, d);
        // A little deeper and higher than the step itself: the strips beside it have their corners elsewhere.
        const y = r === 0 ? Math.min(y0, y1) - 0.3 : Math.max(y0, y1) + 0.06;
        put(v, shape.place(s, side.sign * d, y, p));
        v.u = side.sign * d;
        v.v = y;
      },
      flip,
    ).append(b.mesh('terrain', s), 0, 1);
  }
}

/** Points along the vault, springing line to springing line, both included. */
const ARC = 11;

function tunnels(b: Builder): void {
  const { shape } = b;
  const { t } = shape;
  const arc = ARC + 1;
  const walls = 4; // points on each side wall below the spring line
  const cols = walls * 2 + arc - 1;
  for (const z of t.zones) {
    b.strip(
      'tunnel',
      b.rows(z.startS, z.endS, 3, 2),
      cols,
      (s, c, v) => {
        const y0 = shape.surfaceY(s, 0);
        const l = shape.at(t.leftLimit, s);
        const r = shape.at(t.rightLimit, s);
        const half = (r - l) / 2;
        const arcLength = Math.PI * Math.sqrt((half * half + (CROWN_Y - SPRING) ** 2) / 2);
        let d: number;
        let h: number;
        let u: number;
        if (c < walls) {
          d = l;
          const floor = shape.surfaceY(s, l) - y0 - 0.05;
          h = floor + ((SPRING - floor) * c) / walls;
          u = h;
        } else if (c >= cols - walls) {
          d = r;
          const floor = shape.surfaceY(s, r) - y0 - 0.05;
          h = floor + ((SPRING - floor) * (cols - 1 - c)) / walls;
          u = SPRING * 2 + arcLength - h;
        } else {
          const a = (c - walls) / (arc - 2);
          d = (l + r) / 2 - half * Math.cos(Math.PI * a);
          h = SPRING + (CROWN_Y - SPRING) * Math.sin(Math.PI * a);
          u = SPRING + arcLength * a;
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
    portal(b, z.startS, -1);
    portal(b, z.endS, 1);
  }
}

/** Concrete face around a tunnel mouth, wide enough to hide where the hill is cut. `dir` is the way it faces along s. */
function portal(b: Builder, s: number, dir: 1 | -1): void {
  const { shape } = b;
  const { t } = shape;
  const open = s + dir * 0.02;
  const m = b.mesh('concrete', open);
  const y0 = shape.surfaceY(s, 0);
  const l = shape.at(t.leftLimit, s);
  const r = shape.at(t.rightLimit, s);
  const tmp: Vec3 = [0, 0, 0];

  /** Ground height over the tunnel and in the open cutting, on this line. */
  const heights = (d: number): { cover: number; cut: number } => {
    const side = d < 0 ? shape.left : shape.right;
    const a = Math.abs(d);
    const cover = shape.coverPoint(side, s - dir * 0.02, a, tmp)[1];
    const start = shape.at(side.limit, open) + shape.inner(side, open);
    const cut = a < start ? -Infinity : shape.terrainPoint(side, open, a, tmp)[1];
    return { cover, cut };
  };
  const reach = (side: Side): number => {
    const max = Math.min(26, shape.outer(side, s) - 0.5);
    let w = shape.at(side.limit, s) + 2;
    while (w < max) {
      const h = heights(side.sign * w);
      if (Math.abs(h.cover - h.cut) < 0.2) break;
      w += 0.5;
    }
    return w;
  };
  const wl = reach(shape.left);
  const wr = reach(shape.right);
  const top = (d: number): number => {
    const h = heights(d);
    return Math.max(h.cover, h.cut) + 0.45;
  };
  const bottom = (d: number, wing: boolean): number => {
    if (!wing) return y0 + shape.vault(s, d);
    const h = heights(d);
    const floor = shape.surfaceY(s, Math.max(l - 1, Math.min(r + 1, d)));
    return Math.min(floor, h.cover, Number.isFinite(h.cut) ? h.cut : Infinity) - 1;
  };
  const panel = (d0: number, d1: number, wing: boolean): void => {
    // Over the opening the columns stand exactly on the points of the vault, so no slit is left between them.
    const n = wing ? Math.max(2, Math.ceil((d1 - d0) / 0.6)) + 1 : ARC;
    const dAt = (c: number): number =>
      wing ? d0 + ((d1 - d0) * c) / (n - 1) : (d0 + d1) / 2 - ((d1 - d0) / 2) * Math.cos((Math.PI * c) / (ARC - 1));
    // Columns to the right and rows up make a face that looks back along the road.
    new Grid(
      2,
      n,
      (row, c, v) => {
        const d = dAt(c);
        const y = row === 0 ? bottom(d, wing) : top(d);
        put(v, shape.place(s, d, y, p));
        v.u = d;
        v.v = y - y0;
      },
      dir > 0,
    ).append(m, 0, 1);
    // Coping: a shelf that runs back over the hill.
    new Grid(
      2,
      n,
      (row, c, v) => {
        const d = dAt(c);
        put(v, shape.place(s, d, top(d), p));
        const back = row * -dir * 0.7;
        v.x += back * shape.q.tx;
        v.z += back * shape.q.tz;
        v.u = d;
        v.v = row * 0.7;
      },
      dir > 0,
    ).append(m, 0, 1);
  };
  panel(-wl, l, true);
  panel(l, r, false);
  panel(r, wr, true);
}
