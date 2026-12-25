import { expect, it } from 'vitest';
import { DASHCAM_MOUNT, DRIVER_EYE } from '../car/layout';
import type { Quat, Vec3 } from '../core/types';
import { around, gap, GHOST, inCabin, nearShare, pushed, solidity } from './overlap';

const HALF: Vec3 = [0.825, 0.6, 2.165];
const turned = (yaw: number): Quat => [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)];
const car = (x: number, z: number, yaw = 0, y = 0) => ({ position: [x, y, z] as Vec3, orientation: turned(yaw) });
const own = car(0, 0);

it('measures the air between the bodies, whichever way they face', () => {
  expect(gap(own, car(0, -12), HALF)).toBeCloseTo(12 - 4.33, 9);
  expect(gap(own, car(1.75, 0), HALF)).toBeCloseTo(0.1, 9);
  expect(gap(own, car(0, 0), HALF)).toBeCloseTo(-1.2, 9);
  expect(gap(own, car(3, 0, Math.PI / 2), HALF)).toBeCloseTo(3 - 0.825 - 2.165, 9);
  expect(gap(own, car(0, 0, 0, 6), HALF)).toBeCloseTo(4.8, 9); // On a road that crosses over this one.
  for (const [x, z, yaw] of [[1.4, 3, 0.4], [-2, -1, 2.2], [0.3, 4.4, -1]] as const) {
    expect(gap(car(x, z, yaw), own, HALF)).toBeCloseTo(gap(own, car(x, z, yaw), HALF), 9);
  }
});

it('thins the other car out by degrees and never switches', () => {
  expect(solidity(GHOST.solidFrom)).toBe(1);
  expect(solidity(50)).toBe(1);
  expect(solidity(GHOST.thinnestAt)).toBe(GHOST.thinnest);
  expect(solidity(-3)).toBe(GHOST.thinnest);
  // Straight through, past at every distance, and while it spins: no step larger than the way it went explains.
  let worst = 0;
  for (const side of [0, 0.5, 0.9, 1.8, 2.6]) for (const spin of [0, 0.3]) {
    let last = 1;
    for (let z = -10; z <= 10; z += 0.01) {
      const share = solidity(gap(own, car(side, z, spin * z), HALF));
      worst = Math.max(worst, Math.abs(share - last));
      last = share;
    }
    expect(last).toBe(1);
  }
  expect(worst).toBeLessThan(0.012);
  expect([nearShare(0), nearShare(GHOST.nearWhole)]).toEqual([0, 1]);
});

it('keeps the cabin free, and nothing but the cabin', () => {
  const inside: Vec3[] = [DRIVER_EYE as Vec3, DASHCAM_MOUNT as Vec3, [0.36, 0.7, 0.2], [0, 0.6, 1], [-0.36, 0.3, -0.5], [-0.6, 0.5, 0.2]];
  for (const p of inside) expect(inCabin(p), String(p)).toBe(true);
  // Over the bonnet, ahead of the car, beside either door glass, over the roof, behind the rear window.
  const outside: Vec3[] = [[0, 0.5, -1.2], [0, 0.3, -2.5], [-0.85, 0.6, 0.2], [0.85, 0.6, 0.2], [0, 1.05, 0.3], [0, 0.6, 1.7]];
  for (const p of outside) expect(inCabin(p), String(p)).toBe(false);
});

it('puts what would cover the own bonnet behind it, without a step at the edge', () => {
  const eye = DRIVER_EYE as Vec3;
  const dist = (p: Vec3) => Math.hypot(p[0] - eye[0], p[1] - eye[1], p[2] - eye[2]);
  // Along a line of sight that meets the bonnet at 1.3 m before the middle, the boot lid of a car 1 m ahead lies over it.
  const bonnet: Vec3 = [-0.3, 0.38, -1.3];
  const over: Vec3 = [0, 1, 2].map(i => eye[i]! + (bonnet[i]! - eye[i]!) * 0.9) as Vec3;
  expect(inCabin(over)).toBe(false);
  expect(dist(over) * pushed(eye, over, HALF)).toBeGreaterThan(dist(bonnet) + 0.1);
  // Two parts of the other car on one line stay in order.
  const nearer = [0, 1, 2].map(i => eye[i]! + (bonnet[i]! - eye[i]!) * 0.7) as Vec3;
  expect(dist(nearer) * pushed(eye, nearer, HALF)).toBeLessThan(dist(over) * pushed(eye, over, HALF));
  // Nothing that is above the road is put under it, or the road would hide it.
  const { size, centre } = around(HALF);
  for (const p of [over, nearer, [0.5, 0.2, -1], [-0.6, 0, -1.9]] as Vec3[]) {
    expect(eye[1] + (p[1] - eye[1]) * pushed(eye, p, HALF)).toBeGreaterThan(-0.3);
  }
  const edge: Vec3 = [eye[0], eye[1], centre[2] - size[2]];
  for (const step of [-1e-4, 0, 1e-4]) expect(pushed(eye, [edge[0], edge[1], edge[2] + step], HALF)).toBeCloseTo(1, 3);
  expect(pushed(eye, [0, 0.5, -9], HALF)).toBe(1);
  // The bumper camera is out in front: there is nothing of the own car to cover.
  for (const p of [[0, 0, -2.4], [0.5, 0.2, -4], [-1, 0.1, -3]] as Vec3[]) expect(pushed([0, 0, -2.195], p, HALF)).toBe(1);
});
