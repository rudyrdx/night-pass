import { describe, expect, it } from 'vitest';
import type { Pose } from '../core/types';
import { ghostRelativeTo, newGhostRelation } from './relative';

/** Heading 0 faces -Z, positive turns left (types.ts). */
const pose = (x: number, z: number, heading: number): Pose => ({
  position: [x, 0.5, z],
  orientation: [0, Math.sin(heading / 2), 0, Math.cos(heading / 2)],
});

describe('ghostRelativeTo', () => {
  const out = newGhostRelation();

  it('sees a ghost in front, to the right', () => {
    ghostRelativeTo(pose(0, 0, 0), pose(2, -10, 0), out);
    expect(out.along).toBeCloseTo(10);
    expect(out.lateral).toBeCloseTo(2);
    expect(out.ahead).toBe(true);
  });

  it('follows the heading of the player, not of the ghost', () => {
    ghostRelativeTo(pose(0, 0, Math.PI / 2), pose(-10, -2, 1), out);
    expect(out.along).toBeCloseTo(10);
    expect(out.lateral).toBeCloseTo(2);
  });

  it('knows when the ghost is behind', () => {
    ghostRelativeTo(pose(5, 5, Math.PI), pose(5, -1, Math.PI), out);
    expect(out.along).toBeCloseTo(-6);
    expect(out.distance).toBeCloseTo(6);
    expect(out.ahead).toBe(false);
  });
});
