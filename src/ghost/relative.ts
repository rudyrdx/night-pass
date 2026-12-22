/**
 * Where the ghost is as seen from the player's car. Pure maths, no three.js,
 * no allocation. The one place that decides "ahead" or "behind": the tail-lights
 * here and the headlights in the cabin's mirror both read it, so the hand-over
 * from one to the other happens at the same moment. The tail-lights go out while the
 * cars overlap: full at 4.3 m along, gone at 2.4 m, and never lit when `ahead` is false.
 */
import type { Pose } from '../core/types';

export interface GhostRelation {
  /** Metres along the player's own forward axis, from centre of mass to centre of mass. + = the ghost is in front. */
  along: number;
  /** Metres to the player's right, negative to the left. */
  lateral: number;
  /** Straight-line distance, metres. */
  distance: number;
  /** True: tail-lights on the road. False: headlights in the mirror. The same as along > 0. */
  ahead: boolean;
}

export const newGhostRelation = (): GhostRelation => ({ along: 0, lateral: 0, distance: 0, ahead: false });

/** Fills `out` and returns it. Both poses are body poses (origin = centre of mass), as in FrameContext. */
export function ghostRelativeTo(player: Pose, ghost: Pose, out: GhostRelation): GhostRelation {
  const dx = ghost.position[0] - player.position[0];
  const dy = ghost.position[1] - player.position[1];
  const dz = ghost.position[2] - player.position[2];
  const q = player.orientation;
  const x = q[0];
  const y = q[1];
  const z = q[2];
  const w = q[3];
  // Body -Z (forward) and body +X (right) in world axes.
  out.along = -(dx * 2 * (x * z + w * y) + dy * 2 * (y * z - w * x) + dz * (1 - 2 * (x * x + y * y)));
  out.lateral = dx * (1 - 2 * (y * y + z * z)) + dy * 2 * (x * y + w * z) + dz * 2 * (x * z - w * y);
  out.distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
  out.ahead = out.along > 0;
  return out;
}
