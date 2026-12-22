// Seam check: the things at the joins between modules that only a real run shows.
//
//   node tools/lead/seam-check.mjs <url-without-autostart> <out-dir>
//
// One separate headless Chrome (throwaway profile), one page load, no autopilot:
//   loading   is something on screen within a second of navigation, and where the boot time goes
//   start     the first key press (W, a real key event, held) starts the game AND drives off
//   launch    W held from the grid for 14 s: does the car go straight (lateral offset, wall hits)
//   mounts    head, dash and bumper camera captures on the same stretch (mount-<name>.png)
//   audio     dropouts on the audio thread during the boot and during driving (Chrome playbackStats)
//   ghost     the best-lap ghost's brake amount as it reaches the frame
// Prints one JSON object.
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const [url, outDir] = process.argv.slice(2);
if (!url || !outDir) {
  console.error('usage: node tools/lead/seam-check.mjs <url> <out-dir>');
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
const result = { url, loading: {}, boot: {}, start: {}, launch: {}, mounts: {}, audio: {}, ghost: {}, errors: [] };
try {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  page.on('console', (m) => { if (m.type() === 'error') result.errors.push(m.text().slice(0, 300)); });
  page.on('pageerror', (e) => result.errors.push('[pageerror] ' + e.message.slice(0, 300)));

  // --- loading -----------------------------------------------------------------------------
  const t0 = Date.now();
  await page.goto(url, { waitUntil: 'commit' });
  let firstText = null;
  const seen = [];
  for (let i = 0; i < 600; i++) {
    const st = await page.evaluate(() => ({ line: document.getElementById('boot-line')?.innerText ?? null, stage: document.getElementById('boot-stage')?.textContent ?? null, booted: !!window.__boot })).catch(() => null);
    if (st) {
      if (firstText === null && st.line) firstText = Date.now() - t0;
      if (st.stage && seen[seen.length - 1] !== st.stage) seen.push(st.stage);
      if (i === 6) await page.screenshot({ path: join(outDir, 'loading-early.png') });
      if (st.booted) break;
    }
    await page.waitForTimeout(150);
  }
  result.loading = { firstTextMs: firstText, stagesShown: seen, lineGoneAfterBoot: await page.evaluate(() => !document.getElementById('boot-line')) };
  result.boot = { ms: Date.now() - t0, times: await page.evaluate(() => window.__bootTimes ?? null), report: await page.evaluate(() => Object.fromEntries(Object.entries(window.__bootReport ?? {}).map(([k, v]) => [k, v.status + (v.note ? ': ' + v.note.slice(0, 120) : '')]))) };

  const audioStats = () =>
    page.evaluate(() => {
      const ctx = window.__boot.audio?.context;
      const p = ctx?.playbackStats;
      return ctx ? { state: ctx.state, underruns: p?.underrunEvents ?? null, underrunSeconds: p ? Number(p.underrunDuration.toFixed(3)) : null, totalSeconds: p ? Number(p.totalDuration.toFixed(1)) : null, baseLatencyMs: Math.round((ctx.baseLatency ?? 0) * 1000) } : null;
    });
  const car = () =>
    page.evaluate(() => {
      const b = window.__boot;
      const v = b.sim.state;
      const g = b.game;
      let impacts = null;
      try { impacts = g.stats().impacts ?? null; } catch { /* stand-in */ }
      const q = v.orientation;
      const yaw = Math.atan2(2 * (q[3] * q[1] + q[0] * q[2]), 1 - 2 * (q[1] * q[1] + q[0] * q[0]));
      return { s: Number(v.s.toFixed(1)), d: Number(v.d.toFixed(2)), kmh: Math.round(Math.abs(v.speed) * 3.6), gear: v.gear, rpm: Math.round(v.engine.rpm), steer: Number(v.steerInput.toFixed(2)), yaw: Number(yaw.toFixed(3)), tc: v.tcActive, onRoad: v.onRoad, impacts, phase: g.phase ?? g.race?.phase ?? null, ignition: g.frame?.ignition?.state ?? null };
    });

  result.audio.afterBoot = await audioStats();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: join(outDir, 'standby.png') });
  result.start.before = await car();

  // --- start key and W-only launch ------------------------------------------------------------
  await page.keyboard.down('KeyW');
  const trace = [];
  for (let i = 0; i < 28; i++) {
    await page.waitForTimeout(500);
    trace.push({ t: (i + 1) * 0.5, ...(await car()) });
  }
  await page.screenshot({ path: join(outDir, 'launch-14s.png') });
  await page.keyboard.up('KeyW');
  const moving = trace.find((p) => p.kmh >= 5);
  const d0 = result.start.before.d;
  result.start.drivesOffOnFirstKey = !!moving;
  result.start.movingAfterSeconds = moving ? moving.t : null;
  result.launch = {
    maxLateralDrift: Number(Math.max(...trace.map((p) => Math.abs(p.d - d0))).toFixed(2)),
    endKmh: trace[trace.length - 1].kmh,
    endS: trace[trace.length - 1].s,
    impacts: trace[trace.length - 1].impacts,
    offRoad: trace.some((p) => p.onRoad === false),
    maxSteerFromAssist: Number(Math.max(...trace.map((p) => Math.abs(p.steer))).toFixed(2)),
    trace: trace.filter((_, i) => i % 2 === 1).map((p) => `${p.t}s s=${p.s} d=${p.d} ${p.kmh}km/h g${p.gear} steer=${p.steer}${p.tc ? ' TC' : ''}${p.onRoad === false ? ' OFF' : ''}`),
  };
  result.audio.afterLaunch = await audioStats();

  // --- camera mounts on the same stretch -------------------------------------------------------
  const where = await page.evaluate(() => {
    const { track } = window.__boot;
    const f = { s: 0, position: [0, 0, 0], tangent: [0, 0, -1], right: [1, 0, 0], up: [0, 1, 0], halfWidth: 0, leftLimit: 0, rightLimit: 0, leftBarrier: 'none', rightBarrier: 'none', curvature: 0, grade: 0, bank: 0 };
    const zones = track.zones ?? [];
    let best = { start: 0, len: 0 }, run = -1;
    for (let s = 0; s <= track.length; s += 5) {
      track.frameAt(s, f);
      const flat = Math.abs(f.curvature) < 0.0015 && Math.abs(f.grade) < 0.02 && !zones.some((z) => s >= z.startS - 30 && s <= z.endS + 30);
      if (flat && run < 0) run = s;
      if ((!flat || s + 5 > track.length) && run >= 0) { if (s - run > best.len) best = { start: run, len: s - run }; run = -1; }
    }
    return best.start + Math.min(best.len * 0.25, 40);
  });
  await page.evaluate(() => window.__boot.game.setAutopilot?.(true));
  for (const mount of ['head', 'dash', 'bumper']) {
    const ok = await page.evaluate(([m, s]) => {
      const g = window.__boot.game;
      if (typeof g.setCamera !== 'function') return 'game has no setCamera';
      g.setCamera(m);
      if (typeof g.jumpTo === 'function') g.jumpTo(s, 60 / 3.6);
      return true;
    }, [mount, where]);
    await page.waitForTimeout(2200);
    const file = join(outDir, `mount-${mount}.png`);
    await page.screenshot({ path: file });
    result.mounts[mount] = { set: ok, reported: await page.evaluate(() => window.__boot.game.frame?.camera?.mount ?? null), file };
  }
  await page.evaluate(() => window.__boot.game.setCamera?.('head'));

  // --- ghost brake as it reaches the frame -----------------------------------------------------
  result.ghost = await page.evaluate(() => {
    const g = window.__boot.game;
    const f = g.frame;
    return { hasBest: !!(g.best?.lap ?? g.race?.bestLap), frameGhost: f?.ghost ? { visible: f.ghost.visible, brake: f.ghost.brake } : null, note: 'the brake amount can only be non-zero once a best lap exists and the ghost is braking' };
  });

  await page.waitForTimeout(4000);
  result.audio.end = await audioStats();
  result.errors = [...new Set(result.errors)].slice(0, 20);
} finally {
  await browser.close();
}
console.log(JSON.stringify(result, null, 1));
