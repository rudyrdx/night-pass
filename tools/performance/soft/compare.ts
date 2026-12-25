/**
 * Do two copies of the game make the same picture of the same scene? Without a browser and without the graphics card.
 *
 *   node --import tsx tools/performance/soft/compare.ts <old copy> <new copy> [scenario,scenario..]
 *
 * Runs what the post chain and the upscaler of each copy really generate (WGSL) on made-up night drives, pixel by pixel, and
 * says how far apart the canvases are, and what every pass costs in arithmetic and texture reads. It does not draw meshes,
 * rain or the windscreen, and it says nothing about time.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SoftPass } from './device';

interface Drawn { w: number; h: number; passes: SoftPass[] }

const [before, after, scenarios = 'all'] = process.argv.slice(2);
if (!before || !after) throw new Error('compare.ts <old copy> <new copy> [scenarios]');
const work = mkdtempSync(path.join(tmpdir(), 'np-soft-'));
const player = fileURLToPath(new URL('./play.ts', import.meta.url));
for (const [tree, side] of [[before, 'a'], [after, 'b']] as const) {
  const r = spawnSync(process.execPath, ['--import', 'tsx', player, tree, scenarios, path.join(work, side)], { stdio: ['ignore', 'inherit', 'inherit'] });
  if (r.status !== 0) process.exit(r.status ?? 1);
}
const picture = (file: string): Float32Array => {
  const b = readFileSync(file);
  return new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4);
};
const about = (file: string): Drawn => JSON.parse(readFileSync(file, 'utf8')) as Drawn;
/** As a canvas stores it: a broken number is 0. */
const whole = (x: number): number => (x > 0 ? Math.min(x, 1) : 0);
const level = (x: number): number => Math.round(whole(x) * 255);

console.log('largest: before rounding to 8 bits, in levels of 255. changed: channels that end in another level.');
for (const file of readdirSync(path.join(work, 'a')).filter((f) => f.endsWith('.f32'))) {
  const p = picture(path.join(work, 'a', file));
  const q = picture(path.join(work, 'b', file));
  let largest = 0;
  let changed = 0;
  let most = 0;
  for (let i = 0; i < p.length; i++) {
    largest = Math.max(largest, Math.abs(whole(p[i]!) - whole(q[i]!)) * 255);
    const l = Math.abs(level(p[i]!) - level(q[i]!));
    if (l > 0) changed++;
    most = Math.max(most, l);
  }
  console.log(file.replace('.f32', '').padEnd(14), `largest ${largest.toFixed(4)}`.padEnd(18), `changed 1 in ${changed ? Math.round(p.length / changed) : 'none'}`.padEnd(20), `by at most ${most}`);
}

const first = readdirSync(path.join(work, 'a')).find((f) => f.endsWith('.json'))!;
const [a, b] = ['a', 'b'].map((side) => about(path.join(work, side, first)));
console.log(`\nper full-size pixel of ${first.replace('.json', '')}, old -> new: operations, slow operations (roots, powers, divisions), reads`);
const per = (d: Drawn, name: string): number[] | null => {
  const found = d.passes.filter((p) => p.name === name);
  return found.length === 0 ? null : (['alu', 'em'] as const).map((k) => found.reduce((s, p) => s + p.total[k], 0) / (d.w * d.h))
    .concat(found.reduce((s, p) => s + p.total.sample + p.total.load, 0) / (d.w * d.h));
};
for (const name of new Set([...a!.passes, ...b!.passes].map((p) => p.name))) {
  const show = (v: number[] | null): string => (v ? v.map((x) => x.toFixed(x < 10 ? 1 : 0).padStart(6)).join('') : '     -     -     -');
  console.log(name.padEnd(24), show(per(a!, name)), '  ->', show(per(b!, name)));
}
rmSync(work, { recursive: true, force: true });
