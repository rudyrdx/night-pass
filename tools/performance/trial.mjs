import assert from 'node:assert/strict';
import os from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import { preview } from 'vite';
import { readAdapter } from '../harness/lib/browser.mjs';
import { bot } from './guest.mjs';
import { prepare, record, warmSolo, capture } from './capture.mjs';
import { summarize } from './metrics.mjs';

export const digest = data => createHash('sha256').update(data).digest('hex');

function monitor() {
  let previous;
  const take = () => {
    const [idle, total] = os.cpus().reduce(([a, b], core) =>
      [a + core.times.idle, b + Object.values(core.times).reduce((x, y) => x + y, 0)], [0, 0]);
    const load = previous ? 100 * (1 - (idle - previous.idle) / (total - previous.total)) : null;
    previous = { idle, total };
    return { load, freeGiB: os.freemem() / 2 ** 30 };
  };
  take();
  return take;
}

export async function quiet() {
  const take = monitor();
  for (let i = 0; i < 4; i++) {
    await sleep(i ? 10000 : 2300);
    const sample = take();
    if (sample.load <= 42 && sample.freeGiB >= 4) return sample;
    console.log('Waiting for background load to settle.', sample);
  }
  throw Error('System busy. Close other workloads or try again later.');
}

// Browser callback cadence in this Chrome session. It can differ from physical panel refresh.
export async function cadence(browser) {
  const page = await browser.newPage();
  try {
    const hz = await page.evaluate(async () => {
      const intervals = [];
      let a = await new Promise(requestAnimationFrame);
      for (let i = 0; i < 50; i++) {
        const b = await new Promise(requestAnimationFrame);
        intervals.push(b - a);
        a = b;
      }
      return 1000 / intervals.sort((x, y) => x - y)[24];
    });
    const common = [30, 48, 50, 60, 72, 75, 90, 100, 120, 144, 165, 180, 200, 240, 360];
    return common.find(x => Math.abs(hz - x) < x * 0.012) ?? Math.round(hz);
  } finally {
    await page.close();
  }
}

function verifyRender(r, width, height) {
  assert(r.backend === 'webgpu' && r.scale === 0.67 && r.outputWidth === width && r.outputHeight === height &&
    r.internalWidth === Math.round(width * r.scale) && r.internalHeight === Math.round(height * r.scale),
    'Unexpected backend, resolution or render scale.');
}

async function lobby(page, guest, url, tape) {
  let match;
  const endpoint = url + '_lobby';
  const inspect = request => {
    if (request.url() === endpoint && request.method() === 'POST') {
      const body = request.postDataJSON();
      if (body.action === 'create') match = body.match;
    }
  };
  page.on('request', inspect);
  await page.locator('[name=create]').click({ timeout: 10000 });
  await page.locator('.td-code').waitFor({ timeout: 10000 });
  const code = await page.locator('.td-code').innerText({ timeout: 10000 });
  page.off('request', inspect);
  assert(match && code.length === 8, 'Room did not start.');
  if (guest) {
    await guest.route(url + 'guest', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Second driver</title>' }));
    await guest.goto(url + 'guest');
    const controls = tape.runs.flatMap(([n, ...row]) => Array(n).fill(row));
    await guest.evaluate(bot, { code, match, endpoint, controls });
    await page.waitForFunction(() => __ui.stats().ready && __ui.stats().ack > 30, null, { timeout: 12000 });
  }
  await sleep(2500);
  if (guest) return guest.evaluate(() => __guest.start(__guest.stats().tick + 120));
}

function verifyDrive(data, tape, solo, paired, guest) {
  assert(data.modulesReal, 'One or more game modules failed during capture.');
  const { ticks, lastHash, dropped, hidden, camera, changedCamera, after, before, remoteSteps } = data;
  assert(ticks >= tape.steps && ticks < tape.steps + 12 && lastHash === tape.endHash,
    'Route mismatch at tick 5400. Observed ' + lastHash + ', expected ' + tape.endHash);
  assert(!hidden && !changedCamera && camera === 'head', 'Page or camera changed during measurement.');
  assert(dropped === 0, 'Dropped simulation time (' + dropped + 's overall, ' + data.windowDropped + 's around the measured window).');
  if (solo) {
    assert(data.exact && !data.impacts && !data.respawns && !remoteSteps, 'Replay failed or left the route.');
  } else {
    const elapsed = ticks + data.preRoll;
    assert(data.issued === ticks && before.epoch === after.epoch && after.tick - before.tick === elapsed &&
      [before, after].every(s => s.role === 'host' && s.active && s.paired === paired && s.ready === paired),
      'Owner or workload changed during the drive.');
    if (paired) {
      assert(guest.ready && !guest.error && guest.tapeTicks === tape.steps && guest.skipped === 0 &&
        remoteSteps === elapsed && after.ack - before.ack === elapsed && after.skipped === before.skipped &&
        after.missing === before.missing && after.bytesReceived > before.bytesReceived && after.bytesSent > before.bytesSent,
        'Guest did not drive continuously. ' + JSON.stringify({ guest, remoteSteps, before, after }));
      assert(data.checkpoints === 45 && data.maxError < 1e-6, 'Guest route mismatch (' + data.maxError + 'm).');
      assert(data.draws >= 0.9 * data.frames.length,
        'Opponent absent from too many draws (' + data.draws + '/' + data.frames.length + ').');
    } else assert(remoteSteps === 0, 'Unexpected second vehicle.');
  }
}

// One production page at a time, including the reference recording. The extra page for a
// hosting test runs only signaling and a WebRTC input stream. No second WebGPU renderer.
export async function trial({ browser, build, height, workload, paired, counters, tape, background, rejected }) {
  const recording = !tape;
  const solo = recording || workload === 'solo';
  const width = Math.round(height * 16 / 9);
  const refreshHz = await cadence(browser);
  const server = await preview({ configFile: 'tools/lobby/vite.config.ts', build: { outDir: build },
    preview: { host: '127.0.0.1', port: 5258, strictPort: true, open: false } });
  const errors = [], load = [];
  let guard, deadline, page, guest, stopped, busy = 0;
  try {
    const url = server.resolvedUrls.local[0];
    assert(url.startsWith('http://127.0.0.1:5258/'));
    page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    const abort = reason => {
      if (stopped) return;
      stopped = reason;
      clearInterval(guard);
      console.error(reason, load.slice(-2));
      void page.close().catch(() => {});
    };
    deadline = setTimeout(() => abort('Trial exceeded three minutes.'), 180000);
    const take = monitor();
    guard = setInterval(() => {
      const sample = take();
      load.push(sample);
      busy = sample.load > 74 ? busy + 1 : 0;
      if (busy >= 2 || sample.freeGiB < 3.6) abort('Stopped due to system load.');
    }, 3000);
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => {
      if (m.type() === 'error' || /validation error|WGSL|shader module/i.test(m.text())) errors.push(m.text().slice(0, 250));
    });
    await page.addInitScript(prepare, solo);
    await page.goto(url + '?map=city&quality=low&cap=0&music=0&report=0&' + (solo ? 'autostart=1&lobby=0' : 'drive=realistic'),
      { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__bootTimes, null, { timeout: 95000 });
    const info = await page.evaluate(() => {
      const { renderer, quality, map, report } = __boot;
      const backend = renderer.renderer?.backend;
      const gpu = backend?.device?.adapterInfo ?? backend?.adapter?.info;
      return { render: renderer.stats(), quality, map, dpr: devicePixelRatio,
        real: Object.values(report).every(v => v.status === 'real'),
        adapter: gpu && { vendor: gpu.vendor, architecture: gpu.architecture, fallback: gpu.isFallbackAdapter,
          device: gpu.device, description: gpu.description } };
    });
    const probe = await readAdapter(page);
    const gpu = info.adapter;
    assert(gpu?.vendor && gpu.architecture && gpu.fallback === false && info.real &&
      info.quality === 'low' && info.map === 'city' && info.dpr === 1,
      'Requires a real City build with hardware WebGPU, DPR 1 and Low quality.');
    verifyRender(info.render, width, height);
    if (recording) {
      const recorded = await page.evaluate(record);
      assert.deepEqual(errors, []);
      return recorded;
    }

    let guestStart;
    if (solo) await page.evaluate(warmSolo, tape);
    else {
      if (paired) guest = await browser.newPage();
      guestStart = await lobby(page, guest, url, tape);
    }
    const started = new Date().toISOString();
    const data = await page.evaluate(capture, { tape, solo, counters, guestStart });
    if (stopped) throw Error(stopped);
    clearInterval(guard);
    clearTimeout(deadline);
    const peer = guest ? await guest.evaluate(() => __guest.stats()) : null;
    const raw = { data, peer, background, load };
    let metrics;
    try {
      assert.deepEqual(errors, []);
      verifyRender(data.render, width, height);
      verifyDrive(data, tape, solo, paired, peer);
      metrics = summarize(data);
    } catch (error) {
      rejected?.({ started, valid: false, reason: error.message, ...raw });
      throw error;
    }
    if (!counters) metrics.cpu50 = metrics.sim50 = metrics.simPerSecond = null;
    const { internalWidth, internalHeight, scale, backend } = data.render;
    // WebGL can use a different adapter in a hybrid system. Keep this extra match key
    // separate from the game device's WebGPU family, which may mask the exact model.
    const profile = { version: 1, backend, adapter: { ...gpu, name: gpu.description || gpu.device || gpu.architecture },
      webglHint: probe.name,
      cpu: os.cpus()[0].model, cores: os.cpus().length, os: [os.type(), os.release(), os.arch()].join(' '),
      browser: 'Chrome ' + browser.version(), width, height, internalWidth, internalHeight, scale, refreshHz,
      dpr: info.dpr, map: info.map, quality: info.quality, cap: 0, camera: data.camera, workload,
      route: digest(JSON.stringify(tape)), instrumentation: counters ? 'render-step-gpu-v1' : 'frames-only-v1' };
    return { profile, run: { ...metrics, valid: true, started, paired }, raw };
  } catch (error) {
    if (!stopped) throw error;
    rejected?.({ valid: false, reason: stopped, background, load });
    throw Error(stopped);
  } finally {
    clearInterval(guard);
    clearTimeout(deadline);
    if (guest) {
      await guest.evaluate(() => window.__guest?.leave()).catch(() => {});
      await guest.close().catch(() => {});
    }
    await page?.close().catch(() => {});
    await server.close();
  }
}
