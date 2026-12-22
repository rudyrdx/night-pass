/** Fast queries on the baked tables: projection, height, slope and what the surface is made of. */
import type { SurfaceKind, SurfaceSample, TrackFrame, Vec3 } from '../core/types';
import {
  BARRIERS,
  EDGE_DROP,
  GRID_D,
  GRID_HALF,
  GRID_N,
  KERB_HEIGHT,
  KERB_WIDTH,
  ROAD_MARKINGS,
  SHOULDER_FALL,
  START_S,
  type Tables,
} from './tables';

/**
 * Friction of asphalt. "What shines is slippery": water alone gives 1 dry,
 * 0.75 damp (0.4), 0.45 standing water (1); a polished surface takes up to
 * another 0.07 off as soon as it is wet, and nothing when dry.
 */
export function asphaltGrip(water: number, polish: number): number {
  const g = water < 0.4 ? 1 - 0.625 * water : 0.75 - 0.5 * (water - 0.4);
  const film = water < 0.3 ? water / 0.3 : 1;
  const p = g - 0.07 * polish * film;
  return p > 0.45 ? p : 0.45;
}

/** 0 damp .. 1 standing water, from the water amount. Drives splash, drag and the drawn puddle. */
export function puddleDepth(water: number): number {
  const p = (water - 0.6) / 0.4;
  return p < 0 ? 0 : p > 1 ? 1 : p;
}

export class Sampler {
  readonly t: Tables;
  readonly length: number;
  private readonly step: number;
  private readonly inv: number;
  private readonly n: number;

  /** Results of the last projection / height evaluation. */
  s = 0;
  d = 0;
  cx = 0;
  cz = 0;
  tx = 0;
  tz = 0;
  kappa = 0;
  y = 0;
  /** dy/ds at constant d, and dy/dd. */
  ys = 0;
  yd = 0;
  water = 0;
  polish = 0;

  // Coarse grid for lookups without a hint.
  private readonly cell = 4;
  private readonly gx0: number;
  private readonly gz0: number;
  private readonly gw: number;
  private readonly gh: number;
  private readonly grid: Int32Array;

  constructor(t: Tables) {
    this.t = t;
    const c = t.c;
    this.length = c.length;
    this.step = c.step;
    this.inv = 1 / c.step;
    this.n = c.count;
    const reach = 40;
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let i = 0; i < c.count; i++) {
      x0 = Math.min(x0, c.x[i]!);
      x1 = Math.max(x1, c.x[i]!);
      z0 = Math.min(z0, c.z[i]!);
      z1 = Math.max(z1, c.z[i]!);
    }
    this.gx0 = x0 - reach;
    this.gz0 = z0 - reach;
    this.gw = Math.ceil((x1 - x0 + 2 * reach) / this.cell) + 1;
    this.gh = Math.ceil((z1 - z0 + 2 * reach) / this.cell) + 1;
    this.grid = new Int32Array(this.gw * this.gh).fill(-1);
    const best = new Float32Array(this.gw * this.gh).fill(Infinity);
    const r = Math.ceil(reach / this.cell);
    for (let i = 0; i < c.count; i += 4) {
      const cx = Math.floor((c.x[i]! - this.gx0) / this.cell);
      const cz = Math.floor((c.z[i]! - this.gz0) / this.cell);
      for (let b = Math.max(0, cz - r); b <= Math.min(this.gh - 1, cz + r); b++) {
        for (let a = Math.max(0, cx - r); a <= Math.min(this.gw - 1, cx + r); a++) {
          const dx = this.gx0 + (a + 0.5) * this.cell - c.x[i]!;
          const dz = this.gz0 + (b + 0.5) * this.cell - c.z[i]!;
          const q = dx * dx + dz * dz;
          const k = b * this.gw + a;
          if (q < best[k]!) {
            best[k] = q;
            this.grid[k] = i;
          }
        }
      }
    }
  }

  wrap(s: number): number {
    const L = this.length;
    if (s >= 0 && s < L) return s;
    s %= L;
    if (s < 0) s += L;
    return s >= L ? 0 : s;
  }

  /** Centreline point, tangent and curvature at s (s already wrapped). */
  private centre(s: number): void {
    const c = this.t.c;
    let i = Math.round(s * this.inv);
    const u = s - i * this.step;
    if (i >= this.n) i -= this.n;
    const k = c.curvature[i]!;
    const dk = c.dCurvature[u >= 0 ? i : i === 0 ? this.n - 1 : i - 1]!;
    const tx = c.tx[i]!;
    const tz = c.tz[i]!;
    const a = u - (k * k * u * u * u) / 6;
    const b = (k * u * u) / 2 + (dk * u * u * u) / 6;
    this.cx = c.x[i]! + tx * a - tz * b;
    this.cz = c.z[i]! + tz * a + tx * b;
    const sn = k * u + 0.5 * dk * u * u;
    const cs = 1 - 0.5 * sn * sn;
    this.tx = tx * cs - tz * sn;
    this.tz = tz * cs + tx * sn;
    this.kappa = k + dk * u;
  }

  /** Newton from s0 to the foot of the perpendicular. Returns false if it did not settle. */
  private refine(x: number, z: number, s0: number): boolean {
    let s = this.wrap(s0);
    for (let it = 0; it < 12; it++) {
      this.centre(s);
      const ex = x - this.cx;
      const ez = z - this.cz;
      const f = ex * this.tx + ez * this.tz;
      const d = ez * this.tx - ex * this.tz;
      if (f < 2e-6 && f > -2e-6) {
        this.s = s;
        this.d = d;
        return true;
      }
      let g = 1 - this.kappa * d;
      if (g < 0.25) g = 0.25;
      let h = f / g;
      if (h > 12) h = 12;
      else if (h < -12) h = -12;
      s = this.wrap(s + h);
      this.s = s;
      this.d = d;
    }
    return false;
  }

  /** Nearest row to (x, z) by grid, or by scanning everything when off the grid. */
  private nearestRow(x: number, z: number): number {
    const a = Math.floor((x - this.gx0) / this.cell);
    const b = Math.floor((z - this.gz0) / this.cell);
    if (a >= 0 && b >= 0 && a < this.gw && b < this.gh) {
      const i = this.grid[b * this.gw + a]!;
      if (i >= 0) return i;
    }
    const c = this.t.c;
    let best = Infinity;
    let row = 0;
    for (let i = 0; i < this.n; i += 4) {
      const dx = x - c.x[i]!;
      const dz = z - c.z[i]!;
      const q = dx * dx + dz * dz;
      if (q < best) {
        best = q;
        row = i;
      }
    }
    return row;
  }

  /** Fill s, d and the local centreline frame for a world point. */
  project(x: number, z: number, hintS?: number): void {
    if (hintS !== undefined && hintS === hintS) {
      if (this.refine(x, z, hintS) && this.d < GRID_HALF && this.d > -GRID_HALF) return;
    }
    if (!this.refine(x, z, this.nearestRow(x, z) * this.step)) this.centre(this.s);
  }

  /**
   * The one source of truth for the surface at (s, d), s already wrapped:
   * height, slopes, water and polish. Physics reads it through sampleSurface,
   * the picture through the road's vertices and colours.
   */
  evaluate(s: number, d: number): void {
    const t = this.t;
    const n = this.n;
    const q = s * this.inv;
    let i1 = Math.round(q);
    const f = q - i1;
    if (i1 >= n) i1 -= n;
    const i0 = i1 === 0 ? n - 1 : i1 - 1;
    const i2 = i1 === n - 1 ? 0 : i1 + 1;
    // Quadratic B-spline weights: heights and slopes are continuous.
    const p = 0.5 - f;
    const r = 0.5 + f;
    const w0 = 0.5 * p * p;
    const w1 = 0.75 - f * f;
    const w2 = 0.5 * r * r;
    const e0 = -p * this.inv;
    const e1 = -2 * f * this.inv;
    const e2 = r * this.inv;

    const poly = t.poly;
    const a0 = i0 * 3;
    const a1 = i1 * 3;
    const a2 = i2 * 3;
    const v0 = poly[a0]! + d * (poly[a0 + 1]! + d * poly[a0 + 2]!);
    const v1 = poly[a1]! + d * (poly[a1 + 1]! + d * poly[a1 + 2]!);
    const v2 = poly[a2]! + d * (poly[a2 + 1]! + d * poly[a2 + 2]!);
    let y = w0 * v0 + w1 * v1 + w2 * v2;
    let ys = e0 * v0 + e1 * v1 + e2 * v2;
    let yd =
      w0 * (poly[a0 + 1]! + 2 * d * poly[a0 + 2]!) +
      w1 * (poly[a1 + 1]! + 2 * d * poly[a1 + 2]!) +
      w2 * (poly[a2 + 1]! + 2 * d * poly[a2 + 2]!);

    const dc = d > GRID_HALF - GRID_D ? GRID_HALF - GRID_D : d < GRID_D - GRID_HALF ? GRID_D - GRID_HALF : d;
    const m = (dc + GRID_HALF) / GRID_D;
    const j = Math.round(m);
    const g = m - j;
    const pp = 0.5 - g;
    const rr = 0.5 + g;
    const u0 = 0.5 * pp * pp;
    const u1 = 0.75 - g * g;
    const u2 = 0.5 * rr * rr;
    const G = t.grid;
    const b0 = (i0 * GRID_N + j - 1) * 3;
    const b1 = (i1 * GRID_N + j - 1) * 3;
    const b2 = (i2 * GRID_N + j - 1) * 3;
    const h0 = u0 * G[b0]! + u1 * G[b0 + 3]! + u2 * G[b0 + 6]!;
    const h1 = u0 * G[b1]! + u1 * G[b1 + 3]! + u2 * G[b1 + 6]!;
    const h2 = u0 * G[b2]! + u1 * G[b2 + 3]! + u2 * G[b2 + 6]!;
    y += w0 * h0 + w1 * h1 + w2 * h2;
    ys += e0 * h0 + e1 * h1 + e2 * h2;
    if (dc === d) {
      const k0 = -pp / GRID_D;
      const k1 = (-2 * g) / GRID_D;
      const k2 = rr / GRID_D;
      yd +=
        w0 * (k0 * G[b0]! + k1 * G[b0 + 3]! + k2 * G[b0 + 6]!) +
        w1 * (k0 * G[b1]! + k1 * G[b1 + 3]! + k2 * G[b1 + 6]!) +
        w2 * (k0 * G[b2]! + k1 * G[b2 + 3]! + k2 * G[b2 + 6]!);
    }
    this.water =
      w0 * (u0 * G[b0 + 1]! + u1 * G[b0 + 4]! + u2 * G[b0 + 7]!) +
      w1 * (u0 * G[b1 + 1]! + u1 * G[b1 + 4]! + u2 * G[b1 + 7]!) +
      w2 * (u0 * G[b2 + 1]! + u1 * G[b2 + 4]! + u2 * G[b2 + 7]!);
    this.polish =
      w0 * (u0 * G[b0 + 2]! + u1 * G[b0 + 5]! + u2 * G[b0 + 8]!) +
      w1 * (u0 * G[b1 + 2]! + u1 * G[b1 + 5]! + u2 * G[b1 + 8]!) +
      w2 * (u0 * G[b2 + 2]! + u1 * G[b2 + 5]! + u2 * G[b2 + 8]!);

    // Beyond the paved edge: kerb or a step down to gravel that falls away.
    const hw = this.at(t.halfWidth, s);
    const over = (d < 0 ? -d : d) - hw;
    if (over > 0) {
      const sign = d < 0 ? -1 : 1;
      const kerb = this.at(d < 0 ? t.kerbLeft : t.kerbRight, s);
      const drop = over < 0.15 ? over / 0.15 : 1;
      y -= (1 - kerb) * EDGE_DROP * drop + SHOULDER_FALL * over;
      yd -= sign * ((over < 0.15 ? ((1 - kerb) * EDGE_DROP) / 0.15 : 0) + SHOULDER_FALL);
      if (kerb > 0) {
        const up = KERB_WIDTH - 0.15;
        if (over < up) {
          y += kerb * KERB_HEIGHT * (over / up);
          yd += (sign * kerb * KERB_HEIGHT) / up;
        } else if (over < KERB_WIDTH) {
          y += kerb * KERB_HEIGHT;
        } else if (over < KERB_WIDTH + 0.12) {
          const v = (over - KERB_WIDTH) / 0.12;
          y += kerb * (KERB_HEIGHT * (1 - v) - EDGE_DROP * v);
          yd -= (sign * kerb * (KERB_HEIGHT + EDGE_DROP)) / 0.12;
        } else {
          y -= kerb * EDGE_DROP;
        }
      }
    }
    this.y = y;
    this.ys = ys;
    this.yd = yd;
  }

  /** Linear lookup in a per-row table (s already wrapped). */
  at(table: Float64Array, s: number): number {
    const q = s * this.inv;
    const i = Math.floor(q);
    const f = q - i;
    const a = i >= this.n ? 0 : i;
    const b = a + 1 >= this.n ? 0 : a + 1;
    return table[a]! + (table[b]! - table[a]!) * f;
  }

  rowOf(s: number): number {
    const i = Math.floor(s * this.inv);
    return i >= this.n ? 0 : i;
  }

  sampleSurface(x: number, z: number, out: SurfaceSample, hintS?: number): SurfaceSample {
    this.project(x, z, hintS);
    const s = this.s;
    const d = this.d;
    this.evaluate(s, d);
    out.s = s;
    out.d = d;
    out.height = this.y;
    // Gradient in plan: along the tangent the parallel curve is (1 - kappa d) as long.
    let g = 1 - this.kappa * d;
    if (g < 0.25) g = 0.25;
    const a = this.ys / g;
    const nx = -(a * this.tx - this.yd * this.tz);
    const nz = -(a * this.tz + this.yd * this.tx);
    const inv = 1 / Math.sqrt(nx * nx + 1 + nz * nz);
    const normal = out.normal;
    normal[0] = nx * inv;
    normal[1] = inv;
    normal[2] = nz * inv;
    this.material(s, d, out);
    return out;
  }

  private material(s: number, d: number, out: SurfaceSample): void {
    const t = this.t;
    const hw = this.at(t.halfWidth, s);
    const a = d < 0 ? -d : d;
    const w = this.water;
    out.wetness = w;
    if (a <= hw) {
      out.onRoad = true;
      const u = (hw - a) / (2 * hw); // distance from the nearer edge, in road widths
      const m = ROAD_MARKINGS;
      const edgeLine = u > m.edgeOuter && u < m.edgeInner;
      const paint =
        edgeLine ||
        (u > 0.5 - m.centreHalf && s % m.centrePeriod < m.centreDash) ||
        (s >= START_S && s < START_S + m.startBand);
      const grip = asphaltGrip(w, this.polish);
      if (paint) {
        // Paint is as slippery as it gets once a film of water covers it.
        const p = 0.9 - 0.35 * (w < 0.3 ? w / 0.3 : 1);
        out.kind = 'paint';
        out.grip = p < grip ? p : grip;
        // Edge lines are ribbed: you hear and feel when you have used all the road.
        out.roughness = edgeLine ? 0.9 : 0.12;
      } else {
        out.kind = 'asphalt';
        out.grip = grip;
        out.roughness = (this.patched(s, d) ? 0.42 : 0.27) - 0.1 * this.polish;
      }
      // Standing water drags on the wheel.
      out.rollingResistance = 0.0125 + 0.004 * w + 0.034 * puddleDepth(w);
      return;
    }
    out.onRoad = false;
    const kerb = this.at(d < 0 ? t.kerbLeft : t.kerbRight, s);
    if (kerb > 0.05 && a - hw < KERB_WIDTH) {
      out.kind = 'kerb';
      out.grip = 0.88 - 0.6 * (w < 0.4 ? w : 0.4);
      out.rollingResistance = 0.016;
      out.roughness = 0.9;
      return;
    }
    if (t.tunnel[this.rowOf(s)] === 1) {
      out.kind = 'concrete';
      out.grip = 0.94 - 0.55 * (w < 0.4 ? w : 0.4);
      out.rollingResistance = 0.014;
      out.roughness = 0.3;
      return;
    }
    const limit = d < 0 ? -this.at(t.leftLimit, s) : this.at(t.rightLimit, s);
    const kind: SurfaceKind = a <= limit ? 'gravel' : 'dirt';
    out.kind = kind;
    out.grip = kind === 'gravel' ? 0.5 : 0.42;
    out.rollingResistance = kind === 'gravel' ? 0.05 : 0.08;
    out.roughness = kind === 'gravel' ? 0.8 : 0.7;
  }

  /** Inside a repair patch? Patches are sorted by s and never overlap. */
  patched(s: number, d: number): boolean {
    const list = this.t.patches;
    let lo = 0;
    let hi = list.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const p = list[mid]!;
      if (s < p.s0) hi = mid - 1;
      else if (s > p.s1) lo = mid + 1;
      else return d >= p.d0 && d <= p.d1;
    }
    return false;
  }

  toWorld(s: number, d: number, out: Vec3): Vec3 {
    s = this.wrap(s);
    this.centre(s);
    this.evaluate(s, d);
    out[0] = this.cx - d * this.tz;
    out[1] = this.y;
    out[2] = this.cz + d * this.tx;
    return out;
  }

  frameAt(s: number, out: TrackFrame): TrackFrame {
    const t = this.t;
    s = this.wrap(s);
    this.centre(s);
    this.evaluate(s, 0);
    const tx = this.tx;
    const tz = this.tz;
    out.s = s;
    out.position[0] = this.cx;
    out.position[1] = this.y;
    out.position[2] = this.cz;
    // Directions follow the road's shape without the ruts and hollows.
    const poly = t.poly;
    const n = this.n;
    const m = s * this.inv;
    const i1 = Math.round(m) % n;
    const f = m - Math.round(m);
    const i0 = i1 === 0 ? n - 1 : i1 - 1;
    const i2 = i1 === n - 1 ? 0 : i1 + 1;
    const ys = ((f - 0.5) * poly[i0 * 3]! - 2 * f * poly[i1 * 3]! + (f + 0.5) * poly[i2 * 3]!) * this.inv;
    const yd =
      0.5 * (0.5 - f) * (0.5 - f) * poly[i0 * 3 + 1]! +
      (0.75 - f * f) * poly[i1 * 3 + 1]! +
      0.5 * (0.5 + f) * (0.5 + f) * poly[i2 * 3 + 1]!;
    const lt = 1 / Math.sqrt(1 + ys * ys);
    out.tangent[0] = tx * lt;
    out.tangent[1] = ys * lt;
    out.tangent[2] = tz * lt;
    const nx = -(ys * tx - yd * tz);
    const nz = -(ys * tz + yd * tx);
    const ln = 1 / Math.sqrt(nx * nx + 1 + nz * nz);
    out.up[0] = nx * ln;
    out.up[1] = ln;
    out.up[2] = nz * ln;
    const T = out.tangent;
    const U = out.up;
    out.right[0] = T[1] * U[2] - T[2] * U[1];
    out.right[1] = T[2] * U[0] - T[0] * U[2];
    out.right[2] = T[0] * U[1] - T[1] * U[0];
    out.halfWidth = this.at(t.halfWidth, s);
    out.leftLimit = this.at(t.leftLimit, s);
    out.rightLimit = this.at(t.rightLimit, s);
    const i = this.rowOf(s);
    out.leftBarrier = BARRIERS[t.leftBarrier[i]!]!;
    out.rightBarrier = BARRIERS[t.rightBarrier[i]!]!;
    out.curvature = this.kappa;
    out.grade = ys;
    out.bank = -Math.atan(yd);
    return out;
  }
}
