// Examples and budget definitions in docs/performance-checks.md.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs, isDeepStrictEqual } from 'node:util';
import { launchChrome } from '../harness/lib/browser.mjs';
import { acquire } from '../harness/lib/lock.mjs';
import { compare } from './budget.mjs';
import { quiet } from './load.mjs';
import { digest, trial } from './trial.mjs';

const string = { type: 'string' }, boolean = { type: 'boolean' };
const usage = `pnpm perf:check --candidate DIST [--reference DIST | --record | --against BASELINE.json]
  --scenario solo|host|overhead    solo replay, paired host, or same-build unpaired vs paired
  --height 720|900                 City Low, 16:9, uncapped, DPR 1
  --tape FILE                      reuse a trusted tape.json and skip recording
  --cooldown SECONDS               rest between drives, 17–120 seconds (default 17)
  --out NEW_DIRECTORY              defaults to dist-performance-<timestamp>
  --require60                      require both candidate runs to meet the 60 FPS goal
  --frames-only                    disable CPU/GPU timing probes for an overhead check
Use trusted local production builds. The overhead scenario takes only --candidate.
Solo and host need one of --reference, --record, --against. Recording saves a reusable baseline.`;

function revision(build) {
  const assets = path.join(build, 'assets');
  const files = fs.readdirSync(assets).filter(file => file.endsWith('.js')).sort();
  assert(files.length && fs.existsSync(path.join(build, 'index.html')), 'Expected a local production build.');
  return digest(JSON.stringify(files.map(file => [file, digest(fs.readFileSync(path.join(assets, file)))])));
}

function checkTape(tape) {
  assert(tape?.trackId === 'city' && tape.version === 1 && tape.steps === 5400 && tape.ops.length === 0 &&
    tape.assists.drive === 'realistic' && tape.assists.autoShift === true && tape.start.s === 180 &&
    tape.start.d === 0 && tape.start.speed === 18 && typeof tape.endHash === 'string' &&
    Array.isArray(tape.runs) && tape.runs.every(row => Array.isArray(row) && row.length === 6 &&
      row.every(Number.isFinite) && Number.isInteger(row[0]) && row[0] > 0) &&
    tape.runs.reduce((n, row) => n + row[0], 0) === tape.steps, 'Invalid 45-second City recording.');
}

async function main() {
  const { values: args } = parseArgs({ options: {
    candidate: string, reference: string, scenario: string, height: string, out: string, against: string,
    require60: boolean, record: boolean, 'frames-only': boolean, help: boolean, tape: string, cooldown: string,
  } });
  if (args.help) return console.log(usage);
  const workload = args.scenario ?? 'solo', height = Number(args.height ?? 720);
  const cooldown = Number(args.cooldown ?? 17);
  assert(Number.isInteger(cooldown) && cooldown >= 17 && cooldown <= 120, usage);
  assert(args.tape === undefined || args.against === undefined, 'A saved baseline already includes its tape.');
  const overhead = workload === 'overhead';
  assert(['solo', 'host', 'overhead'].includes(workload) && [720, 900].includes(height) && args.candidate &&
    [args.reference, args.record, args.against, overhead].filter(Boolean).length === 1, usage);
  assert(!['NP_LOBBY_HOST', 'NP_LOBBY_CERT', 'NP_LOBBY_KEY'].some(k => k in process.env), 'Unset LAN options for loopback tests.');
  const counters = !args['frames-only'];
  const output = args.out ?? 'dist-performance-' + Date.now();
  const save = (name, data) => fs.writeFileSync(path.join(output, name + '.json'), JSON.stringify(data, null, 2), { flag: 'wx' });
  let baseline;
  if (args.against !== undefined) {
    baseline = JSON.parse(fs.readFileSync(args.against, 'utf8'));
    assert(baseline?.reference && baseline?.tape && baseline.validation?.status === 'pass',
      'Expected a validated baseline.json from --record.');
  }
  const builds = { A: args.reference ?? args.candidate, B: args.candidate };
  const sets = { A: baseline?.reference ?? { runs: [], revision: revision(builds.A) },
    B: { runs: [], revision: revision(builds.B) } };
  const order = args.record ? 'AA' : baseline ? 'BB' : 'ABBA';
  let tape = baseline?.tape;
  if (args.tape !== undefined) {
    tape = JSON.parse(fs.readFileSync(args.tape, 'utf8'));
    checkTape(tape);
  }
  if (baseline) {
    checkTape(tape);
    assert(sets.A.profile?.height === height && sets.A.profile.instrumentation ===
      (counters ? 'render-step-gpu-v1' : 'frames-only-v1'), 'Saved height or instrumentation does not match.');
    assert(sets.A.profile?.workload === workload && sets.A.profile.route === digest(JSON.stringify(tape)) &&
      compare(sets.A, sets.A).status === 'pass', 'Incomplete, noisy or incompatible saved reference.');
  }

  const unlock = acquire('City performance check', 30 * 60000);
  assert(unlock, 'Another Night Pass test is running.');
  let chrome;
  try {
    fs.mkdirSync(output);
    console.log('Saving', workload, order, 'in', output, 'with', cooldown, 'seconds between drives');
    await quiet();
    chrome = await launchChrome();
    const measure = async (side, recording = false) => {
      const build = builds[side];
      assert(revision(build) === sets[side].revision, 'Build changed during the comparison.');
      return trial({ browser: chrome.browser, build, height, workload, counters, background: await quiet(),
        paired: workload === 'host' || (overhead && side === 'B'), tape: recording ? undefined : tape,
        rejected: raw => save(side + (sets[side].runs.length + 1) + '-invalid', raw) });
    };
    if (!tape) {
      tape = await measure('A', true);
      checkTape(tape);
      await sleep(cooldown * 1000);
    }
    console.log('Replay', tape.endHash, digest(JSON.stringify(tape)));
    save('tape', tape);
    for (const [i, side] of [...order].entries()) {
      if (i) await sleep(cooldown * 1000);
      const set = sets[side], label = side + (set.runs.length + 1);
      console.log(label, 'starting');
      const { profile, run, raw } = await measure(side);
      save(label, { profile, run, revision: set.revision, ...raw });
      set.profile ??= profile;
      assert(isDeepStrictEqual(set.profile, profile), 'Hardware or settings changed between runs of ' + side);
      set.runs.push(run);
      console.log(label, run.fps.toFixed(2), 'FPS, p95', run.p95.toFixed(2), 'ms, >24 ms', run.over24.toFixed(2) + '%',
        'GPU median', run.gpu50?.toFixed(3) ?? 'unavailable');
      if (baseline && !isDeepStrictEqual(sets.A.profile, profile)) break;
    }

    const options = { require60: !!args.require60 };
    const result = compare(sets.A, args.record ? sets.A : sets.B, options);
    if (args.record) {
      // Validation here qualifies the baseline's samples. It does not test a change.
      save('baseline', { reference: sets.A, tape, cooldown, validation: result });
      console.log('Baseline validation', result);
    } else {
      save('comparison', { order, cooldown, reference: sets.A, candidate: sets.B, result });
      console.log('Comparison', result);
    }
    process.exitCode = { pass: 0, fail: 1, inconclusive: 2 }[result.status];
  } finally {
    await chrome?.close();
    unlock();
  }
}

main().catch(error => {
  console.error('Inconclusive.', error.message);
  process.exitCode = 2;
});
