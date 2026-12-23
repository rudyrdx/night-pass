/** An endless flat pad with the grip of the damp roads of the maps (their median). s = -z, d = x. */
import type { Track, Vec3 } from '../../../src/core/types.ts';

export const PAD_GRIP = 0.75;

const set = (v: Vec3, x: number, y: number, z: number): Vec3 => {
  v[0] = x;
  v[1] = y;
  v[2] = z;
  return v;
};

export function createPad(grip = PAD_GRIP): Track {
  return {
    id: 'pad', name: 'pad', length: 1e6, closed: false, gridS: 0, startS: 0, finishS: 1e6, sectorS: [], zones: [],
    sampleSurface(x, z, out) {
      out.height = 0;
      set(out.normal, 0, 1, 0);
      out.kind = 'asphalt';
      out.s = -z;
      out.d = x;
      out.grip = grip;
      out.wetness = 0.4;
      out.rollingResistance = 0.013;
      out.roughness = 0.2;
      out.onRoad = true;
      return out;
    },
    frameAt(s, out) {
      out.s = s;
      set(out.position, 0, 0, -s);
      set(out.tangent, 0, 0, -1);
      set(out.right, 1, 0, 0);
      set(out.up, 0, 1, 0);
      out.halfWidth = 5000;
      out.leftLimit = -5000;
      out.rightLimit = 5000;
      out.leftBarrier = out.rightBarrier = 'wall';
      out.curvature = out.grade = out.bank = 0;
      return out;
    },
    toWorld: (s, d, out) => set(out, d, 0, -s),
    buildGeometry: () => ({ meshes: [], props: [], lights: [] }),
  };
}
