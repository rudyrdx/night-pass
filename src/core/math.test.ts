import { describe, expect, it } from 'vitest';
import { hypot2 } from './math';

describe('hypot2', () => {
  it('gives what Math.hypot gives, to the last bit', () => {
    let seed = 9;
    const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
    // Lengths from a micrometre to a thousand kilometres, either sign, and one side much shorter than the other.
    const some = () => (random() - 0.5) * 10 ** (random() * 12 - 6);
    let wrong = 0;
    for (let i = 0; i < 200_000; i++) {
      const x = some();
      const y = some();
      if (hypot2(x, y) !== Math.hypot(x, y)) wrong++;
    }
    for (const x of [0, -0, 1, -1, 3, 5e-324, 1e308]) for (const y of [0, -0, 1, -4, 5e-324, 1e308]) if (!Object.is(hypot2(x, y), Math.hypot(x, y))) wrong++;
    expect(wrong).toBe(0);
  });
});
