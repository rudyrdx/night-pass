/**
 * Which rooms are lit, and how: one texel per window, in cd/m2. A texture and
 * not a hash in the shader, because its mip levels average the rooms correctly:
 * far down a street a facade turns into a dim, even shimmer of light instead of
 * a sparkling grid.
 *
 * Four bands of 64 columns (the first half of a band repeats at a building's
 * random offset): two for flats, two for offices, sparse and busy.
 */
import { DataTexture, DataUtils, HalfFloatType, LinearFilter, LinearMipmapLinearFilter, NoColorSpace, RepeatWrapping, RGBAFormat } from 'three/webgpu';
import type { Vec3 } from '../core/types';
import { rng } from './noise';
import { COLOURS } from './palette';

export const BANDS = 4;
export const BAND_COLUMNS = 128;
export const ROOM_COLUMNS = BANDS * BAND_COLUMNS;
export const ROOM_ROWS = 256;

/** Tungsten, warm LED, candle-dim: homes are never all one white. */
const WARM: Vec3[] = [[1.45, 0.92, 0.38], [1.29, 0.96, 0.56], [1.66, 0.86, 0.24], [1.12, 0.98, 0.78]];
const COOL: Vec3[] = [[0.89, 1.01, 1.24], [0.82, 1.05, 1.05], [0.97, 1.01, 1.02]];
const ODD: Vec3[] = [[...COLOURS.magenta], [...COLOURS.blue], [...COLOURS.violet], [...COLOURS.green], [...COLOURS.red]];

export function createRoomTexture(seed = 19): DataTexture {
  const r = rng(seed);
  const pick = (list: Vec3[]): Vec3 => list[Math.floor(r() * list.length)]!;
  const data = new Uint16Array(ROOM_COLUMNS * ROOM_ROWS * 4);
  const put = (x: number, y: number, c: Vec3, level: number): void => {
    const i = (y * ROOM_COLUMNS + x) * 4;
    for (let k = 0; k < 3; k++) data[i + k] = DataUtils.toHalfFloat(c[k]! * level);
    data[i + 3] = DataUtils.toHalfFloat(1);
  };
  /** Most rooms are dim, a few are bright. */
  const level = (): number => 6 + 40 * Math.pow(r(), 2.2);

  for (let band = 0; band < BANDS; band++) {
    const x0 = band * BAND_COLUMNS;
    if (band < 2) {
      // Flats: lone windows and pairs (one home), denser patches, a stairwell now and then.
      const share = band === 0 ? 0.15 : 0.27;
      for (let y = 0; y < ROOM_ROWS; y++) {
        for (let x = 0; x < BAND_COLUMNS; ) {
          const patch = 0.35 + 1.3 * Math.max(0, Math.sin(x * 0.19 + band * 3) * Math.sin(y * 0.13 + 1.7) + 0.5);
          if (r() > share * patch * 0.75) {
            x++;
            continue;
          }
          const wide = r() < 0.4 ? 2 : 1;
          const kind = r();
          const c = kind < 0.72 ? pick(WARM) : kind < 0.94 ? pick(COOL) : pick(ODD);
          const l = level() * (kind > 0.94 ? 0.55 : 1);
          for (let k = 0; k < wide && x < BAND_COLUMNS; k++, x++) put(x0 + x, y, c, l * (0.75 + r() * 0.35));
          x++;
        }
      }
      for (let k = 0; k < 5; k++) {
        const x = Math.floor(r() * BAND_COLUMNS);
        for (let y = 0; y < ROOM_ROWS; y++) if (r() < 0.8) put(x0 + x, y, COOL[1]!, 5 + r() * 2);
      }
    } else {
      // Offices: whole stretches of one floor under the same tubes, the rest dark.
      const lit = band === 2 ? 0.17 : 0.34;
      for (let y = 0; y < ROOM_ROWS; y++) {
        for (let x = 0; x < BAND_COLUMNS; x++) if (r() < 0.012) put(x0 + x, y, pick(COOL), level() * 0.8);
        if (r() > lit) continue;
        const c = r() < 0.8 ? pick(COOL) : WARM[3]!;
        const l = 12 + r() * 26;
        let x = Math.floor(r() * 30);
        while (x < BAND_COLUMNS) {
          const run = 4 + Math.floor(r() * 26);
          for (let k = 0; k < run && x < BAND_COLUMNS; k++, x++) if (r() > 0.07) put(x0 + x, y, c, l * (0.85 + r() * 0.2));
          x += 2 + Math.floor(r() * 34);
        }
      }
    }
  }
  const t = new DataTexture(data, ROOM_COLUMNS, ROOM_ROWS, RGBAFormat, HalfFloatType);
  t.name = 'lit rooms';
  t.colorSpace = NoColorSpace;
  t.wrapS = t.wrapT = RepeatWrapping;
  t.minFilter = LinearMipmapLinearFilter;
  t.magFilter = LinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}
