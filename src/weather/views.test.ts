import { describe, expect, it } from 'vitest';
import { layOut, OUTSIDE_LAST, SOURCES_LAST } from './views';

/** Pictures from a phone to a very wide screen, odd sizes, and next to nothing. */
const SIZES = [[1280, 720], [1920, 1080], [1366, 768], [931, 577], [512, 768], [3440, 1440], [7680, 4320], [390, 844], [16, 10], [4, 4]] as const;

describe('where the small views lie', () => {
  it('has the sizes a chain of mip levels has, from a quarter of the picture down', () => {
    for (const [w, h] of SIZES) {
      const { outside, sources } = layOut(w >> 1, h >> 1);
      for (let n = 1; n <= OUTSIDE_LAST; n++) {
        expect([outside[n]!.size.x, outside[n]!.size.y], `${w} x ${h}, level ${n}`).toEqual([Math.max(1, w >> 1 >> n), Math.max(1, h >> 1 >> n)]);
      }
      expect(sources.slice(1).map((l) => [l.size.x, l.size.y])).toEqual([[256, 128], [128, 64], [64, 32], [32, 16], [16, 8], [8, 4], [4, 2]]);
    }
  });

  it('gives every level a place of its own inside the picture', () => {
    for (const [w, h] of SIZES) {
      const l = layOut(w >> 1, h >> 1);
      for (const [size, levels] of [[l.near, [l.outside[1]!, l.sources[1]!]], [l.far, [...l.outside.slice(2), ...l.sources.slice(2)]]] as const) {
        const taken = new Uint8Array(size[0] * size[1]);
        let texels = 0;
        for (const { size: s, origin: o } of levels) {
          expect(o.x + s.x, `${w} x ${h}`).toBeLessThanOrEqual(size[0]);
          expect(o.y + s.y, `${w} x ${h}`).toBeLessThanOrEqual(size[1]);
          for (let y = o.y; y < o.y + s.y; y++) taken.fill(1, y * size[0] + o.x, y * size[0] + o.x + s.x);
          texels += s.x * s.y;
        }
        // As many texels taken as the levels have: none lies on another.
        expect(taken.reduce((a, b) => a + b, 0), `${w} x ${h}`).toBe(texels);
      }
    }
  });

  it('has as many levels as the glass and the glare read', () => {
    expect(OUTSIDE_LAST).toBe(4);
    expect(SOURCES_LAST).toBe(7);
  });
});
