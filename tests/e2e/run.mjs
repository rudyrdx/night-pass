// Proves that the harness fails when it should, and for the right reason.
//
//   node tests/e2e/run.mjs            every part
//   node tests/e2e/run.mjs check      only one of: check, cleanup, drive, bench, audio
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT, sleep } from '../../tools/harness/lib/cli.mjs';
import { analyseFrames } from '../../tools/harness/bench.mjs';
import { checkAll, resolveTarget } from '../../tools/harness/check.mjs';
import { LOCK, acquire, currentHolder } from '../../tools/harness/lib/lock.mjs';
import { processes } from '../../tools/harness/lib/machine.mjs';

const only = process.argv.slice(2);
const wanted = (name) => !only.length || only.includes(name);
let failed = 0;
const report = (ok, what, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'BAD '} ${what}${!ok && detail ? `\n       ${detail}` : ''}`);
};
const run = (cmd, args) => new Promise((resolve) => execFile(cmd, args, { cwd: ROOT, maxBuffer: 1e8 }, (e, out, err) => resolve({ code: e ? (e.code ?? 1) : 0, out: out + err })));

/** Live Chromes the harness started from process `pid`, by the tag on their command line. Ended ones that Windows still lists do not count. */
const ours = (pid) => processes().filter((p) => p.cmd.includes(`--night-pass-harness=${pid}-`)).length;
const goneWithin = async (pid, ms) => {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(500)) if (!ours(pid)) return true;
  return false;
};

// null = must pass. Otherwise a failure must match.
const EXPECT = {
  ok: null,
  'no-canvas': null,
  'missing-asset': null,
  blank: /picture is blank/,
  'gpu-error': /WebGPU error: GPUValidationError/,
  'logs-error': /console\.error: fixture: logged on purpose/,
  'missing-import': /no-such-module\.js/,
  'never-draws': /not ready.*never drew a frame/,
  'never-ready': /not ready.*never set it to true/,
  rejects: /uncaught: .*rejected on purpose/,
  throws: /uncaught: .*thrown on purpose/,
  'throws-at-load': /uncaught: .*thrown while loading/,
  webgl: /WebGL, not WebGPU/,
};

if (wanted('check')) {
  const names = Object.keys(EXPECT);
  const targets = names.map((n) => resolveTarget(`tests/e2e/fixtures/${n}.html`));
  const results = await checkAll(targets, { timeout: 8000, settle: 1000 });
  names.forEach((n, i) => {
    const r = results[i];
    const want = EXPECT[n];
    const ok = want ? !r.ok && r.failures.some((f) => want.test(f)) : r.ok;
    report(ok, `check: ${n} ${want ? 'fails with the right reason' : 'passes'}`, r.failures.join('; ') || 'it passed');
  });
  const strict = await checkAll([resolveTarget('tests/e2e/fixtures/missing-asset.html')], { timeout: 8000, settle: 500, strict: true });
  report(!strict[0].ok && /missing files/.test(strict[0].failures.join()), 'check: missing-asset fails with --strict', strict[0].failures.join('; '));
  report(await goneWithin(process.pid, 10000), 'check: no Chrome left after failing checks', `${ours(process.pid)} still running`);
  const bad = await run('node', ['tools/harness/check.mjs', 'tests/e2e/fixtures/throws.html', '--settle', '1000']);
  report(bad.code === 1, 'check: exit code 1 for a broken page', `exit code ${bad.code}`);
}

if (wanted('cleanup')) {
  // Kill the tool in the middle of a check. Chrome must go away by itself.
  const child = spawn('node', ['tools/harness/check.mjs', 'tests/e2e/fixtures/never-ready.html', '--timeout', '60000'], { cwd: ROOT, stdio: 'ignore' });
  let seen = 0;
  for (const t0 = Date.now(); !seen && Date.now() - t0 < 60000; await sleep(300)) seen = ours(child.pid);
  child.kill('SIGKILL');
  report(seen > 0 && (await goneWithin(child.pid, 20000)), 'cleanup: Chrome closes when the tool is killed', `${seen} started, ${ours(child.pid)} left`);
}

if (wanted('drive')) {
  const out = path.join(os.tmpdir(), 'np-e2e-drive');
  fs.rmSync(out, { recursive: true, force: true });
  const r = await run('node', ['tools/harness/drive.mjs', 'tests/e2e/fixtures/fake-game.html', '--out', out, '--views', 'grid,tunnel-1-approach,tunnel-1-inside', '--lead', '1']);
  const index = fs.existsSync(path.join(out, 'index.json')) ? JSON.parse(fs.readFileSync(path.join(out, 'index.json'), 'utf8')) : { shots: [] };
  const inside = index.shots.find((s) => s.name === 'tunnel-1-inside');
  report(r.code === 0 && index.shots.length === 3 && fs.existsSync(path.join(out, 'contact.png')), 'drive: takes the views it was asked for', r.out);
  report(Math.abs((inside?.s ?? 0) - 775) < 1 && inside?.picture.mean > 60, 'drive: the tunnel view is in the middle of the tunnel', JSON.stringify(inside));
  const stuck = await run('node', ['tools/harness/drive.mjs', 'tests/e2e/fixtures/fake-game.html', '--query-is-not-an-option', 'x']);
  report(stuck.code === 2 && /unknown option/.test(stuck.out), 'drive: refuses an option it does not know', stuck.out);
}

if (wanted('bench')) {
  // The arithmetic, on a made-up run: 72 fps with one 100 ms stall.
  const times = [];
  for (let t = 0, i = 0; t < 10000; i++) times.push((t += i === 300 ? 100 : 1000 / 72));
  const f = analyseFrames(times, 0, 10000);
  report(Math.abs(f.medianMs - 13.89) < 0.01 && Math.abs(f.maxMs - 100) < 0.01 && f.worst.length === 1 && Math.abs(f.worst[0].atSecond - 4.27) < 0.02, 'bench: finds one stall and its time', JSON.stringify(f));
  report(analyseFrames([], 0, 1000).medianMs === null, 'bench: no frames is no result');
  // The lock: held by a live process it refuses, held by a dead one it does not.
  const release = acquire('test', 60000);
  const refused = release ? await run('node', ['tools/harness/bench.mjs', '--page', 'tests/e2e/fixtures/fake-game.html']) : null;
  report(refused?.code === 3 && /another benchmark/.test(refused.out), 'bench: refuses while another benchmark holds the lock', refused?.out ?? 'a real benchmark is running');
  release?.();
  fs.writeFileSync(LOCK, JSON.stringify({ pid: 999999, expires: Date.now() + 60000 }));
  report(currentHolder() === null, 'bench: clears the lock of a run that died');
}

if (wanted('audio')) {
  const r = await run(path.join(ROOT, 'tools/.venv/Scripts/python.exe'), ['tools/harness/audio-check.py', '--self-test']);
  for (const line of r.out.trim().split(/\r?\n/)) report(!line.startsWith('BAD'), 'audio: ' + line.replace(/^(ok|BAD)\s+/, ''));
  report(r.code === 0, 'audio: self-test finished', r.out);
}

console.log(failed ? `\n${failed} failed` : '\nall as expected');
process.exit(failed ? 1 : 0);
