/**
 * The yardstick for the Arcade handling: measures a working copy against the twelve targets.
 *
 *   node --import tsx tools/handling/arcade/run.ts --copy <path of a working copy> [--quick]
 *
 *   --quick        about a minute on a free machine: fewer speeds, bends and tries. For tuning, not for judging.
 *   --mode m       arcade (default), or the car of before: full, drift, off (its three old aids positions)
 *   --power hp     130 by default
 *   --commit c     the sources of this commit of the copy instead of its working tree
 *   --seed n       other people with other luck: what changes from one seed to the next is chance (default 0)
 *   --device d     only what is done with the stick, or only with keys (and what is neither)
 *   --only a,b     only figures whose name starts like this (in, hold, ask, edge, end, change, hp, calm, rails, bend, same ...)
 *   --out file     where the JSON goes (default: the temporary folder of the system)
 *   --workers n    processes (default 6)
 *
 * The copy is only read; its sources are copied to a temporary folder first, so it may be edited while this runs.
 */
import { execFileSync, fork, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Job, Setting } from './jobs.ts';
import { fingerprint, MODES, snapshot, snapshotOf, type Mode } from './load.ts';
import { plan } from './plan.ts';
import { BEFORE, DRIVE_COUNT } from './unchanged.ts';
import { summary, table, verdict } from './verdict.ts';

const args = process.argv.slice(2);
const option = (name: string, otherwise = ''): string => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? (args[i + 1] ?? otherwise) : otherwise;
};
const here = dirname(fileURLToPath(import.meta.url));
const copy = resolve(option('copy', join(here, '..', '..', '..')));
const mode = option('mode', 'arcade') as Mode;
if (!(mode in MODES)) throw new Error(`--mode is one of ${Object.keys(MODES).join(', ')}`);
const power = Number(option('power', '130'));
const quick = args.includes('--quick');
const device = option('device');
const only = option('only').split(',').filter(Boolean);
const luck = Number(option('seed', '0'));
const commit = option('commit');
const label = `${basename(copy)}${commit ? `-${commit}` : ''}-${mode}-${power}${luck ? `-seed${luck}` : ''}${device ? `-${device}` : ''}${quick ? '-quick' : ''}`;
const out = resolve(option('out', join(tmpdir(), 'arcade-yardstick', `${label}.json`)));

const git = (...a: string[]): string => {
  try {
    return execFileSync('git', ['-C', copy, ...a], { encoding: 'utf8' }).trim();
  } catch {
    return '?';
  }
};

const home = mkdtempSync(join(tmpdir(), 'arcade-yardstick-'));
const workers: ChildProcess[] = [];
const tidyUp = (): void => {
  for (const w of workers) w.kill();
  rmSync(home, { recursive: true, force: true });
};
process.on('SIGINT', () => {
  tidyUp();
  process.exit(1);
});

async function main(): Promise<void> {
  const setting: Setting = { root: join(home, 'now'), before: join(home, 'before'), mode, power, luck };
  if (commit) snapshotOf(copy, commit, setting.root);
  else snapshot(copy, setting.root);
  const car = fingerprint(setting.root);
  const version = commit ? git('rev-parse', '--short', commit) : `${git('rev-parse', '--short', 'HEAD')}${git('status', '--porcelain', '--', 'src/sim') ? ' and uncommitted changes' : ''}`;
  let jobs = plan(quick, mode, mode === 'arcade' ? DRIVE_COUNT : 0).filter((j) => !only.length || only.some((o) => j.id.startsWith(o)));
  if (device) jobs = jobs.filter((j) => !j.id.split('/').includes(device === 'keys' ? 'stick' : 'keys'));
  if (jobs.some((j) => j.kind === 'same')) snapshotOf(copy, BEFORE, setting.before);
  jobs = jobs.sort((a, b) => b.weight - a.weight);
  const count = Math.max(1, Math.min(jobs.length, Number(option('workers', String(Math.min(6, availableParallelism()))))));
  const started = performance.now();
  const results: Record<string, unknown> = {};
  const errors: string[] = [];
  const spent: Record<string, number> = {};
  const queue = [...jobs];
  const tsx = import.meta.resolve('tsx');
  await Promise.all(
    Array.from({ length: count }, () => new Promise<void>((done) => {
      const w = fork(join(here, 'worker.ts'), [], { execArgv: ['--import', tsx], serialization: 'advanced', stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
      workers.push(w);
      let doing: Job | null = null;
      const next = (): void => {
        doing = queue.shift() ?? null;
        if (doing) w.send({ job: doing });
        else w.disconnect();
      };
      w.on('message', (m: { id: string; value?: unknown; error?: string; seconds: number }) => {
        if (m.error) errors.push(`${m.id}: ${m.error}`);
        else results[m.id] = m.value;
        spent[m.id] = Math.round(m.seconds * 10) / 10;
        doing = null;
        if (process.stderr.isTTY) process.stderr.write(`\r${Object.keys(spent).length} of ${jobs.length}   `);
        next();
      });
      w.on('exit', () => {
        if (doing) errors.push(`${doing.id}: the process ended`);
        done();
      });
      w.send({ setting });
      next();
    })),
  );
  const seconds = (performance.now() - started) / 1000;
  const rows = verdict(results, mode);
  console.log(`\nArcade yardstick: ${basename(copy)} at ${version}, simulation ${car}, mode ${mode}, ${power} hp${luck ? `, seed ${luck}` : ''}${quick ? ', QUICK' : ''}, ${seconds.toFixed(0)} s`);
  console.log('Rates: mean of the three best ways on fresh runs (each of the three, share of all ways that work). "Ordinary": 0.20 s late, 0.05 s uneven.\n');
  console.log(table(rows));
  console.log(`\n${summary(rows)}`);
  for (const e of errors) console.log(`\nNOT MEASURED ${e}`);
  mkdirSync(dirname(out), { recursive: true });
  const plain = (_k: string, v: unknown): unknown => (typeof v === 'number' && !Number.isFinite(v) ? String(v) : v);
  writeFileSync(out, JSON.stringify({ copy: basename(copy), version, simulation: car, mode, power, luck, quick, seconds: Math.round(seconds), rows, errors, spent, results }, plain, 1));
  console.log(`\nAll figures: ${out}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(tidyUp);
