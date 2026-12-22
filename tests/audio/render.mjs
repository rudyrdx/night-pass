// Render the audio check scenarios in the installed Chrome (own process, throwaway
// profile) through the real graph, and save the WAVs for tests/audio/analyse.py.
//
//   node tests/audio/render.mjs <outDir> [--url http://127.0.0.1:5208/demos/audio.html] [--standins] [--only run,sweep]
//
// Needs the dev server. Writes <name>.wav, <name>.json (script data) and levels.json.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const args = process.argv.slice(2);
const outDir = args[0];
const opt = (name, fallback) => {
  const i = args.indexOf('--' + name);
  return i >= 0 ? args[i + 1] : fallback;
};
if (!outDir || outDir.startsWith('--')) {
  console.error('usage: node tests/audio/render.mjs <outDir> [--url page] [--standins] [--only a,b]');
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });
const url = opt('url', 'http://127.0.0.1:5208/demos/audio.html') + (args.includes('--standins') ? '?standins' : '');
const only = opt('only', '').split(',').filter(Boolean);

const TYRES = ['scrubFront', 'scrubRear', 'squealFront', 'squealRear'];
const REST = ['engine', 'roll', 'kerb', 'gravel', 'spray', 'wind', 'rainRoof', 'rainGlass', 'rattleBed', 'scrapeMetal', 'scrapeRough', 'shots', 'tunnel'];
const NO_TICKS = [...REST.filter((x) => !x.startsWith('rain') && x !== 'rattleBed'), ...TYRES];
/** [file name, scenario, options] */
const JOBS = [
  ['run', 'run', {}],
  // Drops on the glass and loose trim tick by nature: splices are looked for without those two recordings.
  ...['run', 'sweep', 'tunnel', 'gauge', 'limiter', 'ignition'].map((x) => [`${x}-splices`, x, { solo: NO_TICKS }]),
  ['run-engine', 'run', { solo: ['engine'], tapDry: true }],
  ['steady3000', 'steady3000', { solo: ['engine'], tapDry: true }],
  ['sweep', 'sweep', {}],
  ['sweep-engine', 'sweep', { solo: ['engine'], tapDry: true }],
  ['parked', 'parked', {}],
  ['parked-engine', 'parked', { solo: ['engine'], tapDry: true }],
  ['cruise', 'cruise', {}],
  ['full', 'full', {}],
  ['swellback', 'swellback', {}],
  ['swellback-dry', 'swellback', { tapDry: true }],
  ['swellback-rain', 'swellback', { solo: ['rainRoof', 'rainGlass'], tapDry: true }],
  ['tunnel', 'tunnel', {}],
  ['tunnel-engine', 'tunnel', { solo: ['engine', 'tunnel'], tapDry: true }],
  ['tunnel-rain', 'tunnel', { solo: ['rainRoof', 'rainGlass'], tapDry: true }],
  ['gauge', 'gauge', {}],
  ['gauge-front', 'gauge', { solo: ['scrubFront', 'squealFront'], tapDry: true }],
  ['gauge-rear', 'gauge', { solo: ['scrubRear', 'squealRear'], tapDry: true }],
  ['gauge-rest', 'gauge', { solo: REST, tapDry: true }],
  ['impact', 'impact', {}],
  ['impact-tyres', 'impact', { solo: TYRES }],
  ['ignition', 'ignition', {}],
  ['ignition-dry', 'ignition', { solo: ['engine'], tapDry: true }],
  ['edgeLine', 'edgeLine', {}],
  ['limiter', 'limiter', {}],
  ['limiter-engine', 'limiter', { solo: ['engine'], tapDry: true }],
  ['music-parked', 'parked', { music: true }],
  ['music-parked-dry', 'parked', { music: true, solo: ['music'], tapDry: true }],
  ['music-full', 'full', { music: true }],
];
const LAYERS = ['engine', 'music', 'roll', 'spray', 'wind', 'rainRoof', 'rainGlass', 'rattleBed'];

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
let failed = false;
try {
  const page = await browser.newPage();
  // Cut off from the dev server's reloads: someone else saving a file must not end a render.
  await page.routeWebSocket(/.*/, () => {});
  const logs = [];
  page.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && logs.push(`[${m.type()}] ${m.text()}`));
  page.on('pageerror', (e) => logs.push('[pageerror] ' + e.message));
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__audioChecks, null, { timeout: 60000 }).catch(() => (failed = true));
  if (!failed) {
    console.log('stand-ins:', (await page.evaluate(() => window.__audioChecks.standIns)).join(', ') || 'none');
    for (const [file, scenario, options] of JOBS) {
      if (only.length > 0 && !only.includes(file)) continue;
      const r = await page.evaluate(([s, o]) => window.__audioChecks.render(s, o), [scenario, options]);
      writeFileSync(join(outDir, `${file}.wav`), Buffer.from(r.wav, 'base64'));
      if (r.meta) writeFileSync(join(outDir, `${file}.json`), JSON.stringify(r.meta));
      console.log(`${file}: ${r.seconds} s rendered in ${Math.round(r.renderMs)} ms`);
    }
    if (only.length === 0 || only.includes('levels')) {
      const levels = {};
      for (const state of ['parked', 'cruise', 'full']) {
        levels[state] = {};
        for (const layer of LAYERS) levels[state][layer] = await page.evaluate(([s, l]) => window.__audioChecks.level(s, l), [state, layer]);
      }
      writeFileSync(join(outDir, 'levels.json'), JSON.stringify(levels, null, 1));
    }
  }
  for (const l of logs) console.log(l);
  if (logs.some((l) => l.startsWith('[pageerror]') || (l.startsWith('[error]') && !l.includes('Failed to load resource')))) failed = true;
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
