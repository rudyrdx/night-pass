// Does a page work? See README.md.
//
//   node tools/harness/check.mjs                      the game (the page at /)
//   node tools/harness/check.mjs road                 demos/road.html
//   node tools/harness/check.mjs demos/road.html tests/e2e/fixtures/ok.html
//   node tools/harness/check.mjs --all                the game and every demo, with a table
//   node tools/harness/check.mjs --url http://127.0.0.1:5203/demos/road.html   a server that is already running
//
// Options: --timeout 45000   ms to become ready
//          --settle 2000     ms to keep watching after it is ready
//          --keys KeyW,KeyA  hold these keys while settling
//          --shots <folder>  save a screenshot of every page
//          --strict          missing files fail demo pages too, not only the game
//          --headed  --json
// Exit code: 0 all passed, 1 something failed, 2 could not run.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, isMain, parseArgs, rejectUnknown, table } from './lib/cli.mjs';
import { startServer } from './lib/server.mjs';
import { adapterProblem, launchChrome, openPage, pictureStats, readAdapter, watchPage } from './lib/browser.mjs';
import { waitForBenchmark } from './lib/lock.mjs';

const KNOWN = ['all', 'url', 'timeout', 'settle', 'keys', 'shots', 'strict', 'headed', 'json'];

export function listDemos() {
  const dir = path.join(ROOT, 'demos');
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.html')).sort().map((f) => 'demos/' + f) : [];
}

export function resolveTarget(name) {
  if (/^https?:/.test(name)) return { name, url: name, game: new URL(name).pathname === '/' };
  // Git Bash turns a lone / into its own install folder.
  if (name === '/' || name === 'index.html' || /^[a-z]:.*\/Git\/?$/i.test(name)) return { name: '/', file: 'index.html', game: true };
  let file = name.replace(/\\/g, '/').replace(/^\//, '');
  if (!file.endsWith('.html')) file = `demos/${file}.html`;
  if (!fs.existsSync(path.join(ROOT, file))) throw new Error(`${file} does not exist. Demos: ${listDemos().join(', ') || 'none yet'}`);
  return { name: file, file, game: false };
}

/** Check one page in a fresh browser context. Never throws for a broken page. */
export async function checkPage(browser, target, base, { timeout = 45000, settle = 2000, keys = '', shot = null, strict = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  const failures = [];
  const notes = [];
  const result = { page: target.name, ok: false, failures, notes };
  try {
    const page = await context.newPage();
    const log = await watchPage(page);
    const ready = await openPage(page, target.url ?? base + '/' + (target.game ? '' : target.file), log, { timeout, needGame: target.game });
    result.ready = ready.ready ? ready.basis : null;
    result.readyMs = ready.ms;
    if (ready.reloaded) notes.push('loaded twice: Vite had to re-bundle its dependencies');

    if (ready.ready) {
      const held = keys ? keys.split(',').map((k) => k.trim()) : [];
      for (const k of held) await page.keyboard.down(k);
      await page.waitForTimeout(settle);
      for (const k of held) await page.keyboard.up(k);
    }

    result.adapter = await readAdapter(page).catch((e) => ({ webgpu: 'could not ask: ' + e.message.split('\n')[0] }));
    const bad = adapterProblem(result.adapter);
    if (bad) failures.push(bad);

    const s = await page.evaluate(() => window.__probe.summary()).catch(() => ready.summary);
    if (s) {
      const webgpu = s.contexts.includes('webgpu');
      for (const a of s.adapters) {
        const p = adapterProblem({ webgpu: a });
        if (p) failures.push('the page itself got: ' + p);
      }
      if (s.contexts.some((c) => c.startsWith('webgl'))) (webgpu ? notes : failures).push(webgpu ? 'the page uses WebGL as well as WebGPU' : 'the page draws with WebGL, not WebGPU');
      if (s.deviceLost) failures.push(`the GPU device was lost: ${s.deviceLost}`);
      for (const e of s.gpuErrors) failures.push(`WebGPU error: ${e.split('\n')[0]}`);
      if (s.gpuErrorCount > s.gpuErrors.length) failures.push(`...and ${s.gpuErrorCount - s.gpuErrors.length} more WebGPU errors`);
      failures.push(...s.audioErrors);
      result.pipelines = s.pipelines;
      result.textures = s.textures.count;
      result.textureMB = s.textures.bytes / 1048576;
      if (webgpu && ready.ready) {
        result.draw = await page.evaluate(() => window.__probe.countDraws(30, 2000)).catch(() => null);
        if (!s.frames) failures.push('it says it is ready but has not drawn a single WebGPU frame');
        else if (!result.draw) notes.push('it has stopped drawing (fine for a page that draws once)');
      }
      if (target.game && ready.ready && !webgpu) failures.push('the game page is not drawing with WebGPU');
      if (s.hasGame) {
        result.phase = s.gamePhase;
        // The game survives a broken module by running a stand-in; stats() is where it admits that.
        const modules = await page.evaluate(() => window.__game.stats?.().modules ?? null).catch((e) => void failures.push('__game.stats() threw: ' + e.message.split('\n')[0]));
        for (const [m, state] of Object.entries(modules ?? {})) {
          if (state === 'failed') failures.push(`module "${m}" failed to load and was replaced by a stand-in`);
          else if (state !== 'real') notes.push(`module "${m}" is a ${state}`);
        }
        result.modules = modules ?? undefined;
      }
    }

    if (!ready.ready) failures.unshift(`not ready after ${(ready.ms / 1000).toFixed(1)} s: ${ready.why}`);
    failures.push(...dedupe(log.errors));
    const missing = [...new Set(log.missing)];
    if (missing.length) (target.game || strict ? failures : notes).push(`missing files: ${missing.slice(0, 8).join(', ')}${missing.length > 8 ? ` and ${missing.length - 8} more` : ''}`);
    result.warnings = dedupe(log.warnings);

    if (!log.crashed) {
      const png = await page.screenshot({ timeout: 15000 }).catch((e) => void notes.push('no screenshot: ' + e.message.split('\n')[0]));
      if (png) {
        result.picture = await pictureStats(png);
        if (ready.ready && s?.contexts.includes('webgpu') && result.picture.flat) failures.push(`the picture is blank (one flat colour, brightness ${result.picture.mean} of 255)`);
        if (shot) {
          fs.mkdirSync(path.dirname(shot), { recursive: true });
          fs.writeFileSync(shot, png);
          result.shot = shot;
        }
      }
    }
  } catch (e) {
    failures.push(`the check itself could not finish: ${e.message.split('\n')[0]}`);
  } finally {
    await context.close().catch(() => {});
  }
  result.ok = failures.length === 0;
  return result;
}

function dedupe(list) {
  const seen = new Map();
  for (const l of list) seen.set(l, (seen.get(l) ?? 0) + 1);
  return [...seen].map(([l, n]) => (n > 1 ? `${l}  (x${n})` : l));
}

function printResult(r) {
  console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.page}`);
  for (const f of r.failures.slice(0, 12)) console.log(`      ${f.slice(0, 600)}`);
  if (r.failures.length > 12) console.log(`      ...and ${r.failures.length - 12} more`);
  for (const n of r.notes) console.log(`      note: ${n}`);
  for (const w of (r.warnings ?? []).slice(0, 4)) console.log(`      warning: ${w.split('\n')[0].slice(0, 240)}`);
  if ((r.warnings?.length ?? 0) > 4) console.log(`      ...and ${r.warnings.length - 4} more warnings`);
}

/** Checks every target with one Chrome and one server, and always closes both. */
export async function checkAll(targets, { headed = false, shots = null, onResult = () => {}, ...options } = {}) {
  await waitForBenchmark();
  const files = targets.filter((t) => t.file).map((t) => t.file);
  const server = files.length ? await startServer(files) : null;
  const results = [];
  let chrome = null;
  try {
    chrome = await launchChrome({ headless: !headed });
    for (const t of targets) {
      const before = server?.errors.length ?? 0;
      const base = t.game ? 'game' : t.name.replace(/^https?:\/\//, '').replace(/^demos\//, '').replace(/\.html.*$/, '').replace(/[^\w.-]+/g, '_');
      const r = await checkPage(chrome.browser, t, server?.base, { ...options, shot: shots ? path.resolve(shots, base + '.png') : null });
      // Vite names the file and line; the browser only says "500".
      for (const e of (server?.errors ?? []).slice(before)) r.failures.push('vite: ' + e.split('\n').slice(0, 3).join(' | '));
      r.ok = r.failures.length === 0;
      results.push(r);
      onResult(r);
    }
  } finally {
    await chrome?.close();
    await server?.close();
  }
  return results;
}

async function main() {
  const { opts, positional } = parseArgs(process.argv.slice(2), ['all', 'strict', 'headed', 'json']);
  rejectUnknown(opts, KNOWN);
  const names = [...positional];
  if (opts.url) names.push(opts.url);
  if (opts.all) names.push('/', ...listDemos());
  if (!names.length) names.push('/');
  const results = await checkAll([...new Set(names)].map(resolveTarget), {
    headed: !!opts.headed,
    shots: opts.shots,
    timeout: Number(opts.timeout ?? 45000),
    settle: Number(opts.settle ?? 2000),
    keys: opts.keys,
    strict: !!opts.strict,
    onResult: opts.json ? undefined : printResult,
  });
  if (opts.json) console.log(JSON.stringify(results, null, 1));
  else if (results.length > 1) {
    console.log('\n' + table(
      results.map((r) => [
        r.ok ? 'pass' : 'FAIL',
        r.page,
        r.ready ? `${r.ready} ${(r.readyMs / 1000).toFixed(1)}s` : 'never',
        r.draw?.drawsPerFrame,
        r.draw?.trianglesPerFrame,
        r.pipelines,
        r.textureMB?.toFixed(0),
        r.picture?.mean,
        (r.failures[0] ?? '').slice(0, 90),
      ]),
      ['result', 'page', 'ready', 'draws', 'triangles', 'pipelines', 'tex MB', 'bright', 'first problem'],
    ));
    console.log(`\n${results.filter((r) => r.ok).length} of ${results.length} passed`);
  }
  return results.every((r) => r.ok) ? 0 : 1;
}

if (isMain(import.meta.url)) {
  main().then((code) => process.exit(code), (e) => {
    console.error('check could not run: ' + (e?.message ?? e));
    process.exit(2);
  });
}
