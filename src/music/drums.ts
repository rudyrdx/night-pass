/** Every drum is synthesised here from oscillators and noise. No samples, nothing to license. */
import type { DrumBuffer, DrumKit } from './song.ts';

const TAU = Math.PI * 2;

export function rng(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Mode = 'lp' | 'hp' | 'bp';

/** State-variable filter over a whole buffer (trapezoidal integration). */
function filter(x: Float32Array, sr: number, mode: Mode, hz: number, q = 0.707): Float32Array {
  const g = Math.tan((Math.PI * Math.min(hz, sr * 0.45)) / sr);
  const k = 1 / q;
  const a1 = 1 / (1 + g * (g + k));
  const a2 = g * a1;
  const a3 = g * a2;
  let s1 = 0;
  let s2 = 0;
  const y = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) {
    const v3 = x[i] - s2;
    const v1 = a1 * s1 + a2 * v3;
    const v2 = s2 + a2 * s1 + a3 * v3;
    s1 = 2 * v1 - s1;
    s2 = 2 * v2 - s2;
    y[i] = mode === 'lp' ? v2 : mode === 'bp' ? v1 * k : x[i] - k * v1 - v2;
  }
  return y;
}

export function makeDrums(sr: number): DrumKit {
  const buf = (seconds: number, f: (t: number, i: number) => number) => {
    const b = new Float32Array(Math.ceil(seconds * sr));
    for (let i = 0; i < b.length; i++) b[i] = f(i / sr, i);
    return b;
  };
  const noise = (seconds: number, seed: number) => {
    const r = rng(seed);
    return buf(seconds, () => r() * 2 - 1);
  };
  const mix = (...parts: [Float32Array, number][]) => {
    const b = new Float32Array(Math.max(...parts.map(([p]) => p.length)));
    for (const [p, g] of parts) for (let i = 0; i < p.length; i++) b[i] += p[i] * g;
    return b;
  };
  const shape = (x: Float32Array, env: (t: number) => number) => {
    for (let i = 0; i < x.length; i++) x[i] *= env(i / sr);
    return x;
  };
  /** Fade the last 5 ms to zero and scale to a common peak. */
  const finish = (l: Float32Array, r = l, peak = 0.9): DrumBuffer => {
    let m = 1e-9;
    const chans = l === r ? [l] : [l, r];
    for (const c of chans) for (const v of c) m = Math.max(m, Math.abs(v));
    const fade = Math.floor(sr * 0.005);
    for (const c of chans) {
      for (let i = 0; i < c.length; i++) c[i] *= (peak / m) * Math.min(1, (c.length - 1 - i) / fade);
    }
    return { l, r };
  };
  /** Six clashing square waves: the classic recipe for cymbal metal. */
  const metal = (seconds: number, scale: number) => {
    const f = [205.3, 304.4, 369.6, 522.7, 540, 800].map((x) => x * scale);
    return buf(seconds, (t) => {
      let v = 0;
      for (const x of f) v += (t * x) % 1 < 0.5 ? 1 : -1;
      return v / 6;
    });
  };

  const kick = (end: number, sweep: number, hold: number, decay: number, drive: number, knock: number, click: number, seed: number) => {
    let ph = 0;
    const seconds = hold + decay * 5;
    const body = buf(seconds, (t) => {
      const f = end + sweep * Math.exp(-t / 0.038) + 1100 * Math.exp(-t / 0.0045);
      ph += f / sr;
      const env = t < hold ? 1 : Math.exp(-(t - hold) / decay);
      return (Math.tanh(drive * Math.sin(TAU * ph)) / Math.tanh(drive)) * env;
    });
    // Mid "knock": what is left of a kick on a small door speaker.
    const kn = buf(0.14, (t) => Math.sin(TAU * (178 * t + 1.1 * (1 - Math.exp(-t / 0.012)))) * Math.exp(-t / 0.032));
    const ck = shape(filter(noise(0.02, seed), sr, 'bp', 3200, 0.8), (t) => Math.exp(-t / 0.0028));
    return finish(mix([body, 1], [kn, knock], [ck, click]));
  };

  const clap = (seed: number) => {
    const x = filter(filter(noise(0.38, seed), sr, 'bp', 1500, 0.9), sr, 'hp', 700);
    return shape(x, (t) => {
      let e = 0;
      for (const at of [0, 0.011, 0.022]) if (t >= at) e = Math.max(e, Math.exp(-(t - at) / 0.0045));
      if (t >= 0.031) e = Math.max(e, 0.75 * Math.exp(-(t - 0.031) / 0.062));
      return e;
    });
  };
  const hat = (seconds: number, decay: number, seed: number) =>
    shape(mix([filter(metal(seconds, 1.65), sr, 'hp', 6800, 1), 0.8], [filter(noise(seconds, seed), sr, 'hp', 6200), 0.45]), (t) => Math.min(1, t / 0.0006) * Math.exp(-t / decay));
  const crash = (seed: number) =>
    shape(mix([filter(metal(2.4, 1.31), sr, 'hp', 3800, 0.8), 0.45], [filter(noise(2.4, seed), sr, 'hp', 3200), 0.7]), (t) => Math.min(1, t / 0.002) * (0.55 * Math.exp(-t / 0.13) + 0.45 * Math.exp(-t / 0.62)));
  const snare = (seed: number) => {
    let ph = 0;
    const tone = buf(0.2, (t) => {
      ph += (182 + 130 * Math.exp(-t / 0.012)) / sr;
      return Math.sin(TAU * ph) * Math.exp(-t / 0.055);
    });
    const nz = shape(filter(filter(noise(0.32, seed), sr, 'bp', 3300, 0.6), sr, 'hp', 900), (t) => Math.exp(-t / 0.075));
    return mix([tone, 0.75], [nz, 1.1]);
  };
  const ride = (seed: number) =>
    shape(mix([filter(metal(0.7, 2.05), sr, 'hp', 5200, 1.2), 0.9], [filter(noise(0.7, seed), sr, 'hp', 7500), 0.25], [buf(0.7, (t) => Math.sin(TAU * 3140 * t) + Math.sin(TAU * 4710 * t)), 0.06]), (t) => Math.min(1, t / 0.0008) * (0.6 * Math.exp(-t / 0.03) + 0.4 * Math.exp(-t / 0.2)));

  /**
   * The eighties trick: a drum in a big room whose reverb is cut off short. The
   * tail is noise, different left and right, that holds its level and then shuts.
   */
  const gated = (dry: Float32Array, tail: number, hold: number, lo: number, hi: number, seed: number): DrumBuffer => {
    const side = (n: number) => {
      const room = filter(filter(noise(hold + 0.09, seed + n), sr, 'hp', lo), sr, 'lp', hi);
      shape(room, (t) => Math.min(1, t / 0.012) * Math.exp(-t / 0.42) * (t < hold ? 1 : Math.exp(-(t - hold) / 0.012)));
      // Rounded off like a hot tape, so the hit is loud without a spike for the limiter to chase.
      return mix([dry, 1], [room, tail]).map((v) => Math.tanh(1.5 * v));
    };
    return finish(side(0), side(1));
  };
  let gatePh = 0;
  const bigSnare = mix(
    [buf(0.3, (t) => {
      gatePh += (178 + 150 * Math.exp(-t / 0.014)) / sr;
      return Math.tanh(1.7 * Math.sin(TAU * gatePh)) * Math.exp(-t / 0.075);
    }), 0.9],
    [shape(filter(noise(0.2, 71), sr, 'bp', 2400, 0.55), (t) => Math.exp(-t / 0.045)), 1.2],
  );
  let bigPh = 0;
  const bigTom = mix(
    [buf(0.42, (t) => {
      bigPh += (138 + 90 * Math.exp(-t / 0.045)) / sr;
      return Math.tanh(2 * Math.sin(TAU * bigPh)) * Math.exp(-t / 0.13);
    }), 1],
    [shape(filter(noise(0.03, 73), sr, 'bp', 2800, 0.7), (t) => Math.exp(-t / 0.006)), 0.6],
  );

  let tomPh = 0;
  let boomPh = 0;
  return {
    bd: kick(50, 120, 0.055, 0.075, 1.9, 0.6, 0.5, 1),
    bdhard: kick(49, 170, 0.075, 0.07, 3.6, 0.66, 0.75, 2),
    bdsoft: kick(54, 85, 0.03, 0.062, 1.4, 0.5, 0.35, 3),
    // Tighter than the club kicks and mostly knock, for small speakers.
    bd80: kick(60, 95, 0.03, 0.055, 2.4, 0.85, 0.6, 4),
    sd: finish(snare(11), snare(12)),
    sdgate: gated(bigSnare, 0.62, 0.23, 320, 5200, 81),
    tomgate: gated(bigTom, 0.24, 0.26, 180, 2600, 85),
    cp: finish(clap(21), clap(22)),
    hh: finish(hat(0.12, 0.022, 31), hat(0.12, 0.022, 32)),
    oh: finish(hat(0.5, 0.095, 33), hat(0.5, 0.095, 34)),
    rd: finish(ride(41), ride(42)),
    rim: finish(filter(buf(0.09, (t) => (Math.sin(TAU * 1680 * t) + 0.7 * Math.sin(TAU * 512 * t)) * Math.exp(-t / 0.011)), sr, 'hp', 380)),
    sh: finish(shape(filter(noise(0.12, 51), sr, 'bp', 7600, 0.9), (t) => Math.min(1, t / 0.012) * Math.exp(-t / 0.024)), shape(filter(noise(0.12, 52), sr, 'bp', 7600, 0.9), (t) => Math.min(1, t / 0.012) * Math.exp(-t / 0.024))),
    cr: finish(crash(61), crash(62)),
    tom: finish(buf(0.42, (t) => {
      tomPh += (112 + 95 * Math.exp(-t / 0.04)) / sr;
      return Math.tanh(1.6 * Math.sin(TAU * tomPh)) * Math.exp(-t / 0.1);
    })),
    boom: finish(buf(2.2, (t) => {
      boomPh += (41 + 70 * Math.exp(-t / 0.09)) / sr;
      return Math.tanh(2.4 * Math.sin(TAU * boomPh)) * Math.exp(-t / 0.55);
    })),
  };
}
