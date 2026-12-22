/**
 * Quick mix check, no files: pnpm exec tsx tests/music/balance.ts [tape or part of a title]
 * For every chorus: its loudness, how far it lands above the build before it (clean and in the car),
 * and how hard the limiter works, with the beat of the bar where it works hardest.
 */
import { loadStrudel } from './strudel-node.ts';
import { loudness } from './car.ts';
import { bake } from '../../src/music/bake.ts';
import { makeDrums } from '../../src/music/drums.ts';
import { MusicEngine } from '../../src/music/engine.ts';
import { TRACKS, trackInfo } from '../../src/music/tracks/index.ts';

const SR = 48000;
const only = (process.argv[2] ?? '').toLowerCase();
const strudel = await loadStrudel();
const engine = new MusicEngine(SR, makeDrums(SR));
for (const track of TRACKS) {
  const info = trackInfo(track);
  if (only && info.tape !== only && !track.title.toLowerCase().includes(only)) continue;
  engine.load(bake(strudel, track));
  const perBar = (SR * 240) / track.bpm;
  info.sections.forEach((s, i) => {
    if (info.sections[i - 1]?.name !== 'build') return;
    const play = (bar: number, bars: number) => {
      const n = Math.floor((bars * perBar) / 128) * 128;
      const l = new Float32Array(n);
      const r = new Float32Array(n);
      const pull = new Array<number>(8).fill(1);
      engine.seek(bar);
      for (let k = 0; k < n; k += 128) {
        engine.process(l.subarray(k, k + 128), r.subarray(k, k + 128), 128, 1);
        const eighth = Math.floor((k / perBar) * 8) % 8;
        pull[eighth] = Math.min(pull[eighth], engine.limiting);
      }
      return { l, r, pull };
    };
    const before = play(s.bar - 4, 4);
    const after = play(s.bar, 4);
    const later = play(s.bar + 8, 8);
    const step = (w: 'clean' | 'car') => (loudness(after.l, after.r, w) - loudness(before.l, before.r, w)).toFixed(1).padStart(5);
    const db = (p: number[]) => p.map((g) => (20 * Math.log10(g)).toFixed(1)).join(' ');
    console.log(`${track.title.padEnd(18)} ${s.name.padEnd(8)} at ${String(s.bar).padStart(3)}: step clean ${step('clean')} car ${step('car')} | chorus ${loudness(later.l, later.r, 'clean').toFixed(1)} LUFS, car ${loudness(later.l, later.r, 'car').toFixed(1)} | limiter by eighth: build ${db(before.pull)} | chorus ${db(later.pull)}`);
  });
}
