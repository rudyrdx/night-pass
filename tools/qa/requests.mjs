// Does a built copy of the game find all its files? For a build served from a sub-path, or the published one.
//   node tools/qa/requests.mjs <url> [<url> ...]
// Opens each address in a headless Chrome of its own, presses Enter (which starts the sound), drives, changes
// the track, sounds the horn, looks at the pause screen and the credits, and prints every request that failed
// and every console error. Exit code 1 if there was one. Requests to other servers are counted separately.
import { launch, openPage, sleep, state, waitBoot } from './lib.mjs';

const urls = process.argv.slice(2);
if (!urls.length) {
  console.error('usage: node tools/qa/requests.mjs <url> [<url> ...]');
  process.exit(2);
}
const { browser, context } = await launch();
let bad = 0;
try {
  const seen = new Map();
  context.on('response', (r) => seen.set(r.url(), r.status()));
  context.on('requestfailed', (r) => seen.set(r.url(), r.failure()?.errorText ?? 'failed'));
  for (const url of urls) {
    seen.clear();
    const { page, log } = await openPage(context, url);
    const booted = await waitBoot(page);
    const report = await page.evaluate(() => Object.fromEntries(Object.entries(window.__boot?.report ?? {}).map(([k, v]) => [k, v.status])));
    const phase = [(await state(page)).phase];
    const press = async (key, ms) => {
      await page.keyboard.press(key, { delay: 80 });
      await sleep(ms);
    };
    await press('Enter', 4000);
    await page.keyboard.down('KeyW');
    await sleep(4000);
    await page.keyboard.up('KeyW');
    const driven = await state(page);
    phase.push(driven.phase);
    await press('KeyN', 2500);
    await press('KeyB', 800);
    await press('Escape', 800);
    await page.evaluate(() => document.querySelector('.np-pause button[aria-label="Credits"]')?.click());
    await sleep(1500);
    const credits = await page.evaluate(() => document.querySelectorAll('.np-credits tbody tr').length);
    const requests = [...seen];
    const failed = requests.filter(([, s]) => typeof s !== 'number' || s >= 400);
    const elsewhere = requests.filter(([u]) => /^https?:/.test(u) && new URL(u).origin !== new URL(url).origin);
    const notReal = Object.entries(report).filter(([, s]) => s !== 'real');
    if (booted === null || failed.length || log.errors.length || notReal.length) bad++;
    console.log(JSON.stringify({ url, bootedMs: booted, map: await page.evaluate(() => window.__boot?.map), modules: Object.keys(report).length, notReal, phase, kmh: driven.kmh, creditRows: credits, requests: requests.length, failed, elsewhere, consoleErrors: log.errors, warnings: log.warnings.slice(0, 5) }, null, 1));
    await page.close();
  }
} finally {
  await browser.close();
}
process.exitCode = bad ? 1 : 0;
