import type { Track } from './index.ts';

/**
 * Afterimage. 86 bpm, C minor. The slow one, for the dark stretches: wide pads,
 * glass bells, a heavy half-lit beat, and a tune that falls three notes at a time.
 */
export const afterimage: Track = {
  title: 'Afterimage',
  bpm: 86,
  trim: 0.69,
  echoFeedback: 0.5,
  roomSeconds: 3.2,
  sections: [
    ['haze', 8],
    ['pulse', 16],
    ['verse', 16],
    ['break', 8],
    ['build', 8],
    ['chorus', 16],
    ['undercity', 16],
    ['breath', 8],
    ['build', 8],
    ['chorus', 16],
    ['outro', 8],
  ],
  patterns({ n, s, stack, sine, saw }) {
    const bar = 240 / 86;

    // Verse, two bars each: Cm7, Ab major 7, Fm7, Gm7. Chorus, a bar each: Ab, Eb, Bb, Cm, Ab, Eb, Fm, Gm.
    const verse = n('<[-3,-1,2,4]@2 [-2,0,2,4]@2 [-2,0,2,3]@2 [-3,-1,1,3]@2>');
    const verseBass = n('<0@2 5@2 3@2 4@2>');
    const verseArp = n('<0@2 -2@2 -4@2 -3@2>');
    const chords = n('<[-2,0,2,5] [-3,-1,2,4] [-4,-1,1,3] [-3,0,2,4] [-2,0,2,5] [-3,-1,2,4] [-2,0,3,5] [-3,-1,1,4]>');
    const chorusBass = n('<5 2 6 0 5 2 3 4>');
    const chorusArp = n('<-2 2 -1 0 -2 2 -4 -3>');

    // Drums: kick on one and pushed around the three, snare wide on two and four.
    const kick = s('<[bd80 ~ ~ ~ ~ ~ ~ bd80 ~ ~ bd80 ~ ~ ~ ~ ~] [bd80 ~ ~ ~ ~ ~ ~ bd80 ~ ~ bd80 ~ ~ ~ ~ bd80]>')
      .gain(0.84).duck('2:3:4').duckdepth(0.45).duckattack(0.32);
    const snare = s('[~ sdgate]*2').speed(0.92).gain(0.54).room(0.2);
    const hats = s('hh*8').gain('[0.32 0.2]*4').pan(0.4);
    const hats16 = s('hh*16').gain('[0.38 0.16 0.3 0.2]*4').late('[0 0.008]*8').pan(0.4);
    const open = s('[~ ~ ~ ~ ~ ~ oh ~]').gain(0.26).pan(0.62);
    const rim = s('rim(3,16,3)').gain(0.2).pan(0.7).delay(0.4).room(0.3);
    const crash = s('<cr ~!7>').gain(0.32).room(0.45);
    const toms = s('<~!7 [~ ~ [~ tomgate tomgate ~] [tomgate tomgate tomgate ~]]>').speed('<1!7 [1 1 [1 1.4 1.4 1] [1.1 1.1 0.8 1]]>').gain(0.34).room(0.25);

    // Bass: eighths that lean on the octave, driven hard enough to growl in a door panel.
    const low = (p: any) => p.scale('c2:minor').s('sawtooth').decay(0.3).sustain(0.6).release(0.05).clip(0.86)
      .hpf(80).lpf(560).lpenv(1.7).lpd(0.2).lpq(4).distort(0.9).gain('[0.8 0.62 0.72 0.64]*2').orbit(2);
    const top = (p: any) => p.scale('c3:minor').s('square').decay(0.24).sustain(0.45).release(0.05).clip(0.8)
      .hpf(150).lpf(800).lpenv(1.2).lpd(0.16).gain('[0.28 0.2 0.25 0.22]*2').chorus(0.3).orbit(2);
    // An octave down for the roots above F, so the line stays under everything.
    const bassOn = (root: any, steps: string) => stack(low(n(steps).add(root).sub(n('<0@2 7@2 0@2 0@2>'))), top(n(steps).add(root).sub(n('<0@2 7@2 0@2 0@2>'))));
    const bassC = (steps: string) => stack(low(n(steps).add(chorusBass).sub(n('<7 0 7 0 7 0 0 0>'))), top(n(steps).add(chorusBass).sub(n('<7 0 7 0 7 0 0 0>'))));
    const bass = bassOn(verseBass, '[0 0 0 7 0 0 7 0]');

    const arpOn = (root: any, steps = '[0 4 7 9 11 9 7 4]*2') => n(steps).add(root).scale('c4:minor').s('sawtooth')
      .decay(0.22).sustain(0.05).release(0.2).clip(0.85).lpenv(1.4).lpd(0.2).lpq(2).hpf(220)
      .pan(sine.range(0.28, 0.72).slow(2)).gain('[0.5 0.32 0.42 0.34]*4').chorus(0.6).delay(0.4).room(0.4).orbit(3);
    // Bells: five steps against eight, so the pattern takes five bars to come round.
    const bells = (root: any) => n('<0 ~ 4 7 2>*8').add(root).scale('c5:minor').s('sine').fm(1.4).fmh(2)
      .attack(0.001).decay(0.5).sustain(0).release(0.2).pan(sine.range(0.7, 0.3).slow(3)).gain(0.3).chorus(0.3).delay(0.5).room(0.55).orbit(3);

    const padOf = (p: any) => p.scale('c4:minor').s('supersaw').unison(2).detune(0.24)
      .attack(0.5).decay(1.2).sustain(0.85).release(1.1).hpf(170).chorus(0.8).room(0.5).orbit(4);

    const tune = n(`<[2@3 1 0@4] [2@2 4@6] [3@3 2 1@4] [0@6 -1@2]
                     [2@3 1 0@2 2@2] [4@4 6@4] [5@3 4 3@4] [1@6 ~@2]>`);
    const leadOf = (p: any) => p.s('supersaw').unison(3).detune(0.22).attack(0.02).decay(0.5).sustain(0.75).release(0.4).clip(0.97)
      .hpf(260).lpf(2900).lpenv(0.7).lpd(0.35).vib(4.8).vibmod(0.22).chorus(0.4).delay(0.36).room(0.42).orbit(5);
    const lead = leadOf(tune.scale('c5:minor')).gain(0.76);
    const under = tune.scale('c4:minor').s('square').attack(0.03).decay(0.5).sustain(0.6).release(0.3).lpf(1500).hpf(200).gain(0.32).chorus(0.5).room(0.3).orbit(5);
    const above = leadOf(tune.add(n(2)).scale('c5:minor')).unison(2).gain(0.32);
    // Verse: two long notes a chord, sung rather than played.
    const voice = n('<[~@2 4@6] [2@5 1@3] [0@6 2@2] ~ [~@2 3@6] [2@5 0@3] 1 ~>').scale('c5:minor').s('triangle')
      .attack(0.08).decay(0.6).sustain(0.75).release(0.6).vib(4.6).vibmod(0.2).gain(0.55).chorus(0.6).delay(0.45).room(0.55).orbit(5);

    // Undercity: one driven riff on two notes, everything else falls away.
    const growl = n('<[0 ~ 0 0 ~ 0 ~ 0 0 ~ 0 ~ 7 ~ 6 ~]!3 [0 ~ 0 0 ~ 0 ~ 0 -2 ~ -2 ~ -1 ~ -1 ~]>').scale('c2:minor').s('supersaw').unison(3).detune(0.26)
      .decay(0.18).sustain(0.5).release(0.04).clip(0.8).hpf(90).lpq(5).lpenv(1.5).lpd(0.14).distort(1).gain(0.72).room(0.08).orbit(2);

    // Tension
    const roll = s('<~!4 sd*4!2 sd*8 sd*16>').gain(saw.range(0.08, 0.3).slow(8)).room(0.3);
    const riser = s('white/8').attack(bar * 7.6).release(0.25).lpf(380).lpenv(4.2).lpa(bar * 7.8).hpf(280).gain(0.18).orbit(6);
    const fall = s('<white ~!7>').clip(2).decay(3.6).sustain(0).lpf(420).lpenv(3.8).lpd(3).gain(0.15).orbit(6);

    const haze = stack(padOf(verse).lpf(saw.rangex(450, 1800).slow(8)).gain(0.46), bells(verseArp), arpOn(verseArp).lpf(saw.rangex(400, 1100).slow(8)).gain(0.3).mask('<0!4 1!4>'), fall);
    const pulse = stack(kick, snare.mask('<0!4 1!12>'), hats, bass, bells(verseArp), padOf(verse).lpf(1300).gain(0.3), arpOn(verseArp).lpf(saw.rangex(700, 2000).slow(16)).mask('<0!8 1!8>'), crash, toms);
    const verseA = stack(kick, snare, hats16, open, rim, bass, padOf(verse).lpf(sine.rangex(1000, 2400).slow(16)).gain(0.36), arpOn(verseArp).lpf(1400).gain('[0.36 0.22 0.3 0.24]*4'), voice, crash, toms);
    const breakA = stack(padOf(verse).lpf(sine.rangex(800, 2600).slow(8)).gain(0.48), voice, bells(verseArp), fall);
    const build = stack(kick.gain(0.66).mask('<0!4 1!3 0>'), roll, riser, toms, bassC('0*8').lpf(saw.rangex(220, 760).slow(8)).mask('<0!2 1!5 0>'),
      padOf(chords).lpf(saw.rangex(600, 2800).slow(8)).gain(0.34), arpOn(chorusArp).lpf(saw.rangex(500, 2200).slow(8)).gain(0.34));
    const chorus = stack(kick, snare, hats16, open, bassC('[0 0 0 7 0 0 7 0]'), padOf(chords).attack(0.08).lpf(2700).gain(0.4), arpOn(chorusArp).lpf(2000).gain('[0.38 0.24 0.32 0.26]*4'), lead, under.mask('<0!8 1!8>'), crash, toms, fall);
    const undercity = stack(kick, snare, hats16, rim, growl.lpf(sine.rangex(420, 1300).slow(8)), bells(n(0)).mask('<0!8 1!8>').gain(0.24), padOf(n('<[-3,0,4]@4 [-2,0,4]@4>')).lpf(1000).gain(0.28), s('<boom ~!7>').gain(0.4).room(0.3), crash, toms);
    const breath = stack(padOf(chords).lpf(sine.rangex(800, 2400).slow(8)).gain(0.46), leadOf(tune.scale('c5:minor')).lpf(1500).gain(0.42), bells(chorusArp), fall);
    const chorus2 = stack(kick, snare, hats16, open, rim, bassC('<[0 0 0 7 0 0 7 0] [0 0 7 0 0 7 0 4]>'), padOf(chords).attack(0.08).lpf(3000).gain(0.38), arpOn(chorusArp, '[7 11 9 7 14 11 9 7]*2').lpf(2400).gain('[0.36 0.22 0.3 0.24]*4'), lead, under, above.mask('<0!4 1!4>'), bells(chorusArp).gain(0.2), crash, toms, fall);
    const outro = stack(kick.mask('<1!4 0!4>'), snare.mask('<1!4 0!4>'), hats.gain(0.18).mask('<1!6 0!2>'), bass.mask('<1!4 0!4>'), bells(verseArp), padOf(verse).lpf(saw.rangex(2000, 450).slow(8)).gain(0.44), crash);

    return [haze, pulse, verseA, breakA, build, chorus, undercity, breath, build, chorus2, outro];
  },
};
