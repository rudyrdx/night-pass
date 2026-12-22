// How fast does the game run on this machine? See README.md.
//
//   node tools/harness/bench.mjs --out result.json          60 s on the autopilot, in a real window
//   node tools/harness/bench.mjs --seconds 120 --wait 10    first wait up to 10 minutes for a quiet machine
//
// A WINDOW COVERS THE SCREEN WHILE THIS RUNS. It does not take the keyboard.
//
// Options: --seconds 60   --warmup 8     measured time, and driving time before it that is not measured
//          --wait 0       minutes to wait for other work to stop, instead of refusing
//          --force        run on a busy machine anyway; the result is still marked unreliable.
//                         Never overrides the refusal while a full-screen program is in use
//          --assert       exit 1 when a reliable result misses the frame target
//          --page <file>  another page with window.__game (default: the game)
//          --url <address>  --query "a=1"
// Exit code: 0 measured and reliable, 1 target missed (--assert), 2 could not run,
//            3 refused because the machine is busy, 4 measured but unreliable.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isMain, parseArgs, percentile, rejectUnknown, round, sleep } from './lib/cli.mjs';
import { startServer } from './lib/server.mjs';
import { adapterProblem, launchChrome, openPage, readAdapter, watchPage } from './lib/browser.mjs';
import { connectGame } from './lib/game.mjs';
import { LOCK, acquire, currentHolder } from './lib/lock.mjs';
import { cpuUse, gpuName, gpuUse, processes, testChromes, tree, watchGpu, windowTool } from './lib/machine.mjs';
import { resolveTarget } from './check.mjs';

const KNOWN = ['out', 'seconds', 'warmup', 'wait', 'force', 'assert', 'page', 'url', 'query'];
export const TARGET_MS = 1000 / 72; // docs/SWARM.md: 72 frames a second,
export const LIMIT_MS = 1000 / 60; //                  never below 60

// Percent of the GPU, and percent of all CPU cores, that other programs may use.
const BUSY = { refuseGpu: 10, refuseCpu: 40, unreliableGpu: 3, unreliableGpuPeak: 15, unreliableCpu: 15 };

/** Frame statistics from the times at which frames were drawn. Exported for the tests. */
export function analyseFrames(times, from, to) {
  const t = times.filter((x) => x >= from && x <= to);
  if (t.length < 2) return { frames: 0, seconds: 0, fps: 0, medianMs: null, p95Ms: null, p99Ms: null, maxMs: null, pctOver72: 100, pctOver60: 100, meanChangeMs: null, worst: [] };
  const gaps = t.slice(1).map((x, i) => ({ at: x, ms: x - t[i] }));
  const sorted = gaps.map((g) => g.ms).sort((a, b) => a - b);
  const total = sorted.reduce((a, b) => a + b, 0);
  const share = (limit) => (gaps.filter((g) => g.ms > limit).length / (gaps.length || 1)) * 100;
  return {
    frames: gaps.length,
    seconds: round(total / 1000, 1),
    fps: round((gaps.length / total) * 1000, 1),
    medianMs: round(percentile(sorted, 0.5)),
    p95Ms: round(percentile(sorted, 0.95)),
    p99Ms: round(percentile(sorted, 0.99)),
    maxMs: round(sorted.at(-1)),
    // Half a refresh of slack: frames can only appear on a refresh, 6.9 ms apart.
    pctOver72: round(share(TARGET_MS + 3.4), 2),
    pctOver60: round(share(LIMIT_MS + 1), 2),
    // Even pacing matters as much as speed: how much one frame differs from the next.
    meanChangeMs: round(gaps.slice(1).reduce((a, g, i) => a + Math.abs(g.ms - gaps[i].ms), 0) / (gaps.length - 1 || 1)),
    worst: [...gaps].sort((a, b) => b.ms - a.ms).slice(0, 10).filter((g) => g.ms > TARGET_MS + 3.4).map((g) => ({ atSecond: round((g.at - from) / 1000), ms: round(g.ms, 1), at: g.at })),
  };
}

/** Why the machine is too busy, or an empty list. Watches it for a few seconds. */
async function busyReasons(gpu, { asRefusal }) {
  const a = processes();
  const t0 = Date.now();
  await sleep(4500);
  const b = processes();
  const reasons = [];
  const tests = testChromes(b);
  if (tests.length) reasons.push(`${tests.length} test Chrome${tests.length > 1 ? 's' : ''} of other agents running (process ${tests.map((p) => p.id).join(', ')})`);
  const ours = tree(b, process.pid);
  const g = gpuUse(gpu.samples, t0, Date.now(), ours);
  const c = cpuUse(a, b, ours);
  const top = (o) => Object.entries(o).sort((x, y) => y[1] - x[1]).slice(0, 4).map(([n, v]) => `${n} ${v.toFixed(0)}%`).join(', ');
  if (g.others > (asRefusal ? BUSY.refuseGpu : BUSY.unreliableGpu)) reasons.push(`other programs use ${g.others.toFixed(0)}% of the GPU (${top(g.byName)})`);
  if (c.others > (asRefusal ? BUSY.refuseCpu : BUSY.unreliableCpu)) reasons.push(`other programs use ${c.others.toFixed(0)}% of the processor (${top(c.byName)})`);
  return { reasons, gpu: g, cpu: c };
}

/** Runs in the page: samples stats() four times a second while driving. */
function startSampling() {
  const np = window.__np;
  const samples = [];
  const id = setInterval(() => {
    const s = np.numbers();
    const raw = np.stats();
    samples.push([performance.now(), s.gpuMs ?? null, s.cpuMs ?? null, s.simMs ?? null, s.drawCalls ?? null, s.triangles ?? null, s.textureBytes ?? null, np.state?.speed ?? null, np.state?.s ?? null, raw?.paused || raw?.phase === 'paused' ? 1 : 0, document.visibilityState === 'visible' ? 1 : 0]);
  }, 250);
  window.__npSampling = { samples, stop: () => clearInterval(id) };
}

async function main() {
  const { opts, positional } = parseArgs(process.argv.slice(2), ['force', 'assert']);
  rejectUnknown(opts, KNOWN);
  if (positional.length) throw new Error(`unexpected ${positional.join(' ')}; use --page`);
  const seconds = Number(opts.seconds ?? 60);
  const warmup = Number(opts.warmup ?? 8);
  const target = resolveTarget(opts.url ?? opts.page ?? '/');

  const waitUntil = Date.now() + Number(opts.wait ?? 0) * 60000;
  let release;
  while (!(release = acquire('bench ' + target.name, (seconds + warmup + 300) * 1000 + Number(opts.wait ?? 0) * 60000))) {
    if (Date.now() > waitUntil) {
      console.error(`refused: another benchmark is running (process ${currentHolder()?.pid ?? '?'}, lock ${LOCK})`);
      return 3;
    }
    await sleep(1000);
  }

  const gpu = watchGpu();
  let server = null, chrome = null;
  try {
    await gpu.ready();
    let before;
    for (;;) {
      before = await busyReasons(gpu, { asRefusal: true });
      if (!before.reasons.length || opts.force) break;
      if (Date.now() > waitUntil) {
        console.error('refused, the result would mean nothing:\n  ' + before.reasons.join('\n  ') + '\nUse --wait <minutes>, or --force to measure anyway and get a result marked unreliable.');
        return 3;
      }
    }

    // Never put a window over a game or a film, not even with --force.
    const busyScreen = windowTool('fullscreen');
    if (busyScreen) {
      console.error(`refused: somebody is using ${busyScreen} in full screen, and the benchmark would cover it`);
      return 3;
    }

    server = target.file ? await startServer([target.file]) : null;
    const query = [target.game && !target.url ? 'report=0' : '', opts.query ?? ''].filter(Boolean).join('&');
    const url = (target.url ?? `${server.base}/${target.game ? '' : target.file}`) + (query ? '?' + query : '');
    chrome = await launchChrome({ headless: false, args: ['--autoplay-policy=no-user-gesture-required'] });
    const chromePid = chrome.pid;
    // Opened through the protocol as a background window: it must not take the keyboard from the user.
    const context = await chrome.browser.newContext({ viewport: null });
    const cdp = await chrome.browser.newBrowserCDPSession();
    const { browserContextIds } = await cdp.send('Target.getBrowserContexts');
    const opened = context.waitForEvent('page');
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', newWindow: true, background: true, browserContextId: browserContextIds.at(-1) });
    const page = await opened;
    const { windowId } = await cdp.send('Browser.getWindowForTarget', { targetId });
    // On a busy machine Chrome can drop this request, so ask until the window really is that size.
    let size = '';
    for (let i = 0; i < 8 && size !== '1920x1080'; i++) {
      if (i) await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
      await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'fullscreen' } });
      await sleep(1000);
      size = await page.evaluate(() => `${innerWidth}x${innerHeight}`);
    }
    if (size !== '1920x1080') throw new Error(`could not get a 1920x1080 window, only ${size}`);
    windowTool('raise', chromePid); // on top, still without the keyboard

    const log = await watchPage(page);
    const ready = await openPage(page, url, log, { timeout: 120000, needGame: target.game });
    if (!ready.ready) throw new Error(`the page is not ready: ${ready.why}${log.errors.length ? '\n  ' + log.errors.slice(0, 5).join('\n  ') : ''}`);
    const adapter = await readAdapter(page);
    const bad = adapterProblem(adapter);
    if (bad) throw new Error(bad);
    const link = await connectGame(page, 5000);
    if (!link.found || link.missing.length) throw new Error(`cannot drive this page: missing ${link.missing.join(', ')} (the calls are listed at the top of tools/harness/lib/game.mjs)`);

    // The screen's refresh rate, while the game sits on its title screen.
    const refreshMs = await page.evaluate(() => new Promise((done) => {
      const t = [];
      const f = (now) => (t.push(now), t.length < 90 ? requestAnimationFrame(f) : done(t.slice(1).map((x, i) => x - t[i]).sort((a, b) => a - b)[44]));
      requestAnimationFrame(f);
    }));
    await page.evaluate(() => { __np.start(); __np.autopilot(true); __np.play(); });
    await page.waitForTimeout(warmup * 1000);

    const procs0 = processes();
    await page.evaluate(startSampling);
    const wall0 = Date.now();
    const t0 = await page.evaluate(() => performance.now());
    await page.waitForTimeout(seconds * 1000);
    const t1 = await page.evaluate(() => performance.now());
    const wall1 = Date.now();
    const raw = await page.evaluate(([a, b]) => {
      const P = window.__probe;
      window.__npSampling.stop();
      return {
        frames: Array.from(P.frameTimes.subarray(0, P.frames)).filter((t) => t >= a - 100 && t <= b),
        samples: window.__npSampling.samples,
        pipelines: P.pipelines.filter((p) => p.t >= a && p.t <= b),
        longFrames: P.longFrames.filter((f) => f.t + f.ms >= a && f.t <= b),
        size: [innerWidth, innerHeight, devicePixelRatio],
        summary: P.summary(),
      };
    }, [t0, t1]);
    const procs1 = processes();
    const draw = await page.evaluate(() => window.__probe.countDraws(60, 3000)).catch(() => null);
    await sleep(2200); // the monitor reports every 2 s

    const ours = tree(procs1, chromePid);
    for (const id of tree(procs1, process.pid)) ours.add(id);
    const frames = analyseFrames(raw.frames, t0, t1);
    const g = gpuUse(gpu.samples, wall0, wall1 + 2200, ours);
    const c = cpuUse(procs0, procs1, ours);
    const card = gpu.card.filter((x) => x.t >= wall0 && x.t <= wall1);
    const column = (i) => raw.samples.map((s) => s[i]).filter((v) => v !== null).sort((a, b) => a - b);
    const spread = (i, digits = 2) => { const v = column(i); return v.length ? { median: round(percentile(v, 0.5), digits), p95: round(percentile(v, 0.95), digits), max: round(v.at(-1), digits) } : null; };
    const range = (list, key) => (list.length ? [Math.min(...list.map((x) => x[key])), Math.max(...list.map((x) => x[key]))] : null);
    const name = (o) => Object.fromEntries(Object.entries(o).sort((x, y) => y[1] - x[1]).slice(0, 8).map(([k, v]) => [k, round(v, 1)]));

    // Name a cause for each hitch where one is visible.
    for (const w of frames.worst) {
      const near = (t, before = 60) => t >= w.at - w.ms - before && t <= w.at + 5;
      const made = raw.pipelines.filter((p) => near(p.t));
      const long = raw.longFrames.find((f) => f.t <= w.at + 5 && f.t + f.ms >= w.at - w.ms - 5);
      const causes = [];
      if (made.length) causes.push(`${made.length} pipeline(s) built while driving: ${[...new Set(made.map((p) => p.label || p.kind))].slice(0, 3).join(', ')}`);
      if (long) causes.push(`script ran ${long.ms.toFixed(0)} ms${long.scripts[0] ? ` (${long.scripts[0].fn || long.scripts[0].by} in ${long.scripts[0].url || 'the page'})` : ''}`);
      w.cause = causes.join('; ') || null;
      const s = raw.samples.findLast((x) => x[0] <= w.at);
      w.trackMetres = round(s?.[8] ?? null, 0);
      delete w.at;
    }

    const unreliable = [];
    if (before.reasons.length) unreliable.push(...before.reasons.map((r) => 'before the run: ' + r));
    const others = testChromes(procs1, ours);
    if (others.length) unreliable.push(`${others.length} test Chrome(s) of other agents were running`);
    if (g.samples < seconds / 4) unreliable.push('the GPU monitor did not deliver enough samples');
    if (g.others > BUSY.unreliableGpu) unreliable.push(`other programs used ${g.others.toFixed(1)}% of the GPU: ${Object.keys(name(g.byName)).slice(0, 4).join(', ')}`);
    else if (g.peakOthers > BUSY.unreliableGpuPeak) unreliable.push(`other programs used up to ${g.peakOthers.toFixed(0)}% of the GPU at one moment`);
    if (c.others > BUSY.unreliableCpu) unreliable.push(`other programs used ${c.others.toFixed(0)}% of the processor: ${Object.keys(name(c.byName)).slice(0, 4).join(', ')}`);
    if (raw.size[0] !== 1920 || raw.size[1] !== 1080 || raw.size[2] !== 1) unreliable.push(`the window was ${raw.size[0]}x${raw.size[1]} at scale ${raw.size[2]}, not 1920x1080 at 1`);
    if (raw.samples.some((s) => s[9])) unreliable.push('the game was paused for part of the run');
    if (raw.samples.some((s) => !s[10])) unreliable.push('the window was hidden for part of the run');
    const speeds = column(7);
    if (!speeds.length || percentile(speeds, 0.5) < 3) unreliable.push('the car was not driving');
    if (frames.frames < seconds * 10) unreliable.push('hardly any frames were drawn');

    const hz = Math.round(1000 / refreshMs);
    // Nothing drawn is a miss, not a pass: null <= 14 is true in JavaScript.
    const met = frames.frames >= seconds * 10 && frames.medianMs <= TARGET_MS + 0.5 && frames.p99Ms <= LIMIT_MS + 1;
    const result = {
      reliable: unreliable.length === 0,
      unreliable,
      targetMet: met,
      target: `median ${TARGET_MS.toFixed(1)} ms (72 fps), 99% of frames within ${LIMIT_MS.toFixed(1)} ms (60 fps)`,
      taken: new Date().toISOString(),
      page: target.name + (opts.query ? '?' + opts.query : ''),
      gpu: gpuName(),
      adapter: adapter.name,
      chrome: chrome.browser.version(),
      cpu: os.cpus()[0].model.trim(),
      screenHz: hz,
      window: `${raw.size[0]}x${raw.size[1]}`,
      warmupSeconds: warmup,
      frames,
      // stats() of the game's renderer. GPU time is smoothed over several frames there.
      gpuMs: spread(1),
      cpuMs: spread(2),
      simMs: spread(3),
      drawCalls: spread(4, 0),
      triangles: spread(5, 0),
      textureMB: spread(6, 0) && round(spread(6, 0).max / 1048576, 0),
      // Counted by the harness from the WebGPU calls themselves.
      measured: { ...draw, textureMB: round(raw.summary.textures.bytes / 1048576, 0), pipelinesBuiltWhileDriving: raw.pipelines.length },
      machine: {
        gpuPercent: { game: round(g.own, 1), desktop: round(g.desktop, 1), others: round(g.others, 1), byOther: name(g.byName) },
        cpuPercent: { game: round(c.own, 1), others: round(c.others, 1), byOther: name(c.byName) },
        videoMemoryMB: { game: round(Math.max(0, ...gpu.samples.filter((s) => s.t >= wall0).map((s) => Object.entries(s.vram).reduce((a, [id, b]) => a + (ours.has(+id) ? b : 0), 0))) / 1048576, 0), wholeCard: range(card, 'vramMB')?.[1] },
        gpuClockMHz: range(card, 'clock'),
        gpuBusyPercent: range(card, 'util'),
        temperatureC: range(card, 'tempC'),
        watts: range(card, 'watts'),
      },
      errors: [...new Set(log.errors)].slice(0, 20),
    };
    if (opts.out) {
      const file = path.resolve(opts.out);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(result, null, 1));
    }
    print(result);
    if (opts.out) console.log('written to ' + path.resolve(opts.out));
    if (!result.reliable) return 4;
    return opts.assert && !met ? 1 : 0;
  } finally {
    gpu.stop();
    await chrome?.close();
    await server?.close();
    release();
  }
}

function print(r) {
  const f = r.frames;
  console.log(`${r.reliable ? 'RELIABLE' : 'UNRELIABLE'}  ${r.page}  ${r.gpu}  ${r.window} on a ${r.screenHz} Hz screen`);
  for (const u of r.unreliable) console.log('  ! ' + u);
  console.log(`  frame time   median ${f.medianMs}  95% ${f.p95Ms}  99% ${f.p99Ms}  worst ${f.maxMs} ms   (${f.fps} fps over ${f.seconds} s)`);
  console.log(`  slow frames  ${f.pctOver72}% missed 72 fps, ${f.pctOver60}% missed 60 fps; frame-to-frame change ${f.meanChangeMs} ms`);
  console.log(`  stats()      GPU ${r.gpuMs?.median ?? '?'} ms (95% ${r.gpuMs?.p95 ?? '?'}), render CPU ${r.cpuMs?.median ?? '?'} ms, simulation ${r.simMs?.median ?? '?'} ms, ${r.drawCalls?.median ?? '?'} draws, ${r.triangles?.median ?? '?'} triangles, ${r.textureMB ?? '?'} MB textures`);
  console.log(`  counted      ${r.measured.drawsPerFrame ?? '?'} draws, ${r.measured.trianglesPerFrame ?? '?'} triangles, ${r.measured.textureMB} MB textures, ${r.measured.pipelinesBuiltWhileDriving} pipelines built while driving`);
  console.log(`  GPU use      game ${r.machine.gpuPercent.game}%, desktop ${r.machine.gpuPercent.desktop}%, others ${r.machine.gpuPercent.others}%; video memory ${r.machine.videoMemoryMB.game} MB; clock ${r.machine.gpuClockMHz?.join('-')} MHz; ${r.machine.temperatureC?.[1]} C`);
  for (const w of f.worst.slice(0, 5)) console.log(`  hitch        ${w.ms} ms at ${w.atSecond} s, ${w.trackMetres} m${w.cause ? ': ' + w.cause : ''}`);
  for (const e of r.errors.slice(0, 5)) console.log('  page error   ' + e.slice(0, 300));
  console.log(`  target       ${r.targetMet ? 'met' : 'MISSED'}: ${r.target}`);
}

if (isMain(import.meta.url)) {
  main().then((code) => process.exit(code), (e) => {
    console.error('bench failed: ' + (e?.message ?? e));
    process.exit(2);
  });
}
