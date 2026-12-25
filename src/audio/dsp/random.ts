/** Small seeded generator: renders must be repeatable, and Math.random is not. */
export class Rng {
  private s: number;
  constructor(seed = 0x9e3779b9) {
    this.s = seed >>> 0 || 1;
  }
  /** 0 <= x < 1 */
  next(): number {
    let x = this.s;
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    this.s = x;
    return x / 4294967296;
  }
  /** The next `n` numbers of `next()`. */
  fill(out: Float64Array, n: number): void {
    let x = this.s;
    for (let i = 0; i < n; i++) {
      x ^= x << 13;
      x ^= x >>> 17;
      x ^= x << 5;
      out[i] = (x >>> 0) / 4294967296;
    }
    this.s = x >>> 0;
  }
  range(a: number, b: number): number {
    return a + (b - a) * this.next();
  }
}
