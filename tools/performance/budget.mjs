import { isDeepStrictEqual } from 'node:util';

// Two runs per build, in chronological order: A1/B1, then B2/A2. Run order
// and stable thermals are the caller's responsibility. This is a repeatability
// check, not a confidence interval or a measurement of physical display time.
const meets60 = r => r.fps >= 59 && r.p95 <= 17.5 && r.over24 <= 1;
const positive = n => Number.isFinite(n) && n > 0;
const identified = s => typeof s === 'string' && s.trim() && !/^(unknown|n\/a|unavailable)$/i.test(s.trim());
const optional = ['gpu50', 'gpu95', 'cpu50', 'sim50', 'simPerSecond'];

function supported(p) {
  const a = p?.adapter;
  return p?.version === 1 && p.backend === 'webgpu' && a?.fallback === false &&
    [a.vendor, a.architecture, a.name, p.cpu, p.os, p.browser, p.quality, p.map, p.workload, p.route, p.camera, p.instrumentation].every(identified) &&
    !/swiftshader|llvmpipe|software|basic render|\bwarp\b/i.test([a.vendor, a.architecture, a.name].join(' ')) &&
    p.cap === 0 && [p.refreshHz, p.cores, p.width, p.height, p.internalWidth, p.internalHeight].every(n => Number.isInteger(n) && n > 0) &&
    positive(p.scale) && positive(p.dpr);
}

function complete(r) {
  return r?.valid === true && Number.isInteger(r.frames) && r.frames >= 100 &&
    r.seconds >= 39.5 && r.seconds <= 40.1 &&
    [r.seconds, r.fps, r.p50, r.p95, r.p99].every(positive) &&
    Math.abs(r.seconds * r.fps - r.frames) < 0.01 && r.p50 <= r.p95 && r.p95 <= r.p99 &&
    Number.isFinite(r.maxMs) && r.maxMs >= r.p99 && Number.isFinite(r.stallMs) && r.stallMs >= 0 &&
    Number.isFinite(r.over24) && r.over24 >= 0 && r.over24 <= 100 &&
    optional.every(k => r[k] === null || (Number.isFinite(r[k]) && r[k] >= 0)) &&
    ((r.gpu50 === null && r.gpu95 === null) ||
      (positive(r.gpu50) && r.gpu50 <= r.gpu95));
}

// Both the absolute (ms) and relative floors must be exceeded. A single
// outlier pair or a p99 change alone merits another run, not a hard failure.
const slower = (ms, ratio) => (a, b) => b > a + Math.max(ms, a * ratio);
const fpsDrop = (a, b) => b < 0.95 * a;
const moreLateFrames = (a, b) => b > a + 2; // percentage points
const limits = [
  ['fps', fpsDrop],
  ['over24', moreLateFrames],
  ['p95', slower(1, 0.10)],
  ['p99', slower(2, 0.20)],
  ['gpu50', slower(0.5, 0.05)],
  ['gpu95', slower(1, 0.10)],
  ['cpu50', slower(0.75, 0.10)],
  ['sim50', slower(0.25, 0.20)],
  // Above 240 Hz a majority of draws can contain no 120 Hz tick. Keep an equivalent
  // whole-second guard (0.25 ms × 60) independent of batching and display cadence.
  ['simPerSecond', slower(15, 0.20)],
];
function cadence(ms, hz) {
  const intervals = Math.round(ms * hz / 1000);
  return intervals >= 1 && Math.abs(ms - intervals * 1000 / hz) <= 1;
}

export function compare(reference, candidate, { require60 = false } = {}) {
  const target = { reference: false, candidate: false };
  const reasons = [], unmeasured = [];
  const result = { status: 'inconclusive', target, require60, reasons, unmeasured };
  const reject = reason => ({ ...result, reasons: [reason] });
  const a = reference?.profile, b = candidate?.profile;
  if (!isDeepStrictEqual(a, b)) {
    const keys = new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})]);
    const changed = [...keys].filter(k => !isDeepStrictEqual(a?.[k], b?.[k]));
    return reject('Profile mismatch in ' + (changed.join(', ') || 'profile structure'));
  }
  if (!supported(a)) return reject('Expected identified WebGPU hardware, uncapped rendering, nominal refresh rate and instrumentation mode.');
  for (const [name, input] of [['reference', reference], ['candidate', candidate]]) {
    if (!Array.isArray(input.runs) || input.runs.length !== 2 || !input.runs.every(complete)) {
      return reject('Expected two valid 39.5–40.1 second ' + name + ' runs with at least 100 frames and consistent timings.');
    }
    target[name] = input.runs.every(meets60);
  }
  const runs = [...reference.runs, ...candidate.runs];
  const seconds = runs.map(r => r.seconds);
  // Allow up to two boundary intervals on either side of the requested window.
  if (Math.max(...seconds) - Math.min(...seconds) > 4 * Math.max(...runs.map(r => r.p99)) / 1000) {
    return reject('Run durations differ beyond the frame boundary allowance.');
  }
  let failed = false;
  const pairs = reference.runs.map((r, i) => [r, candidate.runs[i]]);
  function flag(metric, hits, advisory = false) {
    if (!hits.length) return;
    const repeated = hits.length === 2 && !advisory;
    failed ||= repeated;
    reasons.push((repeated ? 'Failed' : 'Recheck') + ' ' + metric + ' in ' + hits.join(', '));
  }
  function hitsFor(key, exceeds) {
    return pairs.flatMap(([r, c], i) => exceeds(r[key], c[key])
      ? ['pair ' + (i + 1) + ' (' + r[key].toFixed(3) + ' → ' + c[key].toFixed(3) + ')'] : []);
  }
  for (const [key, exceeds] of limits) {
    const missing = runs.filter(r => r[key] === null).length;
    if (missing && missing !== 4) return reject('Inconsistent timing availability for ' + key);
    if (missing) {
      unmeasured.push(key);
      continue;
    }
    // A handful of intervals can move a percentile across a display cadence boundary.
    const quantized = key === 'p95' && runs.every(r => cadence(r.p95, a.refreshHz));
    flag(key, hitsFor(key, exceeds), key === 'p99' || quantized);
  }
  // Recording compares A with itself, so the usual pair checks cannot detect a noisy
  // reference. Check both directions to measure from the faster of A1 and A2.
  // A noisy reference cannot earn a pass, but keep independent repeated failures.
  const [a1, a2] = reference.runs;
  function checkSpread(key, exceeds) {
    const x = a1[key], y = a2[key];
    if (x !== null && (exceeds(x, y) || exceeds(y, x))) {
      flag('reference ' + key, ['A1 (' + x.toFixed(3) + ') vs A2 (' + y.toFixed(3) + ')'], true);
    }
  }
  checkSpread('fps', fpsDrop);
  checkSpread('over24', moreLateFrames);
  checkSpread('gpu50', slower(1, 0.10));

  // Rare freezes can disappear below p99. stallMs sums only the excess over 50 ms per interval.
  const repeatedFreeze = candidate.runs.every(r => r.maxMs >= 250);
  flag('maxMs', hitsFor('maxMs', (r, c) => repeatedFreeze || c >= r + 100), true);
  flag('stallMs', hitsFor('stallMs', (r, c) => c >= r + 100), true);
  flag(require60 ? 'required 60 FPS goal' : 'previously met 60 FPS goal',
    pairs.flatMap(([r, c], i) => (require60 || meets60(r)) && !meets60(c) ? ['pair ' + (i + 1)] : []));
  result.status = failed ? 'fail' : reasons.length ? 'inconclusive' : 'pass';
  return result;
}
