/**
 * Paint for roads other than the mountain: how many lanes there are, and the
 * marks that stand in one place (crossings, stop lines, arrows).
 *
 * A track asks for them through `Track.roadStyle` and `geometry.props`. The
 * mountain road has neither and never runs any of this.
 *
 * PROPS UNDERSTOOD (kind, case and separators do not matter)
 *   crossing | zebra | pedestrianCrossing   stripes across the road, centred on s. Length along the road 4 m x scale.
 *   stopLine                                40 cm bar. d = middle of the lane or lanes it closes; it covers the lane
 *                                           that d lies in, or the whole road when d = 0 on an odd number of lanes
 *                                           or when the kind says `stopLineFull`.
 *   arrow + any of Straight, Left, Right    lane arrow 5 m x scale long, centred on (s, d): `arrowStraightRight`.
 * Yaw is ignored: marks follow the road.
 */
import { DataTexture, FloatType, NearestFilter, RGBAFormat, type Texture } from 'three/webgpu';
import type { PropInstance, RoadStyle, Track, TrackFrame } from '../core/types';
import { blankFrame } from './geometry';

/** Metres of road per column of the table. Shorter than any two marks of one kind are apart. */
export const MARK_CELL = 8;
/** Rows: 0 crossings, 1 stop lines, 2.. arrows, one row per lane. */
export const ARROW_ROW = 2;
export const MAX_LANES = 6;

const clean = (kind: string): string => kind.toLowerCase().replace(/[^a-z]/g, '');
const isCrossing = (k: string): boolean => /^(pedestrian)?crossing|^zebra/.test(k);
const isStopLine = (k: string): boolean => /^stopline/.test(k);
const isArrow = (k: string): boolean => /^(lane)?arrow/.test(k);

/** Bits: 1 straight on, 2 left, 4 right. A plain `arrow` points straight on. */
export function arrowCode(kind: string): number {
  const k = clean(kind);
  const code = (/straight|ahead|forward/.test(k) ? 1 : 0) + (k.includes('left') ? 2 : 0) + (k.includes('right') ? 4 : 0);
  return code || 1;
}

/**
 * Lanes at one place. `style.lanes` is the widest the road gets; where the
 * paved width has no room for that many (2.9 m each), there are fewer.
 */
export function lanesAt(style: RoadStyle, halfWidth: number): number {
  const fit = Math.floor((halfWidth * 2) / 2.9 + 1e-6);
  return Math.max(1, Math.min(MAX_LANES, style.lanes, Math.max(1, fit)));
}

export interface MarkTable {
  texture: Texture;
  count: number;
}

export function buildMarkTable(track: Pick<Track, 'length' | 'frameAt'>, style: RoadStyle, props: readonly PropInstance[]): MarkTable | null {
  // A styled road can have lane lines without any prop-based paint.
  const marks = props.filter((p) => {
    const k = clean(p.kind);
    return isCrossing(k) || isStopLine(k) || isArrow(k);
  });
  if (!marks.length) return null;

  const w = Math.max(1, Math.ceil(track.length / MARK_CELL));
  const h = ARROW_ROW + MAX_LANES;
  const data = new Float32Array(w * h * 4);
  // Far away and empty until something claims the cell.
  for (let i = 0; i < w * h; i++) data.set([-1e6, 0, 0, 0], i * 4);
  const near = new Float32Array(w * h).fill(Infinity);
  const frame: TrackFrame = blankFrame();
  const claim = (row: number, s: number, v: [number, number, number, number]): void => {
    for (let c = 0; c < w; c++) {
      const mid = (c + 0.5) * MARK_CELL;
      const gap = Math.abs(mid - s);
      if (gap > MARK_CELL * 1.5 || gap >= near[row * w + c]!) continue;
      near[row * w + c] = gap;
      data.set(v, (row * w + c) * 4);
    }
  };
  /** Stop lines of neighbouring lanes stand at the same place: one entry, one bit per lane. */
  const stops: { s: number; mask: number }[] = [];
  for (const p of marks) {
    const k = clean(p.kind);
    const scale = p.scale || 1;
    if (isCrossing(k)) {
      claim(0, p.s, [p.s, 2 * scale, 0, 0]);
      continue;
    }
    const hw = track.frameAt(p.s, frame).halfWidth;
    const n = lanesAt(style, hw);
    const lane = (hw * 2) / n;
    if (isStopLine(k)) {
      const i = Math.min(n - 1, Math.max(0, Math.floor((p.d + hw) / lane)));
      const full = k.includes('full') || (Math.abs(p.d) < 0.05 && n % 2 === 1);
      const mask = full ? 2 ** n - 1 : 2 ** i;
      const same = stops.find((q) => Math.abs(q.s - p.s) < 1);
      if (same) same.mask |= mask;
      else stops.push({ s: p.s, mask });
    } else {
      const i = Math.min(MAX_LANES - 1, Math.max(0, Math.floor((p.d + hw) / lane)));
      claim(ARROW_ROW + i, p.s, [p.s, p.d, arrowCode(p.kind), scale]);
    }
  }
  for (const q of stops) claim(1, q.s, [q.s, 0.2, q.mask, 0]);
  const texture = new DataTexture(data, w, h, RGBAFormat, FloatType);
  texture.name = 'road marks';
  texture.minFilter = texture.magFilter = NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return { texture, count: marks.length };
}
