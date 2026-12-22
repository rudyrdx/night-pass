// Integration check: open the assembled game in a separate headless Chrome (throwaway profile),
// let it drive, and report whether it boots, moves, draws and stays free of console errors.
//
//   node tools/lead/drive-check.mjs <url> <out-dir> [--seconds 30] [--every 5] [--keys "KeyW"] [--shots 3]
//                                                   [--framing <name>]
//
// --framing <name>: before the drive, put the car on the flattest straight of the track at
//                   60 km/h and save <out-dir>/framing-<name>.png, for judging the camera framing.
// Prints one JSON object. Drive screenshots go to <out-dir>/drive-<n>.png.
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const url = args[0];
const outDir = args[1];
const opt = (name, fallback) => {
  const i = args.indexOf('--' + name);
  return i >= 0 ? args[i + 1] : fallback;
};
if (!url || !outDir) {
  console.error('usage: node tools/lead/drive-check.mjs <url> <out-dir> [--seconds n] [--every n] [--keys a,b] [--shots n] [--framing name]');
  process.exit(2);
}
const seconds = Number(opt('seconds', 30));
const every = Number(opt('every', 5));
const shots = Number(opt('shots', 3));
const keys = opt('keys', '');
const framing = opt('framing', '');
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'],
});
const result = { url, bootMs: null, stage: null, report: {}, framing: null, samples: [], errors: [], warnings: 0, shots: [] };
try {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  page.on('console', (m) => {
    if (m.type() === 'error') result.errors.push(m.text().slice(0, 300));
    else if (m.type() === 'warning') result.warnings++;
  });
  page.on('pageerror', (e) => result.errors.push('[pageerror] ' + e.message.slice(0, 300)));
  const t0 = Date.now();
  await page.goto(url, { waitUntil: 'load' });
  // The boot is finished when window.__boot appears. A screenshot taken earlier is black.
  for (let i = 0; i < 240; i++) {
    if (await page.evaluate(() => !!window.__boot)) break;
    await page.waitForTimeout(500);
  }
  result.bootMs = Date.now() - t0;
  result.stage = await page.evaluate(() => window.__bootStage ?? null);
  result.report = await page.evaluate(() =>
    Object.fromEntries(Object.entries(window.__bootReport ?? {}).map(([k, v]) => [k, v.status + (v.note ? ': ' + v.note.slice(0, 200) : '')])),
  );

  if (framing) {
    // Wait for the engine to be running, then jump to the flattest straight.
    for (let i = 0; i < 40; i++) {
      const st = await page.evaluate(() => window.__boot.game.frame?.ignition?.state ?? 'running');
      if (st === 'running') break;
      await page.waitForTimeout(250);
    }
    result.framing = await page.evaluate(() => {
      const { track } = window.__boot;
      const f = { s: 0, position: [0, 0, 0], tangent: [0, 0, -1], right: [1, 0, 0], up: [0, 1, 0], halfWidth: 0, leftLimit: 0, rightLimit: 0, leftBarrier: 'none', rightBarrier: 'none', curvature: 0, grade: 0, bank: 0 };
      let best = { start: 0, len: 0 };
      let runStart = -1;
      const zones = track.zones ?? [];
      const inZone = (s) => zones.some((z) => s >= z.startS - 30 && s <= z.endS + 30);
      for (let s = 0; s <= track.length; s += 5) {
        track.frameAt(s, f);
        const flat = Math.abs(f.curvature) < 0.0015 && Math.abs(f.grade) < 0.02 && !inZone(s);
        if (flat && runStart < 0) runStart = s;
        if ((!flat || s + 5 > track.length) && runStart >= 0) {
          if (s - runStart > best.len) best = { start: runStart, len: s - runStart };
          runStart = -1;
        }
      }
      const s = best.start + Math.min(best.len * 0.25, 40);
      const g = window.__game;
      if (typeof g.jump === 'function') g.jump(s, 60 / 3.6);
      else window.__boot.sim.reset({ s, d: 0, speed: 60 / 3.6 });
      return { straightStart: Math.round(best.start), straightLength: Math.round(best.len), placedAt: Math.round(s) };
    });
    await page.waitForTimeout(1800);
    const file = join(outDir, `framing-${framing}.png`);
    await page.screenshot({ path: file });
    result.framing.file = file;
    result.framing.camera = await page.evaluate(() => {
      const c = window.__boot.game.frame.camera;
      const p = window.__boot.game.frame.pose;
      return { fovYdeg: Number(((c.fovY * 180) / Math.PI).toFixed(1)), eyeAboveCg: Number((c.position[1] - p.position[1]).toFixed(3)) };
    });
  }

  if (keys) for (const k of keys.split(',')) await page.keyboard.down(k.trim());
  const sample = () =>
    page.evaluate(() => {
      const out = {};
      try {
        const g = window.__game;
        const s = g.stats();
        const v = window.__boot.sim.state;
        out.fps = Math.round(s.fps);
        out.steps = s.steps ?? s.simSteps;
        out.kmh = Math.round(s.speedKmh ?? Math.abs(v.speed) * 3.6);
        out.s = Math.round(s.s ?? v.s);
        out.d = Number((s.d ?? v.d).toFixed(2));
        out.gear = s.gear ?? v.gear;
        out.rpm = Math.round(s.rpm ?? v.engine.rpm);
        out.phase = s.phase;
        out.lap = s.lap ? s.lap.phase + ' #' + s.lap.number + ' ' + s.lap.time.toFixed(1) + 's' : undefined;
        out.impacts = s.impacts;
        out.onRoad = s.onRoad;
        out.simMs = s.simMs !== undefined ? Number(s.simMs.toFixed(2)) : undefined;
        out.dropped = s.droppedTime !== undefined ? Number(s.droppedTime.toFixed(2)) : undefined;
      } catch (e) {
        out.gameError = String(e);
      }
      try {
        const r = window.__boot.renderer.stats();
        out.draws = r.drawCalls;
        out.sceneDraws = r.sceneDrawCalls;
        out.tris = r.triangles;
        out.materials = r.materials;
        out.textureMB = r.textureBytes ? Math.round(r.textureBytes / 1048576) : undefined;
        out.gpuMs = r.gpuMs !== null && r.gpuMs !== undefined ? Number(r.gpuMs.toFixed(2)) : null;
        out.cpuMs = r.cpuMs !== undefined ? Number(r.cpuMs.toFixed(2)) : undefined;
      } catch (e) {
        out.renderError = String(e);
      }
      const ig = window.__boot.game.frame?.ignition;
      if (ig) out.ignition = ig.state;
      return out;
    });
  let shotNo = 0;
  const shotAt = new Set(Array.from({ length: shots }, (_, i) => Math.max(every, Math.round(((i + 1) * seconds) / shots / every) * every)));
  for (let t = every; t <= seconds; t += every) {
    await page.waitForTimeout(every * 1000);
    const s = await sample();
    s.t = t;
    result.samples.push(s);
    if (shotAt.has(t)) {
      const file = join(outDir, `drive-${++shotNo}.png`);
      await page.screenshot({ path: file });
      result.shots.push(file);
    }
  }
  result.errors = [...new Set(result.errors)].slice(0, 25);
} finally {
  await browser.close();
}
console.log(JSON.stringify(result, null, 1));
