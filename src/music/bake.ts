/**
 * Runs a track's Strudel pattern code from start to finish and writes the
 * result down as numbers. Strudel is only needed here, never while playing.
 */
import type * as Strudel from '@strudel/web';
import {
  ATTACK, BEAT, CHORUS, CUTOFF, DECAY, DELAY, DETUNE, DRIVE, DRUM_BASE, DRUMS, DUCKATTACK, DUCKDEPTH, DUCKMASK, DUR, FMH, FMI,
  FREQ, GAIN, HCUT, LPATTACK, LPDECAY, LPENV, ORBIT, OSC, PAN, RELEASE, RES, ROOM, SOUND, STRIDE, SUSTAIN, UNISON, VIB, VIBMOD,
  type DrumName, type Song,
} from './song.ts';
import type { Track } from './tracks/index.ts';

const num = (v: unknown, fallback: number): number => {
  const x = typeof v === 'string' ? Number(v) : v;
  return typeof x === 'number' && Number.isFinite(x) ? x : fallback;
};

/** One Strudel event value (`{ note, s, cutoff, ... }`) to one row of numbers. */
function write(strudel: typeof Strudel, out: number[], beat: number, seconds: number, v: Record<string, unknown>, title: string): void {
  const s = String(v.s ?? 'triangle');
  const drum = DRUMS.indexOf(s as DrumName);
  if (drum < 0 && !(s in OSC)) throw new Error(`${title}: unknown sound "${s}"`);
  const row = new Array<number>(STRIDE).fill(0);
  row[BEAT] = beat;
  row[DUR] = seconds;
  row[SOUND] = drum >= 0 ? DRUM_BASE + drum : OSC[s as keyof typeof OSC];
  if (drum >= 0) row[FREQ] = num(v.speed, 1);
  else {
    const midi = typeof v.note === 'string' ? strudel.noteToMidi(v.note) : num(v.note, 60);
    row[FREQ] = 440 * Math.pow(2, (midi - 69) / 12);
  }
  row[GAIN] = num(v.gain, 0.8) * num(v.velocity, 1);
  row[PAN] = Math.max(-1, Math.min(1, num(v.pan, 0.5) * 2 - 1));
  row[ORBIT] = num(v.orbit, 1) - 1;
  row[ATTACK] = num(v.attack, 0.002);
  row[DECAY] = num(v.decay, 0.05);
  row[SUSTAIN] = num(v.sustain, 0.6);
  row[RELEASE] = num(v.release, 0.02);
  row[CUTOFF] = num(v.cutoff, 0);
  row[RES] = num(v.resonance, 0) / 20;
  row[LPENV] = num(v.lpenv, 0);
  row[LPATTACK] = num(v.lpattack, 0);
  row[LPDECAY] = num(v.lpdecay, 0.12);
  row[HCUT] = num(v.hcutoff, 0);
  row[DELAY] = num(v.delay, 0);
  row[ROOM] = num(v.room, 0);
  row[DETUNE] = num(v.detune, 0.18);
  row[UNISON] = num(v.unison, 5);
  row[DRIVE] = num(v.distort, 0);
  row[FMI] = num(v.fmi, 0);
  row[FMH] = num(v.fmh, 1);
  row[CHORUS] = num(v.chorus, 0);
  row[VIB] = num(v.vib, 5);
  row[VIBMOD] = num(v.vibmod, 0);
  if (v.duckorbit !== undefined) {
    let mask = 0;
    for (const o of [v.duckorbit].flat()) mask |= 1 << (num(o, 1) - 1);
    row[DUCKMASK] = mask;
    row[DUCKDEPTH] = num(v.duckdepth, 1);
    row[DUCKATTACK] = num(v.duckattack, 0.1);
  }
  for (const x of row) out.push(x);
}

/** Writes out a whole track in one go. */
export function bake(strudel: typeof Strudel, track: Track): Song {
  const work = bakeSteps(strudel, track);
  for (;;) {
    const step = work.next();
    if (step.done) return step.value;
  }
}

/**
 * The same, a bar at a time, so the worker can rest between bars. `strudel` is
 * passed in because the worker and the tests load it differently.
 */
export function* bakeSteps(strudel: typeof Strudel, track: Track): Generator<void, Song> {
  strudel.miniAllStrings();
  const secondsPerBar = 240 / track.bpm;
  const parts = track.patterns(strudel);
  const rows: { beat: number; row: number[] }[] = [];
  let start = 0;
  for (const [i, [name, bars]] of track.sections.entries()) {
    const pattern = parts[i];
    if (!pattern) throw new Error(`${track.title}: section "${name}" has no pattern`);
    for (let bar = 0; bar < bars; bar++) {
      for (const hap of pattern.queryArc(bar, bar + 1)) {
        if (!hap.hasOnset()) continue;
        const at = hap.whole.begin.valueOf() as number;
        // Notes never ring past the end of their section by more than their release.
        const long = Math.min(hap.duration.valueOf() as number, bars - at);
        const row: number[] = [];
        write(strudel, row, (start + at) * 4, long * secondsPerBar, hap.value, track.title);
        rows.push({ beat: row[BEAT], row });
      }
      yield;
    }
    start += bars;
  }
  rows.sort((a, b) => a.beat - b.beat);
  const events = new Float32Array(rows.length * STRIDE);
  rows.forEach((r, i) => events.set(r.row, i * STRIDE));
  return {
    title: track.title,
    bpm: track.bpm,
    bars: start,
    events,
    echoBeats: track.echoBeats ?? 0.75,
    echoFeedback: track.echoFeedback ?? 0.45,
    roomSeconds: track.roomSeconds ?? 2.2,
    trim: track.trim ?? 1,
  };
}
