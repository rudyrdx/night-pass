import type { Track } from './index.ts';

/**
 * Vacancy. 96 bpm, A minor. The one that opens the night: a steady eighth-note
 * bass, a big shut-off snare, and a tune that keeps starting just after the beat.
 */
export const vacancy: Track = {
  title: 'Vacancy',
  bpm: 96,
  trim: 0.75,
  echoFeedback: 0.42,
  roomSeconds: 2.6,
  sections: [
    ['intro', 8],
    ['cruise', 16],
    ['verse', 16],
    ['break', 8],
    ['build', 8],
    ['chorus', 16],
    ['cruise', 8],
    ['breakdown', 16],
    ['build', 8],
    ['chorus', 16],
    ['outro', 8],
  ],
  patterns({ n, s, stack, sine, saw }) {
    const bar = 240 / 96;

    // Verse: Am, F, Am, Em, G. Chorus, a bar each: Dm, F, C, G, Dm, F, Am, Em.
    const verse = n('<[0,2,4,6]@2 [-2,0,2,4]@2 [0,2,4,7]@2 [-3,-1,1,3] [-1,1,3,6]>');
    const verseBass = n('<0@2 5@2 0@2 4 6>');
    const verseArp = n('<0@2 -2@2 0@2 -3 -1>');
    const chords = n('<[-2,0,2,3] [-2,0,2,5] [-1,2,4,6] [-1,1,3,6] [-2,0,2,3] [-2,0,2,5] [0,2,4,7] [-1,1,4,6]>');
    const chorusBass = n('<3 5 2 6 3 5 0 4>');
    const chorusArp = n('<3 -2 2 -1 3 -2 0 -3>');

    // Drums
    const kickA = s('<[bd80 ~ ~ ~ bd80 ~ ~ ~] [bd80 ~ ~ bd80 bd80 ~ ~ ~]>').gain(0.78).duck('2:4').duckdepth(0.45).duckattack(0.24);
    const kick = s('bd80*4').gain('[0.74 0.52]*2').duck('2:3:4').duckdepth(0.5).duckattack(0.28);
    const snare = s('[~ sdgate]*2').gain(0.46).room(0.1);
    const hats = s('hh*8').gain('[0.3 0.2]*4').pan(0.42);
    const hats16 = s('hh*16').gain('[0.36 0.16 0.27 0.18]*4').pan(0.42);
    const open = s('[~ oh]*4').gain(0.26).pan(0.6);
    const shaker = s('sh*16').gain('[0.2 0.12 0.3 0.14]*4').pan(0.66);
    const crash = s('<cr ~!7>').gain(0.32).room(0.35);
    // Four toms down the stairs at the end of every eighth bar.
    const toms = s('<~!7 [~ ~ [tomgate tomgate] [tomgate tomgate]]>').speed('<1!7 [1 1 [1.5 1.26] [1 0.8]]>').gain(0.32).room(0.15);

    // Bass: even eighths, with a square an octave up so small speakers get the line too.
    const low = (p: any) => p.scale('a1:minor').s('sawtooth').decay(0.26).sustain(0.55).release(0.04).clip(0.84)
      .hpf(85).lpf(720).lpenv(1.6).lpd(0.17).lpq(3).distort(0.8).gain('[0.86 0.7 0.78 0.72]*2').orbit(2);
    const top = (p: any) => p.scale('a2:minor').s('square').decay(0.2).sustain(0.45).release(0.04).clip(0.8)
      .hpf(150).lpf(900).lpenv(1.2).lpd(0.14).gain('[0.34 0.26 0.3 0.28]*2').chorus(0.25).orbit(2);
    const bassOn = (root: any, steps: string) => stack(low(n(steps).add(root)), top(n(steps).add(root)));
    const bass = bassOn(verseBass, '[0 0 0 0 0 0 0 7]');
    const bassChorus = bassOn(chorusBass, '0*8');
    const bassRun = bassOn(chorusBass, '<[0 0 7 0 0 0 7 0] [0 0 7 0 0 7 0 7]>');

    // Arpeggio: a soft pluck, up and over in sixteenths.
    const arpOn = (root: any, steps = '[0 4 7 9 7 4 2 4]*2') => n(steps).add(root).scale('a3:minor').s('sawtooth')
      .decay(0.19).sustain(0.08).release(0.16).clip(0.8).lpenv(1.5).lpd(0.17).lpq(2).hpf(190)
      .pan(sine.range(0.3, 0.7).slow(1.5)).gain('[0.62 0.42 0.54 0.44]*4').chorus(0.5).delay(0.32).room(0.28).orbit(3);
    const arp = arpOn(verseArp);
    const arpChorus = arpOn(chorusArp);
    const arpHigh = arpOn(chorusArp, '[7 4 9 7 11 9 7 4]*2');

    // Pads: two saws a note, widened by the chorus.
    const padOf = (p: any) => p.scale('a3:minor').s('supersaw').unison(2).detune(0.2)
      .attack(0.35).decay(1).sustain(0.8).release(0.8).hpf(170).chorus(0.7).room(0.4).orbit(4);
    const pad = padOf(verse);
    const padChorus = padOf(chords).attack(0.08);
    // Keys: a glassy electric piano, struck once a bar and answered.
    const keys = (p: any) => p.struct('<[x ~ ~ ~ ~ ~ x ~] [~ ~ x ~ ~ ~ ~ ~]>').scale('a3:minor').s('sine')
      .fm(1.5).fmh(2).attack(0.002).decay(0.9).sustain(0).release(0.3).gain(0.36).chorus(0.5).delay(0.35).room(0.35).orbit(3);

    // Verse tune, low and plain; chorus tune, open.
    const low8 = n(`<[~@2 2@2 4@4] [4@6 3@2] 2 [~@4 0@2 2@2]
                     [4@6 6@2] 4 [1@4 3@4] [3@6 1@2]>`).scale('a4:minor');
    const soft = low8.s('square').attack(0.02).decay(0.5).sustain(0.6).release(0.35).lpf(1900).hpf(240)
      .vib(5).vibmod(0.16).gain(0.4).chorus(0.6).delay(0.35).room(0.4).orbit(5);
    const tune = n(`<[~ 5 4 5@3 3@2] [2@4 0@2 5@2] [4@5 2 4@2] [3@6 1@2]
                     [~ 5 4 5@3 7@2] [7@3 5@3 2@2] [4@4 6 4 2@2] [1@6 ~@2]>`);
    const leadOf = (p: any) => p.s('supersaw').unison(3).detune(0.18).attack(0.012).decay(0.4).sustain(0.72).release(0.28).clip(0.96)
      .hpf(260).lpf(3400).lpenv(0.7).lpd(0.3).vib(5.4).vibmod(0.2).gain(0.8).chorus(0.35).delay(0.3).room(0.32).orbit(5);
    const lead = leadOf(tune.scale('a4:minor'));
    const body = tune.scale('a3:minor').s('square').attack(0.02).decay(0.4).sustain(0.6).release(0.2).lpf(1500).hpf(190).gain(0.26).chorus(0.4).room(0.2).orbit(5);
    const above = leadOf(tune.add(n(2)).scale('a4:minor')).unison(2).gain(0.34);

    // Tension
    const roll = s('<~!4 sd*4!2 sd*8 sd*16>').gain(saw.range(0.08, 0.3).slow(8)).room(0.25);
    const riser = s('white/8').attack(bar * 7.6).release(0.2).lpf(400).lpenv(4.2).lpa(bar * 7.8).hpf(300).gain(0.2).orbit(6);
    const fall = s('<white ~!7>').clip(2).decay(3).sustain(0).lpf(450).lpenv(3.8).lpd(2.6).gain(0.16).orbit(6);

    const intro = stack(arp.lpf(saw.rangex(420, 1700).slow(8)), pad.lpf(saw.rangex(500, 1500).slow(8)).gain(0.4), keys(verse), hats.gain(0.14).mask('<0!4 1!4>'), fall);
    const cruise = stack(kickA, snare.mask('<0!4 1!12>'), hats, bass, arp.lpf(saw.rangex(900, 2400).slow(16)), pad.lpf(1400).gain(0.26).mask('<0!8 1!8>'), keys(verse).mask('<0!8 1!8>'), crash, toms);
    const verseA = stack(kickA, snare, hats16, open.mask('<0!8 1!8>'), bass, arp.lpf(1700).gain('[0.42 0.28 0.36 0.3]*4'), pad.lpf(sine.rangex(1200, 2600).slow(16)).gain(0.34), soft, crash, toms);
    const breakA = stack(pad.lpf(sine.rangex(900, 2800).slow(8)).gain(0.46), keys(verse), soft.gain(0.3), fall);
    const build = stack(kick.gain(0.62).mask('<0!2 1!5 0>'), roll, riser, toms, bassChorus.lpf(saw.rangex(260, 900).slow(8)).mask('<0!2 1!5 0>'),
      padChorus.lpf(saw.rangex(700, 3200).slow(8)).gain(0.32), arpChorus.lpf(saw.rangex(600, 2600).slow(8)).gain(0.36));
    const chorus = stack(kick, snare, hats16, open, bassChorus, padChorus.lpf(3000).gain(0.36), arpChorus.lpf(2400).gain('[0.44 0.3 0.38 0.32]*4'), lead, body.mask('<0!8 1!8>'), crash, toms, fall);
    const cruise2 = stack(kickA, snare, hats16, shaker, bass, arpOn(verseArp, '[0 4 7 11 9 7 4 7]*2').lpf(sine.rangex(1000, 3200).slow(8)), keys(verse), crash, toms);
    // The breakdown takes the chorus chords slowly and lets the tune come back from far away.
    const breakdown = stack(padChorus.attack(0.3).lpf(sine.rangex(800, 2400).slow(16)).gain(0.44), keys(chords), lead.lpf(saw.rangex(600, 2200).slow(16)).gain(0.44).mask('<0!4 1!12>'),
      arpChorus.lpf(saw.rangex(500, 1500).slow(16)).gain(0.34).mask('<0!8 1!8>'), hats.gain(0.14).mask('<0!8 1!8>'), fall);
    const chorus2 = stack(kick, snare, hats16, open, shaker, bassRun, padChorus.lpf(3400).gain(0.34), arpHigh.lpf(2800).gain('[0.44 0.3 0.38 0.32]*4'), lead, body, above.mask('<0!4 1!4>'), crash, toms, fall);
    const outro = stack(kickA.mask('<1!4 0!4>'), snare.mask('<1!4 0!4>'), hats.gain(0.18).mask('<1!6 0!2>'), bass.mask('<1!4 0!4>'), arp.lpf(saw.rangex(2000, 400).slow(8)), pad.lpf(saw.rangex(1800, 500).slow(8)).gain(0.34), keys(verse), crash);

    return [intro, cruise, verseA, breakA, build, chorus, cruise2, breakdown, build, chorus2, outro];
  },
};
