// Does the film play where it should, and does the live demo step in when it cannot? Desktop and emulated phones.
//   node tools/demo-video/play-check.mjs [--site <folder>] [--films <folder>] [--only name,name] [--shots <folder>]
// Builds the committed code plus the working copy of src/preview, src/game/attract.ts and src/ui/start.ts, serves it under
// /night-pass/ with demo-video/ beside it, and prints one line of JSON per case. Exit code 1 if something was wrong.
//
// "Phone" means the screen, the touch and the user agent of one. Nothing here says what a phone's own video decoder,
// Safari, or a 120 Hz screen makes of the films.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { devices } from 'playwright-core';
import { launchChrome } from '../harness/lib/browser.mjs';
import { parseArgs, rejectUnknown, ROOT, sleep } from '../harness/lib/cli.mjs';
import { buildSite, dropBuild, FOLDER } from './build.mjs';
import { serve } from './serve.mjs';

const { opts } = parseArgs(process.argv.slice(2));
rejectUnknown(opts, ['site', 'films', 'only', 'shots']);
const films = opts.films ?? join(ROOT, 'demo-video');
const only = opts.only?.split(',');
if (opts.shots) mkdirSync(opts.shots, { recursive: true });
const site = opts.site ?? buildSite({ name: 'player', overlay: ['src/preview', 'src/game/attract.ts', 'src/ui/start.ts'] });
const server = await serve(site, 5219, { mounts: { [`/${FOLDER}/demo-video/`]: films } });
/** The same once more, with the films handed out as GitHub hands out the files of a release. */
const released = await serve(site, 5220, { mounts: { [`/${FOLDER}/demo-video/`]: films }, likeReleases: true });

const strip = ({ defaultBrowserType: _, ...device }) => device;
const android = strip(devices['Pixel 7 landscape']);
const upright = strip(devices['Pixel 7']);
const iphone = strip(devices['iPhone 14 landscape']);
const desktop = { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 };

let bad = 0;
const chrome = await launchChrome({ args: ['--mute-audio'] });

async function run(name, device, query, steps, { before, block, expected = /^$/, address = server.address } = {}) {
  if (only && !only.includes(name)) return;
  const context = await chrome.browser.newContext(device);
  if (before) await context.addInitScript(before);
  const page = await context.newPage();
  if (block) await page.route(block, (r) => r.abort());
  const requests = [];
  const problems = [];
  page.on('request', (r) => requests.push(new URL(r.url()).pathname.replace(`/${FOLDER}/`, '')));
  page.on('response', (r) => r.status() >= 400 && !block && !expected.test(String(r.status())) && problems.push(`${r.status()} ${r.url()}`));
  page.on('console', (m) => m.type() === 'error' && !expected.test(m.text()) && problems.push(m.text().slice(0, 300)));
  page.on('pageerror', (e) => problems.push('uncaught: ' + e.message.slice(0, 300)));
  const expect = (ok, what) => ok || problems.push('expected ' + what);
  const shot = (tag) => opts.shots && page.screenshot({ path: join(opts.shots, `${name}-${tag}.png`) });
  const result = {};
  try {
    await page.goto(`${address}${FOLDER}/${query}`, { waitUntil: 'load' });
    await steps({ page, expect, shot, requests, result });
  } catch (e) {
    problems.push(String(e.message).split('\n')[0]);
    await shot('failed');
  }
  console.log(JSON.stringify({ name, ok: !problems.length, ...result, problems }));
  if (problems.length) bad++;
  await context.close();
}

const film = (page) =>
  page.evaluate(() => {
    const v = document.querySelector('.pv-film video');
    if (!v) return null;
    const q = v.getVideoPlaybackQuality();
    const box = v.getBoundingClientRect();
    return {
      file: v.currentSrc.split('/').pop(), t: +v.currentTime.toFixed(3), paused: v.paused, muted: v.muted, inline: v.playsInline, size: `${v.videoWidth}x${v.videoHeight}`,
      frames: q.totalVideoFrames, dropped: q.droppedVideoFrames, corrupted: q.corruptedVideoFrames, fills: box.width === innerWidth && box.height === innerHeight,
      text: [...document.querySelectorAll('.pv-film canvas')].map((c) => c.dataset.text.trim()).filter(Boolean), full: !!document.fullscreenElement, code: v.error?.message,
    };
  });
const playing = (page) => page.waitForFunction(() => document.querySelector('.pv-film video')?.currentTime > 0.3, null, { timeout: 30000 });
/** Watches the film for a while: does its time go on as fast as ours, and does every frame come out whole? */
async function watch(page, expect, ms = 4000) {
  await playing(page);
  const a = await film(page);
  const t = await page.evaluate(() => performance.now());
  await sleep(ms);
  const b = await film(page);
  const passed = (await page.evaluate(() => performance.now())) - t;
  expect(Math.abs((b.t - a.t) * 1000 - passed) < 250, `a film in time: ${b.t - a.t} s in ${passed} ms`);
  expect(b.corrupted === 0, 'no corrupted frames');
  expect(b.fills, 'a film that fills the window');
  return { ...b, perSecond: Math.round((b.frames - a.frames) / (passed / 1000)) };
}
const game = (page) => page.evaluate(() => { const g = window.__boot?.game; return g && { phase: g.phase, driver: g.driver, paused: g.paused, running: g.running, volume: g.settings.masterVolume, kmh: Math.round(g.sim.state.speed * 3.6) }; });
const booted = (page) => page.waitForFunction(() => window.__boot && !document.getElementById('boot-line'), null, { timeout: 180000 });
/** Files of the game itself. The letters, the page of choices and the film's own files are not. */
const heavy = (requests) => requests.filter((r) => /assets\/(textures|audio)\/|assets\/(main|render|world|track|game|car|sim|audio|music|road|post|weather|lighting|ui-)|\.bin$/.test(r));

try {
  await run('phone', android, '', async ({ page, expect, shot, requests, result }) => {
    await page.waitForSelector('.pv nav button');
    await sleep(400);
    await shot('choices');
    await page.locator('.pv nav button').first().tap();
    result.film = await watch(page, expect);
    result.files = [...new Set(requests)];
    expect(!heavy(requests).length, 'nothing of the game, got ' + heavy(requests));
    expect(result.film.file === 'mountain-720p60.mp4', 'the light film when nothing is known of the connection');
    expect(!result.film.muted && result.film.full, 'sound and the full screen after the tap');
    await shot('film');
    await page.locator('.pv-film button').tap();
    await page.waitForSelector('.pv nav button', { timeout: 20000 });
  });
  await run('phone-hq-city', android, '?video=hq', async ({ page, expect, shot, requests, result }) => {
    await page.waitForSelector('.pv nav button');
    await sleep(300);
    await page.locator('.pv nav button').nth(1).tap();
    result.film = await watch(page, expect);
    expect(result.film.file === 'city-1080p120.mp4', 'the master of the city');
    expect(!heavy(requests).length, 'nothing of the game, got ' + heavy(requests));
    await shot('film');
  });
  await run('phone-wifi', android, '?demo=1', async ({ page, expect, result }) => {
    result.film = await watch(page, expect, 1500);
    expect(result.film.file === 'mountain-1080p120.mp4', 'the master on Wi-Fi with a full-HD screen');
  }, { before: () => Object.defineProperty(navigator, 'connection', { value: { type: 'wifi', effectiveType: '4g', saveData: false } }) });
  await run('released', desktop, '?demo=1&video=light', async ({ page, expect, result }) => {
    result.film = await watch(page, expect, 1500);
  }, { address: released.address });
  // A line too slow for the master, 8 Mbit/s: the film has to go on as the light one, from where it stopped.
  await run('slow', desktop, '?demo=1&video=hq', async ({ page, expect, result }) => {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 40, downloadThroughput: 1e6, uploadThroughput: 1e6 });
    await page.reload();
    await page.waitForFunction(() => /720p60/.test(document.querySelector('.pv-film video')?.currentSrc ?? ''), null, { timeout: 60000 });
    result.changedAt = (await film(page)).t;
    await page.waitForFunction((t) => document.querySelector('.pv-film video').currentTime > t + 1, result.changedAt, { timeout: 30000 }); // over the change
    result.film = await watch(page, expect, 3000);
    expect(result.film.t > result.changedAt, 'a film that goes on');
  });
  // GitHub's addresses are good for about an hour; a demo may run for longer. Everything given out so far goes bad while the
  // film runs, and the film is sent to a place it has not loaded yet.
  await run('released-expired', desktop, '?demo=1&video=hq', async ({ page, expect, result }) => {
    await playing(page);
    const before = released.given();
    // Playing for a minute first is what tells an address that has run out from one that never worked.
    await page.evaluate(() => { const real = performance.now.bind(performance); performance.now = () => real() + 120_000; });
    released.expire();
    await page.evaluate(() => { const v = document.querySelector('.pv-film video'); v.currentTime = v.duration * 0.8; });
    await page.waitForFunction(() => { const v = document.querySelector('.pv-film video'); return v && !v.seeking && v.readyState >= 3 && v.currentTime > v.duration * 0.8 + 0.3; }, null, { timeout: 30000 });
    result.film = await film(page);
    result.asked = released.given() - before;
    expect(result.film.file === 'mountain-1080p120.mp4' && result.asked > 0, 'the same film, from a new address');
  }, { address: released.address, expected: /403|ERR_/ });
  await run('phone-address', upright, '?demo=1&map=city', async ({ page, expect, shot, result }) => {
    await playing(page);
    result.before = await film(page);
    await shot('upright');
    if (result.before.muted) {
      expect(result.before.text.some((t) => /TAP FOR SOUND/.test(t)), 'a word about the sound while there is none');
      await page.touchscreen.tap(200, 300);
      await sleep(800);
    }
    result.after = await film(page);
    expect(!result.after.muted && !result.after.paused, 'sound after a tap');
  });
  await run('phone-no-webgpu', android, '', async ({ page, expect, result }) => {
    await page.waitForSelector('.pv nav button');
    await sleep(300);
    await page.locator('.pv nav button').first().tap();
    result.film = await watch(page, expect, 1500);
  }, { before: () => void delete Navigator.prototype.gpu });
  await run('iphone', iphone, '', async ({ page, expect, result }) => {
    await page.waitForSelector('.pv nav button');
    await sleep(300);
    await page.locator('.pv nav button').first().tap();
    result.film = await watch(page, expect, 1500);
    expect(result.film.inline === false, 'the player of the iPhone, which fills the screen');
  }, { before: () => { delete Element.prototype.requestFullscreen; delete Element.prototype.webkitRequestFullscreen; } });
  await run('phone-fallback', android, '', async ({ page, expect, shot, result }) => {
    await page.waitForSelector('.pv nav button');
    await sleep(300);
    await page.locator('.pv nav button').first().tap();
    await booted(page);
    await sleep(3000);
    result.game = await game(page);
    result.address = page.url();
    expect(result.game.driver === 'replay' && result.game.kmh > 5, 'the live demo instead');
    await shot('live');
  }, { block: /\.mp4$/, expected: /ERR_FAILED/ });
  await run('desktop', desktop, '', async ({ page, expect, shot, result }) => {
    await booted(page);
    await sleep(800);
    await page.locator('.np-watch').first().click();
    result.film = await watch(page, expect);
    result.behind = await game(page);
    expect(result.film.file === 'mountain-1080p120.mp4' && !result.film.muted, 'the master, with sound');
    expect(result.behind.running === false && result.behind.volume === 0, 'a game that rests behind the film');
    await shot('film');
    await page.keyboard.press('Escape');
    await sleep(500);
    result.left = await game(page);
    expect(!(await film(page)) && result.left.phase === 'title' && result.left.running && result.left.volume > 0, 'the standby screen again');
    await shot('standby');
    await page.locator('.np-watch').first().click();
    await playing(page);
    await page.keyboard.down('KeyW');
    await sleep(3000);
    result.driving = await game(page);
    await page.keyboard.up('KeyW');
    expect(!(await film(page)) && result.driving.phase === 'driving' && result.driver !== 'replay' && result.driving.kmh > 5, 'the player at the wheel after a driving key');
    await page.keyboard.press('Escape');
    await sleep(400);
    await page.getByRole('button', { name: 'Watch demo' }).first().click();
    await playing(page);
    await page.keyboard.press('Escape');
    await sleep(400);
    result.paused = await game(page);
    expect(!(await film(page)) && result.paused.paused, 'the pause screen again');
    await shot('paused');
  });
  await run('desktop-address', desktop, '?demo=1&map=city', async ({ page, expect, shot, requests, result }) => {
    result.film = await watch(page, expect, 2000);
    expect(!heavy(requests).length, 'nothing of the game yet, got ' + heavy(requests));
    await shot('film');
    await page.mouse.click(900, 500);
    await sleep(400);
    expect(!(await film(page)).muted, 'sound after a click');
    await page.keyboard.press('KeyW');
    await booted(page);
    result.game = await game(page);
    result.address = page.url();
    expect(result.game.phase === 'title' && !/demo=/.test(result.address), 'the game, waiting to be driven');
  });
  await run('desktop-fallback', desktop, '', async ({ page, expect, result }) => {
    await booted(page);
    await sleep(500);
    await page.locator('.np-watch').first().click();
    await page.waitForFunction(() => window.__boot.game.driver === 'replay', null, { timeout: 30000 });
    await sleep(1500);
    result.game = await game(page);
    expect(result.game.running && result.game.volume > 0 && result.game.kmh > 5, 'the live demo instead');
  }, { block: /\.mp4$/, expected: /ERR_FAILED/ });
  await run('desktop-live', desktop, '?demo=live', async ({ page, expect, requests, result }) => {
    await booted(page);
    await page.waitForFunction(() => window.__boot.game.driver === 'replay', null, { timeout: 30000 });
    result.game = await game(page);
    expect(!requests.some((r) => /\.mp4$/.test(r)), 'no film');
  });
  // The loop as the browser plays it: every picture shown around the seam, with its place in the film and its moment.
  for (const [map, version] of [['mountain', 'hq'], ['mountain', 'light'], ['city', 'hq'], ['city', 'light']]) {
    await run(`loop-${map}-${version}`, desktop, `?demo=1&map=${map}&video=${version}`, async ({ page, expect, result }) => {
      await playing(page);
      result.loop = await page.evaluate(async () => {
        const v = document.querySelector('.pv-film video');
        const seen = [];
        const small = new OffscreenCanvas(192, 108);
        const ctx = small.getContext('2d', { willReadFrequently: true });
        const look = () => { ctx.drawImage(v, 0, 0, 192, 108); return ctx.getImageData(0, 0, 192, 108).data; };
        v.currentTime = v.duration - 2;
        await new Promise((r) => v.addEventListener('seeked', r, { once: true }));
        const q0 = v.getVideoPlaybackQuality();
        await new Promise((done) => {
          let after = 0;
          const each = (now, m) => {
            const data = m.mediaTime > v.duration - 0.1 || m.mediaTime < 0.1 ? look() : null;
            seen.push({ now, at: m.expectedDisplayTime, media: m.mediaTime, data });
            if (seen.length > 2 && m.mediaTime < 1.5 && ++after > 60) return done();
            v.requestVideoFrameCallback(each);
          };
          v.requestVideoFrameCallback(each);
        });
        const i = seen.findIndex((s, k) => k > 0 && s.media < seen[k - 1].media);
        const diff = (a, b) => { let sum = 0; for (let k = 0; k < a.length; k++) sum += Math.abs(a[k] - b[k]); return +((sum / a.length) * (4 / 3)).toFixed(2); };
        const gaps = seen.slice(1).map((s, k) => s.now - seen[k].now);
        const q = v.getVideoPlaybackQuality();
        return {
          last: seen[i - 1].media, first: seen[i].media, duration: v.duration, gapMs: Math.round(seen[i].now - seen[i - 1].now), usualMs: +[...gaps].sort((a, b) => a - b)[gaps.length >> 1].toFixed(1),
          acrossSeam: seen[i].data && seen[i - 1].data ? diff(seen[i].data, seen[i - 1].data) : null,
          beside: [i - 2, i - 1, i + 1, i + 2].map((k) => (seen[k].data && seen[k - 1].data && k !== i ? diff(seen[k].data, seen[k - 1].data) : null)),
          frames: q.totalVideoFrames - q0.totalVideoFrames, dropped: q.droppedVideoFrames - q0.droppedVideoFrames, corrupted: q.corruptedVideoFrames,
        };
      });
      expect(result.loop.corrupted === 0, 'no corrupted frames');
      expect(result.loop.gapMs < 100, 'no stop at the seam');
      const beside = result.loop.beside.filter((x) => x !== null);
      expect(result.loop.acrossSeam <= Math.max(...beside) * 2 + 0.5, 'no visible cut');
    });
  }
} finally {
  await chrome.close();
  await server.close();
  await released.close();
  if (!opts.site) dropBuild('player');
}
if (server.log.length) console.log('server:', [...new Set(server.log)].join(' | '));
process.exit(bad ? 1 : 0);
