// Playtest helpers: a separate headless Chrome with a throwaway profile, real key
// presses, screenshots, and the game's own state read through window.__boot.
import { launchChrome } from '../harness/lib/browser.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

// Where playtest results go: NP_QA_OUT, or the agents folder that belongs to this checkout.
const repoRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)));
export const OUT = process.env.NP_QA_OUT ?? join(homedir(), '.claude', 'projects', repoRoot.replace(/[^A-Za-z0-9]/g, '-'), 'agents', 'qa');
export const URL_DEFAULT = 'http://127.0.0.1:7180/';
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launch({ headed = false, w = 1920, h = 1080 } = {}) {
  // The harness launcher: its own Chrome process, throwaway profile, and a close that ends at once.
  const { browser, close } = await launchChrome({ headless: !headed, args: ['--autoplay-policy=no-user-gesture-required'] });
  const context = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  // Longest gap between two animation frames since it was last read: how a hitch is seen.
  await context.addInitScript(() => {
    const q = (window.__qa = { maxGap: 0, last: 0, frames: 0 });
    const loop = (t) => {
      if (q.last) q.maxGap = Math.max(q.maxGap, t - q.last);
      q.last = t;
      q.frames++;
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  });
  return { browser: { close }, context };
}
/** Opens the game and returns { page, log, t0 }. Does not wait for the boot. */
export async function openPage(context, url = URL_DEFAULT) {
  const page = await context.newPage();
  const log = { errors: [], warnings: [], dialogs: [] };
  page.on('console', (m) => {
    const t = m.type();
    if (t === 'error') log.errors.push(m.text().slice(0, 400));
    else if (t === 'warning') log.warnings.push(m.text().slice(0, 200));
  });
  page.on('pageerror', (e) => log.errors.push('[pageerror] ' + e.message.slice(0, 400)));
  page.on('dialog', (d) => {
    log.dialogs.push(d.type() + ': ' + d.message().slice(0, 100));
    d.accept().catch(() => {});
  });
  const t0 = Date.now();
  await page.goto(url, { waitUntil: 'commit' });
  return { page, log, t0 };
}

export async function waitBoot(page, maxMs = 120000) {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    if (await page.evaluate(() => !!window.__boot).catch(() => false)) return Date.now() - t0;
    await sleep(250);
  }
  return null;
}

/** Everything a playtest wants to know about this instant. */
export function state(page) {
  return page.evaluate(() => {
    const o = {};
    try {
      const b = window.__boot;
      const g = b.game;
      const s = g.stats();
      const v = b.sim.state;
      const f = g.frame ?? {};
      o.phase = s.phase;
      o.paused = s.paused;
      o.driver = s.driver;
      o.fps = Math.round(s.fps ?? 0);
      o.kmh = +(Math.abs(v.speed) * 3.6).toFixed(1);
      o.speed = +v.speed.toFixed(2);
      o.s = +v.s.toFixed(1);
      o.d = +v.d.toFixed(2);
      o.gear = v.gear;
      o.rpm = Math.round(v.engine.rpm);
      o.onRoad = v.onRoad;
      o.steer = +v.steerInput.toFixed(2);
      o.brake = +v.brake.toFixed(2);
      o.throttle = +v.engine.throttle.toFixed(2);
      o.scrape = +v.scrape.toFixed(2);
      o.impacts = s.impacts;
      o.respawns = s.respawns;
      o.dropped = +(s.droppedTime ?? 0).toFixed(2);
      o.lap = { phase: s.lap.phase, n: s.lap.number, t: +s.lap.time.toFixed(2), sector: s.lap.sector, valid: s.lap.valid, delta: s.lap.delta === null ? null : +s.lap.delta.toFixed(2), clip: s.lap.clip, dist: +s.lap.distance.toFixed(0) };
      o.best = s.best.lap === null ? null : +s.best.lap.toFixed(2);
      o.last = s.lastLap ? { t: +s.lastLap.time.toFixed(2), valid: s.lastLap.valid, rating: s.lastLap.rating } : null;
      o.ignition = f.ignition ? f.ignition.state : undefined;
      o.mount = g.cameraMount;
      o.env = f.env ? { rain: +f.env.rain.toFixed(2), mist: +f.env.mist.toFixed(2), enclosed: +f.env.enclosed.toFixed(2), wiper: +f.env.wiper.toFixed(2) } : undefined;
      o.horn = !!f.horn;
      o.ghost = f.ghost ? !!f.ghost.visible : undefined;
      o.high = f.headlights ? f.headlights.highBeam : undefined;
      o.y = +v.position[1].toFixed(2);
      o.finite = Number.isFinite(v.position[0] + v.position[1] + v.position[2] + v.speed);
      if (window.__qa) { o.gap = Math.round(window.__qa.maxGap); window.__qa.maxGap = 0; }
      // Heading against the road, radians, + = pointing right of the road direction.
      const fr = { s: 0, position: [0, 0, 0], tangent: [0, 0, -1], right: [1, 0, 0], up: [0, 1, 0], halfWidth: 0, leftLimit: 0, rightLimit: 0, leftBarrier: 'none', rightBarrier: 'none', curvature: 0, grade: 0, bank: 0 };
      b.track.frameAt(v.s, fr);
      const q = v.orientation;
      // forward = rotate (0,0,-1) by q
      const fx = -(2 * (q[0] * q[2] + q[3] * q[1]));
      const fz = -(1 - 2 * (q[0] * q[0] + q[1] * q[1]));
      const cross = fr.tangent[2] * fx - fr.tangent[0] * fz; // sign: + when forward is to the right of the tangent
      const dot = fr.tangent[0] * fx + fr.tangent[2] * fz;
      o.head = +Math.atan2(-cross, dot).toFixed(3);
      o.half = +fr.halfWidth.toFixed(2);
      o.limits = [+fr.leftLimit.toFixed(2), +fr.rightLimit.toFixed(2)];
      o.k = +fr.curvature.toFixed(4);
      o.grade = +fr.grade.toFixed(3);
      // Curvature of the road ahead, every 10 m out to 160 m.
      const L = b.track.length;
      o.ahead = [];
      for (let x = 0; x <= 160; x += 10) {
        b.track.frameAt((((v.s + x) % L) + L) % L, fr);
        o.ahead.push(+fr.curvature.toFixed(4));
      }
      o.len = +L.toFixed(0);
      const z = (b.track.zones ?? []).find((zz) => v.s >= zz.startS && v.s <= zz.endS);
      o.zone = z ? z.kind : null;
    } catch (e) {
      o.error = String(e).slice(0, 200);
    }
    return o;
  });
}

let shotCounter = 0;
/** JPEG screenshot into the session folder; returns its path. */
export async function shot(page, dir, name) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${String(++shotCounter).padStart(3, '0')}-${name}.jpg`);
  await page.screenshot({ path: file, type: 'jpeg', quality: 72 });
  return file;
}

/** A contact sheet of screenshots with a caption under each. */
export async function sheet(files, captions, outFile, { cols = 4, tileW = 640 } = {}) {
  if (!files.length) return null;
  const tileH = Math.round((tileW * 9) / 16);
  const cap = 26;
  const rows = Math.ceil(files.length / cols);
  const composites = [];
  for (let i = 0; i < files.length; i++) {
    const x = (i % cols) * tileW;
    const y = Math.floor(i / cols) * (tileH + cap);
    const img = await sharp(files[i]).resize(tileW, tileH, { fit: 'fill' }).jpeg({ quality: 80 }).toBuffer();
    composites.push({ input: img, left: x, top: y });
    const text = String(captions[i] ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').slice(0, 90);
    const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${tileW}" height="${cap}"><rect width="100%" height="100%" fill="#111"/><text x="6" y="18" font-family="Consolas, monospace" font-size="15" fill="#9f9">${text}</text></svg>`);
    composites.push({ input: svg, left: x, top: y + tileH });
  }
  await sharp({ create: { width: cols * tileW, height: rows * (tileH + cap), channels: 3, background: '#000' } })
    .composite(composites)
    .jpeg({ quality: 82 })
    .toFile(outFile);
  return outFile;
}

/** Mean brightness and contrast of a region of a screenshot: [x, y, w, h] as fractions of the frame. */
export async function region(file, [fx, fy, fw, fh]) {
  const meta = await sharp(file).metadata();
  const left = Math.round(fx * meta.width);
  const top = Math.round(fy * meta.height);
  const width = Math.round(fw * meta.width);
  const height = Math.round(fh * meta.height);
  const { data } = await sharp(file).extract({ left, top, width, height }).greyscale().resize(96, 54, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true });
  let sum = 0;
  for (const v of data) sum += v;
  const mean = sum / data.length;
  let varSum = 0;
  // Local contrast: mean absolute difference between horizontal neighbours.
  let edge = 0;
  for (let i = 0; i < data.length; i++) {
    varSum += (data[i] - mean) ** 2;
    if (i % 96) edge += Math.abs(data[i] - data[i - 1]);
  }
  return { mean: +mean.toFixed(1), sd: +Math.sqrt(varSum / data.length).toFixed(1), edge: +(edge / data.length).toFixed(2) };
}

export function save(dir, name, obj) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), JSON.stringify(obj, null, 1));
}

/** Hold a set of keys exactly: presses what is missing, releases what is extra. */
export function keyHolder(page) {
  const down = new Set();
  return {
    async set(wanted) {
      for (const k of [...down]) if (!wanted.includes(k)) { await page.keyboard.up(k); down.delete(k); }
      for (const k of wanted) if (!down.has(k)) { await page.keyboard.down(k); down.add(k); }
    },
    async release() {
      for (const k of [...down]) await page.keyboard.up(k);
      down.clear();
    },
    get held() { return [...down]; },
  };
}

export async function tap(page, key, ms = 70) {
  await page.keyboard.down(key);
  await sleep(ms);
  await page.keyboard.up(key);
}



