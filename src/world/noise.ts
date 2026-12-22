/**
 * One tileable noise texture shared by every world material, and small
 * generated PBR maps that stand in for a texture set that is missing.
 */
import {
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  NoColorSpace,
  RepeatWrapping,
  RGBAFormat,
  SRGBColorSpace,
  UnsignedByteType,
} from 'three/webgpu';

/** Small deterministic generator (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Tileable value-noise octaves, normalised to 0..1 over the image. */
function fbm(size: number, basePeriod: number, octaves: number, gain: number, seed: number): Float32Array {
  const out = new Float32Array(size * size);
  let amp = 1;
  let period = basePeriod;
  for (let o = 0; o < octaves; o++) {
    const r = rng(seed + o * 101);
    const lattice = new Float32Array(period * period);
    for (let i = 0; i < lattice.length; i++) lattice[i] = r();
    for (let y = 0; y < size; y++) {
      const fy = (y / size) * period;
      const y0 = Math.floor(fy);
      const ty = fy - y0;
      const sy = ty * ty * ty * (ty * (ty * 6 - 15) + 10);
      const r0 = (y0 % period) * period;
      const r1 = ((y0 + 1) % period) * period;
      for (let x = 0; x < size; x++) {
        const fx = (x / size) * period;
        const x0 = Math.floor(fx);
        const tx = fx - x0;
        const sx = tx * tx * tx * (tx * (tx * 6 - 15) + 10);
        const c0 = x0 % period;
        const c1 = (x0 + 1) % period;
        const a = lattice[r0 + c0]! + (lattice[r0 + c1]! - lattice[r0 + c0]!) * sx;
        const b = lattice[r1 + c0]! + (lattice[r1 + c1]! - lattice[r1 + c0]!) * sx;
        out[y * size + x]! += amp * (a + (b - a) * sy);
      }
    }
    amp *= gain;
    period *= 2;
  }
  return normalise(out);
}

/** Tileable cellular noise: distance to the border between cells (thin dark lines when thresholded). */
function cellBorders(size: number, period: number, seed: number): Float32Array {
  const r = rng(seed);
  const px = new Float32Array(period * period);
  const py = new Float32Array(period * period);
  for (let i = 0; i < px.length; i++) {
    px[i] = r();
    py[i] = r();
  }
  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const fx = (x / size) * period;
      const fy = (y / size) * period;
      const cx = Math.floor(fx);
      const cy = Math.floor(fy);
      let f1 = 9;
      let f2 = 9;
      for (let j = -1; j <= 1; j++) {
        for (let i = -1; i <= 1; i++) {
          const k = ((cy + j + period) % period) * period + ((cx + i + period) % period);
          const dx = cx + i + px[k]! - fx;
          const dy = cy + j + py[k]! - fy;
          const d = Math.hypot(dx, dy);
          if (d < f1) {
            f2 = f1;
            f1 = d;
          } else if (d < f2) f2 = d;
        }
      }
      out[y * size + x] = f2 - f1;
    }
  }
  return normalise(out);
}

function normalise(a: Float32Array): Float32Array {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of a) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const k = 1 / (hi - lo || 1);
  for (let i = 0; i < a.length; i++) a[i] = (a[i]! - lo) * k;
  return a;
}

function dataTexture(data: Uint8Array, size: number, srgb: boolean): DataTexture {
  const t = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.magFilter = LinearFilter;
  t.minFilter = LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
  t.needsUpdate = true;
  return t;
}

/**
 * Channels: R broad blotches, G fine grain, B a second independent blotch
 * field, A distance to cell borders (0 on a crack line).
 */
export function createNoiseTexture(size = 512): DataTexture {
  const r = fbm(size, 6, 5, 0.55, 11);
  const g = fbm(size, 40, 3, 0.7, 23);
  const b = fbm(size, 11, 4, 0.5, 37);
  const a = cellBorders(size, 9, 51);
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    data[i * 4] = r[i]! * 255;
    data[i * 4 + 1] = g[i]! * 255;
    data[i * 4 + 2] = b[i]! * 255;
    data[i * 4 + 3] = a[i]! * 255;
  }
  return dataTexture(data, size, false);
}

export interface FallbackSet {
  diff: DataTexture;
  nor: DataTexture;
  arm: DataTexture;
}

/** Neutral grey surface with bumps, used when a downloaded texture set is not there. */
export function createFallbackSet(size = 256, bump = 2.2): FallbackSet {
  const broad = fbm(size, 5, 6, 0.62, 71);
  const fine = fbm(size, 48, 2, 0.6, 83);
  const h = new Float32Array(size * size);
  for (let i = 0; i < h.length; i++) h[i] = broad[i]! * 0.75 + fine[i]! * 0.25;
  const diff = new Uint8Array(size * size * 4);
  const nor = new Uint8Array(size * size * 4);
  const arm = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const v = 105 + (h[i]! - 0.5) * 120;
      diff.set([v, v * 0.985, v * 0.95, 255], i * 4);
      const dx = h[y * size + ((x + 1) % size)]! - h[y * size + ((x + size - 1) % size)]!;
      const dy = h[((y + 1) % size) * size + x]! - h[((y + size - 1) % size) * size + x]!;
      const nx = -dx * bump * 4;
      const ny = -dy * bump * 4;
      const l = 1 / Math.hypot(nx, ny, 1);
      nor.set([(nx * l * 0.5 + 0.5) * 255, (ny * l * 0.5 + 0.5) * 255, (l * 0.5 + 0.5) * 255, 255], i * 4);
      arm.set([255, 195 + (h[i]! - 0.5) * 60, 0, 255], i * 4);
    }
  }
  return {
    diff: dataTexture(diff, size, true),
    nor: dataTexture(nor, size, false),
    arm: dataTexture(arm, size, false),
  };
}
