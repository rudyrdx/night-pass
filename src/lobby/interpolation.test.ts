import { expect, it } from 'vitest';
import { SIM_HZ } from '../core/types';
import { PoseBuffer, type RemotePose } from './interpolation';

const ms = (ticks: number) => ticks * 1000 / SIM_HZ;
const pose = (tick: number, changes: Partial<RemotePose> = {}): RemotePose => ({
  tick, generation: 0, position: [tick, 0, 0], velocity: [SIM_HZ, 0, 0],
  orientation: [0, 0, 0, 1], steerAngle: 0, brake: 0, ...changes,
});

it('buffers two updates and interpolates world pose, steering and brakes through a lost update', () => {
  const b = new PoseBuffer();
  expect(b.sample(0)).toBeNull();
  b.push(pose(0), 0);
  expect(b.sample(ms(3))?.position[0]).toBe(0);
  b.push(pose(8, { orientation: [0, 1, 0, 0], steerAngle: -0.4, brake: 1 }), ms(8));
  const mid = b.sample(ms(12))!;
  expect(mid.position[0]).toBeCloseTo(4);
  expect(mid.orientation[1]).toBeCloseTo(Math.SQRT1_2);
  expect(mid.orientation[3]).toBeCloseTo(Math.SQRT1_2);
  expect(mid.steerAngle).toBeCloseTo(-0.2);
  expect(mid.brake).toBeCloseTo(0.5);
});

it('takes the short arc across equivalent q and -q representations', () => {
  const b = new PoseBuffer();
  b.push(pose(0), 0);
  b.push(pose(4, { orientation: [0, 0, 0, -1] }), ms(4));
  expect(Math.abs(b.sample(ms(10))!.orientation[3])).toBeCloseTo(1);
});

it('keeps playback continuous on a late arrival and ignores duplicates and older ticks', () => {
  const b = new PoseBuffer();
  b.push(pose(0), 0);
  b.push(pose(4), ms(4));
  const before = b.sample(ms(11))!;
  b.push(pose(8), ms(11));
  b.push(pose(8, { position: [999, 0, 0] }), ms(11));
  b.push(pose(6, { position: [999, 0, 0] }), ms(11));
  expect(b.sample(ms(11))!.position[0]).toBeCloseTo(before.position[0]);
  const next = b.sample(ms(14))!.position[0];
  expect(next).toBeGreaterThan(5.5);
  expect(next).toBeLessThanOrEqual(6);
});

it('limits prediction to 50 ms, freezes, then hides a stale car until fresh data arrives', () => {
  const b = new PoseBuffer();
  b.push(pose(20, { velocity: [10, -2, 4] }), 0);
  expect(b.sample(ms(11))!.position[0]).toBeCloseTo(20.25);
  expect(b.sample(150)!.position).toEqual([20.5, -0.1, 0.2]);
  b.push(pose(20), 400);
  expect(b.sample(499)!.position[0]).toBe(20.5);
  expect(b.sample(500)).toBeNull();
  b.push(pose(92), 600);
  expect(b.sample(600)!.position[0]).toBe(92);
});

it('snaps to a respawn, rejects the previous generation, and forgets it on reconnect', () => {
  const b = new PoseBuffer();
  b.push(pose(100), 0);
  b.push(pose(0, { generation: 1 }), ms(4));
  b.push(pose(104), ms(5));
  expect(b.sample(ms(6))!.position[0]).toBe(0);
  b.clear();
  expect(b.sample(ms(7))).toBeNull();
  b.push(pose(10), ms(8));
  expect(b.sample(ms(8))!.position[0]).toBe(10);
});
