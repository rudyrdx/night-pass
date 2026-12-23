// Does the live demo (what a visitor gets when the recorded film cannot be loaded) work on a phone, as far as an
// emulated one can tell? And does a computer still get the game?
//   node tools/demo/phone.mjs <url of a built copy> [--out <folder for screenshots>] [--only phone,iphone,...]
// For example, after building with NP_BASE=night-pass into <root>/night-pass:
//   node tools/qa/serve.mjs <root> 5218     and     node tools/demo/phone.mjs http://127.0.0.1:5218/night-pass/
//
// Opens each case in a headless Chrome of its own and prints one line of JSON per case. Exit code 1 if something
// was wrong. "Phone" means the screen, the touch and the user agent of one: the graphics card, the memory and the
// browser engine are this computer's, so nothing here says how fast a phone is or what Safari does.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { devices } from 'playwright-core';
import { launchChrome } from '../harness/lib/browser.mjs';
import { parseArgs, rejectUnknown, sleep } from '../harness/lib/cli.mjs';

const { opts, positional } = parseArgs(process.argv.slice(2));
rejectUnknown(opts, ['out', 'only']);
const base = positional[0];
if (!base) throw new Error('usage: node tools/demo/phone.mjs <url> [--out folder] [--only a,b]');
if (opts.out) mkdirSync(opts.out, { recursive: true });
const only = opts.only?.split(',');

const { defaultBrowserType: _a, ...android } = devices['Pixel 7 landscape'];
const { defaultBrowserType: _b, ...upright } = devices['Pixel 7'];
const { defaultBrowserType: _c, ...iphone } = devices['iPhone 14 landscape'];
const { defaultBrowserType: _d, ...ipad } = devices['iPad (gen 7) landscape'];
const desktop = { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 };

let bad = 0;
const chrome = await launchChrome();
/**
 * Everything this script asks of a page counts as a tap for Chrome, so sound would never be held back. The rule of
 * a real browser, put back by hand: 'ever' as in Chrome (a tap or a key since the page was opened), 'now' as in
 * Safari (inside the tap).
 */
const soundNeeds = (rule) => {
  let last = -Infinity;
  for (const type of ['pointerup', 'touchend', 'keydown']) {
    window.addEventListener(type, (e) => e.isTrusted && (last = performance.now()), { capture: true });
  }
  const allowed = () => (rule === 'ever' ? last > 0 : performance.now() - last < 100);
  const Real = window.AudioContext;
  window.AudioContext = class extends Real {
    constructor(o) {
      super(o);
      if (!allowed()) super.suspend();
    }
    resume() {
      return allowed() ? super.resume() : new Promise(() => {});
    }
  };
};

/** Opens an address as a device, runs `steps`, and reports what was downloaded and what went wrong. */
async function run(name, device, query, steps, before, expected = /^$/, sound = 'ever') {
  if (only && !only.includes(name)) return;
  const context = await chrome.browser.newContext(device);
  // The demo is a recorded film now, and the game drives itself only when the film cannot be had. These cases are
  // about that second way, so the films are kept away here. The film itself is checked by tools/demo-video/play-check.mjs.
  await context.route((url) => /\/releases\/download\/|\/demo-video\//.test(url.href), (route) => route.abort('aborted'));
  await context.addInitScript(soundNeeds, sound);
  if (before) await context.addInitScript(before);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  let bytes = 0;
  cdp.on('Network.loadingFinished', (e) => (bytes += e.encodedDataLength));
  const requests = [];
  const problems = [];
  page.on('response', (r) => {
    requests.push(new URL(r.url()).pathname);
    if (r.status() >= 400) problems.push(`${r.status()} ${r.url()}`);
  });
  page.on('requestfailed', (r) => {
    const why = r.failure()?.errorText ?? '';
    if (!/ERR_ABORTED/.test(why)) problems.push(`${why} ${r.url()}`);
  });
  page.on('console', (m) => m.type() === 'error' && !expected.test(m.text()) && problems.push(m.text().slice(0, 300)));
  page.on('pageerror', (e) => problems.push('uncaught: ' + e.message.slice(0, 300)));
  const expect = (ok, what) => ok || problems.push('expected ' + what);
  const shot = (tag) => opts.out && page.screenshot({ path: join(opts.out, `${name}-${tag}.png`) });
  const load = () => ({ files: requests.length, megabytes: +(bytes / 1e6).toFixed(2) });
  const result = {};
  try {
    await page.goto(base + query, { waitUntil: 'load' });
    await steps({ page, expect, shot, load, requests, result });
  } catch (e) {
    problems.push(String(e.message).split('\n')[0]);
    await shot('failed');
  }
  console.log(JSON.stringify({ name, ok: !problems.length, ...result, problems }));
  if (problems.length) bad++;
  await context.close();
}

const game = (page) =>
  page.evaluate(() => {
    const { game: g, audio, quality, renderer, map, track, ui } = window.__boot;
    const s = g.stats();
    const r = renderer.stats();
    const visible = (sel) => [...document.querySelectorAll(sel)].filter((c) => c.checkVisibility()).map((c) => c.dataset.text ?? c.getAttribute('aria-label')).filter(Boolean);
    return {
      map, track: track.id, driver: s.driver, phase: s.phase, paused: s.paused, km: +(s.s / 1000).toFixed(2), kmh: Math.round(s.speedKmh), lap: s.lap.number, impacts: s.impacts,
      sound: audio.context?.state, quality, canvas: `${r.outputWidth}x${r.outputHeight}`, drawn: `${r.internalWidth}x${r.internalHeight}`,
      text: visible('.np-osd canvas, .np-watch canvas'), full: !!document.fullscreenElement, ui: !!ui,
    };
  });
const booted = async (page) => {
  const t = Date.now();
  await page.waitForFunction(() => window.__boot && document.getElementById('boot-line') === null, null, { timeout: 180000 });
  return Date.now() - t;
};
const isScrolling = (page) => page.evaluate(() => document.documentElement.scrollHeight > innerHeight || document.documentElement.scrollWidth > innerWidth);
const overflows = (page) =>
  page.evaluate(() => [...document.querySelectorAll('.pv *')].filter((e) => { const b = e.getBoundingClientRect(); return b.left < -12 || b.top < -1 || b.right > innerWidth + 1 || b.bottom > innerHeight + 1; }).map((e) => e.tagName + ' ' + (e.textContent || e.dataset.text || '').slice(0, 30)));
const otherMap = { city: /world-[^c]|track-[^c]/, mountain: /world-city|track-city/ };

/** Page of choices, then the demo of one map, then back. */
const choose = (map) => async ({ page, expect, shot, load, requests, result }) => {
  await page.waitForSelector('.pv nav button');
  await sleep(500);
  result.before = load();
  expect(!requests.some((r) => /assets\/(textures|audio)\/|main-|render-|world/.test(r)), 'nothing of the game before a choice, got ' + requests.join(' '));
  expect(!(await isScrolling(page)), 'a page of choices that does not scroll');
  const out = await overflows(page);
  expect(!out.length, 'choices inside the screen: ' + out.join(', '));
  await shot('choices');
  await page.locator('.pv nav button').nth(map === 'city' ? 1 : 0).tap();
  result.bootMs = await booted(page);
  result.downloaded = load();
  expect(!requests.some((r) => otherMap[map].test(r)), 'only the files of ' + map);
  await sleep(6000);
  const a = await game(page);
  await shot('demo');
  await sleep(6000);
  const b = await game(page);
  result.demo = b;
  expect(b.map === map && b.track === (map === 'city' ? 'city' : 'night-pass'), 'the map ' + map);
  expect(a.driver !== 'player' && b.driver !== 'player' && b.kmh > 5, 'a car that drives itself');
  expect(b.sound === 'running', 'sound after the tap');
  expect(b.text.some((t) => t.startsWith('DEMO')), 'the DEMO mark');
  expect(b.quality === 'low', 'the lowest quality');
  expect(b.full, 'the full screen');
  expect(!(await isScrolling(page)), 'a demo that does not scroll');
  await page.locator('.np-back').tap();
  await page.waitForSelector('.pv nav button', { timeout: 20000 });
  result.back = new URL(page.url()).search || 'choices';
};

/** Laps without drawing: does the driver get round, again and again? */
const laps = async ({ page, expect, result }) => {
  await booted(page);
  result.laps = await page.evaluate(() => {
    const { game: g } = window.__boot;
    const times = [];
    g.onEvent((e) => e.type === 'lapEnd' && times.push(+e.result.time.toFixed(1)));
    g.stop();
    for (let i = 0; i < 12 * 60 * 120 && times.length < 3; i++) g.stepSim(1);
    const { impacts, respawns, driver } = g.stats();
    g.stepFrames(1);
    g.run();
    const text = [...document.querySelectorAll('.np-osd canvas')].map((c) => c.dataset.text);
    return { times, impacts, respawns, driver, text };
  });
  const { times, impacts, respawns, driver, text } = result.laps;
  expect(!/GOLD|SILVER|BRONZE/.test(text.join(' ')), 'no medal for a lap nobody drove');
  expect(times.length === 3 && !impacts && !respawns && driver !== 'player', 'three clean laps');
};

try {
  await run('laps-mountain', desktop, '?demo=1&map=mountain', laps);
  await run('laps-city', desktop, '?demo=1&map=city', laps);
  await run('phone', android, '', choose('mountain'));
  await run('phone-city', android, '', choose('city'));
  await run('phone-upright', upright, '', async ({ page, expect, shot }) => {
    await page.waitForSelector('.pv nav button');
    await sleep(500);
    expect(!(await isScrolling(page)), 'a page of choices that does not scroll');
    const out = await overflows(page);
    expect(!out.length, 'choices inside the screen: ' + out.join(', '));
    await shot('choices');
    await page.locator('.pv nav button').first().tap();
    await booted(page);
    await sleep(5000);
    await shot('demo');
  });
  await run('phone-shared-demo', android, '?demo=1&map=city', async ({ page, expect, shot, result }) => {
    result.bootMs = await booted(page);
    await sleep(2500);
    const a = await game(page);
    expect(a.driver !== 'player' && a.map === 'city', 'the demo of the city at once');
    result.firstText = a.text;
    result.soundBefore = a.sound;
    expect(a.sound === 'suspended' && a.text.some((t) => /TAP FOR SOUND/.test(t)), 'a word about the sound while there is none');
    await shot('before-tap');
    await page.touchscreen.tap(400, 200);
    await sleep(1500);
    result.after = await game(page);
    expect(result.after.sound === 'running' && result.after.full, 'sound and the full screen after a tap');
    await page.evaluate(() => document.exitFullscreen());
    await page.waitForSelector('.pv nav button', { timeout: 20000 });
  });
  // An iPhone: no page may go full screen, and the sound waits for a tap in the game itself.
  await run('iphone', iphone, '', async ({ page, expect, shot, result }) => {
    await page.waitForSelector('.pv nav button');
    await page.locator('.pv nav button').first().tap();
    result.bootMs = await booted(page);
    await sleep(3000);
    result.demo = await game(page);
    expect(!result.demo.full && result.demo.driver !== 'player', 'a demo without the full screen');
    result.fills = await page.evaluate(() => { const b = document.getElementById('view').getBoundingClientRect(); return b.width === innerWidth && b.height === innerHeight; });
    expect(result.fills, 'a picture that fills the window');
    expect(result.demo.sound === 'suspended' && result.demo.text.some((t) => /TAP FOR SOUND/.test(t)), 'a word about the sound while there is none');
    await shot('demo');
    await page.touchscreen.tap(300, 200);
    await sleep(1500);
    expect((await game(page)).sound === 'running', 'sound after a tap');
  }, () => {
    delete Element.prototype.requestFullscreen;
    delete Element.prototype.webkitRequestFullscreen;
    delete Screen.prototype.orientation;
  }, undefined, 'now');
  await run('ipad', ipad, '', async ({ page, expect, shot }) => {
    await page.waitForSelector('.pv nav button');
    await sleep(300);
    expect(!(await isScrolling(page)), 'a page of choices that does not scroll');
    await shot('choices');
  });
  await run('phone-play', android, '?play=1', async ({ page, expect, shot, result }) => {
    result.bootMs = await booted(page);
    await sleep(1500);
    result.game = await game(page);
    expect(result.game.phase === 'title' && result.game.driver === 'player', 'the playable game, waiting');
    await shot('start');
  });
  await run('phone-no-webgpu', android, '', async ({ page, expect, shot, load, result }) => {
    await page.waitForSelector('.pv p');
    await sleep(300);
    result.text = await page.locator('.pv p').first().textContent();
    result.downloaded = load();
    expect(/cannot run/.test(result.text) && !(await page.locator('.pv nav').count()), 'the message');
    await shot('message');
  }, () => void delete Navigator.prototype.gpu);
  await run('desktop-no-card', desktop, '', async ({ page, expect, shot, result }) => {
    await page.waitForSelector('.pv p', { timeout: 60000 });
    result.text = await page.locator('.pv p').allTextContents();
    expect(/cannot run/.test(result.text[0]), 'the message');
    await shot('message');
  }, () => void (GPU.prototype.requestAdapter = async () => null), /^\[boot\]/);
  await run('desktop', desktop, '', async ({ page, expect, shot, load, result }) => {
    result.bootMs = await booted(page);
    result.downloaded = load();
    await sleep(1500);
    const title = await game(page);
    result.title = title;
    expect(title.phase === 'title' && title.quality === null, 'the standby screen of the game');
    await shot('start');
    await page.locator('.np-watch').first().click();
    await sleep(9000);
    result.demo = await game(page);
    expect(result.demo.driver !== 'player' && result.demo.sound === 'running' && result.demo.kmh > 5, 'a demo after a click');
    await shot('demo');
    await page.keyboard.press('Escape');
    await sleep(500);
    await shot('demo-paused');
    await page.keyboard.press('Escape');
    await sleep(300);
    await page.keyboard.down('KeyW');
    await sleep(1500);
    result.taken = await game(page);
    await page.keyboard.up('KeyW');
    expect(result.taken.driver === 'player' && result.taken.kmh > 70 && !result.taken.text.some((t) => t.startsWith('DEMO')), 'the player at the wheel');
    await shot('taken');
    await page.keyboard.press('Escape');
    await sleep(500);
    await shot('paused');
  });
  await run('desktop-key', desktop, '', async ({ page, expect }) => {
    await booted(page);
    await sleep(1000);
    await page.keyboard.press('KeyW', { delay: 600 });
    await sleep(500);
    const g = await game(page);
    expect(g.phase === 'driving' && g.driver === 'player', 'a game that starts with a key');
  });
  await run('desktop-preview', desktop, '?preview=1', async ({ page, expect, shot, result }) => {
    await page.waitForSelector('.pv nav button');
    await sleep(300);
    await shot('choices');
    await page.locator('.pv nav button').nth(1).click();
    await booted(page);
    await sleep(3000);
    result.demo = await game(page);
    expect(result.demo.map === 'city' && result.demo.driver !== 'player', 'the demo of the city');
    await page.goBack();
    await page.waitForSelector('.pv nav button', { timeout: 20000 });
  });
} finally {
  await chrome.close();
}
process.exit(bad ? 1 : 0);
