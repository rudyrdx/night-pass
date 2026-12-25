/** Biquad sections (RBJ cookbook), direct form II transposed. */
export type BiquadKind = 'lowpass' | 'highpass' | 'bandpass' | 'peak' | 'lowshelf' | 'highshelf';

export class Biquad {
  b0 = 1;
  b1 = 0;
  b2 = 0;
  a1 = 0;
  a2 = 0;
  private z1 = 0;
  private z2 = 0;

  constructor(kind: BiquadKind, sampleRate: number, freq: number, q: number, gainDb = 0) {
    const w = (2 * Math.PI * freq) / sampleRate;
    const c = Math.cos(w);
    const alpha = Math.sin(w) / (2 * q);
    const A = Math.pow(10, gainDb / 40);
    let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
    switch (kind) {
      case 'lowpass':
        b1 = 1 - c; b0 = b2 = b1 / 2; a0 = 1 + alpha; a1 = -2 * c; a2 = 1 - alpha;
        break;
      case 'highpass':
        b0 = b2 = (1 + c) / 2; b1 = -(1 + c); a0 = 1 + alpha; a1 = -2 * c; a2 = 1 - alpha;
        break;
      case 'bandpass':
        b0 = alpha; b1 = 0; b2 = -alpha; a0 = 1 + alpha; a1 = -2 * c; a2 = 1 - alpha;
        break;
      case 'peak':
        b0 = 1 + alpha * A; b1 = -2 * c; b2 = 1 - alpha * A; a0 = 1 + alpha / A; a1 = -2 * c; a2 = 1 - alpha / A;
        break;
      case 'lowshelf': {
        const s = 2 * Math.sqrt(A) * alpha;
        b0 = A * (A + 1 - (A - 1) * c + s); b1 = 2 * A * (A - 1 - (A + 1) * c); b2 = A * (A + 1 - (A - 1) * c - s);
        a0 = A + 1 + (A - 1) * c + s; a1 = -2 * (A - 1 + (A + 1) * c); a2 = A + 1 + (A - 1) * c - s;
        break;
      }
      case 'highshelf': {
        const s = 2 * Math.sqrt(A) * alpha;
        b0 = A * (A + 1 + (A - 1) * c + s); b1 = -2 * A * (A - 1 + (A + 1) * c); b2 = A * (A + 1 + (A - 1) * c - s);
        a0 = A + 1 - (A - 1) * c + s; a1 = 2 * (A - 1 - (A + 1) * c); a2 = A + 1 - (A - 1) * c - s;
        break;
      }
    }
    this.b0 = b0 / a0;
    this.b1 = b1 / a0;
    this.b2 = b2 / a0;
    this.a1 = a1 / a0;
    this.a2 = a2 / a0;
  }

  step(x: number): number {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }

  /**
   * Four signals through a section each, in place: what `step` gives for every sample, to the bit. All four sections
   * must have the same coefficients. The processor works on them side by side, where one signal has to wait for itself.
   */
  static four(sections: readonly Biquad[], signals: readonly Float64Array[], n: number): void {
    const [p, q, r, s] = sections as [Biquad, Biquad, Biquad, Biquad];
    const [w, x, y, z] = signals as [Float64Array, Float64Array, Float64Array, Float64Array];
    const { b0, b1, b2, a1, a2 } = p;
    let p1 = p.z1, p2 = p.z2, q1 = q.z1, q2 = q.z2, r1 = r.z1, r2 = r.z2, s1 = s.z1, s2 = s.z2;
    for (let i = 0; i < n; i++) {
      const pi = w[i]!, qi = x[i]!, ri = y[i]!, si = z[i]!;
      const po = b0 * pi + p1, qo = b0 * qi + q1, ro = b0 * ri + r1, so = b0 * si + s1;
      p1 = b1 * pi - a1 * po + p2;
      q1 = b1 * qi - a1 * qo + q2;
      r1 = b1 * ri - a1 * ro + r2;
      s1 = b1 * si - a1 * so + s2;
      p2 = b2 * pi - a2 * po;
      q2 = b2 * qi - a2 * qo;
      r2 = b2 * ri - a2 * ro;
      s2 = b2 * si - a2 * so;
      w[i] = po;
      x[i] = qo;
      y[i] = ro;
      z[i] = so;
    }
    p.z1 = p1; p.z2 = p2; q.z1 = q1; q.z2 = q2; r.z1 = r1; r.z2 = r2; s.z1 = s1; s.z2 = s2;
  }

  /** Magnitude of the response at f, linear. */
  magnitude(f: number, sampleRate: number): number {
    const w = (2 * Math.PI * f) / sampleRate;
    const c1 = Math.cos(w), s1 = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
    const nr = this.b0 + this.b1 * c1 + this.b2 * c2, ni = -(this.b1 * s1 + this.b2 * s2);
    const dr = 1 + this.a1 * c1 + this.a2 * c2, di = -(this.a1 * s1 + this.a2 * s2);
    return Math.sqrt((nr * nr + ni * ni) / (dr * dr + di * di));
  }
}
