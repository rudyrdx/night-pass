// A flat, featureless test pad that satisfies the Track contract.
// Owner: handling director (T4). Used only by tools/handling.
//
// World: the pad is the plane y = 0. Travel direction is world -Z, so
// s = -z and d = +x (right of travel).
import type {
  SurfaceKind,
  SurfaceSample,
  Track,
  TrackFrame,
  TrackGeometry,
  Vec3,
} from '../../src/core/types';

export interface PadOptions {
  grip?: number;
  kind?: SurfaceKind;
  wetness?: number;
  rollingResistance?: number;
  roughness?: number;
  /** Optional solid limits (d). Default: none within 100 km. */
  leftLimit?: number;
  rightLimit?: number;
  /** Optional constant grade (rise over run along travel). */
  grade?: number;
  /** Optional grip override by position. */
  gripAt?: (x: number, z: number) => number;
}

export function createPad(opts: PadOptions = {}): Track {
  const grip = opts.grip ?? 1;
  const kind = opts.kind ?? 'asphalt';
  const wetness = opts.wetness ?? (grip < 0.95 ? 0.5 : 0);
  const rr = opts.rollingResistance ?? 0.013;
  const roughness = opts.roughness ?? 0.2;
  const left = opts.leftLimit ?? -1e5;
  const right = opts.rightLimit ?? 1e5;
  const grade = opts.grade ?? 0;
  const gl = Math.hypot(1, grade);
  const ny = 1 / gl;
  const nz = grade / gl; // surface rises toward -Z, so the normal leans toward +Z

  const track: Track = {
    id: 'pad',
    name: 'Flat test pad',
    length: 1e6,
    closed: false,
    gridS: 0,
    startS: 0,
    finishS: 1e6,
    sectorS: [],
    zones: [],
    sampleSurface(x: number, z: number, out: SurfaceSample): SurfaceSample {
      out.height = -z * grade;
      out.normal[0] = 0;
      out.normal[1] = ny;
      out.normal[2] = nz;
      out.kind = kind;
      out.wetness = wetness;
      out.grip = opts.gripAt ? opts.gripAt(x, z) : grip;
      out.rollingResistance = rr;
      out.roughness = roughness;
      out.s = -z;
      out.d = x;
      out.onRoad = true;
      return out;
    },
    frameAt(s: number, out: TrackFrame): TrackFrame {
      out.s = s;
      out.position[0] = 0;
      out.position[1] = s * grade;
      out.position[2] = -s;
      out.tangent[0] = 0;
      out.tangent[1] = grade / gl;
      out.tangent[2] = -1 / gl;
      out.right[0] = 1;
      out.right[1] = 0;
      out.right[2] = 0;
      out.up[0] = 0;
      out.up[1] = ny;
      out.up[2] = nz;
      out.halfWidth = 1e5;
      out.leftLimit = left;
      out.rightLimit = right;
      out.leftBarrier = left > -1e4 ? 'wall' : 'none';
      out.rightBarrier = right < 1e4 ? 'wall' : 'none';
      out.curvature = 0;
      out.grade = grade;
      out.bank = 0;
      return out;
    },
    toWorld(s: number, d: number, out: Vec3): Vec3 {
      out[0] = d;
      out[1] = s * grade;
      out[2] = -s;
      return out;
    },
    buildGeometry(): TrackGeometry {
      return { meshes: [], props: [], lights: [] };
    },
  };
  return track;
}
