/**
 * Render the tracks in Node with the same bake and engine the game uses.
 *   pnpm exec tsx tests/music/render.ts <out folder> [trance | synthwave | part of a title]
 * Writes a 60 s WAV per track plus the whole track, and prints cost and voices.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadStrudel } from './strudel-node.ts';
import { bake } from '../../src/music/bake.ts';
import { makeDrums } from '../../src/music/drums.ts';
import { MusicEngine } from '../../src/music/engine.ts';
import { STRIDE } from '../../src/music/song.ts';
import { TAPES, TRACKS, trackInfo } from '../../src/music/tracks/index.ts';

const SR = 48000;
const strudel = await loadStrudel();
export function wav(l: Float32Array, r: Float32Array, sr: number): Buffer {
  const b = Buffer.alloc(44 + l.length * 4);
  b.write('RIFF', 0); b.writeUInt32LE(36 + l.length * 4, 4); b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22); b.writeUInt32LE(sr, 24);
  b.writeUInt32LE(sr * 4, 28); b.writeUInt16LE(4, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(l.length * 4, 40);
  for (let i = 0; i < l.length; i++) {
    b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, l[i])) * 32767), 44 + i * 4);
    b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, r[i])) * 32767), 46 + i * 4);
  }
  return b;
}

const out = process.argv[2];
const only = (process.argv[3] ?? '').toLowerCase();
mkdirSync(out, { recursive: true });
const kit = makeDrums(SR);
const engine = new MusicEngine(SR, kit);
const report: unknown[] = [];
TRACKS.forEach((track) => {
  const info = trackInfo(track);
  if (only && info.tape !== only && !track.title.toLowerCase().includes(only)) return;
  let t0 = performance.now();
  const song = bake(strudel, track);
  const bakeMs = performance.now() - t0;
  engine.load(song);
  const total = Math.ceil(info.seconds * SR) + SR * 3;
  const l = new Float32Array(total);
  const r = new Float32Array(total);
  const bl = new Float32Array(128);
  const br = new Float32Array(128);
  let minLimit = 1;
  let limited = 0;
  let slowest = 0;
  const times: number[] = [];
  t0 = performance.now();
  for (let i = 0; i + 128 <= total; i += 128) {
    const a = performance.now();
    engine.process(bl, br, 128, 1);
    const d = performance.now() - a;
    times.push(d);
    slowest = Math.max(slowest, d);
    l.set(bl, i);
    r.set(br, i);
    if (engine.limiting < 0.999) limited++;
    minLimit = Math.min(minLimit, engine.limiting);
  }
  const ms = performance.now() - t0;
  times.sort((x, y) => x - y);
  const place = TAPES[info.tape].indexOf(track) + 1;
  const name = info.tape === 'synthwave' ? `synthwave-${place}` : `${place}-${track.title.toLowerCase().replace(/[^a-z]+/g, '-')}`;
  // The minute around the first drop: end of the break, the build, and into the chorus.
  const drop = info.sections.find((s) => /drop|release|sunrise|chorus/.test(s.name))!;
  const from = Math.max(0, Math.round((drop.bar * 240 / track.bpm - 25) * SR));
  writeFileSync(join(out, name + '-60s.wav'), wav(l.subarray(from, from + 60 * SR), r.subarray(from, from + 60 * SR), SR));
  writeFileSync(join(out, name + '-full.wav'), wav(l, r, SR));
  report.push({
    name, title: track.title, bpm: track.bpm, seconds: +info.seconds.toFixed(1), bars: info.bars, events: song.events.length / STRIDE, bakeMs: Math.round(bakeMs),
    corePct: +(ms / (total / SR) / 10).toFixed(2), blockP99ms: +times[Math.floor(times.length * 0.99)].toFixed(3), blockMaxMs: +slowest.toFixed(2),
    peakSynth: engine.peakSynth, peakDrums: engine.peakDrums, limitedPct: +((limited / times.length) * 100).toFixed(1), deepestLimitDb: +(20 * Math.log10(minLimit)).toFixed(1),
    excerptFrom: +(from / SR).toFixed(1), sections: info.sections.map((s) => [s.name, +(s.bar * 240 / track.bpm).toFixed(1), +(s.bars * 240 / track.bpm).toFixed(1)]),
  });
});
writeFileSync(join(out, 'render.json'), JSON.stringify(report, null, 1));
for (const x of report as any[]) console.log(JSON.stringify({ ...x, sections: undefined }));
