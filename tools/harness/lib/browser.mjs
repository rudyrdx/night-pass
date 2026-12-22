// Launching the installed Chrome, and loading a page while recording everything that goes wrong.
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { sleep } from './cli.mjs';
import { installProbe } from './probe.mjs';

/**
 * Starts a separate Chrome process of our own with a throwaway profile (rule 19
 * in docs/SWARM.md). It never attaches to a running Chrome and never opens a
 * user profile; playwright deletes the profile when the browser closes.
 *
 * No WebGPU flags on purpose. The user's own Chrome has none, and
 * --enable-unsafe-webgpu adds features that would not exist for them.
 *
 * Always use it as `const chrome = await launchChrome(); try {...} finally { await chrome.close(); }`.
 * If this process dies first, Chrome sees its control pipe close and quits.
 */
export async function launchChrome({ headless = true, args = [], ...rest } = {}) {
  if (args.some((a) => /^--(user-data-dir|profile-directory|remote-debugging-port)/.test(a))) {
    throw new Error('the harness only uses its own Chrome with a throwaway profile');
  }
  // The tag lets a person, or another run, tell harness Chromes from everything else.
  const tag = `--night-pass-harness=${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  const server = await chromium.launchServer({ channel: 'chrome', headless, chromiumSandbox: true, args: [tag, ...args], ...rest });
  const child = server.process();
  const close = async () => {
    // Asking Chrome to close can take a minute on a busy machine, and there is nothing in a throwaway
    // profile worth saving. End the one process we started; its helpers go with it.
    child.kill();
    await Promise.race([server.close().catch(() => {}), sleep(8000)]); // also deletes the profile
  };
  try {
    const browser = await chromium.connect(server.wsEndpoint());
    // The first adapter request starts Chrome's GPU process, which can take seconds. Pay for it here,
    // not in the first page's loading time.
    try {
      const page = await browser.newPage();
      await page.route('https://harness.test/', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>warming up</title>' }));
      await page.goto('https://harness.test/');
      await page.evaluate(async () => void (await (await navigator.gpu?.requestAdapter())?.requestDevice())?.destroy());
      await page.close();
    } catch { /* the page under test will report it */ }
    return { browser, tag, pid: child.pid, close };
  } catch (e) {
    await close();
    throw e;
  }
}

const ASSET = /\.(jpe?g|png|webp|avif|ktx2?|dds|hdr|exr|wav|ogg|mp3|m4a|flac|opus|json|bin|glb|gltf|wasm)$/i;

/** Attach before navigating. Returns live lists of problems. */
export async function watchPage(page) {
  const log = { errors: [], warnings: [], missing: [], staleDeps: 0, depVersions: new Set(), crashed: false };
  const where = (url) => (url ? ' (' + url.replace(/^https?:\/\/[^/]+/, '') + ')' : '');
  page.on('console', (m) => {
    const url = m.location()?.url ?? '';
    if (m.type() === 'error') {
      if (/favicon\.ico/.test(url)) return;
      log.errors.push(`console.error: ${m.text()}${where(url)}`);
    } else if (m.type() === 'warning' || m.type() === 'assert') {
      log.warnings.push(m.text());
    }
  });
  page.on('pageerror', (e) => log.errors.push(`uncaught: ${e?.stack?.split('\n').slice(0, 3).join(' | ') || e?.message || e}`));
  page.on('crash', () => {
    log.crashed = true;
    log.errors.push('the page process crashed');
  });
  page.on('response', (r) => {
    const { pathname: path, searchParams } = new URL(r.url());
    if (path.includes('/.vite') && searchParams.has('v')) {
      if (r.status() === 504) log.staleDeps++;
      log.depVersions.add(searchParams.get('v'));
    }
    // Vite answers unknown paths with index.html and status 200, so a missing texture looks like a success.
    const html = (r.headers()['content-type'] ?? '').includes('text/html');
    if (ASSET.test(path) && (r.status() >= 400 || html)) log.missing.push(path);
  });
  await page.addInitScript(installProbe);
  return log;
}

/** The adapter this page would get, asked by the harness itself, plus the driver's name for the card. */
export function readAdapter(page) {
  return page.evaluate(async () => {
    const out = { webgpu: null, name: null };
    if (navigator.gpu) {
      const a = await navigator.gpu.requestAdapter();
      if (a) out.webgpu = { vendor: a.info.vendor, architecture: a.info.architecture, fallback: !!a.info.isFallbackAdapter };
    } else out.webgpu = 'navigator.gpu is missing';
    const gl = new OffscreenCanvas(1, 1).getContext('webgl2');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    if (ext) out.name = gl.getParameter(ext.UNMASKED_RENDERER_WEBGL);
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return out;
  });
}

export function adapterProblem(a) {
  if (!a?.webgpu) return 'no WebGPU adapter: Chrome returned null';
  if (typeof a.webgpu === 'string') return 'no WebGPU adapter: ' + a.webgpu;
  if (a.webgpu.fallback) return 'WebGPU adapter is a software fallback, not the NVIDIA card';
  if (a.webgpu.vendor !== 'nvidia') return `WebGPU adapter is "${a.webgpu.vendor}", not the NVIDIA card`;
  return null;
}

/**
 * Waits until the page is ready. In order of trust:
 *   signal      window.__ready === true, <html data-ready="true">, or __game.ready === true
 *   frames      it has drawn 30 frames to a WebGPU canvas and stopped building pipelines
 *   2d          it has a 2D canvas and has been loaded for a second
 *   dom         it has no canvas, has loaded and shows something
 * With `needGame` it also needs window.__game, which the game publishes when its warm-up is over.
 * Returns { ready, basis, ms, why, summary }.
 */
export async function waitReady(page, log, { timeout = 45000, stopOnError = true, needGame = false } = {}) {
  const t0 = Date.now();
  let loadedAt = 0;
  let s = null;
  const done = (ready, basis, why = '') => ({ ready, basis, why, ms: Date.now() - t0, summary: s });
  for (;;) {
    try {
      s = await page.evaluate(() => window.__probe?.summary() ?? null);
    } catch (e) {
      if (log.crashed) return done(false, 'none', 'the page process crashed');
      s = null; // navigating
    }
    if (s) {
      if (s.loaded && !loadedAt) loadedAt = Date.now();
      const settled = loadedAt && Date.now() - loadedAt > 1000;
      if (s.pageError) return done(false, 'signal', `the page set window.__error: ${s.pageError}`);
      if (s.explicit === 'ready') return done(true, 'signal');
      if (stopOnError && settled && log.errors.some((e) => e.startsWith('uncaught'))) return done(false, 'none', 'uncaught exception while loading');
      if (s.explicit === null && (s.hasGame || !needGame)) {
        const gpuCanvas = s.contexts.includes('webgpu');
        if (gpuCanvas && s.frames >= 30 && (s.lastPipelineAgo ?? 1e9) > 700) return done(true, 'frames');
        if (!gpuCanvas && settled && s.contexts.includes('2d')) return done(true, '2d');
        if (settled && s.canvases === 0 && s.contexts.length === 0 && s.adapters.length === 0 && Date.now() - loadedAt > 2500 && (s.textLength > 0 || s.elements > 1)) return done(true, 'dom');
      }
    }
    if (Date.now() - t0 > timeout) {
      let why = 'the page never loaded';
      if (s?.explicit === 'waiting') why = 'the page has a ready signal but never set it to true';
      else if (needGame && s && !s.hasGame) why = 'window.__game never appeared, so the game did not finish starting';
      else if (s?.contexts.includes('webgpu')) why = s.frames === 0 ? 'it has a WebGPU canvas but never drew a frame' : s.frames < 30 ? `it drew only ${s.frames} frame(s) and stopped (a page that draws once must set window.__ready = true)` : 'it is still building pipelines';
      else if (s?.canvases) why = 'it has a canvas but never asked for a drawing context';
      else if (s?.loaded) why = 'it loaded but shows nothing: no canvas, no text';
      return done(false, 'none', why);
    }
    await sleep(200);
  }
}

/**
 * Load a page. If Vite re-bundled the libraries while it was loading (somebody
 * just added an import), the page has a mixture of two bundles, for example two
 * copies of three.js. Vite would normally reload the page; hot reload is off, so do it here.
 */
export async function openPage(page, url, log, opts) {
  let r;
  for (let attempt = 0; attempt < 3; attempt++) {
    log.errors.length = log.warnings.length = log.missing.length = log.staleDeps = 0;
    log.depVersions.clear();
    await page.goto(url, { waitUntil: 'commit', timeout: 60000 });
    r = await waitReady(page, log, opts);
    r.reloaded = attempt > 0;
    if (!log.staleDeps && log.depVersions.size < 2) break;
  }
  return r;
}

/** Is there a picture? Brightness 0..255. `flat` means every pixel is practically the same colour. */
export async function pictureStats(png) {
  const { channels } = await sharp(png).removeAlpha().stats();
  const mean = channels.reduce((a, c) => a + c.mean, 0) / channels.length;
  const stdev = Math.max(...channels.map((c) => c.stdev));
  const range = Math.max(...channels.map((c) => c.max - c.min));
  return { mean: Number(mean.toFixed(1)), stdev: Number(stdev.toFixed(2)), range, flat: range <= 3 || stdev < 0.15 };
}
