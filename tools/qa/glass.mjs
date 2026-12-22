// Is the road still visible through the windscreen after a tunnel, a restart, a respawn and a jump?
//
//   node tools/qa/glass.mjs [--round 1] [--url http://127.0.0.1:7180/]
//
// Drives through each tunnel with the keyboard driver, then restarts, respawns and
// jumps, taking a screenshot every second or so. Writes contact sheets and, for each
// shot, how much detail there is in the part of the frame where the road should be.
import { join } from 'node:path';
import { OUT, URL_DEFAULT, launch, openPage, waitBoot, state, shot, sheet, region, save, sleep, tap, keyHolder } from './lib.mjs';
import { drive } from './play.mjs';

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf('--' + n); return i >= 0 ? args[i + 1] : d; };
const round = opt('round', '1');
const url = opt('url', URL_DEFAULT);
const dir = join(OUT, `r${round}-glass`);
// Where the road is in the head view: the middle of the frame, just above the dash.
const ROAD = [0.36, 0.4, 0.3, 0.16];

const { browser, context } = await launch();
const out = { url, parts: [] };
try {
  const { page, log } = await openPage(context, url);
  out.bootMs = await waitBoot(page);
  await sleep(1200);
  await tap(page, 'Enter');
  for (let i = 0; i < 100; i++) { const st = await state(page); if (st.ignition === 'running' && st.phase === 'driving') break; await sleep(100); }
  await sleep(1500);
  const zones = await page.evaluate(() => (window.__boot.track.zones ?? []).map((z) => ({ kind: z.kind, startS: z.startS, endS: z.endS })));
  out.zones = zones;

  const measure = async (files) => {
    const rows = [];
    for (const f of files) rows.push(await region(f, ROAD));
    return rows;
  };
  const after = async (name, action, seconds = 5) => {
    const shots = [];
    const caps = [];
    const hold = keyHolder(page);
    await action();
    const t0 = Date.now();
    for (const at of [150, 600, 1200, 2000, 3000, 4000, seconds * 1000]) {
      const wait = at - (Date.now() - t0);
      if (wait > 0) await sleep(wait);
      const st = await state(page);
      shots.push(await shot(page, dir, `${name}-${at}ms`));
      caps.push(`${name} +${(at / 1000).toFixed(1)}s ${st.kmh}km/h s=${st.s} wiper=${st.env?.wiper} encl=${st.env?.enclosed} ${st.lap.phase}#${st.lap.n} clip=${st.lap.clip}`);
    }
    await hold.release();
    const m = await measure(shots);
    out.parts.push({ name, road: m.map((r) => `${r.mean}/${r.edge}`) });
    return { shots, caps: caps.map((c, i) => `${c} road=${m[i].mean}/${m[i].edge}`) };
  };

  const all = { shots: [], caps: [] };
  const add = (r) => { all.shots.push(...r.shots); all.caps.push(...r.caps); };

  // --- each tunnel, driven through ---
  for (let i = 0; i < zones.length; i++) {
    const z = zones[i];
    await page.evaluate(([s, v]) => window.__boot.game.jumpTo(s, v), [z.startS - 90, 15]);
    await sleep(2500); // let the jump's own cut settle before judging the tunnel
    const run = await drive(page, dir, 60, { shotEvery: 1.3, label: `tunnel${i + 1}`, driver: { vmax: 20 }, until: (st) => st.s > z.endS + 110 || st.s < z.startS - 150 });
    const m = await measure(run.shots);
    out.parts.push({ name: `tunnel${i + 1}`, events: run.events, road: m.map((r) => `${r.mean}/${r.edge}`), endS: z.endS, lastS: run.samples.at(-1)?.s });
    add({ shots: run.shots, caps: run.caps.map((c, k) => `${c} road=${m[k].mean}/${m[k].edge}`) });
  }

  // --- restart, respawn, jump ---
  add(await after('restart', () => tap(page, 'Backspace')));
  add(await after('respawn', () => tap(page, 'Enter')));
  if (zones.length) add(await after('jump-past-tunnel', () => page.evaluate(([s, v]) => window.__boot.game.jumpTo(s, v), [zones[0].endS + 40, 28])));
  add(await after('restart-again', () => tap(page, 'Backspace')));

  out.sheets = [];
  for (let i = 0; i < all.shots.length; i += 24) out.sheets.push(await sheet(all.shots.slice(i, i + 24), all.caps.slice(i, i + 24), join(dir, `sheet-${i / 24 + 1}.jpg`)));
  out.errors = [...new Set(log.errors)].slice(0, 20);
  out.warnings = log.warnings.length;
} finally {
  await browser.close();
}
save(dir, 'result.json', out);
console.log(JSON.stringify(out, null, 1));
process.exit(0);
