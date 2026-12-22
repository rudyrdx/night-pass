/** Small deterministic maths helpers for the track module. No dependencies. */

export const TAU = Math.PI * 2;
export const DEG = Math.PI / 180;

export function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** 0 at or below a, 1 at or above b, smooth in between. */
export function smoothstep(a: number, b: number, x: number): number {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Seeded generator (mulberry32): the same seed always gives the same numbers. */
export function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Integer lattice hash to 0..1. */
export function hash2(ix: number, iy: number, seed: number): number {
  let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iy | 0, 668265263) ^ Math.imul(seed | 0, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Smooth value noise, -1..1. `periodX` (in lattice cells) makes it wrap in x. */
export function noise2(x: number, y: number, seed: number, periodX = 0): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  let xa = x0;
  let xb = x0 + 1;
  if (periodX > 0) {
    xa = ((xa % periodX) + periodX) % periodX;
    xb = ((xb % periodX) + periodX) % periodX;
  }
  const a = hash2(xa, y0, seed);
  const b = hash2(xb, y0, seed);
  const c = hash2(xa, y0 + 1, seed);
  const d = hash2(xb, y0 + 1, seed);
  return (a + (b - a) * ux + (c - a + (a - b - c + d) * ux) * uy) * 2 - 1;
}

/** Fractal value noise, roughly -1..1. */
export function fbm2(x: number, y: number, seed: number, octaves: number): number {
  let sum = 0;
  let amp = 0.5;
  let f = 1;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amp * noise2(x * f + o * 17.3, y * f - o * 9.1, seed + o * 101);
    norm += amp;
    amp *= 0.5;
    f *= 2.03;
  }
  return sum / norm;
}

/** Box blur of a periodic table, repeated; three passes are close to a Gaussian. */
export function blurPeriodic(src: Float64Array, halfWindow: number, passes: number): Float64Array {
  const n = src.length;
  let a = Float64Array.from(src);
  let b = new Float64Array(n);
  const w = 2 * halfWindow + 1;
  for (let p = 0; p < passes; p++) {
    let sum = 0;
    for (let k = -halfWindow; k <= halfWindow; k++) sum += a[((k % n) + n) % n]!;
    for (let i = 0; i < n; i++) {
      b[i] = sum / w;
      sum += a[(i + halfWindow + 1) % n]! - a[(((i - halfWindow) % n) + n) % n]!;
    }
    const t = a;
    a = b;
    b = t;
  }
  return a;
}
