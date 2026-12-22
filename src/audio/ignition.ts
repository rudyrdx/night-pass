/** The opening of the game: standby with the engine off, the starter turning, the engine catching, idle. */
import type { FrameContext, IgnitionState } from '../core/types.ts';
import { smoothstep } from './dsp/math.ts';

export type IgnitionPhase = IgnitionState['state'];

/** Frames without the field (hand-built ones) go by whether the engine runs. */
export const ignitionPhase = (frame: FrameContext): IgnitionPhase =>
  frame.ignition?.state ?? (frame.vehicle.engine.running ? 'running' : 'standby');

/** Seconds the engine takes to settle after it catches, when no recording covers it. */
export const SETTLE = 0.9;

/**
 * Engine speed just after it catches, as a multiple of idle: it fires, flares,
 * nearly dies, and recovers. Only used when the bank has no start-up recording.
 */
export function stumble(t: number): number {
  if (t >= SETTLE) return 1;
  const flare = 0.85 * smoothstep(0, 0.16, t) * (1 - smoothstep(0.18, 0.46, t));
  const sag = -0.2 * smoothstep(0.3, 0.5, t) * (1 - smoothstep(0.5, SETTLE, t));
  const start = -0.45 * (1 - smoothstep(0, 0.12, t));
  return 1 + flare + sag + start;
}

/** Cross-fade from the start-up recording to the idle grains, seconds. */
export const HANDOVER = 0.5;
/** The same when the driver pulls away before the recording has settled. */
export const HANDOVER_FAST = 0.12;
