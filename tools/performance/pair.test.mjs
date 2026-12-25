import { describe, expect, it } from 'vitest';
import { difference, judge } from './frames.mjs';
import { compareBlocks, spread } from './pair.mjs';
import { inside } from './processor.mjs';
import { byPass, intervals, nameOf } from './profile.mjs';
import { steady, untilTurn } from './stand.mjs';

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

  it('keeps the see-through half of the scene apart from the solid one', () => {
    const f = { passes: [pass('scene', 'output', 0, 5), pass('scene', 'output', 5, 2), pass('effects', 'light', 7, 1, 1), pass('effects', 'light', 8, 1, 2)] };
    expect(byPass(f)).toMatchObject({ 'scene / output': 5, 'scene / output, second pass': 2, 'effects / light (smaller levels)': 2 });
  });

  it('takes the whole frame from the end of the last one to its own end', () => {
    const f = { lead: 0.5, passes: [pass('scene', 'output', 0, 5), pass('finish', 'canvas', 6, 1)] };
    expect(byPass(f)).toEqual({ 'scene / output': 5, 'finish / canvas': 1, total: 7.5, 'between the passes': 1, 'before the first pass': 0.5 });
  });

  it('reads intervals from the times at which frames were drawn', () => {
    const rows = [0, 10, 20, 40, 50].map((t, i) => [i * 2, t, 3, 2, 0.1]);
    expect(intervals(rows)).toMatchObject({ frames: 4, fps: 80, p50: 10, max: 20, over60: 25 });
  });
});

it('says how far two pictures are apart', () => {
  expect(difference(Buffer.from([1, 2, 3, 4]), Buffer.from([1, 2, 3, 4]))).toEqual({ channels: 0, share: 0, most: 0, mean: 0, brighter: 0.5 });
  expect(difference(Buffer.from([1, 2, 3, 4]), Buffer.from([1, 5, 3, 3]))).toEqual({ channels: 2, share: 0.5, most: 3, mean: 1, brighter: 0.5 });
});

it('leaves out what ran while the clocks moved, or at another clock', () => {
  const card = Array.from({ length: 20 }, (_, i) => ({ t: i * 1000, clock: i > 12 ? 1506 : 708, memClock: i > 12 ? 3802 : 810 }));
  const pieces = [1, 3, 5, 7, 11, 16].map((s) => ({ t0: s * 1000, t1: s * 1000 + 800 }));
  const { kept, left } = steady(card, pieces);
  expect(kept.map((p) => p.t0 / 1000)).toEqual([1, 3, 5, 7]);
  expect(left).toBe(2);
});

it('waits for its turn of the hour', () => {
  const at = (text) => new Date(`2026-12-25T${text}`);
  expect(untilTurn('30-55', at('06:30:00'))).toBe(0);
  expect(untilTurn('30-55', at('06:54:59'))).toBe(0);
  expect(untilTurn('30-55', at('06:55:00'))).toBe(35);
  expect(untilTurn('30-55', at('07:10:30'))).toBe(19.5);
  expect(untilTurn(undefined, at('07:10:30'))).toBe(0);
});

it('judges a picture by what the build does to itself', () => {
  const of = (different, channels, most) => ({ different, most, worst: different ? { channels } : null });
  expect(judge({ b: of(0), again: of(9, 50, 1) })).toBe('identical');
  expect(judge({ b: of(80, 90, 1), again: of(80, 50, 1) })).toBe('as equal as the build is to itself');
  expect(judge({ b: of(80, 900, 1), again: of(80, 50, 1) })).toBe('one level apart at most');
  expect(judge({ b: of(1, 3, 1), again: of(0) })).toBe('one level apart at most');
  expect(judge({ b: of(80, 90, 3), again: of(80, 50, 1) })).toBe('different');
});

it('gives each event only the time that no smaller event inside it has', () => {
  const x = (name, ts, dur) => ({ ph: 'X', pid: 1, tid: 2, cat: 'gpu', name, ts, dur });
  const trace = { traceEvents: [{ name: 'thread_name', pid: 1, tid: 2, args: { name: 'CrGpuMain' } }, x('task', 0, 10000), x('submit', 1000, 4000), x('draw', 2000, 1000), x('task', 20000, 5000), { ...x('elsewhere', 0, 9000), tid: 3 }] };
  expect(inside(trace, 'CrGpuMain').map((r) => [r.name, r.ms, r.times])).toEqual([['task', 11, 2], ['submit', 3, 1], ['draw', 1, 1]]);
});
