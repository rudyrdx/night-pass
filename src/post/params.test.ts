import { describe, expect, it } from 'vitest';
import { neutralFrame } from '../render/neutralFrame';
import { blurFrames, defaultParams, tapeParams, type BodycamParams } from './params';
import { PostUniforms } from './uniforms';

/** What the camera module sends: its exposure of 1/72 s as a share of the frame interval. */
const shutterAt = (fps: number): number => Math.min(1, fps / 72);

describe('length of the motion blur', () => {
  it('covers the same time at every frame rate', () => {
    for (const fps of [20, 30, 36, 50, 60, 72, 100, 144]) {
      const seconds = blurFrames(shutterAt(fps), 1 / fps, 1 / 60) / fps;
      expect(seconds, `${fps} frames a second`).toBeCloseTo(1 / 60, 5);
    }
  });

  it('gets shorter when the camera closes its shutter', () => {
    expect(blurFrames(0.5, 1 / 72, 1 / 60)).toBeCloseTo(blurFrames(1, 1 / 72, 1 / 60) / 2, 5);
  });
});

it('look = 1 only changes parameters that exist', () => {
  const clean = defaultParams();
  for (const k of Object.keys(tapeParams())) expect(clean).toHaveProperty(k);
});

describe('milk on the glass and white balance', () => {
  const at = (set: Partial<BodycamParams>) => {
    const u = new PostUniforms({ ...defaultParams(), ...set }, tapeParams());
    u.sync(neutralFrame());
    return u.p;
  };

  it('are on in the default picture', () => {
    const p = at({});
    expect(p.cabinBlack.value).toBeLessThan(p.tapeBlack.value);
    expect(p.whiteBalance.value).toBeGreaterThan(0);
  });

  it('are absent from the clean picture, whatever the switches say', () => {
    for (const on of [0, 1]) {
      const p = at({ look: 0, glassHazeOn: on, whiteBalanceOn: on });
      for (const k of ['tapeBlack', 'cabinBlack', 'cabinClear', 'hazeUneven', 'whiteBalance', 'clipFade'] as const) expect(p[k].value, k).toBe(0);
    }
  });

  it('can be switched off one by one', () => {
    const milk = at({ glassHazeOn: 0 });
    expect(milk.cabinBlack.value).toBe(milk.tapeBlack.value);
    expect(milk.cabinClear.value + milk.hazeUneven.value).toBe(0);
    expect(milk.whiteBalance.value).toBeGreaterThan(0);
    const colour = at({ whiteBalanceOn: 0 });
    expect(colour.whiteBalance.value + colour.clipFade.value).toBe(0);
    expect(colour.cabinBlack.value).toBeLessThan(colour.tapeBlack.value);
  });
});
