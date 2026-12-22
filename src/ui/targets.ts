/** Which times to beat have been beaten, and what the player may know about the last one. */
import type { Target } from '../game/api';

/** The best target that `lapTime` beats, or null. Targets run from slowest to fastest. */
export function earned(lapTime: number, targets: readonly Target[]): Target | null {
  let best: Target | null = null;
  for (const t of targets) if (lapTime < t.time) best = t;
  return best;
}

export interface TargetRow {
  /** Null while the last target is still a secret: until the one before it is beaten. */
  target: Target | null;
  beaten: boolean;
}

export function targetRows(bestLap: number | null, targets: readonly Target[]): TargetRow[] {
  const beats = (t: Target | undefined) => t !== undefined && bestLap !== null && bestLap < t.time;
  return targets.map((target, i) => {
    const secret = i > 0 && i === targets.length - 1 && !beats(targets[i - 1]);
    return { target: secret ? null : target, beaten: !secret && beats(target) };
  });
}
