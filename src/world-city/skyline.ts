/**
 * The city beyond the city: a panorama of tower silhouettes all the way round
 * the horizon, drawn once into a texture and wrapped round the sky dome.
 *
 *   R  how much of the sky the tower hides: far 0.35, middle 0.65, near 0.95
 *   G  lit windows and crowns, 1 = WINDOW_LIGHT cd/m2
 *   B  colour of that light: 0 warm .. 0.5 cold .. 1 violet
 *   A  red warning lights
 */
import { ClampToEdgeWrapping, DataTexture, LinearFilter, NoColorSpace, RepeatWrapping, RGBAFormat, UnsignedByteType } from 'three/webgpu';
import { rng } from './noise';

export const SKYLINE_WIDTH = 4096;
export const SKYLINE_HEIGHT = 384;
/** Elevation of the top row, radians. Row 0 is a little below the horizon. */
export const SKYLINE_TOP = 0.56;
export const SKYLINE_FOOT = -0.03;
export const WINDOW_LIGHT = 14;

export interface Skyline {
  texture: DataTexture;
}

export function createSkyline(seed = 73): Skyline {
  const W = SKYLINE_WIDTH;
  const H = SKYLINE_HEIGHT;
  const data = new Uint8Array(W * H * 4);
  const r = rng(seed);
  const row = (el: number): number => Math.round(((el - SKYLINE_FOOT) / (SKYLINE_TOP - SKYLINE_FOOT)) * (H - 1));
  const at = (x: number, y: number): number => (y * W + (((x % W) + W) % W)) * 4;

  const layers = [
    { hide: 0.35, count: 340, width: [10, 34], height: [0.05, 0.17], lit: 0.035 },
    { hide: 0.65, count: 190, width: [18, 54], height: [0.05, 0.24], lit: 0.045 },
    { hide: 0.95, count: 84, width: [30, 96], height: [0.04, 0.3], lit: 0.05 },
  ] as const;

  layers.forEach((l, layer) => {
    for (let i = 0; i < l.count; i++) {
      const x0 = Math.floor(r() * W);
      const w = Math.floor(l.width[0] + r() * (l.width[1] - l.width[0]));
      // The centre of the city lies one way: taller there, lower round the back.
      const centre = 0.55 + 0.45 * Math.cos((x0 / W) * Math.PI * 2);
      const h = l.height[0] + (l.height[1] - l.height[0]) * Math.pow(r(), 1.7) * (0.45 + 0.75 * centre);
      // One or two setbacks: a stack of boxes, not a bar chart.
      const steps = 1 + Math.floor(r() * 3);
      const office = r() < 0.4;
      const hue = office ? 128 : r() < 0.85 ? 0 : 128;
      const crown = layer > 0 && r() < 0.09;
      const crownHue = r() < 0.5 ? 128 : 255;
      for (let k = 0; k < steps; k++) {
        const y0 = k === 0 ? 0 : row(h * (1 - 0.34 / (k + 0.2) + 0.02));
        const y1 = row(h * (1 - (steps - 1 - k) * 0.17));
        const inset = Math.floor((w * k * 0.32) / steps);
        for (let y = y0; y <= y1 && y < H; y++) {
          const floorLit = office && r() < l.lit * 1.6;
          for (let x = x0 + inset; x < x0 + w - inset; x++) {
            const o = at(x, y);
            data[o] = l.hide * 255;
            data[o + 1] = 0;
            data[o + 3] = 0;
            const window = floorLit ? r() < 0.7 : (x & 1) === 0 && (y & 1) === 0 && r() < l.lit * 2.2;
            if (window) {
              data[o + 1] = 50 + 160 * r() * r();
              data[o + 2] = hue;
            }
          }
        }
        if (crown && k === steps - 1) {
          for (const y of [y1 - 1, y1 - 2]) {
            if (y < 0 || y >= H) continue;
            for (let x = x0 + inset; x < x0 + w - inset; x++) {
              data[at(x, y) + 1] = 210;
              data[at(x, y) + 2] = crownHue;
            }
          }
        }
      }
      if (h > 0.13 && r() < 0.6) {
        const y = Math.min(H - 2, row(h) + 2);
        const x = x0 + (w >> 1);
        for (let k = y - 2; k <= y; k++) data[at(x, k)] = l.hide * 255;
        data[at(x, y) + 3] = 255;
        data[at(x + 1, y) + 3] = 150;
      }
    }
  });

  const texture = new DataTexture(data, W, H, RGBAFormat, UnsignedByteType);
  texture.name = 'far skyline';
  texture.colorSpace = NoColorSpace;
  texture.wrapS = RepeatWrapping;
  texture.wrapT = ClampToEdgeWrapping;
  texture.minFilter = LinearFilter;
  texture.magFilter = LinearFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return { texture };
}
