/**
 * What each track costs next to the others: pnpm exec tsx tests/music/cost.ts
 * The tracks take turns, ten seconds of the loudest section at a time, and the
 * fastest turn of each counts, so a busy machine disturbs the comparison least.
 */
import { loadStrudel } from './strudel-node.ts';
import { bake } from '../../src/music/bake.ts';
import { makeDrums } from '../../src/music/drums.ts';
import { MusicEngine } from '../../src/music/engine.ts';
import { TRACKS, trackInfo } from '../../src/music/tracks/index.ts';

const SR = 48000;
const SECONDS = 10;
const strudel = await loadStrudel();
const engine = new MusicEngine(SR, makeDrums(SR));
const songs = TRACKS.map((t) => bake(strudel, t));
const best = TRACKS.map(() => Infinity);
const voices = TRACKS.map(() => '');
const a = new Float32Array(128);
const b = new Float32Array(128);
for (let turn = 0; turn < 12; turn++) {
  TRACKS.forEach((t, i) => {
    const loud = trackInfo(t).sections.filter((s) => /drop|release|sunrise|chorus/.test(s.name)).at(-1)!;
    engine.load(songs[i]);
    engine.seek(loud.bar);
    const from = performance.now();
    for (let k = 0; k < SECONDS * SR; k += 128) engine.process(a, b, 128, 1);
    best[i] = Math.min(best[i], (performance.now() - from) / (SECONDS * 10));
    voices[i] = `${engine.peakSynth} notes, ${engine.peakDrums} drums`;
  });
}
TRACKS.forEach((t, i) => console.log(`${t.title.padEnd(18)} ${best[i].toFixed(2)}% of one core, ${voices[i]}`));
