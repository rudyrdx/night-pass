// Playtest sessions with real key presses in a separate headless Chrome.
//
//   node tools/qa/play.mjs <scenario> [--round 1] [--url http://127.0.0.1:7180/] [--start W|Enter|click|Space]
//                                      [--seconds n] [--headed]
//
// Scenarios: first, lap. Writes screenshots, contact sheets and a JSON log to
// <agents>/qa/r<round>-<scenario>[-<start>]/ and prints a summary.
import { join } from 'node:path';
import { OUT, URL_DEFAULT, launch, openPage, waitBoot, state, shot, sheet, region, save, sleep, keyHolder, tap } from './lib.mjs';
import { decide } from './driver.mjs';

const args = process.argv.slice(2);
const scenario = args[0];
const opt = (n, d) => { const i = args.indexOf('--' + n); return i >= 0 ? args[i + 1] : d; };
const flag = (n) => args.includes('--' + n);
const round = opt('round', '1');
const url = opt('url', URL_DEFAULT);
const start = opt('start', 'W');

const brief = (s) => `${s.kmh}km/h g${s.gear} s=${s.s} d=${s.d} ${s.lap.phase}#${s.lap.n} ${s.lap.t}s${s.zone ? ' ' + s.zone : ''}${s.onRoad ? '' : ' OFF'}`;

/**
 * Drive with the keyboard driver for `seconds`, or until `until(state)` is true.
 * Returns { samples, shots, caps, events }.
 */
export async function drive(page, dir, seconds, { shotEvery = 2, driver = {}, until = null, label = 'drive', extraKeys = () => [] } = {}) {
  const hold = keyHolder(page);
  const samples = [];
  const shots = [];
  const caps = [];
  const events = [];
  const t0 = Date.now();
  let nextShot = 0;
  let prev = null;
  while ((Date.now() - t0) / 1000 < seconds) {
    const st = await state(page);
    const t = +((Date.now() - t0) / 1000).toFixed(2);
    if (st.error) { events.push({ t, type: 'state-error', text: st.error }); await sleep(200); continue; }
    const dec = decide(st, driver);
    await hold.set([...dec.keys, ...extraKeys(st, t)]);
    samples.push({ t, kmh: st.kmh, s: st.s, d: st.d, head: st.head, gear: st.gear, rpm: st.rpm, onRoad: st.onRoad, scrape: st.scrape, impacts: st.impacts, lap: st.lap.phase + '#' + st.lap.n, lapT: st.lap.t, sector: st.lap.sector, delta: st.lap.delta, valid: st.lap.valid, zone: st.zone, target: +(dec.target * 3.6).toFixed(0), keys: dec.keys.join('+'), fps: st.fps });
    if (prev) {
      if (st.impacts > prev.impacts) events.push({ t, type: 'impact', s: st.s, kmh: prev.kmh, d: st.d });
      if (prev.onRoad && !st.onRoad) events.push({ t, type: 'off-road', s: st.s, kmh: st.kmh, d: st.d });
      if (st.zone !== prev.zone) events.push({ t, type: st.zone ? 'tunnel-in' : 'tunnel-out', s: st.s, kmh: st.kmh });
      if (st.lap.n !== prev.lap.n || st.lap.phase !== prev.lap.phase) events.push({ t, type: 'lap', from: prev.lap.phase + '#' + prev.lap.n, to: st.lap.phase + '#' + st.lap.n, last: st.last, best: st.best });
      if (st.lap.sector !== prev.lap.sector) events.push({ t, type: 'sector', to: st.lap.sector, lapT: st.lap.t, delta: st.lap.delta });
      if (!st.finite) events.push({ t, type: 'NOT-FINITE' });
      if (Math.abs(st.head) > 1.2 && Math.abs(prev.head) <= 1.2) events.push({ t, type: 'spun', s: st.s, kmh: st.kmh, head: st.head });
    }
    prev = st;
    if (t >= nextShot) {
      nextShot = t + shotEvery;
      shots.push(await shot(page, dir, `${label}-${String(Math.round(t)).padStart(3, '0')}s`));
      caps.push(`${label} t=${t}s ${brief(st)}`);
    }
    if (until && until(st, t)) break;
    await sleep(25);
  }
  await hold.release();
  return { samples, shots, caps, events };
}

async function scenarioFirst() {
  const dir = join(OUT, `r${round}-first-${start}`);
  const { browser, context } = await launch({ headed: flag('headed') });
  const result = { scenario: 'first', start, url, load: [], bootMs: null };
  try {
    const { page, log, t0 } = await openPage(context, url);
    const shots = [];
    const caps = [];
    // --- loading: what does a person see, and when? ---
    const marks = [600, 1500, 3000, 5000, 8000, 12000, 16000, 22000, 30000, 45000, 60000];
    let mi = 0;
    while (Date.now() - t0 < 90000) {
      const el = Date.now() - t0;
      const booted = await page.evaluate(() => !!window.__boot).catch(() => false);
      if (booted && result.bootMs === null) result.bootMs = el;
      if (mi < marks.length && el >= marks[mi]) {
        const f = await shot(page, dir, `load-${marks[mi]}ms`);
        const r = await region(f, [0, 0, 1, 1]);
        const stage = await page.evaluate(() => window.__bootStage ?? '').catch(() => '');
        const text = await page.evaluate(() => document.body.innerText.slice(0, 160).replace(/\s+/g, ' ')).catch(() => '');
        result.load.push({ ms: marks[mi], booted, mean: r.mean, stage, text });
        shots.push(f);
        caps.push(`load ${marks[mi] / 1000}s booted=${booted} mean=${r.mean} ${stage}`);
        mi++;
      }
      if (booted) break;
      await sleep(150);
    }
    if (result.bootMs === null) { result.fatal = 'never booted in 90 s'; return result; }
    result.report = await page.evaluate(() => Object.fromEntries(Object.entries(window.__bootReport ?? {}).map(([k, v]) => [k, v.status + (v.note ? ': ' + String(v.note).slice(0, 120) : '')])));

    // --- standby ---
    await sleep(2500);
    let st = await state(page);
    result.standby = st;
    shots.push(await shot(page, dir, 'standby'));
    caps.push(`standby phase=${st.phase} ign=${st.ignition} ${brief(st)}`);
    result.standbyText = await page.evaluate(() => document.getElementById('ui')?.innerText.slice(0, 400).replace(/\s+/g, ' ') ?? '');

    // --- the first key ---
    const tKey = Date.now();
    if (start === 'W') await page.keyboard.down('KeyW');
    else if (start === 'Enter') await tap(page, 'Enter');
    else if (start === 'Space') await tap(page, 'Space');
    else if (start === 'click') await page.mouse.click(960, 620);
    const trace = [];
    let drivingAt = null;
    let runningAt = null;
    let movingAt = null;
    let pressedW = start === 'W';
    let nextShot = 0;
    while (Date.now() - tKey < 14000) {
      st = await state(page);
      const t = +((Date.now() - tKey) / 1000).toFixed(2);
      if (drivingAt === null && st.phase === 'driving') drivingAt = t;
      if (runningAt === null && st.ignition === 'running') runningAt = t;
      if (movingAt === null && st.kmh > 2) movingAt = t;
      trace.push({ t, phase: st.phase, ign: st.ignition, kmh: st.kmh, rpm: st.rpm, wiper: st.env?.wiper });
      if (!pressedW && runningAt !== null && t - runningAt > 1.0) { await page.keyboard.down('KeyW'); pressedW = true; result.pressedWAt = t; }
      if (t >= nextShot) {
        nextShot = t + 1.0;
        shots.push(await shot(page, dir, `start-${t.toFixed(1)}s`));
        caps.push(`key+${t}s phase=${st.phase} ign=${st.ignition} ${st.kmh}km/h wiper=${st.env?.wiper}`);
      }
      if (movingAt !== null && t - movingAt > 3) break;
      await sleep(80);
    }
    result.afterKey = { drivingAt, runningAt, movingAt, trace: trace.filter((_, i) => i % 4 === 0) };
    await page.keyboard.up('KeyW').catch(() => {});
    result.sheets = [await sheet(shots, caps, join(dir, 'sheet-start.jpg'))];

    // --- drive off: first corner, first tunnel ---
    const seconds = Number(opt('seconds', 60));
    const run = await drive(page, dir, seconds, { shotEvery: 2.5 });
    result.drive = { events: run.events, last: run.samples.at(-1), minFps: Math.min(...run.samples.map((s) => s.fps).filter((f) => f > 0)), maxKmh: Math.max(...run.samples.map((s) => s.kmh)) };
    result.sheets.push(await sheet(run.shots, run.caps, join(dir, 'sheet-drive.jpg')));
    save(dir, 'samples.json', run.samples);
    result.errors = [...new Set(log.errors)].slice(0, 20);
    result.warnings = log.warnings.length;
    result.dialogs = log.dialogs;
  } finally {
    await browser.close();
  }
  save(dir, 'result.json', result);
  return result;
}

async function scenarioLap() {
  const dir = join(OUT, `r${round}-lap`);
  const { browser, context } = await launch({ headed: flag('headed') });
  const result = { scenario: 'lap', url };
  try {
    const { page, log } = await openPage(context, url);
    result.bootMs = await waitBoot(page);
    await sleep(1500);
    await page.keyboard.down('KeyW');
    // wait for the engine
    for (let i = 0; i < 100; i++) { const st = await state(page); if (st.ignition === 'running' && st.phase === 'driving') break; await sleep(100); }
    await page.keyboard.up('KeyW');
    const seconds = Number(opt('seconds', 420));
    const laps = Number(opt('laps', 2));
    let done = 0;
    let lastN = null;
    const run = await drive(page, dir, seconds, {
      shotEvery: 4,
      driver: { aLat: Number(opt('alat', 4.0)), brake: Number(opt('brake', 4.5)), vmax: Number(opt('vmax', 45)) },
      until: (st) => {
        if (lastN !== null && st.lap.n > lastN) done++;
        lastN = st.lap.n;
        return done >= laps;
      },
    });
    const final = await state(page);
    result.final = final;
    result.events = run.events;
    result.duration = run.samples.at(-1)?.t;
    result.minFps = Math.min(...run.samples.map((s) => s.fps).filter((f) => f > 0));
    result.maxKmh = Math.max(...run.samples.map((s) => s.kmh));
    result.offRoadSamples = run.samples.filter((s) => !s.onRoad).length;
    result.samples = run.samples.length;
    result.sheets = [];
    for (let i = 0; i < run.shots.length; i += 24) result.sheets.push(await sheet(run.shots.slice(i, i + 24), run.caps.slice(i, i + 24), join(dir, `sheet-${i / 24 + 1}.jpg`)));
    save(dir, 'samples.json', run.samples);
    result.uiText = await page.evaluate(() => document.getElementById('ui')?.innerText.slice(0, 300).replace(/\s+/g, ' ') ?? '');
    result.errors = [...new Set(log.errors)].slice(0, 20);
    result.warnings = log.warnings.length;
  } finally {
    await browser.close();
  }
  save(dir, 'result.json', result);
  return result;
}

const table = { first: scenarioFirst, lap: scenarioLap };
const isMain = (process.argv[1] ?? '').replace(/\\/g, '/').endsWith('tools/qa/play.mjs');
if (isMain && table[scenario]) {
  const r = await table[scenario]();
  console.log(JSON.stringify(r, null, 1));
  process.exit(0);
} else if (isMain) {
  console.error('unknown scenario ' + scenario);
  process.exit(2);
}

