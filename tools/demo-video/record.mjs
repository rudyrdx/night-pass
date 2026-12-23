// Renders the recorded demo lap of a map frame by frame, 1920x1080 at 120 frames a second, and its sound.
//   node tools/demo-video/record.mjs mountain city [--work <folder>] [--seconds 5] [--at 40] [--part video|sound|both]
//   node tools/demo-video/record.mjs mountain --compare 12,40,75      the same moments, recorded and live
//   ... --pause 25     waits 25 ms after every frame: the pictures must come out the same, or something follows the clock on the wall
//
// Writes <work>/<map>.mkv (lossless), <map>.f32 (sound: 48 kHz stereo floats) and <map>.json. tools/demo-video/encode.mjs
// makes the files people download out of them. `--seconds` records only a piece, for a quick look; it does not loop.
//
// The game is the committed code, built into the temporary folder, in a Chrome of its own on the real graphics card. It
// is stepped by hand: every frame moves the game's clock on by 1/120 s however long it takes to draw. The pictures leave
// the graphics card as 4:2:0 and go into ffmpeg as they are.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launchChrome } from '../harness/lib/browser.mjs';
import { isMain, parseArgs, rejectUnknown, ROOT } from '../harness/lib/cli.mjs';
import { buildSite, dropBuild, FOLDER } from './build.mjs';
import { serve } from './serve.mjs';

const FPS = 120;
const WIDTH = 1920;
const HEIGHT = 1080;
const PORT = 5219;
/** Frames over which the end dissolves into what comes before the beginning: drops and rain do not repeat, the road does. */
const DISSOLVE = 24;
/** The same for the sound, seconds, and how long the stereo takes to fade out before the round ends. */
const SOUND_JOIN = 0.25;
const MUSIC_FADE = 3;
const TAPES = { mountain: 'trance', city: 'synthwave' };

const pageCode = readFileSync(new URL('./page.js', import.meta.url), 'utf8');

/**
 * Opens the game on a map, at the highest quality, in its live demo: the stereo on, the driver's camera. Once it has
 * started, the page gets no animation frames, so the game never draws by itself and every recording begins from the same
 * state: rain, grain and water on the glass come out the same each time.
 */
async function openGame(chrome, address, map, { quality = 'high' } = {}) {
  const context = await chrome.browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text().slice(0, 300)));
  page.on('pageerror', (e) => errors.push('uncaught: ' + e.message.slice(0, 300)));
  await page.addInitScript(() => {
    const real = window.requestAnimationFrame.bind(window);
    window.__held = true;
    window.requestAnimationFrame = (f) => (window.__boot && window.__held ? 0 : real(f));
  });
  await page.goto(`${address}${FOLDER}/?demo=live&report=0&map=${map}${quality ? `&quality=${quality}` : ''}`);
  await page.waitForFunction(() => window.__boot && !document.getElementById('boot-line'), null, { timeout: 180000, polling: 200 }); // by the clock: there are no frames to count
  await page.waitForFunction(() => window.__boot.game.driver === 'replay', null, { timeout: 30000, polling: 200 });
  await page.evaluate(pageCode);
  const plan = await page.evaluate(([m, f]) => window.__rec.plan(m, f), [map, FPS]);
  if (plan.output.join('x') !== `${WIDTH}x${HEIGHT}`) throw new Error(`the picture is ${plan.output.join('x')}`);
  return { page, plan, errors, close: () => context.close() };
}

/** Lossless, as fast as it goes; the colours are BT.709 in video range already. */
function losslessWriter(file) {
  const args = ['-y', '-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'yuv420p', '-s', `${WIDTH}x${HEIGHT}`, '-r', String(FPS), '-i', '-',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-qp', '0', '-g', '120',
    '-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', file];
  const ffmpeg = spawn('ffmpeg', args, { stdio: ['pipe', 'inherit', 'inherit'] });
  const ended = once(ffmpeg, 'exit');
  return {
    async write(frame) {
      if (ffmpeg.exitCode !== null) throw new Error('ffmpeg has stopped');
      if (!ffmpeg.stdin.write(frame)) await once(ffmpeg.stdin, 'drain');
    },
    async close() {
      ffmpeg.stdin.end();
      const [code] = await ended;
      if (code !== 0) throw new Error(`ffmpeg ended with ${code}`);
    },
  };
}

const smooth = (x) => x * x * (3 - 2 * x);

function blend(a, b, share) {
  const out = Buffer.allocUnsafe(a.length);
  const k = Math.round(share * 256);
  for (let i = 0; i < out.length; i++) out[i] = (a[i] * (256 - k) + b[i] * k + 128) >> 8;
  return out;
}

async function recordVideo(game, onPost, address, map, work, piece, pause) {
  const { page, plan } = game;
  const whole = !piece;
  const count = piece ? Math.round(piece.seconds * FPS) : plan.frames;
  const start = piece ? plan.start + piece.at : plan.start;
  const before = whole ? DISSOLVE : 0;
  const file = join(work, `${map}.mkv`);
  const out = losslessWriter(file);
  const leadIn = [];
  let next = -before;
  let t0 = 0;
  onPost.frame = async (url, bytes) => {
    const i = Number(url.searchParams.get('i'));
    if (i !== next++) throw new Error(`frame ${i} came out of turn`);
    if (i < 0) return void leadIn.push(bytes);
    if (i === 0) t0 = Date.now();
    const left = count - i; // 1 for the last frame
    // The last frame is the one before the first: frame -1.
    await out.write(before && left <= before ? blend(bytes, leadIn[before - left], smooth((before - left + 1) / before)) : bytes);
    if (i % 1200 === 0) console.log(`  ${map}: frame ${i} of ${count}, ${((i + 1) / Math.max(1, (Date.now() - t0) / 1000)).toFixed(1)} a second`);
  };
  const began = Date.now();
  const log = await page.evaluate((o) => window.__rec.video(o), { start, lead: piece ? 8 : plan.lead, before, count, fps: FPS, address: '/rec/frame', pause });
  await out.close();
  return { file, frames: count, leadInSeconds: (t0 - began) / 1000, seconds: (Date.now() - t0) / 1000, megabytes: Math.round(statSync(file).size / 1e6), log };
}

/** 32-bit float samples, stereo, `join` seconds of lead-in first: the end is led into the beginning like the picture. */
function closeLoop(samples, join) {
  const n = Math.round(join * 48000) * 2;
  const out = samples.slice(n);
  for (let i = 0; i < n; i += 2) {
    const x = (i / n) * (Math.PI / 2);
    for (let c = 0; c < 2; c++) {
      const at = out.length - n + i + c;
      out[at] = out[at] * Math.cos(x) + samples[i + c] * Math.sin(x); // noise and engine are not in phase: equal power
    }
  }
  return out;
}

async function recordSound(game, onPost, map, work, piece) {
  const { page, plan } = game;
  const file = join(work, `${map}.f32`);
  let samples = null;
  onPost.sound = async (_url, bytes) => void (samples = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4));
  const seconds = piece ? piece.seconds : plan.duration;
  const facts = await page.evaluate((o) => window.__rec.sound(o), {
    start: piece ? plan.start + piece.at : plan.start, lead: piece ? 8 : plan.lead, before: SOUND_JOIN, seconds, fade: piece ? 0.1 : MUSIC_FADE, tape: TAPES[map], address: '/rec/sound',
  });
  const looped = closeLoop(samples, SOUND_JOIN);
  writeFileSync(file, Buffer.from(looped.buffer, looped.byteOffset, looped.byteLength));
  return { file, ...facts, seconds: looped.length / 2 / 48000 };
}

async function main() {
  const { opts, positional } = parseArgs(process.argv.slice(2));
  rejectUnknown(opts, ['work', 'seconds', 'at', 'part', 'compare', 'site', 'pause']);
  const maps = positional.length ? positional : ['mountain', 'city'];
  const work = opts.work ?? join(ROOT, 'demo-video', 'work');
  const part = opts.part ?? 'both';
  const piece = opts.seconds ? { seconds: Number(opts.seconds), at: Number(opts.at ?? 0) } : null;
  mkdirSync(work, { recursive: true });
  const site = opts.site ?? buildSite();
  const onPost = {};
  const server = await serve(site, PORT, { onPost: (url, bytes) => onPost[url.pathname.split('/').pop()](url, bytes) });
  const chrome = await launchChrome({ args: ['--mute-audio'] });
  try {
    for (const map of maps) {
      if (opts.compare) {
        const times = opts.compare.split(',').map(Number);
        for (const [name, quality] of [['live', ''], ['live-high', 'high']]) {
          const game = await openGame(chrome, server.address, map, { quality });
          onPost.live = async (url, bytes) => writeFileSync(join(work, `${map}-${name}-${times[url.searchParams.get('i')]}.yuv`), bytes);
          const { start } = game.plan;
          const seen = await game.page.evaluate((o) => window.__rec.live(o), { start, lead: 6 - Math.min(...times), times: times.map((t) => (start + t) % game.plan.duration), address: '/rec/live' });
          writeFileSync(join(work, `${map}-${name}.json`), JSON.stringify({ times, plan: game.plan, ...seen }, null, 1));
          console.log(name, JSON.stringify(seen.log.map(({ t, s, dt, shutter, smearFrames }) => ({ t, s, dt, shutter, smearFrames, smearMs: smearFrames * dt * 1000 }))), 'fps', seen.stats, game.errors);
          await game.close();
        }
        continue;
      }
      const facts = { map, fps: FPS, size: [WIDTH, HEIGHT], piece };
      const began = Date.now();
      let game = await openGame(chrome, server.address, map);
      facts.plan = game.plan;
      console.log(map, JSON.stringify(game.plan));
      if (part !== 'sound') {
        facts.video = await recordVideo(game, onPost, server.address, map, work, piece, Number(opts.pause ?? 0));
        console.log(`  ${map}: ${facts.video.frames} frames in ${facts.video.seconds.toFixed(0)} s, ${facts.video.megabytes} MB`);
      }
      if (part !== 'video') {
        facts.sound = await recordSound(game, onPost, map, work, piece);
        console.log(`  ${map}: sound`, JSON.stringify(facts.sound));
      }
      const tapes = new Set(facts.video?.log.map((l) => `${l.tape} ${l.sound}`));
      if (tapes.size > 1) game.errors.push(`the live stereo did not rest: ${[...tapes]}`);
      facts.errors = game.errors;
      facts.wallSeconds = (Date.now() - began) / 1000;
      writeFileSync(join(work, `${map}.json`), JSON.stringify(facts, null, 1));
      if (game.errors.length) console.log('  errors:', game.errors);
      await game.close();
    }
  } finally {
    await chrome.close();
    await server.close();
    if (!opts.site) dropBuild('committed');
  }
}

if (isMain(import.meta.url)) await main();
