/** Seeded one-dimensional noise. The same seed and position always give the same value. */

function lattice(i: number, seed: number): number {
  let h = Math.imul(i | 0, 0x27d4eb2d) ^ Math.imul(seed | 0, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 2147483647.5 - 1;
}

/** Smooth noise in -1..1 with one independent value per unit of `x`. */
export function noise(x: number, seed: number): number {
  const i = Math.floor(x);
  const t = x - i;
  const u = t * t * t * (t * (t * 6 - 15) + 10);
  const a = lattice(i, seed);
  return a + (lattice(i + 1, seed) - a) * u;
}

/** Noise without its slow part, in -1..1: it shivers and never drifts. */
export function shiver(x: number, seed: number): number {
  return 0.5 * (noise(x, seed) - noise(x + 1, seed));
}
