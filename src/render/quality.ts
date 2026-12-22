/**
 * What each quality level means, in one place. No three.js here, so any module may import it.
 *
 * `medium` is meant to hold 72 frames a second on a GTX 1060; `high` is for stronger cards.
 * The numbers are chosen, not yet proven: see the render report for what has been measured.
 */
import type { QualityLevel } from '../core/project';
import type { ReflectionLevel } from '../reflections/settings';

export interface QualitySettings {
  readonly level: QualityLevel;
  /** Internal render scale; the upscaler brings the picture to canvas size. */
  readonly scale: number;
  /** Shadows thrown by the car's own headlights. */
  readonly headlightShadows: boolean;
  /** What the wet road mirrors besides lamps; the levels are defined in src/reflections/settings.ts. */
  readonly roadReflections: ReflectionLevel;
  /** Steps along the view ray through mist and beams. */
  readonly mistSteps: number;
  /** Samples along the motion blur. */
  readonly blurTaps: number;
}

export const QUALITY: Readonly<Record<QualityLevel, QualitySettings>> = {
  low: { level: 'low', scale: 0.67, headlightShadows: false, roadReflections: 'off', mistSteps: 6, blurTaps: 6 },
  medium: { level: 'medium', scale: 0.75, headlightShadows: true, roadReflections: 'low', mistSteps: 10, blurTaps: 10 },
  high: { level: 'high', scale: 1, headlightShadows: true, roadReflections: 'high', mistSteps: 16, blurTaps: 16 },
};

/** A module with such switches has this method; the renderer calls it. */
export interface QualityAware {
  setQuality(settings: QualitySettings): void;
}
