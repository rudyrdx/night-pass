// Hooks check: the pause screen's settings that reach outside the interface, in the real game.
//
//   node tools/lead/hooks-check.mjs <url-without-parameters> <out-dir>
//
// One separate headless Chrome (throwaway profile), keys only, one visit after another:
//   stale     a stored best lap from another version of the car and track is not shown
//   look      "Tape look" changes the post effects at once and is still there after a reload
//   aids      "Driving aids" off reaches the simulation
//   map       the pause screen offers the maps that load, choosing one restarts on it, and back
//   tape      each map has its own tape in the stereo; targets belong to the map
// Prints one JSON object.
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const [url, outDir] = process.argv.slice(2);
if (!url || !outDir) {
  console.error('usage: node tools/lead/hooks-check.mjs <url> <out-dir>');
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
const result = { visits: [], errors: [], warnings: [] };
try {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  page.on('console', (m) => {
    if (m.type() === 'error') result.errors.push(m.text().slice(0, 300));
    if (m.type() === 'warning') result.warnings.push(m.text().slice(0, 200));
  });
  page.on('pageerror', (e) => result.errors.push('[pageerror] ' + e.message.slice(0, 300)));

  const booted = () => page.waitForFunction(() => window.__bootTimes, null, { timeout: 120000 });
  const state = () =>
    page.evaluate(() => {
      const b = window.__boot;
      const rows = [...document.querySelectorAll('.np-pause .np-settings [aria-label]')].map((e) => {
        const value = e.getAttribute('aria-valuetext') ?? e.getAttribute('aria-checked');
        return e.getAttribute('aria-label') + (value === null ? '' : ' = ' + value);
      });
      return {
        map: b.map, track: b.track.name, notReal: Object.entries(b.report).filter(([, e]) => e.status !== 'real').map(([k, e]) => k + ': ' + e.note),
        tape: b.music.tape, stereo: b.music.current?.title, look: b.effects?.params?.look,
        assists: b.sim.getAssists(), best: b.game.best.lap, targets: b.game.targets.map((t) => t.name + ' ' + t.time),
        rows: [...new Set(rows)], times: [...document.querySelectorAll('.np-pause .np-times [aria-label]')].map((e) => e.getAttribute('aria-label')).filter(Boolean),
      };
    });
  const pause = async () => {
    await page.keyboard.press('KeyW');
    await page.waitForFunction(() => window.__boot.game.frame.ignition.state === 'running', null, { timeout: 20000 });
    await page.waitForTimeout(1500);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(700);
  };
  const focus = (label) => page.evaluate((l) => { [...document.querySelectorAll('.np-pause [aria-label]')].find((e) => e.getAttribute('aria-label').startsWith(l) && e.tabIndex >= 0)?.focus(); return document.activeElement?.getAttribute('aria-label'); }, label);
  const visit = async (name) => {
    await booted();
    await pause();
    const s = await state();
    await page.screenshot({ path: join(outDir, `hooks-${name}.png`) });
    result.visits.push({ name, ...s });
    return s;
  };

  // A best lap left behind by an older build.
  await page.addInitScript(() => {
    if (localStorage.getItem('planted')) return;
    localStorage.setItem('planted', '1');
    localStorage.setItem('night-pass.best.night-pass', JSON.stringify({ version: 1, key: '72fb4cf01f896306-be9d70ce218e8e75', sectors: [10, 10, 10], lap: { time: 30, sectors: [10, 10, 10], clip: 1, trace: '', path: null, replay: null } }));
  });
  await page.goto(url, { waitUntil: 'commit' });
  await visit('mountain');

  result.focusLook = await focus('Tape look');
  for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(600);
  result.lookAfterTenSteps = (await state()).look;
  await page.screenshot({ path: join(outDir, 'hooks-look-half.png') });
  result.focusAids = await focus('Driving aids');
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(200);
  if ((await state()).assists.abs) await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  result.assistsOff = (await state()).assists;

  result.focusMap = await focus('Map');
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(1500);
  await visit('city');
  result.focusMapBack = await focus('Map');
  await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(1500);
  await visit('mountain-again');
  result.errors = [...new Set(result.errors)];
  result.warnings = [...new Set(result.warnings)];
} finally {
  await browser.close();
}
console.log(JSON.stringify(result, null, 1));
