import { describe, expect, it } from 'vitest';
import { ROW } from './blades';
import { DEFAULT_GLASS, Glass } from './glass';
import { GlassWater, type WaterInput } from './water';

const FPS = 72;
/** One sweep out and back, seconds: the game's fast setting. */
const SWEEP = 0.92;

function rig() {
  const glass = new Glass(DEFAULT_GLASS);
  const water = new GlassWater(glass.spec, glass.panes);
  let phase = 0;
  const input: WaterInput = { dt: 1 / FPS, rain: 1, speed: 0, sideways: 0, lateral: 0, wiper: 0, wetLeft: 0, wetRight: 0, closeA: NaN, closeB: NaN };
  return {
    water,
    input,
    /** Runs until the blades reach this share of a sweep (0..1; 0.5 = far end), `sweeps` whole sweeps later. */
    to(share: number, sweeps = 0): void {
      const step = 1 / FPS / SWEEP;
      const end = Math.floor(phase) + sweeps + share + (share <= phase % 1 ? 1 : 0);
      while (phase < end - 1e-9) {
        phase = Math.min(end, phase + step);
        input.wiper = 0.5 - 0.5 * Math.cos(2 * Math.PI * phase);
        water.update(input);
      }
    },
  };
}

describe('water pushed by the wipers', () => {
  it('gathers in front of the blade, more towards the tip and more in heavier rain', () => {
    const ridge = (rain: number): number => {
      const { water, input, to } = rig();
      input.rain = rain;
      to(0.4, 3);
      const { blades } = water;
      expect(blades.direction).toBe(1);
      expect(blades.part(ROW.ridge, 0.5, 1)).toBeGreaterThan(blades.part(ROW.ridge, 0, 0.5));
      return blades.total(ROW.ridge);
    };
    const light = ridge(0.2);
    expect(light).toBeGreaterThan(50);
    expect(ridge(1)).toBeGreaterThan(2 * light);
  });

  it('is left where the blade turns round, and is gone before long', () => {
    const { water, input, to } = rig();
    to(0.48, 3);
    const pushed = water.blades.total(ROW.ridge);
    to(0.52);
    // Two frames past the end: the line holds nearly all of it and the blade starts clean.
    expect(water.blades.total(ROW.end)).toBeGreaterThan(pushed * 0.7);
    expect(water.blades.total(ROW.ridge)).toBeLessThan(pushed * 0.1);
    input.rain = 0;
    for (let i = 0; i < 4.5 * FPS; i++) water.update(input);
    expect(water.blades.total(ROW.end)).toBe(0);
  });

  it('spills over the tip into a rim along the arc', () => {
    const { water, to } = rig();
    to(0.5, 3);
    expect(water.blades.total(ROW.rim)).toBeGreaterThan(50);
  });

  it('takes a sheet of puddle water along', () => {
    const plain = rig();
    plain.to(0.05, 3);
    plain.to(0.4);
    const hit = rig();
    hit.to(0.05, 3);
    hit.water.splash(1, 1);
    hit.to(0.4);
    expect(hit.water.blades.total(ROW.ridge)).toBeGreaterThan(1.5 * plain.water.blades.total(ROW.ridge));
  });
});

describe('beads on the glass', () => {
  it('join when they touch, without losing water', () => {
    const { water } = rig();
    const w = water as unknown as { bead(p: number, a: number, b: number, r: number): void; br: Float32Array };
    w.bead(0, 0, 0.6, 1.1);
    w.bead(0, 0.05, 0.6, 1.1);
    expect(water.resting).toBe(2);
    w.bead(0, 0.0015, 0.6, 1);
    expect(water.resting).toBe(2);
    expect(Math.max(...w.br)).toBeCloseTo(Math.cbrt(1.1 ** 3 + 1), 4);
  });

  it('stay within their limits through long rain, slides, pauses and odd frame rates', () => {
    for (const fps of [25, 60, 144]) {
      const { water, input } = rig();
      water.soak();
      let t = 0;
      // Checked once at the end: an expect() per frame would take longer than the water.
      let stamps = 0;
      let widest = 0;
      let broken = 0;
      for (let i = 0; i < 25 * fps; i++) {
        const paused = i % 400 > 390;
        input.dt = paused ? (i % 2 ? 0 : 1e-3) : 1 / fps;
        t += paused ? 0 : input.dt;
        input.speed = 20 + 20 * Math.sin(t * 0.4);
        input.sideways = 8 * Math.sin(t);
        input.lateral = 9 * Math.sin(t * 0.8);
        input.wiper = 0.5 - 0.5 * Math.cos((2 * Math.PI * t) / SWEEP);
        water.update(input);
        stamps = Math.max(stamps, water.stamps);
        for (let row = 0; row < 8; row++) {
          if (!Number.isFinite(water.blades.total(row))) broken++;
          widest = Math.max(widest, water.blades.widest(row));
        }
      }
      expect(stamps).toBeLessThan(3072);
      expect(broken).toBe(0);
      expect(widest).toBeLessThan(27);
      expect(water.resting).toBeGreaterThan(200);
    }
  });

  it('do not change while the game stands still', () => {
    const { water, input, to } = rig();
    to(0.3, 2);
    const before = water.blades.total(ROW.ridge);
    input.dt = 0;
    for (let i = 0; i < 50; i++) water.update(input);
    expect(water.blades.total(ROW.ridge)).toBe(before);
    expect(water.blades.direction).toBe(1);
  });

  it('are wiped off the swept glass within two seconds of standing in the rain', () => {
    const { water, input } = rig();
    water.soak();
    const { bx, by, br } = water as unknown as { bx: Float32Array; by: Float32Array; br: Float32Array };
    /** Share of the swept glass under beads of 2 mm and more. */
    const covered = (): number => {
      let area = 0;
      const w = DEFAULT_GLASS.wipers[0];
      br.forEach((r, k) => {
        const d = Math.hypot(bx[k]! - w.pivot[0], by[k]! - w.pivot[1]);
        if (r > 0 && d > w.inner && d < w.outer && bx[k]! > w.pivot[0] + 0.02) area += Math.PI * r * r * 1e-6;
      });
      return area / ((w.outer ** 2 - w.inner ** 2) * 0.75);
    };
    for (let i = 0; i < 30; i++) water.update(input);
    const soaked = covered();
    let worst = 0;
    for (let i = 0; i < 4 * FPS; i++) {
      input.wiper = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FPS / SWEEP);
      water.update(input);
      if (i > 2 * FPS) worst = Math.max(worst, covered());
    }
    expect(worst).toBeLessThan(soaked / 3);
  });
});

describe('the texture that says how long ago the blades passed', () => {
  it('goes to the card only while something in it changes', () => {
    const { water, input, to } = rig();
    water.update(input);
    const start = water.age.version;
    expect(start).toBeGreaterThan(0); // Never sent, a texture stays empty.
    to(0.4, 1);
    expect(water.age.version).toBeGreaterThan(start + 50);
    // Parked, and long enough for every age to have reached its limit.
    input.wiper = 0;
    for (let i = 0; i < 70 * FPS; i++) water.update(input);
    const still = water.age.version;
    for (let i = 0; i < FPS; i++) water.update(input);
    expect(water.age.version).toBe(still);
  });
});
