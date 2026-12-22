/**
 * Light that the many small signs throw on the walls, pavements and steam round
 * them. Only a few "hero" signs are lamps of the lighting module; the rest are
 * added up here once, at load, into a map of the city seen from above. It is
 * not a fill light: where no sign shines, it is zero.
 */
import { ClampToEdgeWrapping, DataTexture, DataUtils, HalfFloatType, LinearFilter, NoColorSpace, RGBAFormat, Vector3 } from 'three/webgpu';
import type { Vec3 } from '../core/types';

export interface SignSource {
  position: Vec3;
  /** Unit normal of the lit face, horizontal. */
  facing: readonly [number, number];
  color: Vec3;
  /** Candela along the normal: luminance times area. */
  intensity: number;
}

const SIZE = 256;
/** Beyond this a sign lights nothing worth drawing, metres. */
const REACH = 26;

export interface SignLight {
  /** rgb = lux on a wall at the height of the signs, a = that height. */
  texture: DataTexture;
  /** World x, z of the corner and 1 / edge length. */
  frame: Vector3;
}

export function bakeSignLight(sources: readonly SignSource[]): SignLight {
  let x0 = Infinity;
  let x1 = -Infinity;
  let z0 = Infinity;
  let z1 = -Infinity;
  for (const s of sources) {
    x0 = Math.min(x0, s.position[0] - REACH);
    x1 = Math.max(x1, s.position[0] + REACH);
    z0 = Math.min(z0, s.position[2] - REACH);
    z1 = Math.max(z1, s.position[2] + REACH);
  }
  if (sources.length === 0) x0 = z0 = 0, x1 = z1 = 1;
  const edge = Math.max(x1 - x0, z1 - z0);
  const cell = edge / SIZE;
  const rgb = new Float32Array(SIZE * SIZE * 3);
  const height = new Float32Array(SIZE * SIZE);
  const weight = new Float32Array(SIZE * SIZE);
  for (const s of sources) {
    const [sx, sy, sz] = s.position;
    const reach = Math.ceil(REACH / cell);
    const ci = Math.floor((sx - x0) / cell);
    const cj = Math.floor((sz - z0) / cell);
    for (let j = Math.max(0, cj - reach); j <= Math.min(SIZE - 1, cj + reach); j++) {
      for (let i = Math.max(0, ci - reach); i <= Math.min(SIZE - 1, ci + reach); i++) {
        const dx = x0 + (i + 0.5) * cell - sx;
        const dz = z0 + (j + 0.5) * cell - sz;
        const d = Math.hypot(dx, dz);
        if (d >= REACH) continue;
        // Half a sphere in front of the face, and nothing behind it: the wall it hangs on is there.
        const front = Math.max(0, (dx * s.facing[0] + dz * s.facing[1]) / Math.max(d, 0.5));
        const fade = 1 - (d / REACH) ** 4;
        const lux = (s.intensity * front * fade * fade) / (d * d + 6 + cell * cell);
        const o = j * SIZE + i;
        for (let k = 0; k < 3; k++) rgb[o * 3 + k]! += s.color[k]! * lux;
        height[o]! += sy * lux;
        weight[o]! += lux;
      }
    }
  }
  const data = new Uint16Array(SIZE * SIZE * 4);
  for (let o = 0; o < SIZE * SIZE; o++) {
    for (let k = 0; k < 3; k++) data[o * 4 + k] = DataUtils.toHalfFloat(rgb[o * 3 + k]!);
    data[o * 4 + 3] = DataUtils.toHalfFloat(weight[o]! > 0 ? height[o]! / weight[o]! : 0);
  }
  const texture = new DataTexture(data, SIZE, SIZE, RGBAFormat, HalfFloatType);
  texture.name = 'light of the signs';
  texture.colorSpace = NoColorSpace;
  texture.wrapS = texture.wrapT = ClampToEdgeWrapping;
  texture.minFilter = texture.magFilter = LinearFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return { texture, frame: new Vector3(x0, z0, 1 / edge) };
}
