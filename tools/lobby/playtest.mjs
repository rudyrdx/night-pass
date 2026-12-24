// Run after pnpm lobby:build. Two independent, temporary Chrome contexts. No external signaling.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { preview } from 'vite';
import { launchChrome } from '../harness/lib/browser.mjs';
import { acquire } from '../harness/lib/lock.mjs';

const dir = 'dist-lobby-checks';
const expiry = process.argv.includes('--expiry');
const closed = process.argv.includes('--close');
const map = process.argv.find(a => a.startsWith('--map='))?.slice(6) ?? 'city';
assert(['city', 'mountain', 'yard'].includes(map));
assert(!['NP_LOBBY_HOST', 'NP_LOBBY_CERT', 'NP_LOBBY_KEY'].some(k => k in process.env), 'Use loopback for tests.');
const unlock = acquire('two-driver lobby', 240000);
if (!unlock) throw new Error('Another Night Pass measurement is running.');
let server, chrome, guard, busy = 0;
const errors = [];
const pages = [];

const cpu = () => os.cpus().reduce(([idle, sum], c) =>
  [idle + c.times.idle, sum + Object.values(c.times).reduce((a, b) => a + b, 0)], [0, 0]);
let previous = cpu();
function activity() {
  const [idle, sum] = cpu();
  const load = Math.round(100 * (1 - (idle - previous[0]) / (sum - previous[1])));
  previous = [idle, sum];
  return load;
}

async function driver(name) {
  const page = await chrome.browser.newPage({ viewport: { width: 800, height: 450 }, deviceScaleFactor: 1 });
  pages.push(page);
  page.on('pageerror', e => errors.push(name + ' ' + e.message));
  page.on('console', m => {
    if (/validation error|WGSL|shader module|\[lobby\]|\[frame\]|\[boot\] fatal/i.test(m.text())) {
      errors.push(m.text().slice(0, 240));
    }
  });
  await page.goto(server.resolvedUrls.local[0] + '?map=' + map + '&quality=low&cap=15&music=0&report=0', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__bootTimes, null, { timeout: 90000 });
  await page.locator('.td-home').waitFor({ timeout: 3000 });
  assert.equal(await page.evaluate(expected => document.hidden || __boot.map !== expected ||
    Object.values(__boot.report).some(x => x.status !== 'real'), map), false);
  await page.waitForTimeout(400);
  console.log(name, 'booted');
  return page;
}

async function until(page, condition, timeout = 12000) {
  await page.waitForFunction(condition, null, { timeout, polling: 100 });
}

async function sample(page) {
  return page.evaluate(() => {
    const { code, ...stats } = __ui.stats();
    return { ...stats, speed: __boot.sim.state.speed, s: __boot.sim.state.s, draws: __boot.renderer.stats().drawCalls };
  });
}

try {
  fs.mkdirSync(dir, { recursive: true });
  await sleep(2000);
  if (activity() > 42 || os.freemem() < 4 * 2 ** 30) throw new Error('Laptop busy, try again later.');
  server = await preview({ configFile: 'tools/lobby/vite.config.ts', build: { outDir: 'dist-lobby' },
    preview: { host: '127.0.0.1', port: 5257, strictPort: true, open: false } });
  chrome = await launchChrome();
  guard = setInterval(() => {
    busy = activity() > 74 ? busy + 1 : 0;
    if (busy >= 2 || os.freemem() < 3.6 * 2 ** 30) {
      clearInterval(guard);
      errors.push('Laptop load limit exceeded.');
      for (const page of pages) void page.close().catch(() => {});
    }
  }, 3000);

  let host = await driver('owner');
  await host.screenshot({ path: dir + '/menu.png' });
  await sleep(1500);
  const guest = await driver('guest');
  await host.locator('[name=create]').click();
  await host.locator('.td-code').waitFor();
  const code = await host.locator('.td-code').innerText();
  assert.equal(code.length, 8);
  await guest.getByLabel('Invite code').fill(code);
  await guest.locator('[name=join]').click();
  await until(guest, () => __ui.stats().ready && __ui.stats().opponent && __ui.stats().ack > 10, 26000);
  await until(host, () => __ui.stats().ready && __ui.stats().opponent);
  await guest.screenshot({ path: dir + '/tandem.png' });
  const initial = await sample(guest);
  const remote = page => page.evaluate(() => __boot.renderer.scene.getObjectByName('lobby opponent').position.toArray());
  const parked = await remote(guest), guestGrid = await remote(host);
  await host.keyboard.down('w');
  await until(host, () => __boot.sim.state.speed > 3);
  await host.keyboard.up('w');
  await host.keyboard.down('s');
  await until(host, () => __boot.sim.state.brake > 0.5);
  await guest.waitForTimeout(150);
  await guest.screenshot({ path: dir + '/braking.png' });
  await host.keyboard.up('s');
  const metres = Math.hypot(...(await remote(guest)).map((v, i) => v - parked[i]));
  assert(metres > 0.5, 'The guest must see the host move');
  await guest.keyboard.down('w');
  await until(guest, () => __boot.sim.state.speed > 1 && __ui.stats().ack > 60);
  await guest.keyboard.up('w');
  await host.waitForFunction(initial => {
    const p = __boot.renderer.scene.getObjectByName('lobby opponent').position.toArray();
    return Math.hypot(...p.map((v, i) => v - initial[i])) > 0.15;
  }, guestGrid, { timeout: 3000 });
  await guest.keyboard.press('Enter');
  await until(guest, () => __ui.stats().generation === 1);
  await host.keyboard.press('Escape');
  await host.locator('.td-transfer').waitFor();
  assert.equal(await host.locator('.td-share').inputValue(), code);
  await host.locator('.td-share').focus();
  await host.keyboard.press('Escape');
  await host.locator('.td-panel').waitFor({ state: 'hidden', timeout: 3000 });
  await host.locator('.td-room').click();
  await host.locator('.td-transfer').waitFor();
  const open = await sample(host);
  await guest.keyboard.down('w');
  await until(guest, () => __boot.sim.state.speed > 2);
  await guest.keyboard.up('w');
  const before = await sample(guest);
  const owner = await sample(host);
  assert(owner.tick > open.tick && before.ack > initial.ack);
  assert(before.generation === 1 && before.resets === 1);
  assert(owner.bytesReceived > 0 && before.bytesReceived > 0);
  const start = performance.now();
  if (expiry || closed) {
    await host.context().setOffline(true);
    if (closed) await host.close();
  } else await host.locator('.td-transfer').click();
  await until(guest, () => __ui.stats().role === 'host' && !__ui.stats().paired);
  const promoted = await sample(guest);
  assert(promoted.epoch > before.epoch && promoted.tick >= before.tick && promoted.active && !promoted.opponent);
  assert(Math.abs(promoted.s - initial.s) > 0.05 || promoted.speed > 0.5, 'Promotion reset the survivor to the grid.');
  assert.equal(await guest.locator('.td-code').innerText(), code);
  const observedMs = Math.round(performance.now() - start);
  console.log(JSON.stringify({ map, expiry, closed, metres, initial, owner, before, promoted, observedMs }));
  if (expiry || closed) assert(observedMs > 4000, 'Unexpected early takeover');
  if (closed) host = await driver('replacement');
  else {
    if (expiry) await host.context().setOffline(false);
    await host.locator('.td-home').waitFor({ timeout: 4000 });
    assert.equal((await sample(host)).active, false);
  }
  // Rejoin under the original code. The old host has a new guest seat and cannot retain authority.
  await host.getByLabel('Invite code').fill(code);
  await host.locator('[name=join]').click();
  await until(host, () => __ui.stats().role === 'guest' && __ui.stats().ready && __ui.stats().ack > 5, 26000);
  const again = await sample(host);
  assert(again.epoch > promoted.epoch);
  await host.locator('.td-room').click();
  await host.locator('.td-leave').click();
  await until(guest, () => !__ui.stats().paired);
  assert.equal((await sample(guest)).role, 'host');
  await guest.locator('.td-room').click();
  await guest.locator('.td-leave').click();
  await guest.locator('.td-home').waitFor();
  console.log('rejoined, both drivers left, browser errors', errors.length);
  assert.deepEqual(errors, []);
} catch (error) {
  console.error(errors);
  for (const page of pages) {
    if (page.isClosed()) continue;
    console.error(await sample(page).catch(() => 'Still booting'));
    console.error(await page.locator('.td-note').textContent({ timeout: 1000 }).catch(() => 'No menu'));
  }
  throw error;
} finally {
  clearInterval(guard);
  await chrome?.close();
  await server?.close();
  unlock();
}
