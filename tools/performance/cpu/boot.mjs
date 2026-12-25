// Starts a built game in Node on the stand-in page and brings it to a chosen stretch of road.
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { frame, openPage } from './page.mjs';

/** Boots the build in `dist` and returns the page's `__boot`. */
export async function boot(dist, { map = 'city', quality = 'low', width = 1280, height = 720, extra = '', quiet = true, graphics, exact = false } = {}) {
  dist = resolve(dist);
  let seed = 61;
  Math.random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  openPage(dist, `?map=${map}&quality=${quality}&cap=0&play=1&music=1${extra}`, { width, height, graphics, exact });
  const { warn, info, error } = console;
  if (quiet) console.warn = console.info = () => {};
  const page = await readFile(join(dist, 'index.html'), 'utf8');
  const entry = /<script type="module"[^>]*src="([^"]+)"/.exec(page)[1];
  // The game starts itself at the end of the boot: hold it there, so that every run begins at the same frame.
  let times;
  Object.defineProperty(globalThis, '__bootTimes', { configurable: true, get: () => times, set(v) { times = v; queueMicrotask(() => globalThis.__boot.game.stop()); } });
  // Loading waits for animation frames now and then: keep them coming until the boot is over.
  let now = 0;
  const pump = setInterval(() => frame((now += 16)), 4);
  await import(pathToFileURL(join(dist, entry)).href);
  const until = Date.now() + 240_000;
  while (!globalThis.__bootTimes) {
    if (Date.now() > until) throw new Error(`The boot stopped at ${globalThis.__bootStage}`);
    if (globalThis.__npFailed) throw new Error(globalThis.__npFailed);
    await new Promise((r) => setTimeout(r, 20));
  }
  clearInterval(pump);
  Object.assign(console, { warn, info, error });
  const lost = Object.entries(globalThis.__boot.report).filter(([, v]) => v.status !== 'real').map(([k, v]) => `${k}: ${v.status} ${v.note}`);
  if (lost.length) console.error('Not the real thing:', lost);
  globalThis.__boot.now = now;
  return globalThis.__boot;
}
