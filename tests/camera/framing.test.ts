import { describe, expect, it } from 'vitest';
import { CAMERA } from '../../src/camera';
import { measureFraming, restEye } from './measure-framing';

/**
 * The lead's framing targets, measured on the real cabin's own triangles. A
 * failure here means the cabin's shapes, DRIVER_EYE and the camera's pitch and
 * lens no longer fit together. Numbers: npx tsx tests/camera/measure-framing.ts
 */
describe('the driver can see the road', () => {
  for (const [name, widen] of [['at rest', 0], ['at full speed', CAMERA.mounts.head.speedWiden]] as const) {
    it(name, () => {
      const f = measureFraming({ eye: restEye('head'), pitch: CAMERA.mounts.head.pitch, fovX: CAMERA.mounts.head.fovX + widen });
      // The target is 22% on the road; the nose rising under power takes up to 2 of these.
      expect(f.road, 'road between dash and horizon').toBeGreaterThanOrEqual(0.24);
      expect(f.opening, 'windscreen opening').toBeGreaterThanOrEqual(0.5);
      expect(f.horizon, 'horizon from the top').toBeGreaterThan(0.38);
      expect(f.horizon, 'horizon from the top').toBeLessThan(0.43);
      expect(f.dialsVisible, 'upper halves of the dials').toBeGreaterThan(0.85);
      expect(f.mirrorVisible, 'inner mirror in frame').toBeGreaterThan(0.6);
    });
  }

  it('the dashcam sees much more road, under no part of the cabin', () => {
    const { pitch, fovX } = CAMERA.mounts.dash;
    const f = measureFraming({ eye: restEye('dash'), pitch, fovX });
    expect(f.top, 'nothing hangs into the picture').toBe(0);
    expect(f.road).toBeGreaterThan(0.3);
    expect(f.bottom, 'the bonnet or dash is in the picture').toBeLessThan(0.99);
  });
});
