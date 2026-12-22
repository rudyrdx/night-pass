// A short scripted key sequence with dense sampling, for one question at a time.
//
//   node tools/qa/probe.mjs "<steps>" [--sample 250] [--shots name] [--url ...] [--round 1] [--jump s,kmh] [--cols a,b,c]
//
// <steps> is a comma list of keys@ms: "Enter@100,-@2500,KeyW@12000,KeyW+KeyA@800".
// "-" holds nothing. "tap:KeyC@500" taps the key once and then waits. "eval:<js>@ms" runs js in the page.
// --jump puts the car s metres round the lap at kmh before the steps (after the engine runs).
import { join } from 'node:path';
import { OUT, URL_DEFAULT, launch, openPage, waitBoot, state, shot, sheet, save, sleep, keyHolder, tap } from './lib.mjs';

const args = process.argv.slice(2);
const steps = args[0];
const opt = (n, d) => { const i = args.indexOf('--' + n); return i >= 0 ? args[i + 1] : d; };
const sampleMs = Number(opt('sample', 250));
const shotsName = opt('shots', '');
const round = opt('round', '1');
const url = opt('url', URL_DEFAULT);
const jump = opt('jump', '');
const cols = opt('cols', 't,keys,kmh,gear,rpm,thr,brk,steer,d,head,onRoad,imp,tc,abs,lap,lapT,ign,mount,paused').split(',');

const { browser, context } = await launch();
const out = { steps, rows: [], errors: [] };
try {
  const { page, log } = await openPage(context, url);
  out.bootMs = await waitBoot(page);
  await sleep(1200);
  const hold = keyHolder(page);
  const dir = join(OUT, `r${round}-probe-${shotsName || 'x'}`);
  const shots = [];
  const caps = [];
  const t0 = Date.now();
  let label = '';
  const sampleOnce = async () => {
    const st = await state(page);
    const extra = await page.evaluate(() => {
      const v = window.__boot.sim.state;
      const m = window.__boot.music;
      return { tc: v.tcActive, abs: v.absActive, hb: +v.handbrake.toFixed(2), slideF: +Math.max(v.wheels[0].slide, v.wheels[1].slide).toFixed(2), slideR: +Math.max(v.wheels[2].slide, v.wheels[3].slide).toFixed(2), music: m ? String(m.current?.name ?? m.current?.title ?? m.current ?? '') : '', clutch: +v.clutch.toFixed(2), shifting: v.shifting };
    }).catch(() => ({}));
    const row = { t: +((Date.now() - t0) / 1000).toFixed(2), keys: label, kmh: st.kmh, gear: st.gear, rpm: st.rpm, thr: st.throttle, brk: st.brake, steer: st.steer, d: st.d, head: st.head, onRoad: st.onRoad, imp: st.impacts, lap: st.lap ? st.lap.phase + '#' + st.lap.n : '', lapT: st.lap?.t, valid: st.lap?.valid, delta: st.lap?.delta, clip: st.lap?.clip, sector: st.lap?.sector, ign: st.ignition, mount: st.mount, paused: st.paused, phase: st.phase, s: st.s, fps: st.fps, zone: st.zone, wiper: st.env?.wiper, enclosed: st.env?.enclosed, horn: st.horn, ghost: st.ghost, high: st.high, best: st.best, y: st.y, finite: st.finite, err: st.error, gap: st.gap, ...extra };
    out.rows.push(row);
    return row;
  };
  const run = async (list) => {
    for (const step of list.split(',')) {
      const at = step.lastIndexOf('@');
      const what = step.slice(0, at);
      const ms = Number(step.slice(at + 1));
      label = what;
      if (what.startsWith('tap:')) { await tap(page, what.slice(4)); }
      else if (what.startsWith('eval:')) { await page.evaluate(what.slice(5)).catch((e) => out.errors.push('eval: ' + e.message)); }
      else if (what === '-') await hold.set([]);
      else await hold.set(what.split('+'));
      const end = Date.now() + ms;
      let first = true;
      while (Date.now() < end || first) {
        first = false;
        const row = await sampleOnce();
        if (shotsName) {
          shots.push(await shot(page, dir, what.replace(/[^A-Za-z0-9]+/g, '_').slice(0, 24)));
          caps.push(`${row.t}s [${what.slice(0, 22)}] ${row.kmh}km/h g${row.gear} s=${row.s} ${row.lap} ${row.lapT}s ${row.mount}${row.paused ? ' PAUSED' : ''}`);
        }
        const left = end - Date.now();
        if (left > 0) await sleep(Math.min(sampleMs, left));
      }
    }
  };
  if (jump) {
    // start the engine first, then move the car
    await tap(page, 'Enter');
    for (let i = 0; i < 80; i++) { const st = await state(page); if (st.ignition === 'running') break; await sleep(100); }
    const [s, kmh] = jump.split(',').map(Number);
    await page.evaluate(([s, v]) => window.__boot.game.jumpTo(s, v), [s, kmh / 3.6]);
    await sleep(300);
  }
  await run(steps);
  await hold.release();
  if (shotsName && shots.length) {
    out.sheets = [];
    for (let i = 0; i < shots.length; i += 20) out.sheets.push(await sheet(shots.slice(i, i + 20), caps.slice(i, i + 20), join(dir, `sheet-${i / 20 + 1}.jpg`)));
  }
  out.errors.push(...new Set(log.errors));
  out.warnings = log.warnings.length;
  save(dir, 'rows.json', out);
} finally {
  await browser.close();
}
const pad = (v, n) => String(v ?? '').slice(0, n).padEnd(n);
const widths = { t: 6, keys: 16, kmh: 6, gear: 4, rpm: 5, thr: 5, brk: 5, steer: 6, d: 6, head: 6, onRoad: 6, imp: 3, tc: 5, abs: 5, lap: 10, lapT: 7, ign: 8, mount: 6, paused: 6 };
console.log('boot ' + out.bootMs + ' ms');
console.log(cols.map((c) => pad(c, widths[c] ?? 7)).join(' '));
for (const r of out.rows) console.log(cols.map((c) => pad(r[c], widths[c] ?? 7)).join(' '));
if (out.errors.length) console.log('ERRORS:\n' + out.errors.slice(0, 15).join('\n'));
if (out.sheets) console.log('sheets: ' + out.sheets.join(' | '));

process.exit(0);



