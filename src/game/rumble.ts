/**
 * What the car feels like through a game controller. Every number that shapes
 * it is in FEEL; the player's own strength setting is applied by the input module.
 */
import { clamp, smoothstep } from '../core/math';
import type { SimEvent, SurfaceKind, VehicleState } from '../core/types';

/** The four motors of a controller, 0..1. Not every controller has trigger motors. */
export interface Rumble {
  /** Heavy motor: the engine, the road and blows. */
  low: number;
  /** Light motor: the tyres. */
  high: number;
  leftTrigger: number;
  rightTrigger: number;
}

export const newRumble = (): Rumble => ({ low: 0, high: 0, leftTrigger: 0, rightTrigger: 0 });

export const FEEL = {
  idle: 0.05,
  /** Ordinary asphalt at full speed, times its roughness of 0.2 to 0.4. */
  road: 0.5,
  /** Kerbs, ribbed edge lines and the verge: roughness where it starts and is complete, and strength. */
  ribs: { from: 0.5, to: 0.9, strength: 0.6 },
  /** Speed at which road and ribs reach full strength, m/s. */
  roadSpeed: 30,
  /**
   * The grip gauge of the tyre scrub sound (src/audio/mix.ts), so that hand and
   * ear agree: from this share of the limit up to the limit, then past it.
   */
  grip: { onset: 0.68, over: 0.97, overRange: 0.45 },
  /** Strength at the limit, and what is added well past it. */
  slide: { limit: 0.35, over: 0.45 },
  /**
   * ABS: pulses a second, the share of each that is on, and strength. Slower
   * than the real thing, because the input module holds every request for its
   * full length: faster pulses run together into a steady buzz.
   */
  abs: { rate: 6, on: 0.2, strength: 0.7 },
  /** Slip ratio where each trigger starts and is at full strength. Ordinary driving stays below 0.09. */
  wheelspin: [0.09, 0.25],
  lockUp: [0.09, 0.35],
  /** Speed of a blow that is felt at full strength, m/s, and the weakest one worth feeling. */
  impact: { full: 6, least: 0.4 },
  bottomOut: { full: 1.5, least: 0.25 },
  landing: { full: 3, least: 0.25 },
  /** A blow fades to a third in this time, seconds. */
  hitFade: 0.07,
} as const;

/** The hardest blow among the events of a frame, 0..1. */
export function hitOf(events: readonly SimEvent[]): number {
  let hit = 0;
  for (const e of events) {
    if (e.type === 'shift') continue;
    const { full, least } = FEEL[e.type];
    hit = Math.max(hit, clamp(e.speed / full, least, 1));
  }
  return hit;
}

/** `hit` is what is left of the last blow, 0..1. The engine must be running. */
export function rumbleOf(v: VehicleState, idleRpm: number, hit: number, out: Rumble): Rumble {
  const speed = Math.abs(v.speed);
  const pace = clamp(speed / FEEL.roadSpeed, 0, 1);

  let roughness = 0;
  let use = 0;
  let over = 0;
  for (const w of v.wheels) {
    if (!w.grounded) continue;
    roughness = Math.max(roughness, w.roughness);
    // As in the sound: a wheel that carries nothing says nothing, loose ground says less.
    const say = Math.sqrt(clamp(w.load / 2200, 0, 1)) * (LOOSE.has(w.surface) ? 0.4 : 1);
    const { onset, over: beyond, overRange } = FEEL.grip;
    use = Math.max(use, say * clamp((w.slide - onset) / (1 - onset), 0, 1));
    over = Math.max(over, say * clamp((w.slide - beyond) / overRange, 0, 1));
  }
  const idle = FEEL.idle * (1 - smoothstep(idleRpm, 2 * idleRpm, v.engine.rpm));
  const { from, to, strength } = FEEL.ribs;
  const ribs = strength * smoothstep(from, to, roughness);
  out.low = Math.min(1, idle + pace * (FEEL.road * Math.min(roughness, from) + ribs) + hit);

  const moving = clamp((speed - 1) / 4, 0, 1);
  out.high = moving * (FEEL.slide.limit * use + FEEL.slide.over * over);
  if (v.absActive && (v.time * FEEL.abs.rate) % 1 < FEEL.abs.on) {
    out.high = Math.max(out.high, FEEL.abs.strength);
  }

  const [frontLeft, frontRight, rearLeft, rearRight] = v.wheels;
  const lock = -Math.min(frontLeft.slipRatio, frontRight.slipRatio);
  const spin = Math.max(rearLeft.slipRatio, rearRight.slipRatio);
  out.leftTrigger = v.brake > 0.1 ? moving * ramp(FEEL.lockUp, lock) : 0;
  out.rightTrigger = v.engine.throttle > 0.1 ? ramp(FEEL.wheelspin, spin) : 0;
  return out;
}

const LOOSE: ReadonlySet<SurfaceKind> = new Set(['gravel', 'dirt', 'grass']);

const ramp = ([from, to]: readonly [number, number], value: number): number =>
  clamp((value - from) / (to - from), 0, 1);
