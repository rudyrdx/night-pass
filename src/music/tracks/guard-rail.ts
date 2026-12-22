import type { Track } from './index.ts';

/**
 * Guard Rail. 144 bpm, E phrygian. The hard one: a distorted rolling bass, a
 * thirteen-step square-wave riff leaning on the flat second, gated chords.
 */
export const guardRail: Track = {
  title: 'Guard Rail',
  bpm: 144,
  trim: 0.82,
  echoFeedback: 0.42,
  roomSeconds: 1.8,
  sections: [
    ['engine', 8],
    ['grind', 16],
    ['riff', 16],
    ['edge', 16],
    ['build', 8],
    ['drop', 32],
    ['grind', 16],
    ['edge', 16],
    ['build', 8],
    ['drop', 32],
    ['outro', 8],
  ],
  patterns({ n, s, stack, sine, saw, tri, rand }) {
    const bar = 240 / 144;

    const kick = s('bdhard*4').gain(0.7).duck('2:3:4:5').duckdepth(0.9).duckattack(0.27);
    const clap = s('[~ cp]*2').gain(0.46).room(0.12);
    const hats = s('hh*16').gain('[0.44 0.2 0.36 0.26]*4');
    const open = s('[~ oh]*4').gain(0.42);
    const ride = s('rd*8').gain('[0.12 0.26]*4').pan(0.4);
    const toms = s('tom(5,16,<0 3>)').speed('<1.5 1.2 1.5 1>*5').gain(0.26).pan(0.65).room(0.15);
    const crash = s('<cr ~!15>').gain(0.4).room(0.25);
    const fill = s('<~!7 [~ ~ ~ sd*4] ~!7 [~ sd*2 sd*4 sd*4]>').gain(0.4).room(0.15);

    // Mostly one note, with the flat second at the end of the phrase.
    const pedal = n('<0!3 1 0!3 [0 -1]>');
    const bassOn = (root: any, steps = '[~ 0 0 <0 7>]*4') => n(steps).add(root).scale('e1:phrygian').s('sawtooth')
      .decay(0.12).sustain(0.4).release(0.025).clip(0.72)
      .hpf(65).lpf(1100).lpenv(1.6).lpd(0.08).lpq(5).distort(1).gain('[0.66 0.6 0.6 0.76]*4').orbit(2);
    const bass = bassOn(pedal);
    const bassChorus = bassOn(n('<0@2 5@2 3@2 1@2>'));
    // For the drops: an octave up, where a door speaker can play it.
    const bassMid = n('[~ 0 0 0]*4').add(n('<0@2 5@2 3@2 1@2>')).scale('e2:phrygian').s('square').decay(0.1).sustain(0.35).release(0.025).clip(0.68)
      .hpf(160).lpf(1000).lpenv(1.3).lpd(0.08).gain(0.5).orbit(2);

    const riff = n('<0 ~ 0 1 ~ 0 ~ 3 0 ~ 1 ~ 0>*16').scale('e3:phrygian').s('square')
      .decay(0.1).sustain(0.2).release(0.04).clip(0.7).lpq(9).lpenv(1.8).lpd(0.09).distort(0.5).hpf(200)
      .gain('[0.66 0.48 0.58 0.48]*4').delay(0.2).room(0.1).orbit(3);
    const siren = n('[0,2,4,7]').add(pedal).struct('~ ~ x ~ ~ x ~ ~ ~ ~ x ~ ~ ~ ~ ~').scale('e3:phrygian').s('supersaw')
      .unison(7).detune(0.5).decay(0.2).sustain(0.1).release(0.08).hpf(300).lpf(1500).lpenv(1.5).lpd(0.15).lpq(5)
      .gain(0.58).delay(0.3).room(0.2).orbit(4);

    // Edge: E minor, C, A minor, F, two bars each.
    const dark = n('<[0,2,4,7]@2 [0,2,5,7]@2 [0,3,5,7]@2 [1,3,5,8]@2>');
    const pad = dark.scale('e3:phrygian').s('supersaw').unison(5).detune(0.3).attack(0.2).decay(0.6).sustain(0.8).release(0.6).hpf(200).room(0.4).orbit(4);
    const gate = dark.scale('e3:phrygian').struct('x*16').s('supersaw').unison(5).detune(0.32)
      .decay(0.08).sustain(0.35).release(0.04).clip(0.6).hpf(260)
      .gain('[0.56 0.26 0.44 0.26 0.5 0.26 0.47 0.35]*2').room(0.18).orbit(4);
    const tune = n(`<[4@3 5@3 4@2] [2@4 4@4] [7@3 6@3 5@2] [4@2 5@6]
                     [5@3 7@3 5@2] [3@4 5@4] [8@3 7@3 5@2] [8@2 7@2 5@2 3@2]>`).scale('e4:phrygian');
    const lead = tune.s('supersaw').unison(7).detune(0.3).attack(0.005).decay(0.25).sustain(0.65).release(0.15).clip(0.92)
      .hpf(320).lpf(6000).distort(0.2).gain(0.85).delay(0.28).room(0.25).orbit(5);
    const cold = tune.s('square').attack(0.02).decay(0.3).sustain(0.5).release(0.35).lpf(2600).gain(0.36).delay(0.5).room(0.55).orbit(5);
    const climb = n('<0 2 4 7 9 7 4>*16').scale('e3:phrygian').s('sawtooth').decay(0.1).sustain(0.1).release(0.08)
      .lpenv(1.4).lpd(0.1).lpq(5).hpf(220).pan(rand.range(0.25, 0.75)).gain(0.42).delay(0.35).room(0.2).orbit(3);

    const roll = s('<sd*4!2 sd*8!3 sd*16!3>').gain(saw.range(0.1, 0.3).slow(8)).room(0.12);
    const riser = s('white/8').attack(bar * 7.6).release(0.1).lpf(500).lpenv(4.5).lpa(bar * 7.8).hpf(400).gain(0.25).orbit(6);
    const fall = s('<white ~!15>').clip(2).decay(2.2).sustain(0).lpf(500).lpenv(4).lpd(2).gain(0.24).orbit(6);

    const engine = stack(kick.mask('<0!4 1!4>'), riff.lpf(saw.rangex(400, 2000).slow(8)), hats.gain(0.18), s('<boom ~!7>').gain(0.6), fall);
    const grind = stack(kick, bass, hats, open.mask('<0!8 1!8>'), toms.mask('<0!4 1!12>'), riff.lpf(tri.rangex(500, 2400).slow(16)), crash, fill);
    const riffA = stack(kick, bass, hats, open, clap, ride.mask('<0!8 1!8>'), riff.lpf(saw.rangex(900, 4000).slow(16)), siren, crash, fill);
    const edge = stack(pad.lpf(sine.rangex(900, 3600).slow(16)).gain(0.42), cold, climb.lpf(saw.rangex(500, 3000).slow(16)), s('<boom ~!7>').gain(0.6), fall);
    const build = stack(kick.mask('<1!6 0!2>'), roll, riser, gate.lpf(saw.rangex(700, 6000).slow(8)).gain('[0.35 0.16 0.27 0.16 0.31 0.16 0.29 0.21]*2'), climb.lpf(saw.rangex(800, 4000).slow(8)).gain(0.26), lead.lpf(saw.rangex(800, 4500).slow(8)).gain(0.34));
    const drop = stack(kick, bassChorus, bassMid, hats, open, clap, ride, lead.mask('<0!8 1!8>'), gate.lpf(sine.rangex(2600, 7000).slow(16)), climb.lpf(3200).mask('<1!8 0!8>'), toms.mask('<1!8 0!8>'), crash, fall, fill);
    // Second time round: the riff creeps back under the pads, and the chorus has the tune from its first bar.
    const edge2 = stack(pad.lpf(sine.rangex(700, 3000).slow(16)).gain(0.4), riff.lpf(saw.rangex(300, 1800).slow(16)).gain(0.36), cold.mask('<0!8 1!8>'), toms.mask('<0!8 1!8>'), s('<boom ~!7>').gain(0.6), fall);
    const stabs = dark.add(n(7)).scale('e3:phrygian').struct('~ ~ x ~ ~ x ~ x ~ ~ x ~ ~ x ~ ~').s('supersaw').unison(5).detune(0.4)
      .decay(0.16).sustain(0.15).release(0.07).hpf(350).lpf(2200).lpenv(1.4).lpd(0.14).lpq(4).gain(0.4).delay(0.25).room(0.2).orbit(4);
    const fallDown = n('<11 9 7 4 9 7 2>*16').scale('e3:phrygian').s('sawtooth').decay(0.1).sustain(0.1).release(0.08)
      .lpf(3400).lpenv(1.2).lpd(0.1).lpq(5).hpf(240).pan(rand.range(0.25, 0.75)).gain(0.36).delay(0.35).room(0.2).orbit(3);
    const bassRun = bassOn(n('<0@2 5@2 3@2 1@2>'), '[~ 0 7 0]*4');
    const drop2 = stack(kick, bassRun, bassMid, hats, open, clap, ride, lead, stabs, gate.lpf(3600).mask('<0!16 1!16>'), fallDown, toms.mask('<0!8 1!8>'), crash, fall, fill);
    const outro = stack(kick.mask('<1!4 0!4>'), hats.mask('<1!6 0!2>'), riff.lpf(saw.rangex(2400, 350).slow(8)), crash);

    return [engine, grind, riffA, edge, build, drop, grind, edge2, build, drop2, outro];
  },
};
