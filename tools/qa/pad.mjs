// Playing with a controller when none is connected: a fake standard-mapping gamepad is put
// into the page (navigator.getGamepads plus the connect and disconnect events) and driven
// like a real one: analog stick and triggers, every button, the pause screen, unplugging.
//
//   node tools/qa/pad.mjs [--round 1] [--url http://127.0.0.1:7180/] [--only a,b]
import { join } from 'node:path';
import { OUT, URL_DEFAULT, launch, openPage, waitBoot, state, shot, sheet, save, sleep, tap, keyHolder } from './lib.mjs';
import { decide } from './driver.mjs';

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf('--' + n); return i >= 0 ? args[i + 1] : d; };
const round = opt('round', '1');
const url = opt('url', URL_DEFAULT);
const only = opt('only', '').split(',').filter(Boolean);
const dir = join(OUT, `r${round}-pad`);
const B = { a: 0, b: 1, x: 2, y: 3, lb: 4, rb: 5, lt: 6, rt: 7, back: 8, start: 9, ls: 10, rs: 11, up: 12, down: 13, left: 14, right: 15 };

const { browser, context } = await launch();
await context.addInitScript(() => {
  const button = () => ({ pressed: false, touched: false, value: 0 });
  const pad = (window.__pad = {
    on: false,
    rumble: [],
    state: {
      id: 'Xbox 360 Controller (XInput STANDARD GAMEPAD)',
      index: 0,
      connected: true,
      mapping: 'standard',
      timestamp: 0,
      axes: [0, 0, 0, 0],
      buttons: Array.from({ length: 17 }, button),
      vibrationActuator: {
        type: 'dual-rumble',
        effects: ['dual-rumble'],
        playEffect(type, p) { pad.rumble.push({ t: Math.round(performance.now()), type, strong: p?.strongMagnitude, weak: p?.weakMagnitude, ms: p?.duration }); return Promise.resolve('complete'); },
        reset() { pad.rumble.push({ t: Math.round(performance.now()), reset: true }); return Promise.resolve('complete'); },
      },
    },
    fire(name) { const e = new Event(name); Object.defineProperty(e, 'gamepad', { value: pad.state }); window.dispatchEvent(e); },
    connect() { pad.on = true; pad.state.connected = true; pad.state.timestamp = performance.now(); pad.fire('gamepadconnected'); },
    disconnect() { pad.on = false; pad.state.connected = false; pad.fire('gamepaddisconnected'); },
    set(axes, buttons) {
      if (axes) for (let i = 0; i < axes.length; i++) if (axes[i] !== null && axes[i] !== undefined) pad.state.axes[i] = axes[i];
      if (buttons) for (const [i, v] of Object.entries(buttons)) { const b = pad.state.buttons[i]; b.value = Number(v); b.pressed = b.value > 0.5; b.touched = b.value > 0; }
      pad.state.timestamp = performance.now();
    },
  });
  Object.defineProperty(navigator, 'getGamepads', { value: () => (pad.on ? [pad.state, null, null, null] : [null, null, null, null]), configurable: true });
});

const out = { url, parts: {} };
const shots = [];
const caps = [];
try {
  const { page, log } = await openPage(context, url);
  out.bootMs = await waitBoot(page);
  await sleep(1200);
  const set = (axes, buttons) => page.evaluate(([a, b]) => window.__pad.set(a, b), [axes, buttons]);
  const press = async (b, ms = 120) => { await set(null, { [b]: 1 }); await sleep(ms); await set(null, { [b]: 0 }); await sleep(120); };
  const snap = async (name, note = '') => {
    const s = await state(page);
    shots.push(await shot(page, dir, name));
    caps.push(`${name} ${s.kmh}km/h g${s.gear} s=${s.s} d=${s.d} ${s.mount}${s.paused ? ' PAUSED' : ''} ${note}`);
    return s;
  };
  const padInfo = () => page.evaluate(() => {
    const i = window.__boot.input;
    const c = i.sample ? null : null;
    return { device: typeof i.device === 'function' ? i.device() : i.device ?? i.activeDevice ?? null, padName: i.padName ?? (typeof i.pad === 'function' ? i.pad() : undefined), rumble: window.__pad.rumble.length };
  }).catch((e) => ({ error: String(e).slice(0, 120) }));
  const controls = () => page.evaluate(() => { const c = window.__boot.input.sample ? window.__boot.game.frame.controls : null; return c ? { steer: +c.steer.toFixed(3), throttle: +c.throttle.toFixed(3), brake: +c.brake.toFixed(3), handbrake: +c.handbrake.toFixed(2), analog: c.analog } : null; });
  const part = async (name, fn) => {
    if (only.length && !only.includes(name)) return;
    const errorsBefore = log.errors.length;
    try { out.parts[name] = await fn(); } catch (e) { out.parts[name] = { crashed: String(e).slice(0, 300) }; }
    await set([0, 0, 0, 0], Object.fromEntries(Array.from({ length: 17 }, (_, i) => [i, 0])));
    const fresh = log.errors.slice(errorsBefore);
    if (fresh.length) out.parts[name].consoleErrors = [...new Set(fresh)].slice(0, 8);
  };

  await part('connectAndStart', async () => {
    const before = await padInfo();
    await page.evaluate(() => window.__pad.connect());
    await sleep(800);
    const connected = await padInfo();
    await snap('pad-standby', 'pad connected on the title');
    // Does a pad button leave the title, as "any key" promises?
    await press(B.a, 150);
    await sleep(600);
    let s = await state(page);
    const startedByA = s.phase === 'driving';
    if (!startedByA) { await press(B.start, 150); await sleep(600); s = await state(page); }
    const startedByStart = s.phase === 'driving';
    if (!startedByStart) { await set(null, { [B.rt]: 1 }); await sleep(900); s = await state(page); await set(null, { [B.rt]: 0 }); }
    const startedByTrigger = s.phase === 'driving';
    if (s.phase !== 'driving') { await tap(page, 'Enter'); }
    for (let i = 0; i < 80; i++) { s = await state(page); if (s.ignition === 'running') break; await sleep(100); }
    return { before, connected, startedByA, startedByStart, startedByTrigger, neededKeyboard: !startedByTrigger && !startedByStart && !startedByA };
  });

  await part('analogDrive', async () => {
    // Trigger travel: quarter, half, full.
    const travel = [];
    for (const v of [0.25, 0.5, 1]) { await set(null, { [B.rt]: v }); await sleep(500); const c = await controls(); const s = await state(page); travel.push({ trigger: v, controls: c, simThrottle: s.throttle }); }
    await set(null, { [B.rt]: 0 });
    // Stick travel at about 40 km/h.
    await set(null, { [B.rt]: 0.6 });
    await sleep(2500);
    const stick = [];
    for (const v of [0.1, 0.3, 0.6, 1, -0.3, -1, 0]) { await set([v], null); await sleep(450); const c = await controls(); const s = await state(page); stick.push({ stick: v, controls: c, simSteer: s.steer }); }
    await set([0], { [B.rt]: 0 });
    // Restart from the pad, then drive with smooth stick and triggers for 60 s.
    await press(B.back);
    await sleep(400);
    const rows = [];
    const t0 = Date.now();
    let nextShot = 4;
    while (Date.now() - t0 < 60000) {
      const s = await state(page);
      const dec = decide(s, { vmax: 33, aLat: 3.6, brake: 4 });
      const steer = Math.max(-1, Math.min(1, dec.u * 1.4));
      const err = dec.target - Math.max(0, s.speed);
      await set([+steer.toFixed(3)], { [B.rt]: +Math.max(0, Math.min(1, err / 3)).toFixed(2), [B.lt]: +Math.max(0, Math.min(1, -err / 3)).toFixed(2) });
      const t = (Date.now() - t0) / 1000;
      rows.push({ t: +t.toFixed(1), kmh: s.kmh, s: s.s, d: s.d, steer: s.steer, onRoad: s.onRoad, imp: s.impacts, gear: s.gear });
      if (t > nextShot) { nextShot += 14; await snap(`pad-drive-${Math.round(t)}s`, `stick=${steer.toFixed(2)}`); }
      await sleep(30);
    }
    await set([0], { [B.rt]: 0, [B.lt]: 0 });
    const distinctSteer = new Set(rows.map((r) => r.steer.toFixed(1))).size;
    return { triggerTravel: travel, stickTravel: stick, drive: { seconds: 60, metres: +(rows.at(-1).s - rows[0].s).toFixed(0), maxAbsD: Math.max(...rows.map((r) => Math.abs(r.d))), offRoadSamples: rows.filter((r) => !r.onRoad).length, samples: rows.length, impacts: rows.at(-1).imp, maxKmh: Math.max(...rows.map((r) => r.kmh)), distinctSteerValues: distinctSteer, gears: [...new Set(rows.map((r) => r.gear))] }, rumbleEvents: (await padInfo()).rumble };
  });

  await part('buttons', async () => {
    const res = {};
    await press(B.back);
    await sleep(500);
    await set(null, { [B.rt]: 0.8 });
    await sleep(2500);
    let s0 = await state(page);
    await press(B.x); await sleep(500); let s = await state(page); res.cameraX = `${s0.mount} -> ${s.mount}`;
    await press(B.x); await sleep(400); await press(B.x); await sleep(400); res.cameraBackToHead = (await state(page)).mount;
    s0 = await state(page); await press(B.b); await sleep(300); s = await state(page); res.highBeamB = `${s0.high} -> ${s.high}`; await press(B.b);
    await set(null, { [B.ls]: 1 }); await sleep(400); res.hornHeld = (await state(page)).horn; await set(null, { [B.ls]: 0 }); await sleep(300); res.hornReleased = (await state(page)).horn;
    const track0 = await page.evaluate(() => String(window.__boot.music?.current?.name ?? window.__boot.music?.current?.title ?? window.__boot.music?.current ?? ''));
    await press(B.right); await sleep(600);
    res.nextTrack = `${track0} -> ${await page.evaluate(() => String(window.__boot.music?.current?.name ?? window.__boot.music?.current?.title ?? window.__boot.music?.current ?? ''))}`;
    s0 = await state(page); await press(B.rb); await sleep(700); s = await state(page); res.shiftUpRB = `${s0.gear} -> ${s.gear}`;
    await press(B.lb); await sleep(700); res.shiftDownLB = `-> ${(await state(page)).gear}`;
    await set(null, { [B.a]: 1 }); await sleep(500); res.handbrakeA = await page.evaluate(() => +window.__boot.sim.state.handbrake.toFixed(2)); await set(null, { [B.a]: 0 });
    await press(B.up); await sleep(300); await snap('pad-overlay-off', 'd-pad up'); await press(B.up);
    s0 = await state(page); await press(B.y); await sleep(700); s = await state(page); res.respawnY = `clip ${s0.lap.clip} -> ${s.lap.clip}, s ${s0.s} -> ${s.s}`;
    s0 = await state(page); await press(B.back); await sleep(700); s = await state(page); res.restartBack = `clip ${s0.lap.clip} -> ${s.lap.clip}, s -> ${s.s}, ${s.kmh} km/h`;
    await set(null, { [B.rt]: 0 });
    return res;
  });

  await part('pauseAndSettings', async () => {
    const res = { steps: [] };
    await press(B.start);
    await sleep(600);
    let s = await snap('pad-paused', 'Start pressed');
    res.pausedByStart = s.paused;
    // Walk down the panel with the d-pad, one screenshot per press; then change a value; then leave.
    for (let i = 0; i < 9; i++) {
      await press(B.down);
      const text = await page.evaluate(() => { const a = document.activeElement; const sel = document.querySelector('[aria-selected="true"], .selected, .is-selected, [data-selected="true"]'); return ((a && a !== document.body ? a.textContent : '') || (sel ? sel.textContent : '') || '').trim().replace(/\s+/g, ' ').slice(0, 60); });
      res.steps.push(text);
      if (i % 2 === 1) await snap(`pad-panel-down${i + 1}`, text);
    }
    await press(B.right); await press(B.right);
    await snap('pad-panel-right2', 'two presses right on the last row');
    await press(B.a);
    await sleep(400);
    await snap('pad-panel-A', 'A pressed');
    await press(B.b);
    await sleep(400);
    s = await state(page);
    res.afterB = { paused: s.paused };
    if (s.paused) { await press(B.start); await sleep(500); s = await state(page); }
    res.resumedByStart = !s.paused;
    if (s.paused) { await tap(page, 'Escape'); await sleep(400); res.neededKeyboardToResume = !(await state(page)).paused; }
    return res;
  });

  await part('unplugMidCorner', async () => {
    await press(B.back);
    await sleep(300);
    // Drive with the pad until the first real bend, then pull it out with stick and trigger held.
    let s = await state(page);
    const t0 = Date.now();
    while (Date.now() - t0 < 40000) {
      s = await state(page);
      const dec = decide(s, { vmax: 30, aLat: 3.6, brake: 4 });
      const err = dec.target - Math.max(0, s.speed);
      await set([+Math.max(-1, Math.min(1, dec.u * 1.4)).toFixed(3)], { [B.rt]: +Math.max(0, Math.min(1, err / 3)).toFixed(2), [B.lt]: +Math.max(0, Math.min(1, -err / 3)).toFixed(2) });
      if (Math.abs(s.k) > 0.012 && s.kmh > 35) break;
      await sleep(30);
    }
    const inBend = await state(page);
    await set([0.6], { [B.rt]: 1 });   // held hard at the moment it goes
    await sleep(150);
    await page.evaluate(() => window.__pad.disconnect());
    await sleep(500);
    const justAfter = await state(page);
    const cAfter = await controls();
    await snap('pad-unplugged', 'pad pulled out with stick and trigger held');
    // Carry on with the keyboard at once.
    const hold = keyHolder(page);
    const k0 = Date.now();
    let worstD = 0;
    while (Date.now() - k0 < 12000) {
      s = await state(page);
      worstD = Math.max(worstD, Math.abs(s.d));
      await hold.set(decide(s, { vmax: 28, aLat: 3.4, brake: 4 }).keys);
      await sleep(30);
    }
    await hold.release();
    const afterKeys = await snap('pad-keyboard-took-over');
    const cKeys = await controls();
    // Plug it back in and use it.
    await page.evaluate(() => window.__pad.connect());
    await sleep(500);
    await set([-0.4], { [B.rt]: 0.5 });
    await sleep(700);
    const cBack = await controls();
    await set([0], { [B.rt]: 0 });
    return { reachedBend: Math.abs(inBend.k) > 0.012, pausedOnUnplug: justAfter.paused, controlsRightAfterUnplug: cAfter, throttleStuck: !!cAfter && cAfter.throttle > 0.05, keyboardDrive: { seconds: 12, worstAbsD: +worstD.toFixed(2), impacts: afterKeys.impacts, onRoad: afterKeys.onRoad, kmh: afterKeys.kmh }, controlsOnKeyboard: cKeys, controlsAfterPluggingBackIn: cBack, padTookOverAgain: !!cBack && cBack.analog === true && Math.abs(cBack.steer) > 0.05 };
  });

  await part('unplugResume', async () => {
    // Pull the pad out with trigger and stick held, resume from the keyboard, and see what is still applied.
    await page.evaluate(() => { if (!window.__pad.on) window.__pad.connect(); });
    await sleep(400);
    await press(B.back);
    await sleep(400);
    await set([0.6], { [B.rt]: 1 });
    await sleep(2000);
    const rumbleBefore = (await padInfo()).rumble;
    await page.evaluate(() => window.__pad.disconnect());
    await sleep(700);
    const unplugged = await state(page);
    await snap('pad-unplug-panel', 'what the player sees when the pad goes');
    if (unplugged.paused) { await tap(page, 'Escape'); await sleep(600); }
    const resumed = await state(page);
    const cResumed = await controls();
    await sleep(1500);
    const coast = await state(page);
    const cCoast = await controls();
    await page.keyboard.down('KeyA');
    await sleep(400);
    const cKey = await controls();
    await page.keyboard.up('KeyA');
    await page.evaluate(() => window.__pad.connect());
    await sleep(500);
    await set([-0.6], { [B.rt]: 0.5 });
    await sleep(600);
    const cPad = await controls();
    const back = await state(page);
    await set([0], { [B.rt]: 0 });
    return { pausedOnUnplug: unplugged.paused, resumedWithEscape: !resumed.paused, controlsAfterResume: cResumed, controls1500msLater: cCoast, speedAfterResume: [resumed.kmh, coast.kmh], throttleStuckAfterUnplug: !!cCoast && cCoast.throttle > 0.05, steerStuckAfterUnplug: !!cCoast && Math.abs(cCoast.steer) > 0.05, keyboardA: cKey, afterPluggingBackIn: cPad, pausedAfterPlugIn: back.paused, rumbleCallsWhileUnplugged: (await padInfo()).rumble - rumbleBefore };
  });

  out.rumble = await page.evaluate(() => ({ count: window.__pad.rumble.length, first: window.__pad.rumble.slice(0, 4), last: window.__pad.rumble.slice(-3) }));
  out.sheet = await sheet(shots, caps, join(dir, 'sheet.jpg'));
  out.errors = [...new Set(log.errors)].slice(0, 25);
  out.warnings = log.warnings.length;
} finally {
  await browser.close();
}
save(dir, 'result.json', out);
console.log(JSON.stringify(out, null, 1));
process.exit(0);
