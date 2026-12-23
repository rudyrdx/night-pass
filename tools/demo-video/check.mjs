// Is a finished film what it should be? Rate, length and sound as ffprobe sees them, and how every frame differs from
// the one before it: a repeated frame would not differ at all, and a missing one would stand out from its neighbours.
//   node tools/demo-video/check.mjs [file ...] [--work <folder>]
// Exit code 1 if something is wrong.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseArgs, percentile, rejectUnknown, ROOT } from '../harness/lib/cli.mjs';

const { opts, positional } = parseArgs(process.argv.slice(2));
rejectUnknown(opts, ['work']);
const folder = join(ROOT, 'demo-video');
const work = opts.work ?? join(folder, 'work');
const files = positional.length ? positional : ['mountain', 'city'].flatMap((m) => ['1080p120', '720p60'].map((v) => join(folder, `${m}-${v}.mp4`))).filter(existsSync);

/** Small enough that the grain averages out and what is left is the motion of the picture. */
const W = 192;
const H = 108;

function probe(file) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-count_packets', '-show_streams', '-show_format', '-of', 'json', file], { maxBuffer: 1e9 });
  return JSON.parse(r.stdout);
}

/** Times of all frames, in units of the stream's clock. */
function steps(file) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'packet=pts', '-of', 'csv=p=0', file], { maxBuffer: 1e9 });
  const pts = String(r.stdout).split(/\s+/).map((x) => parseInt(x, 10)).filter(Number.isFinite).sort((a, b) => a - b);
  return new Set(pts.slice(1).map((p, i) => p - pts[i]));
}

/** Mean absolute difference of each frame from the one before; the first one from the last. */
async function differences(file) {
  const ffmpeg = spawn('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:v', '-vsync', '0', '-vf', `scale=${W}:${H}:flags=area,format=gray16le`, '-f', 'rawvideo', '-'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const size = W * H * 2;
  const out = [];
  let first = null;
  let last = null;
  let rest = Buffer.alloc(0);
  const diff = (a, b) => {
    let sum = 0;
    for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
    return sum / a.length / 257;
  };
  for await (const part of ffmpeg.stdout) {
    rest = rest.length ? Buffer.concat([rest, part]) : part;
    let at = 0;
    for (; at + size <= rest.length; at += size) {
      const frame = new Uint16Array(W * H);
      Buffer.from(frame.buffer).set(rest.subarray(at, at + size));
      if (last) out.push(diff(frame, last));
      first ??= frame;
      last = frame;
    }
    rest = Buffer.from(rest.subarray(at));
  }
  return { changes: out, seam: diff(first, last) };
}

let bad = 0;
for (const file of files) {
  const wrong = [];
  const expect = (ok, what) => ok || wrong.push(what);
  const { streams, format } = probe(file);
  const video = streams.find((s) => s.codec_type === 'video');
  const audio = streams.find((s) => s.codec_type === 'audio');
  const [, map, fps] = /^(\w+)-\d+p(\d+)/.exec(basename(file)) ?? [];
  const facts = join(work, `${map}.json`);
  const lap = existsSync(facts) ? JSON.parse(readFileSync(facts, 'utf8')).plan.lapDuration : null;
  const frames = Number(video.nb_read_packets);
  const seconds = frames / Number(fps);
  const { size } = statSync(file);
  expect(video.avg_frame_rate === `${fps}/1` && video.r_frame_rate === `${fps}/1`, `a rate of ${fps}, not ${video.avg_frame_rate}`);
  expect(steps(file).size === 1, 'even steps from frame to frame');
  expect(audio?.codec_name === 'aac' && Math.abs(Number(audio.duration) - seconds) < 0.05, `sound of the same length, not ${audio?.duration}`);
  if (lap) expect(Math.abs(seconds - lap) < 1.01 / Number(fps), `the length of the lap, ${lap}`);
  const head = readFileSync(file, { flag: 'r' }).subarray(0, 4e6);
  expect(head.indexOf('moov') > 0 && head.indexOf('moov') < (head.indexOf('mdat') + 1 || Infinity), 'the index at the front');

  const { changes, seam } = await differences(file);
  const sorted = [...changes].sort((a, b) => a - b);
  // Every frame against the six on either side of it. The grain of the tape changes 30 times a second, so every
  // fourth frame (every second one at 60) differs more than the rest: hence the largest and the least of them, not the middle.
  const N = 6;
  const odd = [];
  for (let i = 0; i < changes.length; i++) {
    const near = [...changes.slice(Math.max(0, i - N), i), ...changes.slice(i + 1, i + N + 1)];
    const most = changes[i] / Math.max(...near);
    const least = changes[i] / Math.min(...near);
    if (most > 1.8 || least < 0.4) odd.push({ frame: i + 1, change: +changes[i].toFixed(3), most: +most.toFixed(2), least: +least.toFixed(2) });
  }
  expect(changes.length === frames - 1, `${frames} pictures, not ${changes.length + 1}`);
  expect(sorted[0] > 0.02, 'no repeated picture');
  expect(!odd.length, 'no picture that stands out');
  const ends = [...changes.slice(0, 12), ...changes.slice(-12)].sort((a, b) => a - b);
  expect(seam < ends[ends.length - 1] * 1.5, 'an end that leads into the beginning');
  console.log(JSON.stringify({
    file: basename(file), ok: !wrong.length, megabytes: +(size / 1e6).toFixed(1), mbits: +((Number(format.size) * 8) / seconds / 1e6).toFixed(2), codec: `${video.codec_name} ${video.profile} ${video.level / 10}`,
    size: `${video.width}x${video.height}`, rate: video.avg_frame_rate, frames, seconds: +seconds.toFixed(4), lap, sound: audio && `${audio.codec_name} ${audio.sample_rate} ${audio.channels}ch ${Number(audio.duration).toFixed(3)} s`,
    change: { least: +sorted[0].toFixed(3), p1: +percentile(sorted, 0.01).toFixed(3), median: +percentile(sorted, 0.5).toFixed(3), p99: +percentile(sorted, 0.99).toFixed(3), most: +sorted.at(-1).toFixed(3) },
    seam: +seam.toFixed(3), around: [+ends[0].toFixed(3), +ends.at(-1).toFixed(3)], odd: odd.slice(0, 12), oddCount: odd.length, wrong,
  }));
  if (wrong.length) bad++;
}
process.exit(bad ? 1 : 0);
