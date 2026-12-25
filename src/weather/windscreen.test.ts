import { vec2 } from 'three/tsl';
import { describe, expect, it, vi } from 'vitest';
import type { OverlayInputs } from '../render/api';
import { Glare } from './glare';
import { DEFAULT_GLASS, Glass } from './glass';
import { LensWater } from './lens';
import { GlassWater } from './water';
import { createWindscreen, REACH } from './windscreen';

it('releases only the windscreen passes belonging to a discarded pipeline', () => {
  const glass = new Glass(DEFAULT_GLASS);
  const water = new GlassWater(glass.spec, glass.panes);
  const screen = createWindscreen(glass, water, new LensWater());
  const dispose = vi.spyOn(Glare.prototype, 'dispose');
  const update = vi.spyOn(Glare.prototype, 'update');
  const releases: (() => void)[] = [];
  // Building the overlay reads the output size. The rest of the inputs are used at shader compilation.
  const inputs = {
    u: { outputSize: vec2(1280, 720) },
    onDispose(release: () => void) { releases.push(release); },
  } as unknown as OverlayInputs;

  try {
    screen.overlay(inputs);
    screen.overlay(inputs);
    expect(releases).toHaveLength(2);
    expect(dispose).not.toHaveBeenCalled();

    releases[0]!();
    screen.update(1 / 60);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.contexts[0]).not.toBe(dispose.mock.contexts[0]);

    // The weather module can also shut down before the renderer.
    screen.dispose();
    releases[1]!();
    expect(dispose).toHaveBeenCalledTimes(2);
    expect(dispose.mock.contexts[1]).toBe(update.mock.contexts[0]);
  } finally {
    screen.dispose();
    water.dispose();
    vi.restoreAllMocks();
  }
});

describe('the short cuts of the windscreen pass', () => {
  /** What the shader adds to: the film where a wiper has just passed is never thinner than this. */
  const FILM = Math.fround(0.28);
  const bell = (x: number): number => Math.exp(-x * x);
  const smoothstep = (a: number, b: number, x: number): number => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };

  it('leave a wiper out only where its ridge along the arc is lost in the last bit of a 32-bit number', () => {
    const ridge = (tip: number): number => 1.5 * 0.45 * bell((tip - 0.001) / 0.0045);
    expect(Math.fround(FILM + ridge(-REACH.pastTip))).toBe(FILM);
    // The rags are at most 6 mm. Where they are left out, the ridge is lost with and without them.
    expect(Math.fround(FILM + ridge(REACH.raggedTip - 0.006))).toBe(FILM);
    // A few millimetres less and it would show.
    expect(Math.fround(FILM + ridge(-0.012))).not.toBe(FILM);
  });

  it('leave the rags of the arc out only where the swept glass is whole anyway', () => {
    expect(smoothstep(0, 0.011, REACH.raggedTip - 0.006)).toBe(1);
    const mostBow = 0.25 * 0.02 + 0.007 + 0.008;
    expect(smoothstep(0, 0.012, REACH.raggedEnd - mostBow)).toBe(1);
    expect(smoothstep(-0.004, 0.004, REACH.raggedEnd - mostBow)).toBe(1);
  });

  it('cover every strand of water a blade leaves or pushes, with room for the end of the rubber', () => {
    expect(REACH.pastTip).toBeGreaterThan(0.018);
    expect(REACH.ahead).toBeGreaterThan(0.06);
    for (const w of DEFAULT_GLASS.wipers) expect(smoothstep(-0.012, 0.012, -REACH.beforeInner / (w.outer - w.inner))).toBe(0);
  });

  it('leave out a line of a nick only where it is lost in the film', () => {
    expect(Math.fround(FILM + 10 * 1.5 * bell(REACH.nick - 0.5))).toBe(FILM);
  });
});
