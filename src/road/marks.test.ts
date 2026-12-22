import { expect, test } from 'vitest';
import type { PropInstance, RoadStyle, TrackFrame } from '../core/types';
import { arrowCode, ARROW_ROW, buildMarkTable, lanesAt, MARK_CELL } from './marks';

const style: RoadStyle = { lanes: 3, edgeLines: 'solid', centreLine: 'double', laneLines: 'dashed' };
const track = { length: 400, frameAt: (_s: number, out: TrackFrame) => ((out.halfWidth = 5.25), out) };
const prop = (kind: string, s: number, d: number): PropInstance => ({ kind, s, d, position: [0, 0, 0], yaw: 0, scale: 1 });
const read = (props: PropInstance[], row: number, s: number): number[] => {
  const t = buildMarkTable(track, style, props).texture;
  const img = t.image as { data: Float32Array; width: number };
  const o = (row * img.width + Math.floor(s / MARK_CELL)) * 4;
  return [...img.data.slice(o, o + 4)];
};

test('a narrow street gets fewer lanes than the widest part of the road', () => {
  expect(lanesAt(style, 5.25)).toBe(3);
  expect(lanesAt(style, 3.4)).toBe(2);
});

test('arrow names give the directions', () => {
  expect(arrowCode('arrow')).toBe(1);
  expect(arrowCode('arrowLeft')).toBe(2);
  expect(arrowCode('lane_arrow_straight_right')).toBe(5);
});

test('stop lines of neighbouring lanes are all kept', () => {
  const at = [prop('stopLine', 57.5, -3.5), prop('stop_line', 57.5, 0.1), prop('stopLine', 57.5, 3.5)];
  expect(read(at, 1, 57.5)[2]).toBe(0b111);
  expect(read(at.slice(0, 1), 1, 57.5)[2]).toBe(0b001);
});

test('a mark is found from the cells it reaches into, and nothing elsewhere', () => {
  const props = [prop('crossing', 64.1, 0), prop('arrowLeft', 40, -3.5)];
  expect(read(props, 0, 62.5)[0]).toBeCloseTo(64.1, 3);
  expect(read(props, 0, 65.9)[0]).toBeCloseTo(64.1, 3);
  expect(read(props, 0, 200)[1]).toBe(0);
  expect(read(props, ARROW_ROW, 38)[2]).toBe(2);
  expect(read(props, ARROW_ROW + 1, 38)[3]).toBe(0);
});
