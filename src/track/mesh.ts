/** Growing triangle meshes, one per material and stretch of road. */
import type { MeshBuffers } from '../core/types';

export class MeshBuilder {
  readonly p: number[] = [];
  readonly n: number[] = [];
  readonly uv: number[] = [];
  readonly i: number[] = [];
  readonly c: number[] = [];

  constructor(
    readonly name: string,
    readonly material: string,
  ) {}

  get count(): number {
    return this.p.length / 3;
  }

  build(): MeshBuffers {
    const out: MeshBuffers = {
      name: this.name,
      material: this.material,
      positions: Float32Array.from(this.p),
      normals: Float32Array.from(this.n),
      uvs: Float32Array.from(this.uv),
      indices: Uint32Array.from(this.i),
    };
    if (this.c.length > 0) out.colors = Float32Array.from(this.c);
    return out;
  }
}

/** One vertex, filled by a grid's callback. */
export interface Vertex {
  x: number;
  y: number;
  z: number;
  u: number;
  v: number;
  r: number;
  g: number;
  b: number;
}

/**
 * A rows x cols patch with smooth normals. Facing: columns to the right and
 * rows forward gives an upward face; `flip` turns it over.
 */
export class Grid {
  readonly pos: Float64Array;
  readonly nor: Float64Array;
  readonly uv: Float64Array;
  readonly col: Float64Array;

  constructor(
    readonly rows: number,
    readonly cols: number,
    fill: (row: number, col: number, v: Vertex) => void,
    readonly flip = false,
  ) {
    const n = rows * cols;
    this.pos = new Float64Array(n * 3);
    this.nor = new Float64Array(n * 3);
    this.uv = new Float64Array(n * 2);
    this.col = new Float64Array(n * 3);
    const v: Vertex = { x: 0, y: 0, z: 0, u: 0, v: 0, r: 0, g: 0, b: 0 };
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        fill(r, c, v);
        const k = r * cols + c;
        this.pos[k * 3] = v.x;
        this.pos[k * 3 + 1] = v.y;
        this.pos[k * 3 + 2] = v.z;
        this.uv[k * 2] = v.u;
        this.uv[k * 2 + 1] = v.v;
        this.col[k * 3] = v.r;
        this.col[k * 3 + 1] = v.g;
        this.col[k * 3 + 2] = v.b;
      }
    }
    const P = this.pos;
    for (let r = 0; r < rows; r++) {
      const r0 = Math.max(0, r - 1);
      const r1 = Math.min(rows - 1, r + 1);
      for (let c = 0; c < cols; c++) {
        const c0 = Math.max(0, c - 1);
        const c1 = Math.min(cols - 1, c + 1);
        const a = (r * cols + c0) * 3;
        const b = (r * cols + c1) * 3;
        const d = (r0 * cols + c) * 3;
        const e = (r1 * cols + c) * 3;
        const ax = P[b]! - P[a]!;
        const ay = P[b + 1]! - P[a + 1]!;
        const az = P[b + 2]! - P[a + 2]!;
        const bx = P[e]! - P[d]!;
        const by = P[e + 1]! - P[d + 1]!;
        const bz = P[e + 2]! - P[d + 2]!;
        let nx = ay * bz - az * by;
        let ny = az * bx - ax * bz;
        let nz = ax * by - ay * bx;
        const l = Math.hypot(nx, ny, nz);
        if (l > 1e-12) {
          const s = (flip ? -1 : 1) / l;
          nx *= s;
          ny *= s;
          nz *= s;
        } else {
          nx = 0;
          ny = 1;
          nz = 0;
        }
        const k = (r * cols + c) * 3;
        this.nor[k] = nx;
        this.nor[k + 1] = ny;
        this.nor[k + 2] = nz;
      }
    }
  }

  /** Append rows r0..r1 (inclusive) to a mesh. `shift` is taken off the coordinate that carries s. */
  append(m: MeshBuilder, r0: number, r1: number, shift = 0, sAxis: 'u' | 'v' | 'none' = 'none', colours = false): void {
    const base = m.count;
    const { cols } = this;
    for (let k = r0 * cols; k < (r1 + 1) * cols; k++) {
      m.p.push(this.pos[k * 3]!, this.pos[k * 3 + 1]!, this.pos[k * 3 + 2]!);
      m.n.push(this.nor[k * 3]!, this.nor[k * 3 + 1]!, this.nor[k * 3 + 2]!);
      m.uv.push(this.uv[k * 2]! - (sAxis === 'u' ? shift : 0), this.uv[k * 2 + 1]! - (sAxis === 'v' ? shift : 0));
      if (colours) m.c.push(this.col[k * 3]!, this.col[k * 3 + 1]!, this.col[k * 3 + 2]!);
    }
    for (let r = 0; r < r1 - r0; r++) {
      for (let c = 0; c + 1 < cols; c++) {
        const a = base + r * cols + c;
        const b = a + 1;
        const d = a + cols;
        const e = d + 1;
        if (this.flip) m.i.push(a, e, b, a, d, e);
        else m.i.push(a, b, e, a, e, d);
      }
    }
  }
}
