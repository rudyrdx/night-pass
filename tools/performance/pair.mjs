// Is build B cheaper than build A? Both are open in one Chrome and draw the same frames of the same drive in turns
// (A B B A A B B A), a few frames at a time, so that heat, clocks and whatever else the machine does meanwhile fall on
// both. Every frame is compared with its twin. See docs/performance-checks.md.
//
//   node tools/performance/pair.mjs --a dist-before --b dist-after --maps city --sizes low:1280x720 --out result.json
//
// Options: --maps, --sizes, --mounts, --drives, --query as in profile.mjs    --rounds 2   times over the whole drive
//          --loads 1   times both pages are loaded; 4 and more for anything about the processor
//          --all    print every pass, not only those that moved
//          --js     something to run in B's pages after the start, to try a thing without building it; @file reads it from there
//          --soak   water standing on the windscreen, as at the start of a game: its shader has more to do then
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { byPass, FLAGS, FREE, LEAD, named, PLACES } from './profile.mjs';
import { cardState, clocks, drive, MAPS, median, openBuild, options, parseCase, quietWindow, steady } from './stand.mjs';

const BLOCKS = 6, BLOCK = 12; // blocks at each place, frames in each

/** Middle of the differences, and the range the middle falls into when the blocks are drawn again at random (95%). */
export function spread(differences, seed = 1) {
  let state = seed;
  const random = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);
  const n = differences.length, middles = [];
  for (let i = 0; i < 600; i++) middles.push(median(Array.from({ length: n }, () => differences[Math.floor(random() * n)])));
  middles.sort((a, b) => a - b);
  return { middle: median(differences), low: middles[15], high: middles[584], lower: differences.filter((d) => d < 0).length, of: n };
}

/** What one frame cost, by pass, by step of the frame, in all, and on the processor. */
export function costs(frame) {
  const passes = byPass(frame), out = { 'card: whole frame': passes.total };
  for (const p of frame.passes) out[`card: ${p.stage}, all of it`] = (out[`card: ${p.stage}, all of it`] ?? 0) + p.ms;
  for (const [name, ms] of Object.entries(passes)) if (name !== 'total') out['card: ' + name] = ms;
  // Copies, uploads and waiting for an earlier pass to be readable belong to no pass. They are part of the frame all the same.
  let end = 0;
  for (const [name, p] of named(frame.passes)) {
    out['card: before ' + name] = (out['card: before ' + name] ?? 0) + p.from - end;
    end = p.from + p.ms;
  }
  out['processor: whole frame'] = frame.cpu;
  out['processor: draw call'] = frame.render;
  out['processor: the rest without the simulation'] = frame.cpu - frame.render - frame.sim;
  return out;
}

/**
 * `blocks`: [{ a: frames, b: frames, load }] of the same steps. A pass on the card costs the same after every loading of
 * the page. The processor's time does not: the same code comes out up to 0.15 ms apart from one page to the next, because
 * the browser compiles it differently. So there a difference counts only if every loading shows it.
 */
export function compareBlocks(blocks) {
  const names = new Set(), sides = blocks.map(({ a, b }) => {
    const pair = { a: a.map(costs), b: b.map(costs) };
    for (const row of [...pair.a, ...pair.b]) for (const name of Object.keys(row)) names.add(name);
    return pair;
  });
  return [...names].map((name) => {
    const at = (row) => row[name] ?? 0;
    const differences = sides.map(({ a, b }) => median(a.map((row, i) => at(b[i]) - at(row))));
    const before = median(sides.flatMap(({ a }) => a.map(at))), after = median(sides.flatMap(({ b }) => b.map(at)));
    const s = spread(differences);
    // Three things at once: the range is clear of zero, most blocks agree, and it is more than the clocks can resolve.
    const card = name.startsWith('card'), least = card ? 0.01 : 0.05;
    const loads = [...new Set(blocks.map((b) => b.load))].map((load) => median(differences.filter((_, i) => blocks[i].load === load)));
    const together = card || (loads.length > 1 && loads.every((d) => Math.sign(d) === Math.sign(s.middle)));
    const sure = together && (s.low > 0 || s.high < 0) && Math.abs(s.middle) >= least && Math.max(s.lower, s.of - s.lower) >= 0.7 * s.of;
    return { name, before, after, ...s, loads, percent: (100 * s.middle) / (before || after), verdict: !sure ? 'no measurable difference' : s.middle < 0 ? 'faster' : 'slower' };
  });
}

/** Both builds over the drive, `rounds` times. Returns the blocks, and per round so that A can be held against itself. */
export async function duel(pages, tape, mount, rounds, soak = false) {
  const blocks = [];
  let turn = 0;
  for (let round = 0; round < rounds; round++) {
    let at = PLACES[0] * 120 - 2 * LEAD;
    for (const page of pages) await page.evaluate(([t, s, m]) => window.__drive.seek(t, s, m), [tape, at, mount]);
    if (soak) for (const page of pages) await page.evaluate(() => window.__boot.weather.soak());
    for (const place of PLACES) {
      const start = place * 120 - 2 * LEAD;
      for (const page of pages) await page.evaluate(([n, lead]) => { window.__drive.skip(n); return window.__drive.frames(lead, false); }, [start - at, LEAD]);
      for (let k = 0; k < BLOCKS; k++, turn++) {
        const order = turn % 2 ? [1, 0] : [0, 1], drawn = [], t0 = Date.now();
        // The first two frames after the other build's turn are drawn but not counted: caches and clocks settle.
        for (const side of order) drawn[side] = (await pages[side].evaluate((n) => window.__drive.frames(n), BLOCK)).slice(2);
        assert.deepEqual(drawn[0].map((f) => f.step), drawn[1].map((f) => f.step));
        blocks.push({ round, place, k, t0, t1: Date.now(), a: drawn[0], b: drawn[1] });
      }
      const [x, y] = await Promise.all(pages.map((page) => page.evaluate(() => window.__drive.where())));
      assert.equal(x.hash, y.hash, 'the two builds drive differently');
      at = start + 2 * (LEAD + BLOCKS * BLOCK);
    }
  }
  return blocks;
}

/** How far A is from itself between two rounds: what this stand cannot tell from nothing. */
export function selfNoise(blocks) {
  const twins = blocks.filter((b) => b.round === 0).flatMap((x) => {
    const y = blocks.find((b) => b.round === 1 && b.load === x.load && b.place === x.place && b.k === x.k);
    return y ? [{ a: x.a, b: y.a, load: x.load }] : [];
  });
  return twins.length ? compareBlocks(twins) : null;
}

const f = (n, digits = 3) => (n > 0 ? '+' : '') + n.toFixed(digits);

export function print({ map, quality, size, mount, rows, noise, card, left }, all) {
  console.log(`\n${map}  ${quality} ${size}  ${mount}   card ${card?.clockLow}-${card?.clockHigh} MHz ${card?.states}, ${card?.tempC} C${left ? `; ${left} blocks left out because the clocks moved` : ''}`);
  console.log('  ' + ''.padEnd(58) + 'A'.padStart(8) + 'B'.padStart(9) + 'B - A'.padStart(9) + '95% range'.padStart(19) + '  %'.padStart(8) + '  B lower in   A against itself');
  const shown = rows.filter((r) => all || /whole frame|all of it|between the passes|before the first pass|draw call|rest/.test(r.name) || r.verdict !== 'no measurable difference');
  for (const r of shown) {
    const self = noise?.find((n) => n.name === r.name);
    console.log('  ' + r.name.padEnd(58) + r.before.toFixed(3).padStart(8) + r.after.toFixed(3).padStart(9) + f(r.middle).padStart(9) +
      `${f(r.low)} .. ${f(r.high)}`.padStart(19) + `${f(r.percent, 1)}`.padStart(8) + `${r.lower}/${r.of}`.padStart(9) + (self ? f(self.middle).padStart(12) : '') + '   ' + r.verdict +
      (r.name.startsWith('processor') ? `   each loading: ${r.loads.map((d) => f(d, 2)).join(' ')}` : ''));
  }
}

async function main() {
  const o = options(process.argv.slice(2), { a: '', b: '', maps: MAPS.join(), sizes: 'low:1280x720,medium:1920x1080:full', mounts: 'head', rounds: '2', loads: '1', drives: '', query: '', out: '', wait: '10', all: false, soak: false, js: '' });
  const results = [];
  await quietWindow('pair of builds', async (browser, { card, say }) => {
    for (const map of o.maps.split(',')) {
      const tape = await drive(o.drives || path.join(o.a, '..'), map, browser, o.a);
      for (const spec of o.sizes.split(',')) {
        const { quality, size, clock, width, height } = parseCase(spec);
        const letGo = await clocks(clock);
        const mounts = o.mounts.split(','), blocks = mounts.map(() => []), errors = [[], []], from = Date.now();
        try {
          for (let load = 0; load < Number(o.loads); load++) {
            const games = [];
            try {
              for (const side of load % 2 ? [1, 0] : [0, 1]) games[side] = await openBuild(browser, [o.a, o.b][side], { map, quality, width, height, query: o.query });
              if (o.js) await games[1].page.evaluate((code) => { new Function(code)(); }, o.js.startsWith('@') ? fs.readFileSync(o.js.slice(1), 'utf8') : o.js);
              for (const [i, mount] of mounts.entries()) {
                for (const g of games) await g.page.evaluate(([t, m]) => { window.__drive.seek(t, 480, m); return window.__drive.frames(60, false); }, [tape, mount]);
                for (const block of await duel(games.map((g) => g.page), tape, mount, Number(o.rounds), o.soak)) blocks[i].push({ ...block, load });
              }
              games.forEach((g, side) => errors[side].push(...g.errors));
            } finally {
              for (const g of games) await g?.close();
            }
          }
          for (const [i, mount] of mounts.entries()) {
            const { kept, left } = steady(card.card, blocks[i]);
            const result = { map, quality, size, clock, mount, left, rows: compareBlocks(kept), noise: selfNoise(kept), card: cardState({ card: card.card.filter((x) => kept.some((b) => x.t >= b.t0 && x.t <= b.t1)) }, from), errors };
            results.push(result);
            print(result, o.all);
          }
          const wrong = errors.flat();
          if (wrong.length) say('page errors: ' + wrong.slice(0, 3).join(' | '));
        } finally {
          await letGo();
        }
      }
    }
  }, { chromeArgs: [...FLAGS, ...FREE], minutes: Number(o.wait) });
  if (o.out) fs.writeFileSync(o.out, JSON.stringify({ a: o.a, b: o.b, taken: new Date().toISOString(), results }));
}

if (import.meta.url === new URL(`file:///${process.argv[1].replace(/\\/g, '/')}`).href) {
  // Said out loud: a page that was still opening when another failed would keep the process alive.
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 2;
  }).finally(() => process.exit());
}
