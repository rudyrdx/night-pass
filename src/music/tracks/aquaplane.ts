import type { Track } from './index.ts';

/**
 * Aquaplane. 132 bpm, D dorian. The deep one: dub chords in long echoes and an
 * acid line of eleven notes whose slides and accents run on their own clocks,
 * so it keeps changing without anyone touching it.
 */
export const aquaplane: Track = {
  title: 'Aquaplane',
  bpm: 132,
  trim: 0.78,
  echoFeedback: 0.6,
  roomSeconds: 3,
  sections: [
    ['drip', 8],
    ['groove', 16],
    ['acid', 16],
    ['under', 16],
    ['build', 8],
    ['release', 32],
    ['strip', 16],
    ['under', 16],
    ['release', 32],
    ['outro', 8],
  ],
  patterns({ n, s, stack, sine, saw, rand, perlin }) {
    const bar = 240 / 132;

    // Four bars of D minor ninth, then G ninth and F major ninth.
    const root = n('<0@4 3@2 2@2>');

    const kick = s('bd*4').gain(0.74).duck('2:3:4:5').duckdepth(0.7).duckattack(0.26);
    const clap = s('[~ cp]*2').gain(0.42).room(0.3);
    const open = s('[~ oh]*4').gain(0.4);
    const shaker = s('sh*16').gain('[0.45 0.24 0.62 0.3]*4').late('[0 0.006]*8').pan(0.62);
    const rim = s('rim(5,16)').gain(0.26).pan(0.3).delay(0.3).room(0.2);
    const tom = s('<[~ ~ ~ tom] [~ tom ~ ~] ~ [~ ~ tom tom]>').speed('<1 0.8 1 1.25>').gain(0.3).room(0.3);
    const crash = s('<cr ~!15>').gain(0.34).room(0.4);

    const bass = n('[~ 0]*3 [~ <0 0 7 0>]').add(root).scale('d2:dorian').s('sawtooth')
      .decay(0.18).sustain(0.4).release(0.04).clip(0.8)
      .hpf(60).lpf(560).lpenv(1.7).lpd(0.12).lpq(5).distort(0.5).gain(1).orbit(2);

    // For the release: the line again an octave up, where a door speaker can play it.
    const bassMid = n('[~ 0]*3 [~ <0 0 7 0>]').add(root).scale('d3:dorian').s('square').decay(0.16).sustain(0.4).release(0.04).clip(0.75)
      .hpf(150).lpf(850).lpenv(1.3).lpd(0.12).gain(0.58).orbit(2);

    // Off-beat ninth chords, mostly heard through the echo.
    const dub = n('[0,2,4,6,8]').add(root).scale('d3:dorian').s('supersaw').unison(3).detune(0.2)
      .decay(0.16).sustain(0).release(0.08).hpf(260).lpenv(1.5).lpd(0.14).lpq(3)
      .gain(0.62).delay(0.55).room(0.4).orbit(4);
    const dubA = dub.struct('<[~ ~ ~ x ~ ~ ~ ~] [~ ~ ~ x ~ ~ x ~]>');

    // The acid line: 11 notes, 7 lengths (long ones slide), 5 accents.
    const line = (steps: string) => n(steps).scale('d3:dorian').s('acid')
      .clip('<0.5 0.55 1.2 0.5 0.6 0.5 1.2>*16')
      .lpenv('<1.6 0.8 2.6 1.1 2.1>*16').lpd(0.13).lpq(14).distort(0.55).hpf(130)
      .decay(0.3).sustain(0.6).release(0.03).gain(0.68).delay(0.22).room(0.12).orbit(3);
    const acid = line('<0 0 ~ 7 0 ~ 6 ~ 0 3 4>*16');
    // For the second half: thirteen notes, higher and with more air.
    const acid2 = line('<0 7 ~ 4 0 ~ 9 7 ~ 0 6 ~ 2>*16');

    // Drips: glassy bells, thirteen steps long.
    const drips = n('<4 ~ 8 ~ ~ 6 ~ 11 ~ ~ ~ 7 ~>*8').scale('d4:dorian').s('sine')
      .fm(1.6).fmh(3.01).attack(0.001).decay(0.35).sustain(0).release(0.1)
      .pan(rand.range(0.15, 0.85)).gain(0.36).delay(0.6).room(0.5).orbit(5);

    const haze = n('[0,4,6,9]').add(root).scale('d3:dorian').s('supersaw').unison(5).detune(0.34)
      .attack(0.5).decay(1).sustain(0.8).release(0.9).hpf(200).room(0.6).orbit(4);
    const shimmer = n('<11 9 8 9 7 8 6 4>').scale('d4:dorian').s('triangle')
      .attack(0.2).decay(0.6).sustain(0.7).release(0.8).gain(0.5).delay(0.5).room(0.6).orbit(5);

    const roll = s('<sd*4!4 sd*8!2 sd*16!2>').gain(saw.range(0.07, 0.28).slow(8)).room(0.3);
    const riser = s('white/8').attack(bar * 7.6).release(0.2).lpf(400).lpenv(4.4).lpa(bar * 7.8).hpf(300).gain(0.2).orbit(6);
    const fall = s('<white ~!15>').clip(3).decay(3.5).sustain(0).lpf(400).lpenv(4).lpd(3).gain(0.2).orbit(6);

    const drip = stack(drips, dubA.lpf(saw.rangex(600, 2000).slow(8)), shaker.gain(0.16).mask('<0!4 1!4>'), fall);
    const groove = stack(kick, bass, shaker, rim.mask('<0!8 1!8>'), open.mask('<0!8 1!8>'), dubA.lpf(saw.rangex(900, 2800).slow(16)), drips.mask('<1!4 0!4>'), crash);
    const acidA = stack(kick, bass, clap, open, shaker, rim, tom, acid.lpf(saw.rangex(300, 1500).slow(16)), dubA.lpf(2200), crash);
    const under = stack(haze.lpf(sine.rangex(700, 2800).slow(16)).gain(0.4), shimmer, drips, acid.lpf(perlin.rangex(260, 700).slow(4)).gain(0.38), s('<boom ~!7>').gain(0.6).room(0.3), fall);
    const build = stack(kick.mask('<1!6 0!2>'), roll, riser, acid.lpf(saw.rangex(400, 2600).slow(8)).gain(0.43), haze.lpf(saw.rangex(900, 4000).slow(8)).gain(0.23), dubA.lpf(2600).gain(0.48));
    const release = stack(kick, bass, bassMid, clap, open, shaker, rim, tom, acid.lpf(sine.rangex(600, 3200).slow(16)),
      dubA.lpf(3600), haze.lpf(2000).gain(0.26), shimmer.mask('<0!16 1!16>'), crash, fall);
    const strip = stack(kick, bass, shaker, rim, tom, dub.struct('x(3,8,<0 2>)').lpf(sine.rangex(800, 3600).slow(8)), drips.mask('<0!8 1!8>'), crash);
    const under2 = stack(haze.lpf(sine.rangex(900, 3400).slow(16)).gain(0.4), shimmer.late(0.25).mask('<0!4 1!12>'), drips.mask('<0!8 1!8>'), acid2.lpf(saw.rangex(260, 1500).slow(16)).gain(0.4), s('<boom ~!7>').gain(0.6).room(0.3), roll.mask('<0!8 1!8>'), fall);
    const release2 = stack(kick, bass, bassMid, clap, open, shaker, rim, tom, acid2.lpf(sine.rangex(700, 3600).slow(16)), dub.struct('x(3,8,<0 2>)').lpf(3000), haze.lpf(2600).gain(0.26), drips.mask('<0!16 1!16>'), crash, fall);
    const outro = stack(kick.mask('<1!4 0!4>'), shaker.mask('<1!6 0!2>'), drips, dubA.lpf(saw.rangex(2400, 500).slow(8)), crash);

    return [drip, groove, acidA, under, build, release, strip, under2, release2, outro];
  },
};
