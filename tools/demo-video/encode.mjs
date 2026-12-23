// Makes the files people download out of what record.mjs has left in the work folder.
//   node tools/demo-video/encode.mjs mountain city [--work <folder>] [--out <folder>] [--only hq,light,poster]
//        [--encoder nvenc|x264] [--quality 28] [--poster 41.5] [--from 20 --seconds 10 --tag test]
//
// <map>-1080p120.mp4   constant quality: as large as the grain makes it
// <map>-720p60.mp4     every second frame, for mobile data: 60 MB at most, so its bit rate follows from its length
// <map>-poster.jpg     one picture, under 200 kB
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs, rejectUnknown, ROOT } from '../harness/lib/cli.mjs';

const { opts, positional } = parseArgs(process.argv.slice(2));
rejectUnknown(opts, ['work', 'out', 'only', 'encoder', 'quality', 'poster', 'from', 'seconds', 'tag']);
const work = opts.work ?? join(ROOT, 'demo-video', 'work');
const out = opts.out ?? join(ROOT, 'demo-video');
const only = opts.only?.split(',') ?? ['hq', 'light', 'poster'];
const LIGHT_BYTES = 57e6;
const LIGHT_AUDIO = 128;
mkdirSync(out, { recursive: true });

const COLOUR = ['-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709'];
const COMMON = ['-profile:v', 'high', '-pix_fmt', 'yuv420p', ...COLOUR, '-movflags', '+faststart'];

function ffmpeg(args, cwd) {
  const t0 = Date.now();
  const r = spawnSync('ffmpeg', ['-y', '-v', 'error', '-stats', ...args], { stdio: ['ignore', 'inherit', 'inherit'], cwd });
  if (r.status !== 0) throw new Error(`ffmpeg ended with ${r.status}`);
  return Math.round((Date.now() - t0) / 1000);
}

for (const map of positional.length ? positional : ['mountain', 'city']) {
  const facts = JSON.parse(readFileSync(join(work, `${map}.json`), 'utf8'));
  const piece = opts.seconds ? ['-ss', String(opts.from ?? 0), '-t', opts.seconds] : [];
  const seconds = opts.seconds ? Number(opts.seconds) : facts.video.frames / facts.fps;
  const picture = [...piece, '-i', join(work, `${map}.mkv`)];
  const sound = [...piece, '-f', 'f32le', '-ar', '48000', '-ac', '2', '-i', join(work, `${map}.f32`)];
  const tag = opts.tag ? `-${opts.tag}` : '';
  const say = (file, took) => {
    const { size } = statSync(file);
    console.log(`${file}: ${(size / 1e6).toFixed(1)} MB, ${((size * 8) / seconds / 1e6).toFixed(1)} Mbit/s, encoded in ${took} s`);
  };

  if (only.includes('hq')) {
    // 1080p at 120 is as much as level 5.1 holds. The grain changes every fourth frame (30 times a second, as in the
    // game): three B-frames fit between two of its pictures. The graphics card's encoder takes about a third more bits
    // than x264 for the same picture and is many times faster; measured on 8 s of the mountain, likeness (SSIM) to the
    // lossless recording: card 0.971 at 26 Mbit/s, x264 0.965 at 21 Mbit/s.
    const file = join(out, `${map}-1080p120${tag}.mp4`);
    const encoder = (opts.encoder ?? 'nvenc') === 'x264'
      ? ['-c:v', 'libx264', '-preset', 'medium', '-crf', String(opts.quality ?? 22), '-refs', '3', '-aq-mode', '3', '-deblock', '-2:-2']
      : ['-c:v', 'h264_nvenc', '-preset', 'p7', '-tune', 'hq', '-rc', 'vbr', '-cq', String(opts.quality ?? 28), '-b:v', '0', '-b_ref_mode', 'middle', '-spatial-aq', '1', '-temporal-aq', '1', '-rc-lookahead', '32'];
    const took = ffmpeg([
      ...picture, ...sound, '-map', '0:v', '-map', '1:a', ...encoder, '-level', '5.1', '-bf', '3', '-g', '240', '-maxrate', '80M', '-bufsize', '80M',
      '-c:a', 'aac', '-b:a', '256k', ...COMMON, file,
    ]);
    say(file, took);
  }
  if (only.includes('light')) {
    // At this bit rate the grain cannot be kept: most of it is taken out first, or it would come back as blocks.
    const file = join(out, `${map}-720p60${tag}.mp4`);
    const rate = Math.floor((LIGHT_BYTES * 8) / facts.video.frames * facts.fps / 1000 - LIGHT_AUDIO);
    const log = join(work, `${map}-2pass`);
    const video = ['-vf', "select='not(mod(n,2))',scale=1280:720:flags=lanczos,hqdn3d=2:2:5:5", '-r', '60', '-c:v', 'libx264', '-preset', 'slow', '-b:v', `${rate}k`,
      '-maxrate', `${rate * 2}k`, '-bufsize', `${rate * 4}k`, '-level', '4.0', '-g', '120', '-aq-mode', '3', '-passlogfile', log];
    let took = ffmpeg([...picture, '-map', '0:v', ...video, '-pass', '1', '-an', '-f', 'null', '-']);
    took += ffmpeg([...picture, ...sound, '-map', '0:v', '-map', '1:a', ...video, '-pass', '2', '-c:a', 'aac', '-b:a', `${LIGHT_AUDIO}k`, ...COMMON, file]);
    for (const end of ['-0.log', '-0.log.mbtree']) rmSync(log + end, { force: true });
    say(file, took);
  }
  if (only.includes('poster')) {
    const file = join(out, `${map}-poster.jpg`);
    // The first frame, so that the film sets off from the picture that has been standing there.
    const at = Number(opts.poster ?? 0);
    const took = ffmpeg(['-ss', String(at), '-i', join(work, `${map}.mkv`), '-frames:v', '1', '-vf', 'scale=1280:720:flags=lanczos:in_color_matrix=bt709:out_color_matrix=bt601:in_range=tv:out_range=pc', '-q:v', '4', file]);
    say(file, took);
  }
}
