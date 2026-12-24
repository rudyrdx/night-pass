import { expect, it } from 'vitest';
import { summarize } from './metrics.mjs';

it('uses elapsed timeline time, strict thresholds and nearest ranks, excluding the first CPU row', () => {
  const frames = [[4, 100, 999, 999]];
  for (let i = 1; i <= 100; i++) frames.push([4 + i / 100, frames.at(-1)[1] + i, 101 - i, i / 100]);
  const stats = summarize({ frames, gpu: [] });
  expect(stats.simPerSecond).toBeCloseTo(50.5, 10);
  expect(stats).toMatchObject({
    frames: 100, seconds: 5.05, fps: 100 / 5.05, p50: 50, p95: 95, p99: 99, over24: 76,
    maxMs: 100, stallMs: 1275, cpu50: 50, sim50: 0.5, gpu50: null, gpu95: null, gpuSamples: 0,
  });
});

it('allows successive draws on the same tick and preserves fractional milliseconds', () => {
  const frames = [[4, 1, 0, 0], [4, 6.125, 0.0625, 0], [4.01, 12, 1, 1]];
  expect(summarize({ frames, gpu: [] })).toMatchObject({ p50: 5.125, p95: 5.875, cpu50: 0.0625, sim50: 0 });
});

const rows = n => Array.from({ length: n + 1 }, (_, i) => [4 + 40 * i / n, i * 20, 1, 0.1]);
const samples = Array.from({ length: 100 }, (_, i) => [4 + i * 0.4, (i + 1) / 8]).reverse();

it('accepts out-of-order GPU completions at the coverage boundary', () => {
  expect(summarize({ frames: rows(1200), gpu: samples })).toMatchObject({
    gpu50: 50 / 8, gpu95: 95 / 8, gpuSamples: 100,
  });
});

it('keeps the GPU count but withholds both ranks for small, sparse or clustered samples', () => {
  for (const [n, gpu] of [[600, samples.slice(1)], [1201, samples], [600, samples.map(([t, ms]) => [4 + t / 2, ms])]]) {
    expect(summarize({ frames: rows(n), gpu })).toMatchObject({ gpu50: null, gpu95: null, gpuSamples: gpu.length });
  }
});

it('rejects malformed rows, negative durations and non-monotonic frame clocks', () => {
  const start = [5, 10, 1, 1];
  expect(() => summarize({ frames: [start], gpu: [] })).toThrow();
  for (const bad of [[6, 12, 1], [6, 12, -1, 0], [6, 12, 0, NaN], [4, 12, 1, 1], [6, 10, 1, 1], [6, 9, 1, 1]]) {
    expect(() => summarize({ frames: [start, bad], gpu: [] })).toThrow();
  }
  for (const bad of [[5], [5, 0], [5, Infinity], [NaN, 10], [5, '2']]) {
    expect(() => summarize({ frames: rows(2), gpu: [bad] })).toThrow();
  }
});
