// The same pictures of the circuit every time, for visual reviews. See README.md.
//
//   node tools/harness/drive.mjs --out <folder>                  the game, at every standard view
//   node tools/harness/drive.mjs --out <folder> --views grid,tunnel-1-inside
//   node tools/harness/drive.mjs --out <folder> --at 1200,3450   extra places, metres around the lap
//   node tools/harness/drive.mjs --list                          print the views and where they are
//   node tools/harness/drive.mjs road --out <folder>             a demo page: pictures over time
//   node tools/harness/drive.mjs road --out <folder> --queries "wet=1;wet=0"   one per query string
//
// Options: --lead 3      seconds driven before each picture (exposure, rain and smoothing settle)
//          --shots 4 --every 2000   how many pictures of a demo page, and how far apart (ms)
//          --seed 1      seed for Math.random, so repeated runs match
//          --timeout 90000   --headed   --url <address>
// Writes <view>.png, contact.png (all of them on one sheet) and index.json.
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { isMain, parseArgs, rejectUnknown, round, table } from './lib/cli.mjs';
import { startServer } from './lib/server.mjs';
import { adapterProblem, launchChrome, openPage, pictureStats, readAdapter, watchPage } from './lib/browser.mjs';
import { connectGame, resolveViews } from './lib/game.mjs';
import { waitForBenchmark } from './lib/lock.mjs';
import { resolveTarget } from './check.mjs';

const KNOWN = ['out', 'views', 'at', 'list', 'lead', 'shots', 'every', 'queries', 'seed', 'timeout', 'headed', 'url'];
const FRAME = 1 / 60;

/** Runs in the page before its code: the same random numbers every time. */
function seedRandom(seed) {
  let a = seed >>> 0;
  Math.random = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Put the car some way before the view, let the autopilot drive there frame by
 * frame, and stop on it. Runs in the page. Driving in, instead of jumping to the
 * spot, gives motion blur, camera movement and exposure a real history.
 */
async function driveTo({ s, speed, still, lead, dt }) {
  const np = window.__np;
  const L = np.track.length;
  const ahead = () => ((((s - np.state.s) % L) + L * 1.5) % L) - L / 2; // metres still to go, negative once past
  np.autopilot(!still);
  np.jump(still ? s : (s - speed * lead + L) % L, still ? 0 : speed);
  const limit = Math.ceil((lead * 3) / dt);
  let frames = 0;
  if (still) await np.frames((frames = Math.ceil(lead / dt)), dt);
  else while (ahead() > 0 && frames < limit) { await np.frames(1, dt); frames++; }
  return { arrived: still || ahead() <= 0, missedBy: ahead(), frames, s: np.state.s, d: np.state.d, kmh: np.state.speed * 3.6, onRoad: np.state.onRoad };
}

async function contactSheet(shots, file) {
  const W = 640, H = 360, cols = Math.min(3, shots.length), pad = 4, bar = 26;
  const tiles = [];
  for (const [i, shot] of shots.entries()) {
    const left = (i % cols) * (W + pad), top = Math.floor(i / cols) * (H + bar + pad);
    const text = `${shot.name}${shot.label ? '   ' + shot.label : ''}`.replace(/[<&>]/g, '');
    tiles.push({ input: await sharp(shot.file).resize(W, H, { fit: 'contain', background: '#000' }).png().toBuffer(), left, top: top + bar });
    tiles.push({ input: Buffer.from(`<svg width="${W}" height="${bar}"><rect width="100%" height="100%" fill="#222"/><text x="8" y="18" font-family="Segoe UI, sans-serif" font-size="14" fill="#fff">${text}</text></svg>`), left, top });
  }
  const rows = Math.ceil(shots.length / cols);
  await sharp({ create: { width: cols * (W + pad) - pad, height: rows * (H + bar + pad) - pad, channels: 3, background: '#000' } }).composite(tiles).png().toFile(file);
}

async function main() {
  const { opts, positional } = parseArgs(process.argv.slice(2), ['list', 'headed']);
  rejectUnknown(opts, KNOWN);
  if (positional.length > 1) throw new Error('one page at a time');
  const target = resolveTarget(opts.url ?? positional[0] ?? '/');
  if (!opts.out && !opts.list) throw new Error('--out <folder> is required');
  const out = opts.out ? path.resolve(opts.out) : null;
  if (out) fs.mkdirSync(out, { recursive: true });
  const lead = Number(opts.lead ?? 3);

  await waitForBenchmark();
  const server = target.file ? await startServer([target.file]) : null;
  let chrome = null;
  const shots = [];
  const problems = [];
  try {
    chrome = await launchChrome({ headless: !opts.headed, args: ['--autoplay-policy=no-user-gesture-required'] });
    const page = await chrome.browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
    await page.addInitScript(seedRandom, Number(opts.seed ?? 1));
    const log = await watchPage(page);
    // report=0 hides the game's own boot report, which would cover the picture.
    const url = target.url ?? `${server.base}/${target.game ? '?report=0' : target.file}`;
    const open = async (address) => {
      const r = await openPage(page, address, log, { timeout: Number(opts.timeout ?? 90000), stopOnError: false, needGame: target.game });
      if (!r.ready) throw new Error(`${address} is not ready: ${r.why}${log.errors.length ? '\n  ' + log.errors.slice(0, 5).join('\n  ') : ''}`);
      const bad = adapterProblem(await readAdapter(page));
      if (bad) throw new Error(bad);
    };
    const shoot = async (name, label, extra = {}) => {
      const file = path.join(out, name + '.png');
      const png = await page.screenshot({ path: file });
      const picture = await pictureStats(png);
      if (picture.flat) problems.push(`${name}: the picture is one flat colour`);
      shots.push({ name, label, file, ...extra, picture });
    };
    await open(url);
    const link = await connectGame(page, target.game ? 5000 : 0);

    if (link.found && !link.missing.length) {
      let views = await page.evaluate(resolveViews);
      if (opts.list) {
        console.log(table(views.map((v) => [v.name, v.s.toFixed(0), (v.speed * 3.6).toFixed(0)]), ['view', 's (m)', 'km/h']));
        return 0;
      }
      if (opts.views) {
        const want = opts.views.split(',').map((v) => v.trim());
        const unknown = want.filter((w) => !views.some((v) => v.name === w));
        if (unknown.length) throw new Error(`no view called ${unknown.join(', ')}; there are: ${views.map((v) => v.name).join(', ')}`);
        views = views.filter((v) => want.includes(v.name));
      }
      if (opts.at) {
        if (!opts.views) views = [];
        for (const s of opts.at.split(',').map(Number)) views.push({ name: `at-${s}m`, s, speed: 14 });
      }
      await page.evaluate((dt) => window.__np.begin(dt), FRAME);
      for (const v of views) {
        const r = await page.evaluate(driveTo, { ...v, lead, dt: FRAME });
        if (!r.arrived) problems.push(`${v.name}: the car stopped ${r.missedBy.toFixed(0)} m short of the view`);
        if (!r.onRoad) problems.push(`${v.name}: the car is off the road`);
        const stats = await page.evaluate(() => window.__np.numbers());
        await shoot(v.name, `${r.s.toFixed(0)} m, ${r.kmh.toFixed(0)} km/h`, { s: round(r.s, 1), d: round(r.d), kmh: round(r.kmh, 1), arrived: r.arrived, stats });
      }
    } else {
      if (target.game) throw new Error(`the game page has no usable window.__game: missing ${link.missing.join(', ')} (the calls are listed at the top of tools/harness/lib/game.mjs)`);
      if (opts.list) throw new Error('this page has no window.__game, so it has no views');
      if (opts.queries) {
        for (const [i, q] of opts.queries.split(';').entries()) {
          await open(`${url}${url.includes('?') ? '&' : '?'}${q.trim()}`);
          await page.waitForTimeout(Number(opts.every ?? 2000));
          await shoot(`${String(i + 1).padStart(2, '0')}-${q.trim().replace(/[^\w.=-]+/g, '_') || 'plain'}`, q);
        }
      } else {
        for (let i = 0; i < Number(opts.shots ?? 4); i++) {
          if (i) await page.waitForTimeout(Number(opts.every ?? 2000));
          await shoot(`time-${i + 1}`, `after ${((i * Number(opts.every ?? 2000)) / 1000).toFixed(1)} s`);
        }
      }
    }
    problems.push(...new Set(log.errors));
    if (log.missing.length) problems.push(`missing files: ${[...new Set(log.missing)].join(', ')}`);
    const summary = await page.evaluate(() => window.__probe.summary());
    for (const e of summary.gpuErrors) problems.push('WebGPU error: ' + e.split('\n')[0]);
  } finally {
    await chrome?.close();
    await server?.close();
  }

  await contactSheet(shots, path.join(out, 'contact.png'));
  fs.writeFileSync(path.join(out, 'index.json'), JSON.stringify({ page: target.name, taken: new Date().toISOString(), seed: Number(opts.seed ?? 1), lead, problems, shots: shots.map((s) => ({ ...s, file: path.basename(s.file) })) }, null, 1));
  console.log(table(shots.map((s) => [s.name, s.label, s.picture.mean, s.stats?.drawCalls, s.stats?.triangles]), ['picture', 'where', 'brightness', 'draws', 'triangles']));
  for (const p of problems) console.log('PROBLEM  ' + p.slice(0, 400));
  console.log(`${shots.length} pictures, contact sheet: ${path.join(out, 'contact.png')}`);
  return problems.length ? 1 : 0;
}

if (isMain(import.meta.url)) {
  main().then((code) => process.exit(code), (e) => {
    console.error('drive failed: ' + (e?.message ?? e));
    process.exit(2);
  });
}
