/**
 * Parts of the synth that do several things at once, against the plain way of doing one after the other: the same
 * samples to the last bit.
 */
import { describe, expect, it } from 'vitest';
import { highpass, highpass2, lowpass, lowpass2, Reverb, saw, saws, Voice } from '../../src/music/engine.ts';

const SR = 48000;
let seed = 3;
const random = (): number => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
const noise = (n: number, level = 1): Float32Array => Float32Array.from({ length: n }, () => (random() * 2 - 1) * level);

it('two saws at once', () => {
  for (let turn = 0; turn < 40; turn++) {
    const [one, both] = [new Voice(), new Voice()];
    for (let j = 0; j < 2; j++) {
      one.ph[j] = both.ph[j] = random();
      one.ratio[j] = both.ratio[j] = 0.98 + 0.04 * random();
      one.gl[j] = both.gl[j] = random();
      one.gr[j] = both.gr[j] = random();
    }
    const freq = 40 * 2 ** (random() * 8);
    const from = turn % 3 === 0 ? 37 : 0;
    const [l, r] = [noise(128), noise(128)];
    const [l2, r2] = [l.slice(), r.slice()];
    saw(one, 0, freq, SR, l, r, from, 128);
    saw(one, 1, freq, SR, l, r, from, 128);
    saws(both, 0, freq, SR, l2, r2, from, 128);
    expect([l2, r2, both.ph]).toEqual([l, r, one.ph]);
  }
});

it.each([['low-pass', lowpass, lowpass2], ['high-pass', highpass, highpass2]] as const)('a %s on both sides at once', (_name, one, both) => {
  const [z, z2] = [new Float64Array(4), new Float64Array(4)];
  for (let turn = 0; turn < 40; turn++) {
    const [l, r] = [noise(128), noise(128)];
    const [l2, r2] = [l.slice(), r.slice()];
    const [g, k] = [0.01 + 2 * random(), 0.15 + 1.8 * random()];
    one(l, 5, 100, z, 0, g, k);
    one(r, 5, 100, z, 2, g, k);
    both(l2, r2, 5, 100, z2, 0, 2, g, k);
    expect([l2, r2, z2]).toEqual([l, r, z]);
  }
});

describe('the reverb', () => {
  /** Eight delay lines, a damper on each, and every line fed from all of them through a Hadamard matrix. */
  function plain(seconds: number) {
    const lengths = [29.7, 34.1, 38.9, 43.3, 47.9, 53.7, 59.3, 66.1].map((ms) => Math.round((ms / 1000) * SR));
    const lines = lengths.map((n) => new Float32Array(n));
    const feedback = lengths.map((n) => Math.pow(10, (-3 * n) / (SR * seconds)) / Math.sqrt(8));
    const damp = new Float64Array(8);
    const pre = new Float32Array(Math.round(0.018 * SR));
    let time = 0;
    let low = 0;
    return (l: number, r: number): [number, number] => {
      const late = pre[time % pre.length]!;
      pre[time % pre.length] = (l + r) * 0.5;
      low += (late - low) * 0.035;
      const x = late - low + 1e-18;
      const v = lines.map((line, j) => {
        damp[j]! += (line[time % line.length]! - damp[j]!) * 0.42;
        return damp[j]! * feedback[j]!;
      });
      const out: [number, number] = [v[0]! + v[2]! - v[4]! + v[6]!, v[1]! - v[3]! + v[5]! + v[7]!];
      for (let h = 1; h < 8; h *= 2) {
        for (let j = 0; j < 8; j++) {
          if (j & h) continue;
          const [a, b] = [v[j]!, v[j + h]!];
          v[j] = a + b;
          v[j + h] = a - b;
        }
      }
      lines.forEach((line, j) => (line[time % line.length] = v[j]! + (j & 1 ? -x : x)));
      time++;
      return out;
    };
  }

  it('is the same as eight lines worked out one by one', () => {
    const reverb = new Reverb(SR);
    reverb.setTime(2.4);
    const reference = plain(2.4);
    let wrong = 0;
    for (let block = 0; block < 150; block++) {
      const loud = block < 60 ? 0.8 : 0;
      const [l, r] = [noise(128, loud), noise(128, loud)];
      const [outL, outR] = [noise(128, 0.1), noise(128, 0.1)];
      const [wantL, wantR] = [outL.slice(), outR.slice()];
      for (let i = 0; i < 128; i++) {
        const [a, b] = reference(l[i]!, r[i]!);
        wantL[i]! += a;
        wantR[i]! += b;
      }
      reverb.process(l, r, outL, outR, 128);
      for (let i = 0; i < 128; i++) if (!Object.is(outL[i], wantL[i]) || !Object.is(outR[i], wantR[i])) wrong++;
    }
    expect(wrong).toBe(0);
  });
});
