const numeric = (a, b) => a - b;
const rank = (sorted, percent) => sorted[Math.ceil(sorted.length * percent / 100) - 1];

function check(row, width, label) {
  if (!Array.isArray(row) || row.length !== width) throw new TypeError('Malformed ' + label + ' row');
  for (const value of row) {
    if (!Number.isFinite(value) || value < 0) throw new RangeError('Invalid ' + label + ' timing');
  }
}

// The caller selects the vehicle-time window for both streams. Frame cadence comes from
// the browser timeline, which keeps advancing when the fixed-step clock drops time.
export function summarize({ frames, gpu }) {
  if (!Array.isArray(frames) || frames.length < 2 || !Array.isArray(gpu)) {
    throw new TypeError('Expected at least two frame rows and a GPU sample array');
  }
  const intervals = [], cpu = [], sim = [];
  let late = 0, stallMs = 0;
  for (const [i, row] of frames.entries()) {
    check(row, 4, 'frame');
    if (!i) continue; // Work on the first row started before the first measured interval.
    const [vehicle, time, renderMs, stepsMs] = row;
    const [previousVehicle, previousTime] = frames[i - 1];
    // A display faster than the 120 Hz simulation can draw the same vehicle tick twice.
    if (vehicle < previousVehicle || time <= previousTime) throw new RangeError('Non-monotonic frame timestamps');
    const ms = time - previousTime;
    intervals.push(ms);
    cpu.push(renderMs);
    sim.push(stepsMs);
    if (ms > 24) late++;
    stallMs += Math.max(0, ms - 50);
  }
  const n = intervals.length;
  const seconds = (frames.at(-1)[1] - frames[0][1]) / 1000;
  const fps = n / seconds;
  if (!Number.isFinite(fps)) throw new RangeError('Invalid frame duration');
  intervals.sort(numeric);
  cpu.sort(numeric);
  sim.sort(numeric);

  // GpuClock tries every sixth draw. Require 100 raw samples, at least half that cadence
  // and at least 10% of all samples in each quarter to catch long gaps in asynchronous reads.
  const start = frames[0][0], span = frames.at(-1)[0] - start;
  const simPerSecond = span > 0 ? sim.reduce((a, b) => a + b, 0) / span : null;
  const quarters = [0, 0, 0, 0];
  const times = [];
  for (const row of gpu) {
    check(row, 2, 'GPU');
    const [vehicle, ms] = row;
    if (ms === 0) throw new RangeError('Expected positive GPU time');
    times.push(ms);
    if (span > 0 && vehicle >= start && vehicle <= frames.at(-1)[0]) {
      quarters[Math.min(3, Math.floor((vehicle - start) / span * 4))]++;
    }
  }
  const covered = times.length >= 100 && times.length * 12 >= n && quarters.every(k => k * 10 >= times.length);
  if (covered) times.sort(numeric);
  return {
    frames: n, seconds, fps, p50: rank(intervals, 50), p95: rank(intervals, 95), p99: rank(intervals, 99),
    over24: late * 100 / n, maxMs: intervals.at(-1), stallMs, cpu50: rank(cpu, 50), sim50: rank(sim, 50),
    simPerSecond, gpu50: covered ? rank(times, 50) : null, gpu95: covered ? rank(times, 95) : null, gpuSamples: times.length,
  };
}
