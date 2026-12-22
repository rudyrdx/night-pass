import type { Track } from './index.ts';

/**
 * Sodium. 138 bpm, F sharp minor. The straight-ahead one: rolling bass, a
 * five-note pluck that never lines up with the bar, and a big open chorus.
 */
export const sodium: Track = {
  title: 'Sodium',
  bpm: 138,
  trim: 0.8,
  echoFeedback: 0.48,
  roomSeconds: 2.4,
  sections: [
    ['intro', 8],
    ['roll', 16],
    ['lift', 8],
    ['break', 16],
    ['build', 8],
    ['drop', 32],
    ['drift', 16],
    ['breakdown', 16],
    ['build', 8],
    ['drop', 32],
    ['outro', 8],
  ],
  patterns({ n, s, stack, sine, saw, rand }) {
    const bar = 240 / 138;

    // Harmony: F#m, D, A, E, two bars each.
    const chords = n('<[0,2,4,7]@2 [0,2,5,7]@2 [-1,2,4,6]@2 [-1,1,3,6]@2>').scale('f#3:minor');
    const bassRoot = n('<0@2 5@2 2@2 -1@2>');
    const arpRoot = n('<0@2 -2@2 2@2 -1@2>');

    // Drums
    const kick = s('bd*4').gain(0.74).duck('2:3:4:5').duckdepth(0.72).duckattack(0.3);
    const clap = s('[~ cp]*2').gain(0.5).room(0.18);
    const open = s('[~ oh]*4').gain(0.42);
    const ticks = s('hh*16').gain('[0.38 0.16 0.28 0.18]*4').pan(sine.range(0.35, 0.65).slow(3));
    const ride = s('rd*8').gain('[0.14 0.24]*4');
    const crash = s('<cr ~!15>').gain(0.42).room(0.3);
    const fill = s('<~!7 [~ ~ ~ [sd sd]] ~!7 [~ ~ sd*2 sd*4]>').gain(0.42).room(0.2);

    // Bass: the three sixteenths between the kicks.
    const bassLine = (steps: string) => n(steps).add(bassRoot).scale('f#1:minor').s('sawtooth')
      .decay(0.14).sustain(0.35).release(0.03).clip(0.75)
      .hpf(65).lpf(950).lpenv(1.5).lpd(0.1).lpq(4).distort(0.6)
      .gain('[0.8 0.7 0.7 0.9]*4').orbit(2);
    const bass = bassLine('[~ 0 0 0]*4');
    // For the drops: the same line an octave up as a square, the part a door speaker can play.
    const bassMid = n('[~ 0 0 0]*4').add(bassRoot).scale('f#2:minor').s('square').decay(0.12).sustain(0.4).release(0.03).clip(0.7)
      .hpf(150).lpf(900).lpenv(1.3).lpd(0.1).gain(0.52).orbit(2);
    const bassUp = bassLine('<[~ 0 0 7]*4 [~ 0 7 0]*4>');

    // Pluck: five notes over sixteen steps, so the accent keeps moving.
    const pluck = (steps: string) => n(steps).add(arpRoot).scale('f#3:minor').s('supersaw')
      .unison(3).detune(0.22).decay(0.16).sustain(0.12).release(0.12).clip(0.7)
      .lpenv(1.7).lpd(0.14).lpq(4).hpf(190)
      .pan(rand.range(0.2, 0.8)).gain('[0.95 0.6 0.8 0.64]*4')
      .delay(0.32).room(0.22).orbit(3);
    const arp = pluck('<0 4 7 2 9>*16');
    const arp2 = pluck('<7 4 2 9 4 11 2>*16');

    // Chords
    const pad = chords.s('supersaw').unison(5).detune(0.28)
      .attack(0.12).decay(0.5).sustain(0.8).release(0.5).hpf(220).room(0.4).orbit(4);
    const stabs = chords.struct('x ~ ~ x ~ ~ x ~ x ~ ~ x ~ x x ~').s('supersaw').unison(5).detune(0.3)
      .decay(0.18).sustain(0.35).release(0.1).clip(0.8).hpf(240)
      .lpf(4200).lpenv(0.8).lpd(0.2).gain(0.55).room(0.28).delay(0.15).orbit(4);

    // Lead: long-long-short, like the drums under it.
    const tune = n(`<[4@3 2@3 4@2] [7@3 6@3 4@2] [5@3 4@3 2@2] [2@6 3@2]
                     [4@3 2@3 4@2] [6@3 4@3 6@2] [8@3 7@3 6@2] [3@4 1@2 3@2]>`);
    const lead = tune.scale('f#4:minor').s('supersaw').unison(7).detune(0.24)
      .attack(0.01).decay(0.3).sustain(0.7).release(0.22).clip(0.95)
      .hpf(320).lpf(6500).gain(0.7).delay(0.34).room(0.35).orbit(5);
    const farLead = tune.scale('f#4:minor').s('triangle').attack(0.03).release(0.4).gain(0.62).delay(0.5).room(0.6).orbit(5);

    // Tension
    const roll = s('<sd*4!2 sd*8!4 sd*16!2>').gain(saw.range(0.1, 0.34).slow(8)).room(0.2);
    const riser = s('white/8').attack(bar * 7.6).release(0.15).lpf(500).lpenv(4.4).lpa(bar * 7.8).hpf(350).gain(0.22).orbit(6);
    const fall = s('<white ~!15>').clip(2).decay(2.6).sustain(0).lpf(500).lpenv(4).lpd(2.4).gain(0.24).orbit(6);

    const intro = stack(arp.lpf(saw.rangex(450, 2200).slow(8)), ticks.gain(0.14), fall);
    const roll1 = stack(kick, bass, open.mask('<0!8 1!8>'), ticks, arp.lpf(saw.rangex(1100, 3600).slow(16)), crash, fill);
    const lift = stack(kick, bass, open, ticks, clap, arp.lpf(3600), pad.lpf(saw.rangex(700, 3600).slow(8)).gain(0.34), crash, fill);
    const breakA = stack(pad.lpf(sine.rangex(1200, 4000).slow(16)).gain(0.42), farLead, arp.lpf(sine.rangex(700, 2400).slow(16)).gain(0.42), fall, crash);
    const build = stack(
      kick.mask('<1!6 0!2>'), roll, riser,
      pad.lpf(saw.rangex(1000, 6000).slow(8)).gain(0.26),
      arp.lpf(saw.rangex(900, 5000).slow(8)).gain('[0.46 0.3 0.4 0.31]*4'),
      lead.lpf(saw.rangex(900, 4500).slow(8)).gain(0.33),
    );
    const drop = stack(kick, bass, bassMid, clap, open, ticks, ride.mask('<0!16 1!16>'), stabs, lead, arp.lpf(4200).gain(0.5), crash, fall, fill);
    const drift = stack(kick, bass, ticks, open.mask('<0!8 1!8>'), clap, arp2.lpf(sine.rangex(1000, 4800).slow(16)), crash, fill);
    // Second time round: the tune comes back plain and close, then with a third above it and a busier bass.
    const breakB = stack(pad.lpf(sine.rangex(900, 3000).slow(16)).gain(0.38), lead.lpf(saw.rangex(900, 3200).slow(16)).gain(0.4), arp2.lpf(1500).gain(0.36).mask('<0!8 1!8>'), fall, crash);
    const above = tune.add(n(2)).scale('f#4:minor').s('supersaw').unison(3).detune(0.2).attack(0.01).decay(0.3).sustain(0.6).release(0.2).hpf(500).lpf(4800).gain(0.34).delay(0.3).room(0.35).orbit(5);
    const drop2 = stack(kick, bassUp, bassMid, clap, open, ticks, ride, stabs, lead, above.mask('<0!8 1!8 0!8 1!8>'), arp2.lpf(4600).gain(0.5), crash, fall, fill);
    const outro = stack(kick.mask('<1!4 0!4>'), arp.lpf(saw.rangex(3000, 350).slow(8)), ticks.gain(0.14).mask('<1!6 0!2>'), crash);

    return [intro, roll1, lift, breakA, build, drop, drift, breakB, build, drop2, outro];
  },
};
