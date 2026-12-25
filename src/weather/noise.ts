/**
 * Random patterns in the water and the film on the glass, from small tables.
 *
 * They are the patterns that three's `hash()` and `mx_noise_vec3()` make, value for value. Working out one random
 * number takes a graphics card some fifteen steps, and a pixel of wet glass needs dozens of them, always the same few
 * thousand: the patterns stand still on the glass. So they are worked out once, here, and read.
 */
import { DataTexture, FloatType, HalfFloatType, NearestFilter, RGBAFormat, RGFormat, type Node } from 'three/webgpu';
import { float, ivec2, mix, textureLoad, vec2, vec3 } from 'three/tsl';

type F = Node<'float'>;
type V2 = Node<'vec2'>;
type V3 = Node<'vec3'>;
type V4 = Node<'vec4'>;

function finish(t: DataTexture, name: string): DataTexture {
  t.name = name;
  t.minFilter = NearestFilter;
  t.magFilter = NearestFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}

/** What `hash()` of three/tsl gives for a whole number, in 32-bit floats. Below zero it is the value of zero. */
export function hashOf(n: number): number {
  const state = (Math.imul(Math.max(0, n), 747796405) + 2891336453) >>> 0;
  const word = Math.imul(((state >>> ((state >>> 28) + 4)) ^ state) >>> 0, 277803737) >>> 0;
  return Math.fround(Math.fround(((word >>> 22) ^ word) >>> 0) * Math.fround(2 ** -32));
}

// ---------------------------------------------------------------------------
// Smooth 1D noise: arcs, runs, lumps
// ---------------------------------------------------------------------------

/** Pairs in the table. The patterns ask for whole numbers from below zero to about 560, see noise.test.ts. */
export const PAIRS = 1024;

/** Entry k holds the values at k - 1 and at k. */
export function pairs(): Float32Array {
  const data = new Float32Array(PAIRS * 2);
  for (let k = 0; k < PAIRS; k++) {
    data[k * 2] = hashOf(k - 1);
    data[k * 2 + 1] = hashOf(k);
  }
  return data;
}

// ---------------------------------------------------------------------------
// 2D gradient noise: one slice of mx_noise_vec3 at a whole z
// ---------------------------------------------------------------------------

/** The hash of mx_noise for a corner of its grid, three bytes of it used. */
function cornerHash(x: number, y: number, z: number): number {
  const turn = (v: number, k: number): number => ((v << k) | (v >>> (32 - k))) >>> 0;
  const start = 0xdeadbeef + (3 << 2) + 13;
  let a = (start + x) >>> 0;
  let b = (start + y) >>> 0;
  let c = (start + z) >>> 0;
  c = ((c ^ b) - turn(b, 14)) >>> 0;
  a = ((a ^ c) - turn(c, 11)) >>> 0;
  b = ((b ^ a) - turn(a, 25)) >>> 0;
  c = ((c ^ b) - turn(b, 16)) >>> 0;
  a = ((a ^ c) - turn(c, 4)) >>> 0;
  b = ((b ^ a) - turn(a, 14)) >>> 0;
  c = ((c ^ b) - turn(b, 24)) >>> 0;
  return c;
}

/**
 * Slope of the noise at a corner of its grid, along x and y, for each of its three parts: always -1, 0 or 1.
 * At a whole z the third direction adds nothing, and neither do the corners of the next z.
 */
export function slopesAt(x: number, y: number, z: number): number[] {
  const h = cornerHash(x, y, z);
  return [0, 8, 16].flatMap((shift) => {
    const k = (h >>> shift) & 15;
    const first = k & 1 ? -1 : 1;
    const second = k & 2 ? -1 : 1;
    const out: [number, number] = k < 8 ? [first, 0] : [0, first];
    if (k < 4) out[1] = second;
    else if (k === 12 || k === 14) out[0] = second;
    return out;
  });
}

/** Whole-number corners the pattern is asked for: from, to (inclusive). */
export interface Grid {
  x: [number, number];
  y: [number, number];
  z: number;
}

/** -1, 0 and 1 as half floats. */
const HALF = [0xbc00, 0, 0x3c00] as const;

function slopeTable(g: Grid, name: string): DataTexture {
  const w = g.x[1] - g.x[0] + 1;
  const h = g.y[1] - g.y[0] + 1;
  // Parts one and two on top, part three below them.
  const data = new Uint16Array(w * h * 2 * 4);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const s = slopesAt(g.x[0] + i, g.y[0] + j, g.z);
      for (let k = 0; k < 6; k++) data[((k < 4 ? j : j + h) * w + i) * 4 + (k % 4)] = HALF[s[k]! + 1]!;
    }
  }
  return finish(new DataTexture(data, w, h * 2, RGBAFormat, HalfFloatType), name);
}

// ---------------------------------------------------------------------------

export class GlassNoise {
  private readonly tables: DataTexture[] = [];
  private readonly pairs = this.keep(finish(new DataTexture(pairs(), PAIRS, 1, RGFormat, FloatType), 'glass noise'));

  private keep(t: DataTexture): DataTexture {
    this.tables.push(t);
    return t;
  }

  /** TSL: 0..1, glides from one random value to the next between whole numbers. */
  ripple(x: F): F {
    const f = x.fract().toVar();
    const pair = textureLoad(this.pairs, ivec2(x.floor().add(1).clamp(0, PAIRS - 1).toInt(), 0)).toVar();
    return mix(pair.x, pair.y, f.mul(f).mul(float(3).sub(f.mul(2)))) as unknown as F;
  }

  /**
   * TSL: mx_noise_vec3(vec3(p, grid.z)) for p within the grid. `third` = its third part is wanted too, else it is 0.
   * Call it inside an Fn.
   */
  slice(name: string, grid: Grid, third: boolean): (p: V2) => V3 {
    const table = this.keep(slopeTable(grid, name));
    const height = grid.y[1] - grid.y[0] + 1;
    return (p) => {
      const cell = p.floor().toVar();
      const f = p.sub(cell).toVar();
      const s = f.mul(f).mul(f).mul(f.mul(f.mul(6).sub(15)).add(10)).toVar();
      const at = ivec2(cell.sub(vec2(grid.x[0], grid.y[0]))).toVar();
      const corner = (i: number, j: number): V3 => {
        const d = f.sub(vec2(i, j)).toVar();
        const two = textureLoad(table, at.add(ivec2(i, j))) as unknown as V4;
        const one = third ? (textureLoad(table, at.add(ivec2(i, j + height))) as unknown as V4).xy.dot(d) : float(0);
        return vec3(two.xy.dot(d), two.zw.dot(d), one).toVar() as unknown as V3;
      };
      const along = (j: number): V3 => corner(0, j).mul(s.x.oneMinus()).add(corner(1, j).mul(s.x)) as unknown as V3;
      return along(0).mul(s.y.oneMinus()).add(along(1).mul(s.y)).mul(0.982) as unknown as V3;
    };
  }

  /**
   * TSL: random numbers for the cells of a grid that starts at `from`, `size` cells: x and y 0..1, z = `radius` of a
   * third random number, for the cell a whole-number node names. Numbers are those of hash() for x + 500 + 1009 (y + 500).
   */
  cells(name: string, from: [number, number], size: [number, number], radius: (roll: number) => number): (cell: V2) => V3 {
    const data = new Float32Array(size[0] * size[1] * 4);
    for (let j = 0; j < size[1]; j++) {
      for (let i = 0; i < size[0]; i++) {
        const k = from[0] + i + 500 + (from[1] + j + 500) * 1009;
        data.set([hashOf(k), hashOf(k + 77777), radius(hashOf(k + 31337)), 1], (j * size[0] + i) * 4);
      }
    }
    const table = this.keep(finish(new DataTexture(data, size[0], size[1], RGBAFormat, FloatType), name));
    return (cell) => (textureLoad(table, ivec2(cell.sub(vec2(...from)))) as unknown as V4).xyz as unknown as V3;
  }

  dispose(): void {
    for (const t of this.tables) t.dispose();
  }
}
