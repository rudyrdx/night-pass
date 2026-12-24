/**
 * Paint for tracks that carry a `roadStyle`: lane lines for any number of
 * lanes, crossings, stop lines and lane arrows. Same units and line widths as
 * the mountain road (markings.ts), so one set of numbers describes both.
 */
import { abs, attribute, float, floor, fract, ivec2, max, min, mix, mod, smoothstep, step, texture } from 'three/tsl';
import type { Texture } from 'three/webgpu';
import type { RoadStyle } from '../core/types';
import { ROAD_MARKINGS as M } from './markings';
import { ARROW_ROW, MARK_CELL, MAX_LANES } from './marks';
import { lineCover } from './roadSurface';
import type { N } from './wetMaterial';

export interface LaneCoords {
  /** Position across the road in lanes: 0 left edge .. n right edge. */
  x: N;
  laneWidth: N;
  /** Metres from the middle of the lane. */
  fromMiddle: N;
  count: N;
}

export function laneCoords(d: N, hw: N): LaneCoords {
  const count = (attribute('roadLanes', 'float') as N).add(0.5).floor().max(1).toVar();
  const laneWidth = hw.mul(2).div(count).toVar();
  const x = d.add(hw).div(laneWidth).toVar();
  return { x, laneWidth, count, fromMiddle: fract(x).sub(0.5).mul(laneWidth).toVar() };
}

/** 1 for a <= v <= b, with edges one pixel (fw) wide. */
const band = (v: N, a: number, b: number, fw: N): N => lineCover(v.sub((a + b) / 2), float(b - a), fw);

export interface CityPaint {
  painted: N;
  /** Distance from the nearest line between lanes, metres: where dash wear applies. */
  fromLine: N;
}

export function cityPaint(style: RoadStyle, table: Texture | null, lanes: LaneCoords, d: N, s: N, hw: N, fd: N, fs: N, dash: N, ragged: N): CityPaint {
  const width = hw.mul(2);
  const w = 0.12;

  // --- lines between lanes
  const k = lanes.x.add(0.5).floor().clamp(1, lanes.count.sub(1).max(1)).toVar();
  const off = lanes.x.sub(k).mul(lanes.laneWidth).add(ragged).toVar();
  const single = lineCover(off, float(w), fd).toVar();
  const centre: N =
    style.centreLine === 'dashed'
      ? single.mul(dash)
      : style.centreLine === 'solid'
        ? single
        : style.centreLine === 'double'
          ? lineCover(abs(off).sub(w), float(w), fd)
          : float(0);
  const between: N = (style.laneLines ?? 'dashed') === 'dashed' ? single.mul(dash) : float(0);
  // The middle of an odd number of lanes is not a line, so then all of them run the same way.
  const isMiddle = step(abs(k.mul(2).sub(lanes.count)), 0.5);
  const inner = mix(between, centre, isMiddle).mul(step(1.5, lanes.count));
  const edge: N =
    style.edgeLines === 'none'
      ? float(0)
      : lineCover(hw.sub(abs(d)).add(ragged).sub(width.mul((M.edgeOuter + M.edgeInner) / 2)), width.mul(M.edgeInner - M.edgeOuter), fd);

  // --- marks that stand in one place
  if (!table) return { painted: min(max(edge, inner), 1), fromLine: abs(off) };
  const marks = texture(table) as N;
  const cell = s.div(MARK_CELL).toInt();
  const cross = marks.load(ivec2(cell, 0)).toVar() as N; // s, half length
  const cs = abs(s.sub(cross.x)).toVar();
  const zebraZone = lineCover(s.sub(cross.x).add(ragged), cross.y.mul(2), fs).mul(step(abs(d), hw.sub(0.25)));
  const bars = mix(lineCover(fract(d.add(hw)).sub(0.5).add(ragged), float(0.5), fd), 0.5, smoothstep(0.3, 0.7, fd));
  const zebra = zebraZone.mul(bars).mul(step(0.01, cross.y));
  // Lines stop a metre short of a crossing.
  const clear = smoothstep(0.9, 1.0, cs.sub(cross.y)).max(step(cross.y, 0.01));

  const lane = floor(lanes.x).clamp(0, MAX_LANES - 1).toVar();
  const stop = marks.load(ivec2(cell, 1)).toVar() as N; // s, half thickness, lanes closed (one bit each)
  const closed = step(0.5, mod(floor(stop.z.div(lane.exp2()).add(0.001)), 2));
  const stopLine = lineCover(s.sub(stop.x).add(ragged.mul(0.6)), stop.y.mul(2), fs).mul(closed).mul(step(abs(d), hw.sub(0.25))).mul(step(0.01, stop.y));

  const arrow = marks.load(ivec2(cell, lane.add(ARROW_ROW).toInt())).toVar() as N; // s, d, code, scale
  const size = arrow.w.max(0.01);
  const px = d.sub(arrow.y).div(size).add(ragged.mul(0.7)).toVar();
  const py = s.sub(arrow.x).div(size).add(2.5).toVar();
  const fx = fd.div(size);
  const fy = fs.div(size);
  const straight = step(0.5, mod(arrow.z, 2)).toVar();
  const left = step(0.5, mod(floor(arrow.z.div(2)), 2)).toVar();
  const right = step(0.5, mod(floor(arrow.z.div(4)), 2)).toVar();
  const shaft = max(band(py, 0, 2.85, fy), band(py, 0, 3.5, fy).mul(straight)).mul(band(px, -0.075, 0.075, fx));
  const tip = band(py, 3.3, 5, fy).mul(float(5).sub(py).mul(0.38 / 1.7).sub(abs(px)).div(fx).add(0.5).clamp()).mul(straight);
  // A side arrow seen by the driver: a short arm, then a head pointing outwards.
  const turn = (dir: 1 | -1): N => {
    const q = px.mul(dir);
    const arm = band(q, 0, 0.5, fx).mul(band(py, 2.45, 2.85, fy));
    const head = band(q, 0.42, 1.02, fx).mul(float(1.02).sub(q).mul(1.05 / 0.6).sub(abs(py.sub(2.65))).div(fy).add(0.5).clamp());
    return max(arm, head);
  };
  const arrows = max(max(shaft, tip), max(turn(-1).mul(left), turn(1).mul(right))).mul(step(0.02, arrow.w));

  const lines = max(edge, inner).mul(clear);
  return { painted: min(max(max(lines, zebra), max(stopLine, arrows)), 1), fromLine: abs(off) };
}
