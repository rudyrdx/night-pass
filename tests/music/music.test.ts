import { beforeAll, describe, expect, it } from 'vitest';
import { bake } from '../../src/music/bake.ts';
import { Deck, LOOK_AHEAD_BARS, TAPE_NAMES } from '../../src/music/deck.ts';
import { makeDrums } from '../../src/music/drums.ts';
import { MusicEngine } from '../../src/music/engine.ts';
import { BEAT, CUTOFF, DRUM_BASE, DRUMS, DUR, FREQ, GAIN, ORBIT, ORBITS, OSC, SOUND, STRIDE, type Song } from '../../src/music/song.ts';
import { TAPES, TRACKS, trackInfo } from '../../src/music/tracks/index.ts';
import { loudness } from './car.ts';
import { loadStrudel } from './strudel-node.ts';

const SR = 48000;
let strudel: Awaited<ReturnType<typeof loadStrudel>>;
const songs: Song[] = [];
const engine = new MusicEngine(SR, makeDrums(SR));

function render(song: Song, fromBar: number, seconds: number, open = 1) {
  engine.load(song);
  engine.seek(fromBar);
  const n = Math.floor((seconds * SR) / 128) * 128;
  const l = new Float32Array(n);
  const r = new Float32Array(n);
  const a = new Float32Array(128);
  const b = new Float32Array(128);
  for (let i = 0; i < n; i += 128) {
    engine.process(a, b, 128, open);
    l.set(a, i);
    r.set(b, i);
  }
  return { l, r };
}
const rms = (x: Float32Array) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);
/** Energy below `hz` as a share of the total, with a one-pole filter. */
function lowShare(x: Float32Array, hz: number): number {
  const k = 1 - Math.exp((-2 * Math.PI * hz) / SR);
  let y = 0;
  let low = 0;
  let all = 0;
  for (const v of x) {
    y += (v - y) * k;
    low += y * y;
    all += v * v;
  }
  return low / all;
}

beforeAll(async () => {
  strudel = await loadStrudel();
  for (const t of TRACKS) songs.push(bake(strudel, t));
}, 180_000);

describe.each(TRACKS.map((t, i) => [t.title, i] as const))('%s', (_title, i) => {
  const info = trackInfo(TRACKS[i]);
  const loud = info.sections.find((s) => /drop|release|sunrise|chorus/.test(s.name))!;

  it('lasts several minutes and has a shape', () => {
    expect(info.seconds).toBeGreaterThan(240);
    expect(new Set(info.sections.map((s) => s.name)).size).toBeGreaterThanOrEqual(6);
    for (const s of info.sections) expect(s.bars % 8).toBe(0);
  });

  it('bakes to clean, ordered events', () => {
    const { events, bars } = songs[i];
    // Counted, not asserted one by one: there are a third of a million values.
    const bad = { notFinite: 0, outOfOrder: 0, pastTheEnd: 0, noLength: 0, noPitch: 0, tooLoud: 0, cutoff: 0, orbit: 0 };
    let last = 0;
    for (let e = 0; e < events.length; e += STRIDE) {
      for (let f = 0; f < STRIDE; f++) if (!Number.isFinite(events[e + f])) bad.notFinite++;
      if (events[e + BEAT] < last) bad.outOfOrder++;
      last = events[e + BEAT];
      if (events[e + BEAT] >= bars * 4) bad.pastTheEnd++;
      if (events[e + DUR] <= 0) bad.noLength++;
      if (events[e + FREQ] <= 0) bad.noPitch++;
      if (events[e + GAIN] >= 1.5) bad.tooLoud++;
      if (events[e + CUTOFF] >= 20000) bad.cutoff++;
      if (events[e + ORBIT] < 0 || events[e + ORBIT] >= ORBITS) bad.orbit++;
    }
    expect(events.length / STRIDE).toBeGreaterThan(3000);
    expect(bad).toEqual({ notFinite: 0, outOfOrder: 0, pastTheEnd: 0, noLength: 0, noPitch: 0, tooLoud: 0, cutoff: 0, orbit: 0 });
  });

  it('does not simply play its chorus twice', () => {
    const [a, b] = info.sections.filter((s) => s.name === loud.name);
    const cut = (bar: number) => {
      const out: string[] = [];
      const { events } = songs[i];
      for (let e = 0; e < events.length; e += STRIDE) {
        const at = events[e + BEAT] - bar * 4;
        if (at >= 0 && at < 64) out.push(`${at.toFixed(2)} ${events[e + 2]} ${events[e + FREQ].toFixed(1)}`);
      }
      return new Set(out);
    };
    const first = cut(a.bar);
    const second = cut(b.bar);
    const shared = [...second].filter((x) => first.has(x)).length;
    expect(shared / second.size).toBeLessThan(0.9);
  });

  it('never clips, in the loudest part', () => {
    const { l, r } = render(songs[i], loud.bar, 12);
    let peak = 0;
    for (const x of [l, r]) for (const v of x) peak = Math.max(peak, Math.abs(v));
    expect(peak).toBeLessThanOrEqual(0.761);
    expect(rms(l)).toBeGreaterThan(0.08);
  });

  it('drops the bass in the break and brings it back', () => {
    const quiet = info.sections.find((s) => /break|under|edge|breath/.test(s.name))!;
    const breakShare = lowShare(render(songs[i], quiet.bar + 2, 6).l, 90);
    const loudShare = lowShare(render(songs[i], loud.bar + 2, 6).l, 90);
    expect(loudShare).toBeGreaterThan(breakShare * 1.3);
  });
});

describe('through the car speakers', () => {
  // The door speaker and the camera microphone remove everything below about 120 Hz.
  it.each(TRACKS.map((t, i) => [t.title, i] as const))('%s: the chorus still lands after the build', (_title, i) => {
    const info = trackInfo(TRACKS[i]);
    const at = info.sections.find((s, k) => info.sections[k - 1]?.name === 'build')!;
    const four = (4 * 240) / info.bpm;
    const before = render(songs[i], at.bar - 4, four);
    const after = render(songs[i], at.bar, four);
    expect(loudness(after.l, after.r, 'car') - loudness(before.l, before.r, 'car')).toBeGreaterThan(1.5);
  });

  it.each(TAPES.synthwave.map((t) => [t.title, t] as const))('%s loses next to nothing', (_title, t) => {
    const { l, r } = render(songs[TRACKS.indexOf(t)], trackInfo(t).sections.find((s) => s.name === 'chorus')!.bar, 12);
    expect(loudness(l, r, 'car') - loudness(l, r, 'clean')).toBeGreaterThan(-1);
  });
});

describe('the synthwave tape', () => {
  it.each(TAPES.synthwave.map((t) => [t.title, t] as const))('%s keeps the genre: slow, minor, snare on two and four, steady bass', (_title, t) => {
    expect(t.bpm).toBeGreaterThanOrEqual(84);
    expect(t.bpm).toBeLessThanOrEqual(110);
    const { events } = songs[TRACKS.indexOf(t)];
    const chorus = trackInfo(t).sections.find((s) => s.name === 'chorus')!;
    const snares = new Set<number>();
    let bass = 0;
    for (let e = 0; e < events.length; e += STRIDE) {
      const at = events[e + BEAT] - chorus.bar * 4;
      if (at < -1e-3 || at >= chorus.bars * 4 - 1e-3) continue;
      if (events[e + SOUND] === DRUM_BASE + DRUMS.indexOf('sdgate')) snares.add(Math.round(at * 100) / 100 % 4);
      // One of the two bass layers.
      if (events[e + ORBIT] === 1 && events[e + SOUND] === OSC.square) bass++;
    }
    expect([...snares].sort()).toEqual([1, 3]);
    expect(bass / chorus.bars).toBeGreaterThanOrEqual(7);
  });
});

describe('the deck', () => {
  const info = (tape: 'trance' | 'synthwave') => TAPES[tape].map((t) => t.title);

  it('has two tapes and starts on the first track of the trance one', () => {
    const d = new Deck();
    expect(TAPE_NAMES).toEqual(['trance', 'synthwave']);
    expect(d.tape).toBe('trance');
    expect(d.tracks.map((t) => t.title)).toEqual(info('trance'));
    expect(d.tracksOf('synthwave').map((t) => t.title)).toEqual(info('synthwave'));
    expect(d.tracksOf('synthwave').every((t) => t.tape === 'synthwave')).toBe(true);
    expect(d.current).toBe(d.tracks[0]);
  });

  it('can start on any tape and track, and refuses a tape that does not exist', () => {
    const d = new Deck('synthwave', 2);
    expect(d.current.title).toBe(info('synthwave')[2]);
    expect(TRACKS[d.id].title).toBe(info('synthwave')[2]);
    expect(() => new Deck('polka' as never)).toThrow('polka');
    expect(() => d.setTape('polka' as never)).toThrow('polka');
    expect(d.tape).toBe('synthwave');
  });

  it.each(['trance', 'synthwave'] as const)('next stays within the %s tape and comes round', (tape) => {
    const d = new Deck(tape);
    const seen: string[] = [];
    for (let i = 0; i <= d.tracks.length; i++) {
      seen.push(d.current.title);
      d.next();
    }
    expect(seen).toEqual([...info(tape), info(tape)[0]]);
    // The audio thread follows the same order when a track ends by itself.
    expect(d.order.map((id) => TRACKS[id].title)).toEqual(info(tape));
  });

  it('swapping starts the new tape at its first track; the tape already in is left alone', () => {
    const d = new Deck('trance');
    d.next();
    expect(d.setTape('trance')).toBe(false);
    expect(d.position.index).toBe(1);
    expect(d.setTape('synthwave')).toBe(true);
    expect(d.position).toMatchObject({ index: 0, bar: 0, section: 'intro' });
    expect(d.tracks).toContain(d.current);
  });

  it('ignores late reports from the track or tape it has left, and follows the tape by itself', () => {
    const d = new Deck('trance');
    d.next();
    d.heard(0, 40);
    expect(d.position.index).toBe(1);
    d.setTape('synthwave');
    d.heard(1, 0);
    expect(d.current.title).toBe(info('synthwave')[0]);
    d.heard(d.order[1], 0);
    expect(d.current.title).toBe(info('synthwave')[1]);
  });

  it('prepares one track at a time: the one that is needed, then the next once this one is under way', () => {
    const d = new Deck('synthwave');
    const [a, b, c] = d.order;
    expect(d.wanted).toBe(a);
    d.setBaked(a);
    expect(d.wanted).toBe(-1);
    d.heard(a, LOOK_AHEAD_BARS - 1);
    expect(d.wanted).toBe(-1);
    d.heard(a, LOOK_AHEAD_BARS);
    expect(d.wanted).toBe(b);
    d.next();
    expect(d.wanted).toBe(b);
    d.setBaked(b);
    expect(d.wanted).toBe(-1);
    d.next();
    expect(d.wanted).toBe(c);
    d.setTape('trance');
    expect(TRACKS[d.wanted].title).toBe(info('trance')[0]);
  });
});

it('warming up leaves no trace in what is played afterwards', () => {
  const cold = render(songs[4], 0, 3).l;
  const fresh = new MusicEngine(SR, makeDrums(SR));
  fresh.warmUp(songs[4]);
  const a = new Float32Array(128);
  const b = new Float32Array(128);
  let same = true;
  for (let i = 0; i + 128 <= cold.length; i += 128) {
    fresh.process(a, b, 128, 1);
    for (let k = 0; k < 128; k++) same &&= a[k] === cold[i + k];
  }
  expect(same).toBe(true);
});

it('is the same every time', () => {
  const a = render(songs[0], 40, 3).l;
  const b = render(songs[0], 40, 3).l;
  expect(a).toEqual(b);
});

it('gets duller, not much quieter, when the speed filter closes', () => {
  const info = trackInfo(TRACKS[0]);
  const bar = info.sections[5].bar;
  const open = render(songs[0], bar, 6, 1).l;
  const shut = render(songs[0], bar, 6, 0).l;
  expect(rms(shut) / rms(open)).toBeGreaterThan(0.8);
  expect(lowShare(shut, 2000)).toBeGreaterThan(lowShare(open, 2000));
});
