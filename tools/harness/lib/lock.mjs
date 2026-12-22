// One benchmark at a time on this machine. The lock lives in the OS temp folder,
// so it also holds between copies of the repository.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sleep } from './cli.mjs';

export const LOCK = path.join(os.tmpdir(), 'night-pass-benchmark.lock');

const alive = (pid) => {
  try {
    process.kill(pid, 0); // signal 0 only asks whether it exists
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
};

/** The benchmark that is running now, or null. Clears a lock whose owner has died. */
export function currentHolder() {
  let info = null;
  try {
    info = JSON.parse(fs.readFileSync(LOCK, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return null;
  }
  if (info && alive(info.pid) && Date.now() < info.expires) return info;
  const age = Date.now() - (fs.statSync(LOCK, { throwIfNoEntry: false })?.mtimeMs ?? 0);
  if (!info && age < 2000) return { pid: 0, what: 'starting' }; // being written this instant
  fs.rmSync(LOCK, { force: true });
  return null;
}

/** Returns a release function, or null if another benchmark holds the lock. */
export function acquire(what, maxMs) {
  if (currentHolder()) return null;
  try {
    fs.writeFileSync(LOCK, JSON.stringify({ pid: process.pid, what, started: new Date().toISOString(), expires: Date.now() + maxMs }), { flag: 'wx' });
  } catch (e) {
    if (e.code === 'EEXIST') return null;
    throw e;
  }
  const release = () => {
    try {
      if (JSON.parse(fs.readFileSync(LOCK, 'utf8')).pid === process.pid) fs.rmSync(LOCK, { force: true });
    } catch { /* already gone */ }
  };
  process.once('exit', release);
  return release;
}

/** check and drive use the GPU too, so they stand aside while a benchmark is measuring. */
export async function waitForBenchmark(maxMs = 5 * 60000) {
  const t0 = Date.now();
  let told = false;
  for (let h; (h = currentHolder()); ) {
    if (Date.now() - t0 > maxMs) throw new Error(`a benchmark (process ${h.pid}) has held the GPU for ${maxMs / 60000} minutes; its lock is ${LOCK}`);
    if (!told) console.error(`waiting for a benchmark to finish (process ${h.pid}, ${h.what})`);
    told = true;
    await sleep(1000);
  }
}
