import type { Track } from './index.ts';

/**
 * Overpass. 108 bpm, B dorian. The fast lane: a sixteenth-note bass that never
 * lets go, brass answering it, and one bright chord (E major) in a minor key.
 */
export const overpass: Track = {
  title: 'Overpass',
  bpm: 108,
  trim: 0.79,
  echoFeedback: 0.4,
  roomSeconds: 2.2,
  sections: [
    ['ramp', 8],
    ['road', 16],
    ['hook', 16],
    ['break', 8],
    ['build', 8],
    ['chorus', 16],
    ['road', 16],
    ['breakdown', 16],
    ['build', 8],
    ['chorus', 16],
    ['outro', 8],
  ],
  patterns({ n, s, stack, sine, saw }) {
    const bar = 240 / 108;

    // Verse: four bars of Bm, two of A, two of E. Chorus: Bm, D, A, E, F#m, D, E, E.
    const verse = n('<[-3,0,2,4]@4 [-4,-1,1,3]@2 [-4,-2,0,3]@2>');
    const verseRoot = n('<0@4 -1@2 3@2>');
    const chords = n('<[-3,0,2,4] [-3,-1,2,4] [-4,-1,1,3] [-4,-2,0,3] [-3,-1,1,4] [-3,-1,2,4] [-4,-2,0,3]@2>');
    const root = n('<0 2 -1 3 4 2 3@2>');

    // Drums
    const kick = s('bd80*4').gain('[0.76 0.52]*2').duck('2:3:4').duckdepth(0.55).duckattack(0.22);
    const snare = s('[~ sdgate]*2').gain(0.44).room(0.08);
    const hats = s('hh*16').gain('[0.35 0.17 0.28 0.19]*4').pan(0.4);
    const open = s('[~ oh]*4').gain(0.28).pan(0.58);
    const claps = s('[~ cp]*2').gain(0.24).room(0.2);
    const crash = s('<cr ~!7>').gain(0.34).room(0.3);
    const toms = s('<~!7 [~ [~ tomgate] [tomgate tomgate] [tomgate*2 tomgate]]>').speed('<1!7 [1 1.6 [1.6 1.3] [1.3 0.9]]>').gain(0.3).room(0.12);

    // Bass: sixteenths, the octave on every off-beat, and a square doubling it higher up.
    const low = (p: any) => p.scale('b1:dorian').s('sawtooth').decay(0.13).sustain(0.45).release(0.025).clip(0.78)
      .hpf(85).lpf(820).lpenv(1.6).lpd(0.1).lpq(4).distort(0.8).gain('[0.84 0.62 0.76 0.66]*4').orbit(2);
    const top = (p: any) => p.scale('b2:dorian').s('square').decay(0.1).sustain(0.35).release(0.025).clip(0.7)
      .hpf(150).lpf(1000).lpenv(1.3).lpd(0.09).gain('[0.32 0.22 0.28 0.24]*4').orbit(2);
    const bassOn = (r: any, steps: string) => stack(low(n(steps).add(r)), top(n(steps).add(r)));
    const bass = bassOn(verseRoot, '0*16');
    const bassChorus = bassOn(root, '[0 0 7 0]*4');
    const bassRun = bassOn(root, '<[0 0 7 0]*4 [[0 0 7 0]*2 0 0 7 0 4 0 7 9]>');

    // Arpeggio: broken fourths and fifths climbing two octaves.
    const arpOn = (r: any, steps = '[0 4 2 7 4 9 7 11]*2') => n(steps).add(r).scale('b3:dorian').s('sawtooth')
      .decay(0.14).sustain(0.06).release(0.12).clip(0.75).lpenv(1.6).lpd(0.13).lpq(3).hpf(210)
      .pan(sine.range(0.68, 0.32).slow(1.5)).gain('[0.56 0.38 0.48 0.4]*4').chorus(0.45).delay(0.28).room(0.22).orbit(3);

    // Pads and brass share the chords; the brass opens its filter on every stab.
    const padOf = (p: any) => p.scale('b3:dorian').s('supersaw').unison(2).detune(0.22)
      .attack(0.25).decay(0.8).sustain(0.8).release(0.6).hpf(180).chorus(0.7).room(0.35).orbit(4);
    const brassOf = (p: any, rhythm: string) => p.struct(rhythm).scale('b3:dorian').s('supersaw').unison(3).detune(0.2)
      .attack(0.008).decay(0.35).sustain(0.45).release(0.12).clip(0.85).hpf(220).lpf(800).lpa(0.045).lpenv(1.9).lpd(0.28).lpq(2)
      .gain(0.5).chorus(0.35).delay(0.18).room(0.25).orbit(4);
    const answer = '<[~ ~ ~ ~ ~ ~ x ~ ~ x@3 ~ ~ ~ ~] [~ ~ ~ ~ ~ ~ x ~ ~ x ~ ~ x@3 ~]>';
    const push = '<[x@3 ~ ~ ~ x@2 ~ ~ x@3 ~ ~ ~] [x@3 ~ ~ ~ x@2 ~ ~ x ~ ~ x@2]>';

    // The hook: a low, plain question over the bass. The chorus: the same climb, much further.
    const hookTune = n(`<[0@3 2@3 4@10] [~@4 4@4 6@4 4@4] [0@3 2@3 4@6 2@4] [1@8 ~@8]
                         [1@3 3@3 6@10] [~@4 6@4 4@4 3@4] [3@3 5@3 7@10] [~@4 5@4 3@8]>`).scale('b3:dorian');
    const hook = hookTune.s('supersaw').unison(2).detune(0.16).attack(0.006).decay(0.35).sustain(0.55).release(0.2).clip(0.92)
      .hpf(200).lpf(1500).lpenv(1.2).lpd(0.25).lpq(3).distort(0.3).vib(5.2).vibmod(0.14).gain(0.62).chorus(0.35).delay(0.26).room(0.22).orbit(5);
    const tune = n(`<[4@6 2@2 4@4 6@4] [6@6 4@2 2@8] [3@6 1@2 3@4 6@4] [5@12 3@4]
                     [4@6 6@2 8@8] [9@6 8@2 6@8] [7@8 5@8] [3@4 5@8 ~@4]>`);
    const leadOf = (p: any) => p.s('supersaw').unison(3).detune(0.2).attack(0.008).decay(0.4).sustain(0.72).release(0.24).clip(0.95)
      .hpf(260).lpf(3600).lpenv(0.7).lpd(0.25).vib(5.6).vibmod(0.22).chorus(0.35).delay(0.28).room(0.28).orbit(5);
    const lead = leadOf(tune.scale('b4:dorian')).gain(0.7);
    const under = tune.scale('b3:dorian').s('square').attack(0.01).decay(0.4).sustain(0.6).release(0.18).lpf(1700).hpf(200).gain(0.32).chorus(0.4).room(0.2).orbit(5);
    const above = leadOf(tune.add(n(2)).scale('b4:dorian')).unison(2).gain(0.28);
    const glass = tune.scale('b4:dorian').s('sine').fm(1.3).fmh(2).attack(0.004).decay(1.1).sustain(0.2).release(0.5).gain(0.4).chorus(0.4).delay(0.45).room(0.5).orbit(5);

    // Tension
    const roll = s('<~!2 sd*4!3 sd*8!2 sd*16>').gain(saw.range(0.08, 0.32).slow(8)).room(0.2);
    const riser = s('white/8').attack(bar * 7.6).release(0.15).lpf(450).lpenv(4.2).lpa(bar * 7.8).hpf(320).gain(0.2).orbit(6);
    const fall = s('<white ~!7>').clip(2).decay(2.4).sustain(0).lpf(500).lpenv(3.8).lpd(2.2).gain(0.16).orbit(6);

    const verseArp = n('<0@4 -1@2 -4@2>');
    const chorusArp = n('<0 -5 -1 -4 -3 -5 -4@2>');
    const ramp = stack(bass.lpf(saw.rangex(160, 700).slow(8)), padOf(verse).lpf(saw.rangex(500, 1800).slow(8)).gain(0.34), hats.gain(0.14).mask('<0!4 1!4>'), kick.gain(0.6).mask('<0!4 1!4>'), fall);
    const road = stack(kick, snare, hats, open.mask('<0!8 1!8>'), bass, arpOn(verseArp).lpf(saw.rangex(700, 2600).slow(16)), brassOf(verse, answer).mask('<0!8 1!8>'), crash, toms);
    const hookA = stack(kick, snare, hats, open, bass, arpOn(verseArp).lpf(1500).gain('[0.38 0.26 0.32 0.28]*4'), padOf(verse).lpf(1800).gain(0.28), brassOf(verse, answer).mask('<0!8 1!8>').gain(0.4), hook, crash, toms);
    const breakA = stack(padOf(verse).lpf(sine.rangex(900, 2800).slow(8)).gain(0.44), hook.lpf(1100).gain(0.4), arpOn(verseArp).lpf(1100).gain(0.3), fall);
    const build = stack(kick.gain(0.6).mask('<0!2 1!5 0>'), roll, riser, toms, bassChorus.lpf(saw.rangex(240, 900).slow(8)).mask('<1!7 0>'),
      padOf(chords).lpf(saw.rangex(700, 3400).slow(8)).gain(0.32), arpOn(chorusArp).lpf(saw.rangex(600, 2800).slow(8)).gain(0.36));
    const chorus = stack(kick, snare, claps, hats, open, bassChorus, padOf(chords).attack(0.03).lpf(2800).gain(0.34), arpOn(chorusArp).lpf(2200).gain('[0.38 0.26 0.32 0.28]*4'), lead, under, crash, toms, fall);
    const road2 = stack(kick, snare, hats, open, bassOn(verseRoot, '[0 0 7 0]*4'), arpOn(verseArp, '[11 7 9 4 7 2 4 0]*2').lpf(sine.rangex(900, 3400).slow(8)), brassOf(verse, push).mask('<0!8 1!8>'), crash, toms);
    // Lights out: only pads and glass, then the bass again, far below.
    const breakdown = stack(padOf(chords).lpf(sine.rangex(800, 2600).slow(16)).gain(0.44), glass, bassChorus.lpf(saw.rangex(180, 700).slow(8)).gain(0.5).mask('<0!8 1!8>'), hats.gain(0.14).mask('<0!8 1!8>'), fall);
    const chorus2 = stack(kick, snare, claps, hats, open, bassRun, padOf(chords).attack(0.03).lpf(3000).gain(0.3), brassOf(chords, push).gain(0.36), arpOn(chorusArp, '[7 11 9 14 11 9 7 4]*2').lpf(2600).gain('[0.36 0.24 0.3 0.26]*4'), lead, under, above.mask('<0!4 1!4>'), crash, toms, fall);
    const outro = stack(kick.mask('<1!4 0!4>'), snare.mask('<1!4 0!4>'), hats.gain(0.18).mask('<1!6 0!2>'), bass.lpf(saw.rangex(800, 170).slow(8)), arpOn(verseArp).lpf(saw.rangex(2000, 450).slow(8)), padOf(verse).lpf(1200).gain(0.3), crash);

    return [ramp, road, hookA, breakA, build, chorus, road2, breakdown, build, chorus2, outro];
  },
};
