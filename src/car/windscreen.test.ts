import { describe, expect, it } from 'vitest';
import { DASHCAM_MOUNT, DRIVER_EYE } from './layout';
import { buildWindscreen } from './parts';

describe('the windscreen from inside', () => {
  it('is one sheet, seen from one side: its reflection needs only one draw', () => {
    const glass = buildWindscreen();
    const at = glass.getAttribute('position');
    const index = glass.index!;
    const corner = (i: number): [number, number, number] => [at.getX(i), at.getY(i), at.getZ(i)];
    /** Six times the volume between the eye and a triangle: its sign says which face the eye sees. */
    const side = (eye: readonly number[], t: number): number => {
      const [a, b, c] = [0, 1, 2].map((k) => corner(index.getX(t * 3 + k)).map((x, i) => x - eye[i]!)) as [number[], number[], number[]];
      return a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) - a[1]! * (b[0]! * c[2]! - b[2]! * c[0]!) + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!);
    };
    // The head leans and shakes, the dash camera hardly moves.
    for (const [mount, reach] of [[DRIVER_EYE, 0.15], [DASHCAM_MOUNT, 0.03]] as const) {
      for (const dx of [-reach, 0, reach]) for (const dy of [-reach / 2, 0, reach / 2]) for (const dz of [-reach, 0, reach]) {
        const eye = [mount[0] + dx, mount[1] + dy, mount[2] + dz];
        const seen = new Set(Array.from({ length: index.count / 3 }, (_, t) => Math.sign(side(eye, t))));
        expect(seen.size).toBe(1);
      }
    }
  });
});
