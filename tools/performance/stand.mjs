// The test stand that profile.mjs, pair.mjs and frames.mjs share: a quiet machine, one Chrome of our own, a
// production build served from a folder, and the same recorded drive on any map. See docs/performance-checks.md.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { launchChrome } from '../harness/lib/browser.mjs';
import { acquire, currentHolder } from '../harness/lib/lock.mjs';
import { processes, testChromes, tree, watchGpu, gpuUse } from '../harness/lib/machine.mjs';
import { prepare } from './capture.mjs';
import { monitor } from './load.mjs';
import { installPasses } from './passes.mjs';

export const MAPS = ['mountain', 'city', 'yard'];
export const MOUNTS = ['head', 'dash', 'bumper'];
export const STEPS = 5400; // 45 s at 120 steps a second

// ---------------------------------------------------------------------------
// A quiet machine
// ---------------------------------------------------------------------------

/** Minutes until the next turn; 0 inside one. NP_BENCH_TURN='30-55': a run may begin in these minutes of every hour. */
export function untilTurn(turn = process.env.NP_BENCH_TURN, now = new Date()) {
  if (!turn) return 0;
  const [from, to] = turn.split('-').map(Number), at = now.getMinutes() + now.getSeconds() / 60;
  assert(from >= 0 && from < to && to <= 60, 'NP_BENCH_TURN looks like 30-55');
  return at >= from && at < to ? 0 : (from - at + 60) % 60;
}

/**
 * Asks other work to pause (NP_BENCH_WANTED names the file that says so), waits until the machine is quiet as
 * load.mjs defines it and nobody else uses the graphics card, takes the measurement lock, runs `measure`, and
 * tidies up. Throws when the machine does not get quiet in `minutes`: somebody is using it.
 *
 * With `timing: false`, for runs whose result does not depend on how busy the machine is, nobody is asked to pause and
 * the processor may be as busy as it likes. The lock is taken all the same: one browser at a time.
 */
export async function quietWindow(what, measure, { minutes = 10, timing = true, cpu = timing ? 30 : 101, gpu = timing ? 10 : 50, chromeArgs = [] } = {}) {
  const sign = timing ? process.env.NP_BENCH_WANTED : null;
  let until = Date.now() + minutes * 60000;
  const say = (text) => console.log(new Date().toTimeString().slice(0, 8), text);
  let release = null, chrome = null, card = null, watch = null;
  const ask = () => { if (sign) fs.writeFileSync(sign, `${process.pid} ${what}\n`); };
  // Only our own: by the time this process ends, the next one may have put up its sign.
  const tidy = () => {
    try {
      if (sign && fs.readFileSync(sign, 'utf8').startsWith(process.pid + ' ')) fs.rmSync(sign, { force: true });
    } catch { /* gone */ }
  };
  process.once('exit', tidy);
  // A run that goes on past the hour takes its sign down all the same.
  const over = setInterval(() => {
    if (process.env.NP_BENCH_TURN && new Date().getMinutes() < Number(process.env.NP_BENCH_TURN.split('-')[0])) tidy();
  }, 5000);
  try {
    card = watchGpu();
    await card.ready();
    const take = monitor();
    let calm = 0, last = '';
    let asked = false;
    while (calm < 3) {
      const rest = untilTurn();
      if (rest) {
        // Somebody else's turn: nothing of ours stands in their way until it is over.
        tidy();
        release?.();
        release = null;
        asked = false;
        calm = 0;
        say(`not our turn, ${rest.toFixed(0)} minutes to go`);
        await sleep(rest * 60000 + 500);
        until = Date.now() + minutes * 60000;
        take();
        continue;
      }
      if (!asked) ask();
      asked = true;
      if (Date.now() > until) throw new Error(`The machine did not get quiet in ${minutes} minutes: ${last}`);
      const from = Date.now();
      await sleep(3000);
      const { load, freeGiB } = take();
      const use = gpuUse(card.samples, from - 2500, Date.now(), new Set());
      const others = release ? null : currentHolder();
      const busy = [];
      if (others) busy.push(`the lock is held by ${others.pid} (${others.what})`);
      if (load > cpu) busy.push(`processor ${load.toFixed(0)}%`);
      if (freeGiB < 4) busy.push(`${freeGiB.toFixed(1)} GiB free`);
      if (use.others > gpu) busy.push(`graphics card ${use.others.toFixed(0)}% (${Object.keys(use.byName).join(', ')})`);
      calm = busy.length ? 0 : calm + 1;
      if (busy.length && busy.join() !== last) say('waiting: ' + (last = busy.join('; ')));
      if (calm === 1 && !release) release = acquire(what, 40 * 60000);
      if (calm && !release) calm = 0;
    }
    const strangers = testChromes(processes(), tree(processes(), process.pid));
    if (strangers.length) say(`note: ${strangers.length} test Chrome of another agent is open (${strangers.map((p) => p.id)})`);
    say('quiet, measuring ' + what);
    chrome = await launchChrome({ args: chromeArgs });
    take();
    const loads = [];
    watch = setInterval(() => loads.push(take().load), 3000);
    const result = await measure(chrome.browser, { card, chromePid: chrome.pid, say });
    if (timing && loads.length) say(`the whole processor meanwhile, this run included: ${median(loads).toFixed(0)}% in the middle, ${Math.max(...loads).toFixed(0)}% at most`);
    return result;
  } finally {
    clearInterval(over);
    clearInterval(watch);
    await chrome?.close();
    card?.stop();
    release?.();
    tidy();
  }
}

/** What the card itself did meanwhile: a clock that moved makes two measurements unequal. */
export function cardState(card, from, to = Date.now()) {
  const rows = card.card.filter((x) => x.t >= from && x.t <= to);
  if (!rows.length) return null;
  const mid = (key) => rows.map((x) => x[key]).sort((a, b) => a - b)[rows.length >> 1];
  return { clock: mid('clock'), clockLow: Math.min(...rows.map((x) => x.clock)), clockHigh: Math.max(...rows.map((x) => x.clock)),
    memClock: mid('memClock'), tempC: Math.max(...rows.map((x) => x.tempC)), util: mid('util'), states: [...new Set(rows.map((x) => x.pstate))].join(' ') };
}

/**
 * 'slow': the clocks a browser gets by itself, which on the GTX 1060 of this desktop is 708 of 1911 MHz, about as fast
 * as the graphics in the owner's laptop. 'full': the working clocks. Returns the function that lets go again.
 */
export async function clocks(which) {
  assert(['slow', 'full'].includes(which), 'clocks are slow or full');
  if (which === 'slow') return async () => {};
  const holder = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', fileURLToPath(new URL('hold-clocks.ps1', import.meta.url))],
    { stdio: ['pipe', 'pipe', 'inherit'] });
  const gone = new Promise((done) => holder.once('exit', done));
  await Promise.race([new Promise((done) => holder.stdout.once('data', done)), gone.then(() => { throw new Error('the clocks could not be held'); })]);
  process.once('exit', () => holder.kill());
  return async () => {
    holder.stdin.end();
    await gone;
  };
}

/**
 * The driver may lift or drop the clocks in the middle of a run. Of `pieces` ({ t0, t1 } in wall time) this keeps those that
 * ran at the clock most of them had, and says how many it left out.
 */
export function steady(card, pieces) {
  const at = pieces.map(({ t0, t1 }) => {
    const seen = new Set(card.filter((x) => x.t >= t0 - 500 && x.t <= t1 + 1500).map((x) => x.memClock + '/' + Math.round(x.clock / 100)));
    return seen.size === 1 ? [...seen][0] : 'changing';
  });
  const count = new Map();
  for (const x of at) if (x !== 'changing') count.set(x, (count.get(x) ?? 0) + 1);
  const usual = [...count].sort((a, b) => b[1] - a[1])[0]?.[0];
  return { kept: pieces.filter((_, i) => at[i] === usual), left: at.filter((x) => x !== usual).length };
}

// ---------------------------------------------------------------------------
// A build in a page
// ---------------------------------------------------------------------------

const TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css', json: 'application/json', wasm: 'application/wasm', svg: 'image/svg+xml',
  png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', avif: 'image/avif', woff2: 'font/woff2', mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav' };

/** Serves a build folder on a free port of this machine only. */
export async function serve(folder) {
  const root = path.resolve(folder);
  assert(fs.existsSync(path.join(root, 'index.html')), folder + ' is not a production build');
  const server = http.createServer((request, response) => {
    const name = decodeURIComponent(new URL(request.url, 'http://x').pathname);
    const file = path.join(root, name.endsWith('/') ? name + 'index.html' : name);
    if (!file.startsWith(root) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return response.writeHead(404).end();
    const body = fs.readFileSync(file);
    // The two policies give the page a clock of 0.005 ms instead of 0.1 ms. Nothing else in the game depends on them.
    response.writeHead(200, { 'Content-Type': TYPES[path.extname(file).slice(1)] ?? 'application/octet-stream', 'Content-Length': body.length,
      'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' }).end(body);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return { url: `http://127.0.0.1:${server.address().port}/`, close: () => new Promise((done) => { server.closeAllConnections(); server.close(done); }) };
}

/** Opens a build on a map, seeded and stopped, with the pass timer and the driver installed. */
export async function openBuild(browser, folder, { map, quality, width, height, query = '' }) {
  const server = await serve(folder);
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' || /validation error|WGSL|shader module/i.test(m.text())) errors.push(m.text().slice(0, 300));
  });
  const close = async () => {
    await context.close().catch(() => {});
    await server.close();
  };
  try {
    await page.addInitScript(prepare, true);
    await page.addInitScript(installPasses);
    await page.addInitScript(installDriver);
    // The page takes the first value of a name, so `query` can overrule the rest.
    await page.goto(`${server.url}?${query ? query + '&' : ''}map=${map}&quality=${quality}&cap=0&music=0&report=0&autostart=1`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__bootTimes, null, { timeout: 120000 });
    const info = await page.evaluate(() => {
      window.__passes.attach();
      const { renderer, quality: q, map: m, report } = window.__boot;
      const s = renderer.stats();
      return { quality: q, map: m, backend: s.backend, output: [s.outputWidth, s.outputHeight], internal: [s.internalWidth, s.internalHeight],
        vendor: renderer.renderer.backend.device.adapterInfo?.vendor, broken: Object.entries(report).filter(([, v]) => v.status !== 'real').map(([k]) => k) };
    });
    assert(!info.broken.length, 'Stand-ins instead of: ' + info.broken);
    assert.deepEqual([info.map, info.quality, info.backend, ...info.output], [map, quality, 'webgpu', width, height]);
    return { page, info, errors, close };
  } catch (error) {
    await close();
    error.message += errors.length ? '\n  ' + errors.slice(0, 4).join('\n  ') : '';
    throw error;
  }
}

// ---------------------------------------------------------------------------
// The drive
// ---------------------------------------------------------------------------

/**
 * In the page. The car is driven by a recording, frame by frame: two simulation steps, then a picture, so two builds
 * draw the same frames, whatever their speed. `window.__drive` has everything the tools call.
 */
export function installDriver() {
  const round = Math.round;
  const D = (window.__drive = {
    /** Records the drive every build repeats: the autopilot on a lap, a script of slides and circles in the yard. */
    async record(steps, script) {
      const { game: g, input } = window.__boot;
      window.seedRoute();
      g.stop();
      if (script) {
        const rows = script.flatMap(([n, steer, throttle, brake, handbrake]) =>
          Array(n).fill({ steer, throttle, brake, handbrake, shiftUp: false, shiftDown: false, analog: true }));
        let at = 0;
        input.sample = () => rows[at++ % rows.length];
        g.jumpTo(g.stats().s, 0);
      } else {
        g.setAutopilot(true);
        g.jumpTo(180, 18);
      }
      g.stop();
      const speeds = [];
      for (let i = 0; i < steps / 120; i++) {
        g.stepSim(120);
        speeds.push(round(g.stats().speedKmh));
        await new Promise(requestAnimationFrame);
      }
      const end = g.stats(), tape = g.getReplay('current');
      return { tape, speeds, impacts: end.impacts, respawns: end.respawns };
    },

    /** Puts the car at a step of the drive in one of the camera views. The same call gives the same pictures. */
    seek(tape, step, mount, settings) {
      const g = window.__boot.game;
      window.seedRoute();
      if (settings) g.setSettings(settings);
      if (mount !== g.cameraMount) g.setCamera(mount);
      g.playReplay(tape);
      g.stop();
      if (step) g.stepSim(step);
      D.at = step;
    },

    skip(steps) {
      window.__boot.game.stepSim(steps);
      D.at += steps;
    },

    /** Draws `n` frames one behind the other and returns, for each, the graphics card's and the processor's times. */
    async frames(n, timed = true) {
      const { game: g } = window.__boot;
      const P = window.__passes, rows = [];
      let before = null;
      for (let i = 0; i < n; i++) {
        P.simMs = P.renderMs = 0;
        P.armed = timed;
        const t0 = performance.now();
        g.step(2);
        const ms = performance.now() - t0;
        D.at += 2;
        const row = { step: D.at, cpu: ms, render: P.renderMs, sim: P.simMs };
        rows.push(row);
        const read = timed ? P.read().then((times) => Object.assign(row, times)) : P.idle();
        if (before) await before; // one frame ahead of the card, as in the game, so that it never waits for the processor long
        before = read;
      }
      await before;
      // Between two frames the card copies what the processor sent for the next one. It has no pause there: it is behind.
      rows.forEach((row, i) => { row.lead = timed && i ? row.start - rows[i - 1].end : 0; });
      return rows;
    },

    /** The picture just drawn, as bytes. Has to be called in the same task as the draw. */
    grab() {
      const canvas = window.__boot.renderer.renderer.domElement;
      const copy = new OffscreenCanvas(canvas.width, canvas.height);
      const to = copy.getContext('2d', { willReadFrequently: true });
      to.drawImage(canvas, 0, 0);
      return to.getImageData(0, 0, canvas.width, canvas.height);
    },

    /** Draws `n` frames and returns a fingerprint of each; the last one is kept for `kept()`. */
    async pictures(n, keep = [n - 1]) {
      const g = window.__boot.game, out = [];
      D.saved = {};
      for (let i = 0; i < n; i++) {
        g.step(2);
        const picture = D.grab();
        D.at += 2;
        const hash = await crypto.subtle.digest('SHA-256', picture.data);
        if (keep.includes(i)) D.saved[i] = picture;
        out.push([...new Uint8Array(hash, 0, 12)].map((b) => b.toString(16).padStart(2, '0')).join(''));
      }
      return out;
    },

    /** A kept picture as base64 of its bytes without the alpha channel. */
    saved: {},
    async kept(i) {
      const { data } = D.saved[i];
      const rgb = new Uint8Array((data.length / 4) * 3);
      for (let a = 0, b = 0; a < data.length; a += 4) {
        rgb[b++] = data[a];
        rgb[b++] = data[a + 1];
        rgb[b++] = data[a + 2];
      }
      const url = await new Promise((done) => {
        const reader = new FileReader();
        reader.onload = () => done(reader.result);
        reader.readAsDataURL(new Blob([rgb]));
      });
      return url.slice(url.indexOf(',') + 1);
    },

    where() {
      const { hash, s, speedKmh, impacts } = window.__boot.game.stats();
      return { hash, s: round(s), kmh: round(speedKmh), impacts, step: D.at };
    },

    /**
     * The drive in real time from step `from` to step `to`. A row for each frame: [step, when it was drawn, processor
     * time of the whole frame, of the draw call, of the simulation], times in ms.
     */
    realtime(tape, from, to, mount) {
      return new Promise((done, fail) => {
        const { game: g } = window.__boot;
        const P = window.__passes, rows = [], { tick } = g;
        const stop = () => {
          clearTimeout(late);
          g.stop();
          delete g.tick;
        };
        const late = setTimeout(() => fail(Error('the drive took too long'), stop()), ((to - from) / 120) * 3000 + 20000);
        const lead = Math.min(from, 360);
        D.seek(tape, from - lead, mount);
        P.simMs = P.renderMs = P.steps = 0;
        const dropped = g.stats().droppedTime;
        let hidden = false;
        g.tick = function (now) {
          const t0 = performance.now();
          tick.call(this, now);
          D.at += P.steps;
          if (D.at >= from) rows.push([D.at, now, performance.now() - t0, P.renderMs, P.simMs]);
          P.simMs = P.renderMs = P.steps = 0;
          hidden ||= document.hidden;
          if (D.at < to) return;
          stop();
          done({ rows, dropped: g.stats().droppedTime - dropped, hidden });
        };
        g.run();
      });
    },
  });
}

/** What the yard's driver does, [steps, steer, throttle, brake, handbrake]: circles, a slalom, full throttle, a slide. */
const YARD = [
  [360, 0, 0.9, 0, 0], [480, 0.55, 0.45, 0, 0], [480, -0.55, 0.45, 0, 0],
  [120, 0.35, 0.6, 0, 0], [120, -0.35, 0.6, 0, 0], [120, 0.35, 0.6, 0, 0], [120, -0.35, 0.6, 0, 0],
  [90, 0.8, 0.2, 0, 1], [390, 0.5, 0.8, 0, 0], [240, -0.4, 0.5, 0.2, 0],
];

/** The recorded drive of a map, from `folder`, or driven now and kept there. The simulation is the same in every build. */
export async function drive(folder, map, browser, build) {
  const file = path.join(folder, `drive-${map}.json`);
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  const game = await openBuild(browser, build, { map, quality: 'low', width: 640, height: 360 });
  try {
    const made = await game.page.evaluate(([steps, script]) => window.__drive.record(steps, script), [STEPS, map === 'yard' ? YARD : null]);
    assert.equal(made.tape?.steps, STEPS);
    console.log(`recorded ${map}: ${made.speeds.join(' ')} km/h, ${made.impacts} impacts, ${made.respawns} respawns`);
    assert(made.tape.ops.length === 0 && made.respawns === 0, 'the drive has to be free of respawns');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(made.tape));
    return made.tape;
  } finally {
    await game.close();
  }
}

// ---------------------------------------------------------------------------
// Numbers
// ---------------------------------------------------------------------------

export function quantile(values, share) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * share) - 1))] : NaN;
}

export const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b), n = sorted.length;
  return n ? (sorted[(n - 1) >> 1] + sorted[n >> 1]) / 2 : NaN;
};

export function options(argv, defaults) {
  const out = { ...defaults };
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i].replace(/^--/, '');
    assert(argv[i].startsWith('--') && name in defaults, `unknown option ${argv[i]}; there are: ${Object.keys(defaults).map((k) => '--' + k).join(' ')}`);
    out[name] = typeof defaults[name] === 'boolean' ? true : argv[++i];
  }
  return out;
}

export const sized = (text) => {
  const [width, height] = text.split('x').map(Number);
  assert(width > 0 && height > 0, 'a size looks like 1280x720');
  return { width, height };
};

/** 'medium:1920x1080:full' -> what to open and at which clocks. */
export function parseCase(text) {
  const [quality, size, clock = 'slow'] = text.split(':');
  return { quality, size, clock, ...sized(size) };
}
