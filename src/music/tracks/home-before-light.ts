import type { Track } from './index.ts';

/**
 * Home Before Light. 128 bpm, E major. The warm one: a broken beat and glass
 * bells that open out into a four-to-the-floor sunrise.
 */
export const homeBeforeLight: Track = {
  title: 'Home Before Light',
  bpm: 128,
  trim: 0.77,
  echoFeedback: 0.5,
  roomSeconds: 3,
  sections: [
    ['wake', 8],
    ['broken', 16],
    ['open', 16],
    ['breath', 8],
    ['build', 8],
    ['sunrise', 32],
    ['broken', 16],
    ['breath', 16],
    ['build', 8],
    ['sunrise', 32],
    ['outro', 8],
  ],
  patterns({ n, s, stack, sine, saw, rand }) {
    const bar = 240 / 128;

    // A major seventh, E, B, C sharp minor seventh, two bars each.
    const chords = n('<[0,3,5,9]@2 [0,2,4,8]@2 [-1,1,4,8]@2 [0,2,5,9]@2>').scale('e3:major');
    const root = n('<3@2 0@2 4@2 5@2>');

    // Broken beat, hats pushed slightly late.
    const kickB = s('<[bdsoft ~ ~ ~ ~ ~ ~ ~ ~ ~ bdsoft ~ ~ ~ ~ ~] [bdsoft ~ ~ ~ ~ ~ ~ bdsoft ~ ~ bdsoft ~ ~ ~ ~ ~]>')
      .gain(0.8).duck('2:3:4:5').duckdepth(0.6).duckattack(0.28);
    const snareB = s('<[~ ~ ~ ~ sd ~ ~ ~ ~ ~ ~ ~ sd ~ ~ ~] [~ ~ ~ ~ sd ~ ~ ~ ~ ~ ~ ~ sd ~ ~ sd]>').gain(0.5).room(0.2);
    const ghosts = s('[~ ~ ~ ~ ~ ~ ~ sd ~ sd ~ ~ ~ ~ ~ ~]').gain(0.13).room(0.15);
    const hats = s('hh*16').gain('[0.42 0.18 0.34 0.22]*4').late('[0 0.009]*8');
    const kick = s('bd*4').gain(0.74).duck('2:3:4:5').duckdepth(0.8).duckattack(0.32);
    const clap = s('[~ cp]*2').gain(0.44).room(0.25);
    const open = s('[~ oh]*4').gain(0.4);
    const shaker = s('sh*16').gain('[0.36 0.18 0.5 0.24]*4').pan(0.36);
    const crash = s('<cr ~!15>').gain(0.36).room(0.4);
    const fill = s('<~!7 [~ ~ ~ [~ sd sd sd]]>').gain(0.36).room(0.25);

    const bassTone = (p: any) => p.scale('e2:major').s('sawtooth')
      .hpf(60).lpf(620).lpenv(1.5).lpd(0.16).lpq(3).distort(0.5).decay(0.25).sustain(0.55).release(0.06).orbit(2);
    const bassB = bassTone(n('[0@3 0@3 0@4 ~ 0 0@2 7@2]').add(n('<-4@2 0@2 -3@2 -2@2>'))).clip(0.85).gain(0.8);
    const bass = bassTone(n('[~ 0 ~ 0 ~ 0 0 0 ~ 0 ~ 0 ~ 0 0 7]').add(n('<-4@2 0@2 -3@2 -2@2>'))).clip(0.8).gain(0.82);
    // For the sunrise: an octave up, where a door speaker can play it.
    const bassMid = n('[~ 0 ~ 0 ~ 0 0 0 ~ 0 ~ 0 ~ 0 0 7]').add(n('<-4@2 0@2 -3@2 -2@2>')).scale('e3:major').s('square').decay(0.18).sustain(0.45).release(0.05).clip(0.75)
      .hpf(150).lpf(850).lpenv(1.2).lpd(0.14).gain(0.38).orbit(2);

    // Bells: nine steps against the sixteen.
    const bells = n('<0 4 2 ~ 7 4 ~ 9 2>*16').add(n('<0@2 0@2 1@2 0@2>')).scale('e4:major').s('sine')
      .fm(1.2).fmh(2).attack(0.001).decay(0.26).sustain(0).release(0.1)
      .pan(rand.range(0.2, 0.8)).gain('[0.42 0.28 0.35 0.28]*4').delay(0.4).room(0.4).orbit(3);
    const pluck = n('<0 2 4 7 2 9 4>*16').add(n('<3@2 0@2 -3@2 -2@2>')).scale('e3:major').s('supersaw')
      .unison(3).detune(0.2).decay(0.15).sustain(0.1).release(0.1).hpf(220).lpenv(1.4).lpd(0.13)
      .pan(rand.range(0.25, 0.75)).gain('[0.66 0.44 0.56 0.44]*4').delay(0.3).room(0.25).orbit(3);

    const pad = chords.s('supersaw').unison(5).detune(0.26).attack(0.35).decay(0.8).sustain(0.85).release(0.8).hpf(180).room(0.45).orbit(4);
    const pump = chords.struct('[~ x]*4').s('supersaw').unison(5).detune(0.3).attack(0.01).decay(0.3).sustain(0.6).release(0.08)
      .hpf(220).lpf(4500).gain(0.52).room(0.3).orbit(4);

    const tune = n(`<[9@3 8@3 7@2] [5@6 4@2] [7@3 8@3 9@2] [11@4 9@4]
                     [8@3 9@3 8@2] [4@6 6@2] [7@3 5@3 4@2] [5@8]>`).scale('e4:major');
    const soft = tune.s('triangle').attack(0.03).decay(0.4).sustain(0.7).release(0.45).gain(0.55).delay(0.42).room(0.5).orbit(5);
    const lead = tune.s('supersaw').unison(7).detune(0.22).attack(0.015).decay(0.3).sustain(0.7).release(0.25).clip(0.95)
      .hpf(320).lpf(6000).gain(0.62).delay(0.34).room(0.38).orbit(5);

    const roll = s('<sd*4!4 sd*8!2 sd*16!2>').gain(saw.range(0.08, 0.3).slow(8)).room(0.25);
    const riser = s('white/8').attack(bar * 7.6).release(0.2).lpf(450).lpenv(4.3).lpa(bar * 7.8).hpf(320).gain(0.2).orbit(6);
    const fall = s('<white ~!15>').clip(2).decay(3).sustain(0).lpf(450).lpenv(4).lpd(2.6).gain(0.2).orbit(6);

    const wake = stack(bells, pad.lpf(saw.rangex(500, 2600).slow(8)).gain(0.34), hats.gain(0.14).mask('<0!4 1!4>'), fall);
    const broken = stack(kickB, snareB, ghosts, hats, bassB, bells, pad.lpf(sine.rangex(800, 2600).slow(16)).gain(0.3), crash, fill);
    const openA = stack(kickB, snareB, ghosts, hats, shaker, open.mask('<0!8 1!8>'), bassB, bells.gain(0.24), pluck.lpf(saw.rangex(900, 4000).slow(16)), pad.lpf(2400).gain(0.26), soft, crash, fill);
    const breath = stack(pad.lpf(sine.rangex(1100, 3800).slow(16)).gain(0.42), soft, bells, fall);
    const build = stack(kick.mask('<1!6 0!2>'), roll, riser, pad.lpf(saw.rangex(1000, 5000).slow(8)).gain(0.3), pluck.lpf(saw.rangex(900, 5000).slow(8)).gain(0.38), lead.lpf(saw.rangex(800, 5000).slow(8)).gain(0.36));
    const sunrise = stack(kick, clap, open, hats, shaker, bass, bassMid, pump, lead, pluck.lpf(4000).gain(0.4), bells.gain(0.22).mask('<0!16 1!16>'), crash, fall, fill);
    // Second sunrise: the broken beat's snare returns over the straight kick, new bells, tune in two octaves.
    const bells2 = n('<7 4 9 ~ 11 7 ~>*16').scale('e4:major').s('sine').fm(1.2).fmh(2).attack(0.001).decay(0.3).sustain(0).release(0.1)
      .pan(rand.range(0.2, 0.8)).gain('[0.36 0.24 0.3 0.24]*4').delay(0.4).room(0.4).orbit(3);
    const breath2 = stack(pad.lpf(sine.rangex(900, 3000).slow(16)).gain(0.4), lead.lpf(saw.rangex(800, 2800).slow(16)).gain(0.36), bells2.mask('<0!8 1!8>'), shaker.mask('<0!8 1!8>'), fall);
    const sunrise2 = stack(kick, clap, snareB.gain(0.3), ghosts, open, hats, shaker, bass, bassMid, pump, lead, soft.gain(0.36).mask('<0!16 1!16>'), bells2, pluck.lpf(3600).gain(0.34), crash, fall, fill);
    const outro = stack(kickB.mask('<1!4 0!4>'), hats.mask('<1!6 0!2>'), bells, pad.lpf(saw.rangex(2600, 500).slow(8)).gain(0.32), crash);

    return [wake, broken, openA, breath, build, sunrise, broken, breath2, build, sunrise2, outro];
  },
};
