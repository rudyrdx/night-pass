/** Strudel in Node: its package.json points Node at the wrong build, so load the ES module by path. */
import '../../src/music/shim.ts';
import type * as Strudel from '@strudel/web';

export async function loadStrudel(): Promise<typeof Strudel> {
  const url = new URL('../../node_modules/@strudel/web/dist/index.mjs', import.meta.url).href;
  return (await import(/* @vite-ignore */ url)) as typeof Strudel;
}
