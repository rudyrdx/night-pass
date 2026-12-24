import { vec2 } from 'three/tsl';
import { expect, it, vi } from 'vitest';
import type { OverlayInputs } from '../render/api';
import { Glare } from './glare';
import { DEFAULT_GLASS, Glass } from './glass';
import { LensWater } from './lens';
import { GlassWater } from './water';
import { createWindscreen } from './windscreen';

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
