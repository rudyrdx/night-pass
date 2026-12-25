// Where does a frame's time go? Every pass of a production build on the graphics card, the processor's share, and the
// frames of a stretch in real time. See docs/performance-checks.md.
//
//   node tools/performance/profile.mjs --build dist --sizes low:1280x720,medium:1920x1080:full --out result.json
//
// A size may name the clocks to measure at: `slow` (as a browser gets them, the default) or `full`, see clocks() in stand.mjs.
// Options: --maps mountain,city,yard   --mounts head      --drives <folder with the recorded drives>
//          --seconds 20                length of the stretch in real time, 0 for none
//          --rounded                   timestamps as a player's Chrome gives them (steps of 0.066 ms)
//          --query "a=1"               for the page's address
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { cardState, clocks, drive, MAPS, median, openBuild, options, parseCase, quantile, quietWindow, steady } from './stand.mjs';

/** Where the drive is looked at: seconds into it, and frames drawn at each place. */
export const PLACES = [4, 11, 18, 25, 32, 39];
export const LEAD = 12; // drawn and thrown away after a jump
export const FRAMES = 60;

/** Exact timestamps, and no waiting for a screen. */
export const FLAGS = ['--enable-webgpu-developer-features'];
export const FREE = ['--disable-frame-rate-limit', '--disable-gpu-vsync'];

/**
 * One name for the same pass in every frame. Levels of a smaller picture count together, and so do two targets that
 * take turns, one frame A and the next frame B.
 */
export const nameOf = (p) => `${p.stage} / ${p.name.replace(/ [AB]( \d+)?$/, '')}${p.mip ? ' (smaller levels)' : ''}`;

/** [name, pass] of each. A target drawn into again later is a pass of its own: the see-through half of the scene, the rain. */
export function named(passes) {
  const seen = new Set();
  return passes.map((p) => {
    const name = nameOf(p), again = !p.mip && seen.has(name);
    seen.add(name);
    return [again ? name + ', second pass' : name, p];
  });
}

/**
 * { pass name: ms } of one frame, with `total`: from the end of the last frame to the end of this one. Copies, uploads and
 * waiting for an earlier pass belong to no pass but are part of it: `before the first pass` and `between the passes`.
 */
export function byPass(frame) {
  const out = {};
  for (const [name, p] of named(frame.passes)) out[name] = (out[name] ?? 0) + p.ms;
  const inside = Math.max(...frame.passes.map((p) => p.from + p.ms));
  out['before the first pass'] = frame.lead ?? 0;
  out['between the passes'] = inside - frame.passes.reduce((sum, p) => sum + p.ms, 0);
  out.total = inside + out['before the first pass'];
  return out;
}

export function summary(frames) {
  const table = frames.map(byPass);
  const names = [...new Set(table.flatMap(Object.keys))];
  const sizes = {};
  for (const [name, p] of frames.flatMap((f) => named(f.passes))) sizes[name] ??= `${p.width}x${p.height}`;
  const passes = names.map((name) => {
    const ms = table.map((row) => row[name] ?? 0);
    const mean = ms.reduce((a, b) => a + b, 0) / ms.length;
    return { name, size: sizes[name] ?? '', mean, median: median(ms), p95: quantile(ms, 0.95), max: Math.max(...ms), inFrames: ms.filter(Boolean).length / ms.length };
  }).sort((a, b) => b.mean - a.mean);
  const processor = {};
  for (const key of ['cpu', 'render', 'sim']) processor[key] = { median: median(frames.map((f) => f[key])), p95: quantile(frames.map((f) => f[key]), 0.95) };
  return { frames: frames.length, passes, processor, passesPerFrame: median(frames.map((f) => f.passes.length)) };
}

export function intervals(rows) {
  const ms = rows.slice(1).map((r, i) => r[1] - rows[i][1]);
  const share = (limit) => (100 * ms.filter((x) => x > limit).length) / ms.length;
  const slow = rows.slice(1).map((r, i) => ({ second: r[0] / 120, ms: r[1] - rows[i][1], cpu: r[2] })).sort((a, b) => b.ms - a.ms).slice(0, 8);
  return { frames: ms.length, fps: (1000 * ms.length) / ms.reduce((a, b) => a + b, 0), p50: quantile(ms, 0.5), p95: quantile(ms, 0.95), p99: quantile(ms, 0.99), max: Math.max(...ms),
    over72: share(1000 / 72 + 0.1), over60: share(1000 / 60 + 0.1), over24: share(24), cpu: median(rows.map((r) => r[2])), cpu95: quantile(rows.map((r) => r[2]), 0.95),
    render: median(rows.map((r) => r[3])), sim: median(rows.map((r) => r[4])), slow };
}

/** Frames at each place of the drive: [{ t0, t1, frames }]. */
export async function look(page, tape, mount) {
  const places = [];
  await page.evaluate(([t, s, m]) => window.__drive.seek(t, s, m), [tape, PLACES[0] * 120 - 2 * LEAD, mount]);
  let at = PLACES[0] * 120 - 2 * LEAD;
  for (const second of PLACES) {
    const start = second * 120 - 2 * LEAD;
    await page.evaluate((n) => window.__drive.skip(n), start - at);
    const t0 = Date.now();
    const drawn = await page.evaluate((n) => window.__drive.frames(n), LEAD + FRAMES);
    places.push({ t0, t1: Date.now(), frames: drawn.slice(LEAD).map((f) => ({ place: second, ...f })) });
    at = start + 2 * (LEAD + FRAMES);
  }
  return places;
}

const f = (n, digits = 3) => (Number.isFinite(n) ? n.toFixed(digits) : '-');

export function print(result) {
  const { map, quality, size, internal, mount, gpu, real, card } = result;
  console.log(`\n${map}  ${quality} ${size} (inside ${internal})  ${mount}   card ${card?.clockLow}-${card?.clockHigh} MHz ${card?.states} ${card?.tempC} C${result.left ? `; ${result.left} places left out because the clocks moved` : ''}`);
  console.log('  ' + 'pass'.padEnd(52) + 'size'.padEnd(12) + 'median'.padStart(8) + 'mean'.padStart(8) + 'p95'.padStart(8) + 'in frames'.padStart(11));
  for (const p of gpu.passes) console.log('  ' + p.name.padEnd(52) + p.size.padEnd(12) + f(p.median).padStart(8) + f(p.mean).padStart(8) + f(p.p95).padStart(8) + `${(100 * p.inFrames).toFixed(0)}%`.padStart(11));
  const c = gpu.processor;
  console.log(`  processor: frame ${f(c.cpu.median, 2)} (p95 ${f(c.cpu.p95, 2)}), draw call ${f(c.render.median, 2)}, simulation ${f(c.sim.median)} ms; ${gpu.passesPerFrame} passes a frame`);
  if (real) {
    console.log(`  in real time: ${f(real.fps, 1)} fps, p50 ${f(real.p50, 2)} p95 ${f(real.p95, 2)} p99 ${f(real.p99, 2)} max ${f(real.max, 1)} ms, over 13.9 ms ${f(real.over72, 2)}%, over 16.7 ms ${f(real.over60, 2)}%; processor ${f(real.cpu, 2)} (p95 ${f(real.cpu95, 2)}), draw call ${f(real.render, 2)}, simulation ${f(real.sim)} ms`);
    console.log('  slowest: ' + real.slow.map((x) => `${f(x.ms, 1)} ms at ${f(x.second, 1)} s (processor ${f(x.cpu, 1)})`).join(', '));
  }
}

async function main() {
  const o = options(process.argv.slice(2), { build: '', maps: MAPS.join(), sizes: 'low:1280x720,medium:1920x1080:full', mounts: 'head', drives: '', seconds: '20', out: '', query: '', rounded: false, wait: '10' });
  const flags = [...(o.rounded ? [] : FLAGS), ...FREE];
  const results = [];
  await quietWindow('pass profile', async (browser, { card, say }) => {
    for (const map of o.maps.split(',')) {
      const tape = await drive(o.drives || path.join(o.build, '..'), map, browser, o.build);
      for (const spec of o.sizes.split(',')) {
        const { quality, size, clock, width, height } = parseCase(spec);
        const letGo = await clocks(clock);
        const game = await openBuild(browser, o.build, { map, quality, width, height, query: o.query });
        try {
          for (const mount of o.mounts.split(',')) {
            await game.page.evaluate(([t, m]) => { window.__drive.seek(t, 480, m); return window.__drive.frames(60, false); }, [tape, mount]);
            const from = Date.now();
            const places = await look(game.page, tape, mount);
            const end = await game.page.evaluate(() => window.__drive.where());
            await sleep(1600); // the last reading of the clocks
            const { kept, left } = steady(card.card, places), frames = kept.flatMap((p) => p.frames);
            const result = { map, quality, size, clock, internal: game.info.internal.join('x'), mount, end, left, gpu: summary(frames), card: cardState({ card: card.card.filter((x) => kept.some((p) => x.t >= p.t0 && x.t <= p.t1)) }, from) };
            if (Number(o.seconds) > 0) {
              const real = await game.page.evaluate(([t, a, b, m]) => window.__drive.realtime(t, a, b, m), [tape, 480, 480 + 120 * Number(o.seconds), mount]);
              result.real = { ...intervals(real.rows), dropped: real.dropped, hidden: real.hidden };
            }
            result.errors = [...game.errors];
            results.push({ ...result, raw: frames });
            print(result);
            if (game.errors.length) say('page errors: ' + game.errors.slice(0, 3).join(' | '));
          }
        } finally {
          await game.close();
          await letGo();
        }
      }
    }
  }, { chromeArgs: flags, minutes: Number(o.wait) });
  if (o.out) fs.writeFileSync(o.out, JSON.stringify({ build: o.build, taken: new Date().toISOString(), flags, results }));
}

if (import.meta.url === new URL(`file:///${process.argv[1].replace(/\\/g, '/')}`).href) {
  // Said out loud: a page that was still opening when another failed would keep the process alive.
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 2;
  }).finally(() => process.exit());
}
