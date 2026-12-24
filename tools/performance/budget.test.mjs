import { expect, it } from 'vitest';
import { compare } from './budget.mjs';

const profile = {
  version: 1, backend: 'webgpu', adapter: { vendor: 'intel', architecture: 'xe', name: 'Iris Xe', fallback: false },
  cpu: 'Example CPU', cores: 8, browser: 'Chrome 159', os: 'Windows 11',
  refreshHz: 60, cap: 0, instrumentation: 'frame-probe-v1',
  width: 1280, height: 720, internalWidth: 858, internalHeight: 482, scale: 0.67, dpr: 1,
  quality: 'low', map: 'city', workload: 'replay', route: 'route-1', camera: 'head',
};
function run(changes = {}) {
  const r = { valid: true, fps: 59.84, seconds: 40, p50: 16.7, p95: 16.8, p99: 17, over24: 0.27,
    gpu50: 14, gpu95: 16, cpu50: 7, sim50: 0.18, simPerSecond: 11, ...changes };
  const frames = Math.round(r.fps * r.seconds);
  return { maxMs: Math.max(33.4, r.p99), stallMs: 0, ...r, frames, seconds: frames / r.fps };
}
const build = (first, second = first) => ({ profile, runs: [run(first), run(second)] });
const slow = { fps: 46, p95: 33.3, p99: 33.4, over24: 30, gpu50: 20, gpu95: 23 };

it('allows refresh cadence rounding and ignores revisions outside the profile', () => {
  const result = compare({ ...build(), revision: 'a' }, { ...build(), revision: 'b' });
  expect(result).toMatchObject({ status: 'pass', target: { reference: true, candidate: true } });
});

it.each([
  ['fps', 60, 56.975],
  ['over24', 0.25, 2.26],
  ['gpu50', 8, 9.01],
  ['gpu50', 14, 15.41],
])('rechecks noisy reference %s in either order, including baseline recording', (key, fast, slow) => {
  for (const [x, y] of [[fast, slow], [slow, fast]]) {
    const reference = build({ [key]: x }, { [key]: y });
    for (const candidate of [reference, build({ [key]: fast })]) {
      const result = compare(reference, candidate);
      expect(result.status).toBe('inconclusive');
      expect(result.reasons.join(' ')).toContain('reference ' + key);
    }
  }
});

it('accepts exact reference spread limits and applies both GPU floors', () => {
  const a = build({ fps: 57, over24: 2.25, gpu50: 15.4 }, { fps: 60, over24: 0.25, gpu50: 14 });
  expect(compare(a, a).status).toBe('pass');
  const short = build({ gpu50: 8 }, { gpu50: 9 });
  expect(compare(short, short).status).toBe('pass');
});

it('retains a repeated failure alongside the noisy reference warning', () => {
  const result = compare(build({ fps: 60 }, { fps: 56 }), build(slow));
  expect(result.status).toBe('fail');
  expect(result.reasons.join(' ')).toContain('Failed fps');
  expect(result.reasons.join(' ')).toContain('Recheck reference fps');
});

it('keeps a stable slower machine eligible unless the absolute goal is required', () => {
  const a = build(slow);
  expect(compare(a, a)).toMatchObject({ status: 'pass', target: { reference: false, candidate: false } });
  expect(compare(a, a, { require60: true })).toMatchObject({ status: 'fail', require60: true });
  expect(compare(build(), build({ fps: 58.9 })).status).toBe('fail');
});

it('pairs by run index, keeping a single noisy result or mixed signals inconclusive', () => {
  expect(compare(build(), build({}, slow)).status).toBe('inconclusive');
  expect(compare(build(), build({ cpu50: 9 }, { gpu50: 17, gpu95: 19 })).status).toBe('inconclusive');
  const a = build({ cpu50: 6 }, { cpu50: 9 });
  expect(compare(a, build({ cpu50: 7 }, { cpu50: 10 })).status).toBe('fail');
});

it.each([
  ['fps', 43], ['over24', 32.1], ['p95', 37], ['gpu50', 21.1],
  ['gpu95', 25.5], ['cpu50', 7.8], ['sim50', 0.44], ['simPerSecond', 27],
])('flags a repeated %s regression independently of the absolute goal', (key, value) => {
  const candidate = { ...slow, [key]: value };
  if (key === 'p95') candidate.p99 = 38;
  const result = compare(build(slow), build(candidate));
  expect(result.status).toBe('fail');
  expect(result.reasons.join(' ')).toContain(key);
});

it('asks for another measurement for isolated cadence-boundary and p99 changes', () => {
  const a = build({ fps: 57, over24: 4.9, p99: 33.4 });
  const b = build({ fps: 57, over24: 5.1, p95: 33.3, p99: 33.4 });
  expect(compare(a, b).status).toBe('inconclusive');
  expect(compare(build(slow), build({ ...slow, p99: 50 })).status).toBe('inconclusive');
});

it('uses the measured cadence when p95 crosses one refresh interval at 120 Hz', () => {
  const fast = { fps: 114, p50: 8.33, p95: 8.33, p99: 16.67, maxMs: 16.67, over24: 0, gpu50: 6, gpu95: 7 };
  const display = { ...profile, refreshHz: 120 };
  const a = { ...build(fast), profile: display };
  const b = { ...build({ ...fast, p95: 16.67 }), profile: display };
  expect(compare(a, b).status).toBe('inconclusive');
  expect(compare(a, { ...build({ ...fast, p95: 12 }), profile: display }).status).toBe('fail');
});

it('reports long freezes even when FPS and p99 still meet the 60 FPS goal', () => {
  const frozen = build({ fps: 59.275, maxMs: 500, stallMs: 450 });
  const result = compare(build(), frozen, { require60: true });
  expect(result).toMatchObject({ status: 'inconclusive', target: { candidate: true } });
  expect(result.reasons.join(' ')).toContain('maxMs');
  expect(compare(frozen, frozen).status).toBe('inconclusive');
  expect(compare(build(), build({ ...slow, maxMs: 500, stallMs: 450 })).status).toBe('fail');
});

it('checks both single and accumulated stalls at the 100 ms increase threshold', () => {
  const a = build({ maxMs: 70, stallMs: 20 });
  expect(compare(a, build({ maxMs: 70, stallMs: 119 })).status).toBe('pass');
  const many = compare(a, build({ maxMs: 70, stallMs: 120 }, { maxMs: 70, stallMs: 20 }));
  expect(many.status).toBe('inconclusive');
  expect(many.reasons.join(' ')).toContain('stallMs');
  const spike = compare(build({ maxMs: 70, stallMs: 60 }), build({ maxMs: 170, stallMs: 120 }));
  expect(spike.status).toBe('inconclusive');
  expect(spike.reasons.join(' ')).toContain('maxMs');
});

it('distinguishes wholly unavailable optional counters from changing support', () => {
  const noGpu = build({ gpu50: null, gpu95: null });
  expect(compare(noGpu, noGpu)).toMatchObject({ status: 'pass', unmeasured: ['gpu50', 'gpu95'] });
  expect(compare(build(), noGpu).status).toBe('inconclusive');
});

it('rejects mismatched identities, workload changes and unsupported adapters', () => {
  for (const patch of [{ adapter: { ...profile.adapter, name: 'Other' } }, { route: 'other' }, { browser: 'other' },
    { cpu: 'Other CPU' }, { cores: 16 }, { os: 'Linux' }, { width: 1600 }, { internalHeight: 603 }, { dpr: 2 },
    { cap: 30 }, { camera: 'bumper' }, { quality: 'high' }, { workload: 'host' }, { map: 'yard' },
    { refreshHz: 120 }, { instrumentation: 'unprofiled' }]) {
    const result = compare(build(), { ...build(), profile: { ...profile, ...patch } });
    expect(result.status).toBe('inconclusive');
    expect(result.reasons[0]).toContain(Object.keys(patch)[0]);
  }
  for (const patch of [{ fallback: true }, { fallback: undefined }, { name: 'SwiftShader' }, { vendor: '' }]) {
    const a = { ...build(), profile: { ...profile, adapter: { ...profile.adapter, ...patch } } };
    expect(compare(a, a).status).toBe('inconclusive');
  }
  for (const patch of [{ refreshHz: 0 }, { refreshHz: 59.94 }, { cap: 72 }, { instrumentation: ' ' }]) {
    const a = { ...build(), profile: { ...profile, ...patch } };
    expect(compare(a, a).status).toBe('inconclusive');
  }
});

it('rejects incomplete, malformed or unequally timed runs', () => {
  expect(compare(build(), { profile, runs: [run()] }).status).toBe('inconclusive');
  expect(compare(build(), build({ seconds: 12 })).status).toBe('inconclusive');
  for (const patch of [{ valid: false }, { p95: NaN }, { over24: 101 }, { p99: 16 }, { frames: 12 }, { sim50: Infinity },
    { maxMs: 16.9 }, { maxMs: Infinity }, { maxMs: undefined }, { stallMs: -1 }, { stallMs: undefined }]) {
    const a = { profile, runs: [run(), { ...run(), ...patch }] };
    expect(compare(a, build()).status).toBe('inconclusive');
  }
});

it('detects undoing the measured 720p Low improvement even without CPU counters', () => {
  // Historical City intervals and raw GPU ranks, ed3ad9b and d2e4b29. Only the
  // matched metric pairs are replayed here. Never compare new hardware to these times.
  function sample(frames, seconds, p95, p99, late, gpu50, gpu95, maxMs, stallMs) {
    return { frames, seconds, fps: frames / seconds, valid: true, p50: 16.7, p95, p99, over24: late * 100 / frames,
      gpu50, gpu95, cpu50: null, sim50: null, simPerSecond: null, maxMs, stallMs };
  }
  const reference = { profile, runs: [
    sample(2394, 39.9831, 16.8, 17.0, 5, 13.959168, 16.252928, 33.4, 0),
    sample(2391, 39.9831, 16.8, 17.1, 8, 13.959168, 16.711680, 33.4, 0),
  ] };
  const previous = { profile, runs: [
    sample(2205, 39.9832, 33.3, 33.4, 194, 16.318464, 18.284544, 34.6, 0),
    sample(2087, 39.9831, 33.4, 33.4, 310, 16.973824, 21.102592, 66.6, 16.6),
  ] };
  expect(compare(reference, reference, { require60: true }).status).toBe('pass');
  const r = compare(reference, previous);
  expect(r).toMatchObject({ status: 'fail', target: { reference: true, candidate: false } });
  for (const key of ['fps', 'over24', 'gpu50']) expect(r.reasons.join(' ')).toContain('Failed ' + key);
});

it('requires a full run even when both builds used the same truncated or extended window', () => {
  for (const seconds of [39.5, 40.1]) {
    const a = build({ fps: 60, seconds });
    expect(compare(a, a).status).toBe('pass');
  }
  for (const seconds of [39.4, 40.2]) {
    const a = build({ fps: 60, seconds });
    expect(compare(a, a).status).toBe('inconclusive');
  }
  const tooFew = build({ fps: 99 / 40 });
  expect(compare(tooFew, tooFew).status).toBe('inconclusive');
});
