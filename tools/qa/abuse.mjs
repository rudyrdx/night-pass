// Things people do: both steer keys, mashing restart, a long pause mid-corner, switching tabs,
// resizing, reversing over the line, parking in a wall, hitting a wall at speed, leaving it idle.
//
//   node tools/qa/abuse.mjs [--round 1] [--url http://127.0.0.1:7180/] [--only a,b,c] [--idle 120]
//
// Real key presses in a separate headless Chrome. The autopilot or a jump is used only to get
// the car to the place where the test starts.
import { join } from 'node:path';
import { OUT, URL_DEFAULT, launch, openPage, waitBoot, state, shot, sheet, region, save, sleep, tap, keyHolder } from './lib.mjs';

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf('--' + n); return i >= 0 ? args[i + 1] : d; };
const round = opt('round', '1');
const url = opt('url', URL_DEFAULT);
const only = opt('only', '').split(',').filter(Boolean);
const idleSeconds = Number(opt('idle', 120));
const dir = join(OUT, `r${round}-abuse`);

const { browser, context } = await launch();
const out = { url, parts: {} };
const shots = [];
const caps = [];
try {
  const { page, log } = await openPage(context, url);
  out.bootMs = await waitBoot(page);
  await sleep(1200);
  await tap(page, 'Enter');
  for (let i = 0; i < 100; i++) { const s = await state(page); if (s.ignition === 'running' && s.phase === 'driving') break; await sleep(100); }
  await sleep(800);
  const hold = keyHolder(page);
  const game = (fn, ...a) => page.evaluate(([f, args]) => window.__boot.game[f](...args), [fn, a]);
  const snap = async (name, note = '') => {
    const s = await state(page);
    shots.push(await shot(page, dir, name));
    caps.push(`${name} ${s.kmh}km/h s=${s.s} d=${s.d} ${s.lap.phase}#${s.lap.n} ${s.lap.t}s${s.paused ? ' PAUSED' : ''} ${note}`);
    return s;
  };
  const pick = (s) => ({ kmh: s.kmh, s: s.s, d: s.d, head: s.head, gear: s.gear, lap: s.lap, best: s.best, last: s.last, paused: s.paused, imp: s.impacts, onRoad: s.onRoad, finite: s.finite, gap: s.gap, y: s.y, steer: s.steer });
  const until = async (pred, ms, step = 60) => {
    const t0 = Date.now();
    let s = await state(page);
    while (!pred(s) && Date.now() - t0 < ms) { await sleep(step); s = await state(page); }
    return s;
  };
  const part = async (name, fn) => {
    if (only.length && !only.includes(name)) return;
    const errorsBefore = log.errors.length;
    try {
      out.parts[name] = await fn();
    } catch (e) {
      out.parts[name] = { crashed: String(e).slice(0, 300) };
    }
    await hold.release();
    await game('setAutopilot', false).catch(() => {});
    const fresh = log.errors.slice(errorsBefore);
    if (fresh.length) out.parts[name].consoleErrors = [...new Set(fresh)].slice(0, 8);
  };

  await part('bothSteerKeys', async () => {
    await tap(page, 'Backspace');
    await sleep(500);
    await hold.set(['KeyW']);
    await sleep(800);
    await page.keyboard.down('KeyA');
    await sleep(350);
    const onlyA = await state(page);
    await page.keyboard.down('KeyD');
    await sleep(450);
    const both = await state(page);
    await page.keyboard.up('KeyD');
    await sleep(450);
    const backToA = await state(page);
    await page.keyboard.up('KeyA');
    await snap('both-steer');
    return { steerWithA: onlyA.steer, steerWithAThenD: both.steer, steerAfterReleasingD: backToA.steer, expect: 'negative, then positive (last key wins), then negative again' };
  });

  await part('mashRestart', async () => {
    const before = await state(page);
    for (let i = 0; i < 10; i++) { await tap(page, 'Backspace', 40); await sleep(50); }
    await sleep(300);
    const right = await state(page);
    await sleep(1200);
    const after = await snap('mash-restart');
    return { clipBefore: before.lap.clip, clipAfter: after.lap.clip, at300ms: pick(right), at1500ms: pick(after) };
  });

  await part('pauseMidCorner', async () => {
    await tap(page, 'Backspace');
    await game('setAutopilot', true);
    const inCorner = await until((s) => Math.abs(s.k) > 0.012 && s.kmh > 35, 60000);
    await tap(page, 'Escape');
    await sleep(400);
    const p0 = await snap('pause-start');
    await sleep(30000);
    const p1 = await snap('pause-30s');
    await tap(page, 'Escape');
    await sleep(250);
    const r0 = await state(page);
    await sleep(1000);
    const r1 = await snap('pause-resumed');
    return { reachedCorner: Math.abs(inCorner.k) > 0.012, paused: p0.paused, stillPausedAfter30s: p1.paused, movedWhilePaused: +(p1.s - p0.s).toFixed(2), clockWhilePaused: +(p1.lap.t - p0.lap.t).toFixed(2), afterResume250ms: pick(r0), afterResume1250ms: pick(r1), metresInTheSecondAfterResume: +(r1.s - r0.s).toFixed(1), expectMetres: +(r0.speed * 1.0).toFixed(1), driverAfter: r1.driver ?? (await state(page)).driver };
  });

  await part('tabSwitch', async () => {
    await game('setAutopilot', true);
    await until((s) => s.kmh > 40, 20000);
    const before = await state(page);
    const other = await context.newPage();
    await other.goto('about:blank');
    await other.bringToFront();
    await sleep(600);
    const vis = await page.evaluate(() => document.visibilityState);
    const hidden0 = await state(page);
    await sleep(10000);
    const hidden1 = await state(page);
    await page.bringToFront();
    await other.close();
    await sleep(400);
    const back0 = await snap('tab-back');
    await sleep(1500);
    const back1 = await snap('tab-back-1.5s');
    return { visibilityWhileAway: vis, pausedWhileAway: hidden0.paused, movedWhileAway: +(hidden1.s - hidden0.s).toFixed(1), clockWhileAway: +(hidden1.lap.t - hidden0.lap.t).toFixed(2), before: pick(before), back400ms: pick(back0), back1900ms: pick(back1), note: 'a hidden tab should pause; coming back should either stay paused with the panel up or carry on without a jump' };
  });

  await part('resize', async () => {
    const res = [];
    for (const [w, h] of [[1280, 720], [2560, 1080], [900, 1000], [1920, 1080]]) {
      await page.setViewportSize({ width: w, height: h });
      await sleep(1500);
      const info = await page.evaluate(() => {
        const c = document.getElementById('view');
        const cam = window.__boot.renderer.camera;
        return { inner: [innerWidth, innerHeight], canvasCss: [c.clientWidth, c.clientHeight], canvasPx: [c.width, c.height], aspect: cam ? +cam.aspect.toFixed(3) : null };
      });
      const s = await snap(`resize-${w}x${h}`, JSON.stringify(info.canvasPx));
      res.push({ size: [w, h], ...info, wantAspect: +(w / h).toFixed(3), fps: s.fps, gap: s.gap });
    }
    return res;
  });

  await part('backwardsOverLine', async () => {
    await tap(page, 'Backspace');
    await sleep(300);
    await hold.set(['KeyW']);
    const past = await until((s) => s.lap.phase === 'running' && s.lap.dist > 30, 20000);
    await hold.set(['KeyS']);
    const stopped = await until((s) => Math.abs(s.speed) < 0.4, 12000);
    // keep S held: when stopped, the brake key is reverse
    const backOver = await until((s) => s.lap.dist < -6 || s.lap.phase !== 'running' || s.speed > 2, 20000);
    const reversing = await state(page);
    await hold.set([]);
    await sleep(600);
    await hold.set(['KeyW']);
    const forwardAgain = await until((s) => s.lap.dist > 20 && s.speed > 3, 20000);
    await hold.set([]);
    const end = await snap('backwards-line');
    return { crossedForward: pick(past), stopped: pick(stopped), whileReversing: pick(reversing), afterReversingOverLine: pick(backOver), afterDrivingForwardAgain: pick(forwardAgain), end: pick(end), expect: 'no lap is counted and no best lap appears; the clock either keeps running or starts again at the line' };
  });

  await part('parkInWall', async () => {
    await tap(page, 'Backspace');
    await sleep(300);
    await hold.set(['KeyS']);
    await until((s) => s.kmh < 25, 8000);
    await hold.set(['KeyW', 'KeyA']);
    const hit = await until((s) => s.impacts > 0 && s.kmh < 4, 12000);
    await sleep(1200);
    const nose = await snap('wall-nose-in', 'throttle held against the wall');
    const noseShot = shots.at(-1);
    const glass = await region(noseShot, [0.3, 0.28, 0.4, 0.3]);
    await hold.set(['KeyS']);
    await sleep(600);
    const r0 = await state(page);
    await sleep(3500);
    const r1 = await snap('wall-reversing');
    await hold.set(['KeyW', 'KeyD']);
    await sleep(3500);
    const away = await snap('wall-driven-away');
    return { hitWall: pick(hit), view: { mean: glass.mean, edge: glass.edge, note: 'brightness and detail of the windscreen area with the nose in the wall' }, reversingAfter600ms: pick(r0), reversingAfter4s: pick(r1), movedBack: +(Math.abs(r1.d) < Math.abs(hit.d) ? Math.abs(hit.d) - Math.abs(r1.d) : 0).toFixed(2), gearWhileReversing: r1.gear, drivenAway: pick(away) };
  });

  await part('pinnedAlongWall', async () => {
    // Slide into the left wall at a shallow angle, stop against it, then try to leave three ways.
    await tap(page, 'Backspace');
    await sleep(300);
    await hold.set(['KeyA']);
    const hit = await until((s) => s.impacts > 0, 9000, 30);
    await hold.set(['KeyA', 'KeyS']);
    const stopped = await until((s) => s.kmh < 1, 10000);
    await sleep(500);
    const trace = async (keys, seconds) => {
      await hold.set(keys);
      const rows = [];
      for (let i = 0; i < seconds * 4; i++) { await sleep(250); const s = await state(page); rows.push(`${s.gear}:${s.kmh}:${s.d}`); }
      return rows;
    };
    const into = await trace(['KeyW', 'KeyA'], 4);
    await snap('pinned-throttle-steer-into-wall');
    const away = await trace(['KeyW', 'KeyD'], 4);
    const afterAway = await snap('pinned-throttle-steer-away');
    await tap(page, 'Backspace');
    await sleep(300);
    await hold.set(['KeyA']);
    await until((s) => s.impacts > 0, 9000, 30);
    await hold.set(['KeyA', 'KeyS']);
    await until((s) => s.kmh < 1, 10000);
    const wOnly = await trace(['KeyW'], 4);
    const afterW = await snap('pinned-throttle-only');
    return { hit: pick(hit), stopped: pick(stopped), 'gear:kmh:d every 250 ms, W + steer into the wall': into, 'W + steer away': away, leftTheWallBySteeringAway: Math.abs(afterAway.d) < Math.abs(stopped.d) - 0.8, 'W only (second attempt)': wOnly, leftTheWallOnThrottleAlone: afterW.kmh > 15 };
  });

  await part('wallAtSpeed', async () => {
    const info = await page.evaluate(() => ({ grid: window.__boot.track.gridS }));
    await game('jumpTo', info.grid, 42);
    await sleep(250);
    await hold.set(['KeyW', 'KeyA']);
    const hit = await until((s) => s.impacts > 0, 6000, 30);
    const t0 = await snap('wall-speed-impact');
    await sleep(1500);
    await hold.set([]);
    const t1 = await snap('wall-speed-1.5s');
    await sleep(2500);
    const t2 = await state(page);
    await tap(page, 'Backspace');
    await sleep(800);
    const restarted = await state(page);
    return { atImpact: pick(hit), justAfter: pick(t0), after1500ms: pick(t1), after4s: pick(t2), insideLimits: Math.abs(t1.d) <= Math.max(Math.abs(t1.limits?.[0] ?? 9), Math.abs(t1.limits?.[1] ?? 9)) + 0.3, restartWorks: restarted.kmh > 60 && Math.abs(restarted.d) < 0.5 };
  });

  await part('idle', async () => {
    await tap(page, 'Backspace');
    await hold.set(['KeyS']);
    await until((s) => s.kmh < 0.5, 12000);
    await hold.set([]);
    await sleep(1500);
    const heap = () => page.evaluate(() => (performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null));
    const a = await snap('idle-0s');
    const a0 = { ...pick(a), heapMB: await heap(), mean: (await region(shots.at(-1), [0, 0, 1, 1])).mean };
    await sleep((idleSeconds * 1000) / 2);
    const b = await snap(`idle-${idleSeconds / 2}s`);
    await sleep((idleSeconds * 1000) / 2);
    const c = await snap(`idle-${idleSeconds}s`);
    const c0 = { ...pick(c), heapMB: await heap(), mean: (await region(shots.at(-1), [0, 0, 1, 1])).mean };
    return { start: a0, middle: pick(b), end: c0, creptMetres: +(c.s - a.s).toFixed(2), rpm: [a.rpm, b.rpm, c.rpm], fps: [a.fps, b.fps, c.fps], wiper: [a.env?.wiper, b.env?.wiper, c.env?.wiper] };
  });

  out.sheet = await sheet(shots, caps, join(dir, 'sheet.jpg'));
  out.errors = [...new Set(log.errors)].slice(0, 25);
  out.warnings = log.warnings.length;
  out.dialogs = log.dialogs;
} finally {
  await browser.close();
}
save(dir, 'result.json', out);
console.log(JSON.stringify(out, null, 1));
process.exit(0);
