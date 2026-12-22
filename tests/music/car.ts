/** What is left of the music in the car: the door speaker and camera microphone of audio-design.md, and BS.1770 loudness. */
type Biquad = [b0: number, b1: number, b2: number, a1: number, a2: number];

const SR = 48000;
const cookbook = (kind: 'hp' | 'lp' | 'peak', hz: number, q: number, db = 0): Biquad => {
  const w = (2 * Math.PI * hz) / SR;
  const c = Math.cos(w);
  const al = Math.sin(w) / (2 * q);
  const A = Math.pow(10, db / 40);
  if (kind === 'peak') return [1 + al * A, -2 * c, 1 - al * A, -2 * c, 1 - al / A].map((x) => x / (1 + al / A)) as Biquad;
  const s = kind === 'hp' ? 1 + c : 1 - c;
  return [s / 2, kind === 'hp' ? -s : s, s / 2, -2 * c, 1 - al].map((x) => x / (1 + al)) as Biquad;
};
const DOOR: Biquad[] = [cookbook('hp', 120, 0.707), cookbook('peak', 190, 1.6, 4), cookbook('peak', 1300, 1, 3), cookbook('lp', 7000, 0.707), cookbook('hp', 120, 0.707)];
const EAR: Biquad[] = [
  [1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585],
  [1, -2, 1, -1.99004745483398, 0.99007225036621],
];

function filter(x: Float32Array, stages: Biquad[]): Float32Array {
  let y = x;
  for (const [b0, b1, b2, a1, a2] of stages) {
    const out = new Float32Array(y.length);
    let s1 = 0;
    let s2 = 0;
    for (let i = 0; i < y.length; i++) {
      const v = b0 * y[i] + s1;
      s1 = b1 * y[i] - a1 * v + s2;
      s2 = b2 * y[i] - a2 * v;
      out[i] = v;
    }
    y = out;
  }
  return y;
}

/** Loudness in LUFS without gating, of the clean signal or of what the car lets through. */
export function loudness(l: Float32Array, r: Float32Array, where: 'clean' | 'car'): number {
  const stages = where === 'car' ? [...DOOR, ...EAR] : EAR;
  let e = 0;
  for (const c of [l, r]) for (const v of filter(c, stages)) e += (v * v) / l.length;
  return -0.691 + 10 * Math.log10(e + 1e-12);
}
