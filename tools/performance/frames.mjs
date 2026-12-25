// Do two builds draw the same picture? Both draw the same steps of the same recorded drive with the same random numbers
// and a stopped dashboard clock, on every map and camera view, and every byte of the canvas is compared. The menus and the
// read-outs over the picture are not part of it. See docs/performance-checks.md.
//
//   node tools/performance/frames.mjs --a dist-before --b dist-after --out folder-for-differing-pictures
//
// Options: --maps, --drives, --query as in profile.mjs    --sizes low:1280x720,medium:1280x720    --mounts head,dash,bumper
//          --settings '{"rain":1,"mist":1}'   game settings for all pictures (fieldOfView, rain, mist, ...)
//          --run 16   frames in a row at each place, all of them compared
//          --js       something to run in every page after the start; @file reads it from there
//          --once     do not load A a second time, when it is known how far it is from itself
// Exit code: 0 the same, 1 different, 2 could not run.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { drive, MAPS, MOUNTS, openBuild, options, quietWindow, sized } from './stand.mjs';

/** Steps of the drive at which runs of pictures end; the ones pull request 3 used. */
export const STOPS = [752, 1674, 2424, 3244, 4494];

/** `brighter`: of the channels that differ, the share in which `b` is the brighter one. Far from a half, the whole picture shifts. */
export function difference(a, b) {
  let channels = 0, most = 0, sum = 0, up = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i]);
    if (!d) continue;
    channels++;
    if (b[i] > a[i]) up++;
    sum += d;
    if (d > most) most = d;
  }
  return { channels, share: channels / a.length, most, mean: sum / a.length, brighter: channels ? up / channels : 0.5 };
}

async function keepPictures(folder, name, a, b, { width, height }) {
  fs.mkdirSync(folder, { recursive: true });
  const raw = { raw: { width, height, channels: 3 } };
  const louder = Buffer.alloc(a.length);
  for (let i = 0; i < a.length; i++) louder[i] = Math.min(255, Math.abs(a[i] - b[i]) * 32);
  await sharp(a, raw).png().toFile(path.join(folder, name + '-a.png'));
  await sharp(b, raw).png().toFile(path.join(folder, name + '-b.png'));
  await sharp(louder, raw).png().toFile(path.join(folder, name + '-difference-x32.png'));
}

/**
 * Compares one map, preset and size. `games` are build A, build B and build A once more: the same build does not always
 * draw the same bytes after another loading (a few channels in ten thousand, by one level), so the second A says how much
 * of a difference means nothing. Returns a line for each view.
 */
export async function compareViews(games, tape, { mounts, run, settings, folder, label, size }) {
  const lines = [];
  for (const mount of mounts) {
    let at = STOPS[0] - 2 * run;
    const line = { mount, frames: 0, b: { different: 0, worst: null, most: 0 }, again: { different: 0, worst: null, most: 0 } };
    for (const g of games) await g.page.evaluate(([t, s, m, w]) => window.__drive.seek(t, s, m, w), [tape, at, mount, settings]);
    for (const stop of STOPS) {
      const start = stop - 2 * run;
      // All at once: only what is drawn counts here, not how long it takes.
      const hashes = await Promise.all(games.map((g) => g.page.evaluate(([skip, n]) => {
        if (skip) window.__drive.skip(skip);
        return window.__drive.pictures(n, Array.from({ length: n }, (_, i) => i));
      }, [start - at, run])));
      at = stop;
      const ends = await Promise.all(games.map((g) => g.page.evaluate(() => window.__drive.where())));
      assert(ends.every((e) => e.hash === ends[0].hash), 'the two builds drive differently');
      line.frames += run;
      const kept = new Map();
      const bytes = async (side, i) => {
        const key = `${side} ${i}`;
        if (!kept.has(key)) kept.set(key, Buffer.from(await games[side].page.evaluate((k) => window.__drive.kept(k), i), 'base64'));
        return kept.get(key);
      };
      for (const [side, sum] of [[1, line.b], [2, line.again]].slice(0, games.length - 1)) {
        const off = hashes[0].flatMap((h, i) => (h === hashes[side][i] ? [] : [i]));
        sum.different += off.length;
        // Fetching a picture takes longer than drawing it. The last of each run says by how much they are apart.
        const i = off.at(-1);
        if (i !== undefined) {
          const d = { stop, frame: i, ...difference(await bytes(0, i), await bytes(side, i)) };
          sum.most = Math.max(sum.most, d.most);
          if (!sum.worst || d.channels > sum.worst.channels) sum.worst = d;
          if (side === 1 && folder && d.most > 1) await keepPictures(folder, `${label}-${mount}-${stop}-${i}`, await bytes(0, i), await bytes(1, i), size);
        }
      }
    }
    lines.push(line);
  }
  return lines;
}

/** From best to worst. One level of 255 is the smallest step there is: rounding, unless it is in very many places. */
const VERDICTS = ['identical', 'as equal as the build is to itself', 'one level apart at most', 'different'];

export function judge({ b, again }) {
  if (!b.different) return VERDICTS[0];
  return again.worst && b.most <= again.most && b.worst.channels <= 2 * again.worst.channels ? VERDICTS[1] : VERDICTS[b.most <= 1 ? 2 : 3];
}

const inWords = ({ different, worst, most }, frames) => different ? `${different} of ${frames} frames, at most ${worst.channels} channels (${(100 * worst.share).toFixed(4)}%, ${(100 * worst.brighter).toFixed(0)}% of them brighter), by ${most} at most` : 'none';

async function main() {
  const o = options(process.argv.slice(2), { a: '', b: '', maps: MAPS.join(), sizes: 'low:1280x720,medium:1280x720', mounts: MOUNTS.join(), run: '16', settings: '', drives: '', query: '', out: '', json: '', wait: '10', once: false, js: '' });
  const results = [];
  const verdicts = new Set();
  await quietWindow('picture comparison', async (browser) => {
    for (const map of o.maps.split(',')) {
      const tape = await drive(o.drives || path.join(o.a, '..'), map, browser, o.a);
      for (const spec of o.sizes.split(',')) {
        const [quality, text] = spec.split(':'), size = sized(text), games = [];
        try {
          games.push(...await Promise.all((o.once ? [o.a, o.b] : [o.a, o.b, o.a]).map((build) => openBuild(browser, build, { map, quality, ...size, query: o.query }))));
          const js = o.js.startsWith('@') ? fs.readFileSync(o.js.slice(1), 'utf8') : o.js;
          if (js) for (const g of games) await g.page.evaluate((code) => { new Function(code)(); }, js);
          const lines = await compareViews(games, tape, { mounts: o.mounts.split(','), run: Number(o.run), settings: o.settings ? JSON.parse(o.settings) : null, folder: o.out, label: `${map}-${quality}`, size });
          for (const l of lines) {
            const verdict = judge(l);
            verdicts.add(verdict);
            console.log(`${`${map} ${quality} ${text} ${l.mount}`.padEnd(32)} ${verdict}. Differing: ${inWords(l.b, l.frames)}. ${o.once ? '' : ` A loaded twice: ${inWords(l.again, l.frames)}`}`);
            results.push({ map, quality, size: text, verdict, ...l });
          }
          const errors = games.flatMap((g) => g.errors);
          if (errors.length) console.log('  page errors: ' + errors.slice(0, 3).join(' | '));
        } finally {
          for (const g of games) await g.close();
        }
      }
    }
  }, { minutes: Number(o.wait), timing: false });
  const verdict = VERDICTS.findLast((v) => verdicts.has(v));
  if (o.json) fs.writeFileSync(o.json, JSON.stringify({ a: o.a, b: o.b, taken: new Date().toISOString(), verdict, results }, null, 1));
  console.log('THE PICTURE: ' + verdict);
  process.exitCode = VERDICTS.indexOf(verdict) > 1 ? 1 : 0;
}

if (import.meta.url === new URL(`file:///${process.argv[1].replace(/\\/g, '/')}`).href) {
  // Said out loud: a page that was still opening when another failed would keep the process alive.
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 2;
  }).finally(() => process.exit());
}
