/** What each level of road reflections costs and how it looks. No three.js here. */

export type ReflectionLevel = 'off' | 'low' | 'high';

export interface LevelSettings {
  /** Size of the pass, share of the internal render size on each axis. */
  readonly scale: number;
  /** Depth reads along the one mirror ray (what a puddle shows), and halvings of the last step. */
  readonly mirrorSteps: number;
  readonly mirrorHalvings: number;
  /** Rays spread over the lobe of damp asphalt, and depth reads along each. */
  readonly smearRays: number;
  readonly smearSteps: number;
  /** Share of a new frame in the running average. Lower is calmer and slower to follow. */
  readonly mirrorBlend: number;
  readonly smearBlend: number;
}

export const LEVELS: Readonly<Record<Exclude<ReflectionLevel, 'off'>, LevelSettings>> = {
  low: { scale: 0.4, mirrorSteps: 14, mirrorHalvings: 3, smearRays: 2, smearSteps: 9, mirrorBlend: 0.3, smearBlend: 0.1 },
  high: { scale: 0.5, mirrorSteps: 20, mirrorHalvings: 4, smearRays: 4, smearSteps: 11, mirrorBlend: 0.35, smearBlend: 0.12 },
};

/** Live tuning, shared by both levels. */
export interface ReflectionTuning {
  /** GGX alpha of the wide lobe: how far damp asphalt drags a light towards the camera. */
  smearAlpha: number;
  /**
   * Brightest thing a reflection may show, cd/m². The faces of lamps are far above it, and the road's lighting
   * already draws their streaks; without a limit one stray ray that meets a lamp would sparkle.
   */
  limit: number;
  /** How thick a thing seen from the front is taken to be, metres. Thinner lets rays slip behind walls. */
  thickness: number;
  /** How much ripples bend the mirror image. 1 = true; less keeps the grain of the asphalt out of it. */
  bend: number;
  /**
   * Share of the upright streak in what coarse damp asphalt shows; the rest is the wide, even wash. Real streaks are
   * narrower sideways than the round lobe of the usual formula makes them.
   */
  streak: number;
  /** Overall strength, 1 = true. */
  strength: number;
}

export const DEFAULT_TUNING: ReflectionTuning = { smearAlpha: 0.16, limit: 300, thickness: 1, bend: 0.45, streak: 0.45, strength: 1 };
