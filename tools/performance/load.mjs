import os from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';

// These are system-wide resource limits for the local test harness. Reaching a limit
// invalidates a trial, independently of any verdict about the game's performance.
function counters() {
  return os.cpus().reduce(([a, b], core) =>
    [a + core.times.idle, b + Object.values(core.times).reduce((x, y) => x + y, 0)], [0, 0]);
}

export function monitor() {
  let previous = counters();
  return () => {
    const [idle, total] = counters();
    const load = 100 * (1 - (idle - previous[0]) / (total - previous[1]));
    previous = [idle, total];
    return { load, freeGiB: os.freemem() / 2 ** 30 };
  };
}

export async function quiet(take = monitor(), wait = sleep) {
  let calm = 0;
  for (let i = 0; i < 10; i++) {
    await wait(3000);
    const sample = take();
    calm = sample.load >= 0 && sample.load <= 30 && sample.freeGiB >= 4 ? calm + 1 : 0;
    if (calm >= 3) return sample;
  }
  throw Error('No quiet nine-second window. System busy or low on memory.');
}

export function loadGuard() {
  let busy = 0;
  return ({ load, freeGiB }) => {
    busy = load > 74 ? busy + 1 : 0;
    return !Number.isFinite(load) || load < 0 || !Number.isFinite(freeGiB) ||
      freeGiB < 3.6 || load >= 90 || busy >= 2;
  };
}
