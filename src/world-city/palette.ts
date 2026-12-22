/**
 * Colours and light levels of the city (reference/city-map.md section 3).
 * Triples are linear Rec.709 with luminance 1; multiply by cd/m2 or candela.
 */
import type { Vec3 } from '../core/types';

export const COLOURS = {
  magenta: [3.47, 0.17, 1.91],
  cyan: [0.07, 1.23, 1.45],
  blue: [0.3, 0.93, 3.73],
  violet: [2.11, 0.38, 3.84],
  red: [4.11, 0.16, 0.12],
  orange: [3.2, 0.42, 0.05],
  green: [0.07, 1.33, 0.47],
  warm: [1.29, 0.96, 0.56],
  cold: [0.89, 1.01, 1.24],
  sodium: [2.027, 0.791, 0.043],
} as const satisfies Record<string, Vec3>;

export type ColourName = keyof typeof COLOURS;

/** Cloud lit from below: 55 % sodium, 25 % cold white, 20 % magenta. */
export const SKY_GLOW: Vec3 = [2.03, 0.72, 0.71];

/**
 * Face luminance averaged over the sign, cd/m2. The screen is far below the 150 of the map document: at that
 * level the camera clips all of it and its slow colours are never seen.
 */
export const FACE = { blade: 250, tube: 300, box: 150, window: 50, stack: 200, screen: 42, gantry: 120 };

/** Lit lamp glass, cd/m2 (visual-spec.md section 4). */
export const LENS = { sodium: 20000, tunnel: 10000, led: 60000 };

export const luminance = (c: Vec3): number => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

export function scaled(c: Vec3, to: number): Vec3 {
  const k = to / Math.max(1e-4, luminance(c));
  return [c[0] * k, c[1] * k, c[2] * k];
}

/** The nearest named colour of a light the track placed. */
export function nameOf(c: Vec3): ColourName {
  const u = scaled(c, 1);
  let best: ColourName = 'cold';
  let least = Infinity;
  for (const [name, t] of Object.entries(COLOURS) as [ColourName, Vec3][]) {
    const d = Math.hypot(u[0] - t[0], u[1] - t[1], u[2] - t[2]);
    if (d < least) {
      least = d;
      best = name;
    }
  }
  return best;
}
