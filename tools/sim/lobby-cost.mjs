// Bounded local CPU sample. From the root: node --import tsx tools/sim/lobby-cost.mjs
// No rendering, sockets, disk writes or worker pool. One tick advances the entire group.
import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';
import { SIM_HZ, SIM_DT } from '../../src/core/types.ts';
import { createCityTrack } from '../../src/track-city/index.ts';
import { createVehicleSim } from '../../src/sim/index.ts';
import { DriftScore, Progress } from '../../src/game/drift.ts';
import { LapTimer } from '../../src/game/timing.ts';
import { hashState } from '../../src/game/maths.ts';
import { keys, finite, slideAngle } from '../../tests/sim/probe.ts';

const track = createCityTrack();
const ticks = 3 * SIM_HZ;
const target = SIM_DT * 1000;
const deadline = performance.now() + 30000;
const reference = new Map();

function driver(i) {
  const sim = createVehicleSim(track, { assists: { drive: 'arcade' } });
  const s = track.startS - 5 - 3 * i;
  sim.reset({ s, d: 0, speed: 20 });
  const timer = new LapTimer(track);
  timer.place(s);
  const progress = new Progress();
  progress.start(timer.distance);
  const score = new DriftScore();
  const controls = keys();
  controls.throttle = 1;
  const events = [];
  let hits = 0;
  let peak = 0;
  return {
    step(n) {
      controls.steer = n < 60 ? 1 : 0;
      controls.handbrake = n >= 18 && n < 42 ? 1 : 0;
      sim.step(controls);
      const v = sim.state;
      sim.drainEvents(events);
      const hit = events.some(e => e.type === 'impact');
      if (hit) hits++;
      events.length = 0;
      timer.step(v.s, SIM_DT);
      const way = Math.hypot(v.velocity[0], v.velocity[2]) * SIM_DT;
      score.step(v, progress.reach(timer.distance, way), hit || v.scrape > 0, SIM_DT);
      peak = Math.max(peak, Math.abs(slideAngle(sim)));
    },
    result() {
      assert.ok(finite(sim));
      const hash = hashState(sim.state);
      if (reference.has(i)) assert.equal(hash, reference.get(i), 'end state changed for driver ' + i);
      reference.set(i, hash);
      return { hash, impactTicks: hits, peakDeg: Math.round(peak * 180 / Math.PI) };
    },
  };
}

async function sample(count) {
  const cars = Array.from({ length: count }, (_, i) => driver(i));
  const ms = [];
  for (let n = 0; n < ticks; n++) {
    if (n % 12 === 0) await pause(25);
    const start = performance.now();
    if (start > deadline) throw Error('Time limit reached');
    for (const car of cars) car.step(n);
    ms.push(performance.now() - start);
  }
  return { ms, cars: cars.map(c => c.result()) };
}

await sample(4);
const results = [];
for (const count of [1, 2, 4, 8, 8, 4, 2, 1]) {
  const run = await sample(count);
  results.push(run);
  const sorted = [...run.ms].sort((a, b) => a - b);
  const p = fraction => sorted[Math.ceil(fraction * sorted.length) - 1].toFixed(3);
  console.error(count, 'cars | ms per group tick: p50', p(.5), 'p95', p(.95), 'p99', p(.99),
    'max', p(1), 'over budget', sorted.filter(x => x > target).length);
}
console.log(JSON.stringify({ hz: SIM_HZ, node: process.version, results }));
