import { describe, expect, it } from 'vitest';
import { DEFAULT_GLASS, paneRects } from './glass';
import { hashOf, pairs, PAIRS, slopesAt } from './noise';
import { REACH } from './windscreen';

// The numbers written out here come from the shader three generated before the tables, run in 32-bit floats.

describe('the smooth noise in the film on the glass', () => {
  it('has the values that hash() of three/tsl works out', () => {
    expect([0, 1, 2, 77, 1023].map(hashOf)).toEqual([
      0.030199997127056122, 0.6591631174087524, 0.47849729657173157, 0.5107753276824951, 0.1320314258337021,
    ]);
    // Whole numbers below zero become zero on the card.
    expect(hashOf(-3)).toBe(hashOf(0));
  });

  it('pairs every value with the next one, and has one pair for all numbers below zero', () => {
    const p = pairs();
    expect(p).toHaveLength(PAIRS * 2);
    expect([p[0], p[1]]).toEqual([hashOf(0), hashOf(0)]);
    let wrong = 0;
    for (let k = 1; k < PAIRS; k++) if (p[k * 2] !== hashOf(k - 1) || p[k * 2 + 1] !== hashOf(k)) wrong++;
    expect(wrong).toBe(0);
  });

  it('has room for the finest pattern at the end of the longest wiper and at the end of a side window', () => {
    const longest = Math.max(...DEFAULT_GLASS.wipers.map((w) => w.outer)) + REACH.pastTip;
    expect(longest * 850).toBeLessThan(PAIRS - 2);
    const widest = Math.max(...paneRects(DEFAULT_GLASS).map((r) => r.a1));
    expect((widest + 2) * 120 + 1).toBeLessThan(PAIRS - 2);
  });
});

describe('the crumpled film and the torn sheet', () => {
  /** What the shader makes of the slopes at the four corners round a point. */
  const slice = (x: number, y: number, z: number): number[] => {
    const [i, j] = [Math.floor(x), Math.floor(y)];
    const fade = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10);
    const [u, v] = [fade(x - i), fade(y - j)];
    const corner = (a: number, b: number, part: number): number => {
      const s = slopesAt(i + a, j + b, z);
      return s[part * 2]! * (x - i - a) + s[part * 2 + 1]! * (y - j - b);
    };
    const along = (b: number, part: number): number => corner(0, b, part) * (1 - u) + corner(1, b, part) * u;
    return [0, 1, 2].map((part) => 0.982 * (along(0, part) * (1 - v) + along(1, part) * v));
  };

  it('are the slices of mx_noise_vec3() at whole depths', () => {
    for (const [x, y, z, ...want] of [
      [-148.6, -3.3, 5, 0.052151210606098175, 0.3094829022884369, -0.35130536556243896],
      [0.25, 0.75, 5, -0.06134877726435661, -0.006998525466769934, 0.3725654184818268],
      [347.4, 125.1, 5, 0.293156236410141, 0.25864866375923157, 0.18450681865215302],
      [-34.5, -255.7, 3, 0.3015517294406891, 0.5320950746536255, -0.4829920828342438],
      [12.125, -100.5, 3, 0.17427293956279755, 0.43356582522392273, -0.2940673232078552],
      [-9.9, 1.2, 9, -0.23124326765537262, -0.18453934788703918, -0.14540676772594452],
      [3.4, -204.3, 9, -0.20107021927833557, 0.6135475635528564, -0.4131709039211273],
    ] as const) {
      slice(x, y, z).forEach((got, part) => expect(got, `part ${part} at ${x}, ${y}, ${z}`).toBeCloseTo(want[part]!, 4));
    }
  });

  it('have slopes of -1, 0 and 1 only, so that the small numbers of the table hold them exactly', () => {
    const seen = new Set<number>();
    for (let y = -40; y < 40; y++) for (let x = -40; x < 40; x++) for (const s of slopesAt(x, y, 5)) seen.add(s);
    expect([...seen].sort()).toEqual([-1, 0, 1]);
  });
});
