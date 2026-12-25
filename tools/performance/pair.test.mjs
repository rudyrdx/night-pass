import { describe, expect, it } from 'vitest';
import { difference } from './frames.mjs';
import { compareBlocks, spread } from './pair.mjs';
import { byPass, intervals, nameOf } from './profile.mjs';

const pass = (stage, name, from, ms, mip = 0) => ({ stage, name, from, ms, mip, width: 1, height: 1 });
/** A frame whose scene costs `scene` ms and whose blur costs `blur`. */
const frame = (scene, blur, target = 'A') => ({
  cpu: 3, render: 2, sim: 0.1, passes: [pass('scene', 'output', 0, scene), pass('upscale', 'Upscale ' + target, scene, 1), pass('effects', 'blur', scene + 1, blur)],
});
const blocks = (a, b, n = 24) => Array.from({ length: n }, (_, k) => ({
  a: Array.from({ length: 10 }, (_, i) => a(k * 10 + i)), b: Array.from({ length: 10 }, (_, i) => b(k * 10 + i)),
}));
const wave = (i) => Math.sin(i * 1.7) * 0.05;

describe('the comparison of two builds', () => {
  it('finds a small saving under a cost that changes with the road', () => {
    const road = (i) => 5 + Math.sin(i / 20);
    const rows = compareBlocks(blocks((i) => frame(road(i) + wave(i), 2), (i) => frame(road(i) + wave(i + 3), 1.9)));
    const by = (name) => rows.find((r) => r.name === name);
    expect(by('card: effects / blur')).toMatchObject({ verdict: 'faster' });
    expect(by('card: effects / blur').middle).toBeCloseTo(-0.1, 6);
    expect(by('card: scene / output').verdict).toBe('no measurable difference');
    expect(by('processor: draw call').verdict).toBe('no measurable difference');
  });

  it('counts a pass that only one build has', () => {
    const without = (i) => { const f = frame(5 + wave(i), 1); f.passes.pop(); return f; };
    const row = compareBlocks(blocks((i) => frame(5 + wave(i), 1), without)).find((r) => r.name === 'card: effects / blur');
    expect(row).toMatchObject({ before: 1, after: 0, middle: -1, verdict: 'faster' });
  });

  it('gives a range around the middle, the same every time', () => {
    const d = Array.from({ length: 40 }, (_, i) => -0.2 + wave(i));
    const s = spread(d);
    expect(s.low).toBeLessThanOrEqual(s.middle);
    expect(s.high).toBeGreaterThanOrEqual(s.middle);
    expect(s.high).toBeLessThan(0);
    expect(spread(d)).toEqual(s);
  });
});

describe('the numbers of one frame', () => {
  it('counts two targets that take turns as one pass', () => {
    expect(nameOf(pass('upscale', 'Upscale B', 0, 1))).toBe(nameOf(pass('upscale', 'Upscale A', 0, 1)));
    expect(nameOf(pass('reflections', 'Road trace A 0', 0, 1))).toBe('reflections / Road trace');
    expect(nameOf(pass('effects', 'post / light 1/4', 0, 1, 2))).toBe('effects / post / light 1/4 (smaller levels)');
  });

  it('takes the whole frame from the first pass to the end of the last', () => {
    const f = { passes: [pass('scene', 'output', 0, 5), pass('finish', 'canvas', 6, 1)] };
    expect(byPass(f)).toEqual({ 'scene / output': 5, 'finish / canvas': 1, total: 7, 'between the passes': 1 });
  });

  it('reads intervals from the times at which frames were drawn', () => {
    const rows = [0, 10, 20, 40, 50].map((t, i) => [i * 2, t, 3, 2, 0.1]);
    expect(intervals(rows)).toMatchObject({ frames: 4, fps: 80, p50: 10, max: 20, over60: 25 });
  });
});

it('says how far two pictures are apart', () => {
  expect(difference(Buffer.from([1, 2, 3, 4]), Buffer.from([1, 2, 3, 4]))).toEqual({ channels: 0, share: 0, most: 0, mean: 0 });
  expect(difference(Buffer.from([1, 2, 3, 4]), Buffer.from([1, 5, 3, 3]))).toEqual({ channels: 2, share: 0.5, most: 3, mean: 1 });
});
