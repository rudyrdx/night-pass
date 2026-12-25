/**
 * The picture of a small camera inside a car at night.
 *
 *   const post = createBodycamEffects();
 *   renderer.setEffects(post.build);
 *   post.update(frame);            // once per rendered frame, before renderer.render(frame)
 *   post.params.look = 0.5;         // any time: 0 = clean picture, 1 = worn tape (default)
 *   post.cut();                    // on restart, together with renderer.cut()
 *
 * `image` stage: motion blur. `finish` stage: glow, lens, sensor, tone. See src/render/api.ts.
 */
import type { Renderer } from 'three/webgpu';
import type { EffectInputs, EffectStages } from '../render/api';
import type { FrameContext } from '../core/types';
import { createFinishStage, type FinishStage } from './finish';
import { createLight, type LightNodes, type MeterReading } from './light';
import { createMotionStage, type MotionStage } from './motion';
import { createNoiseTexture } from './noise';
import { defaultParams, tapeParams, type BodycamParams, type TapeParams } from './params';
import { PostUniforms } from './uniforms';

export type { BodycamParams, TapeParams } from './params';
export type { MeterReading } from './light';
export { defaultParams } from './params';

export interface BodycamOptions {
  params?: Partial<BodycamParams>;
  /** Samples along the motion, fixed when the shader is built. Default 10. */
  motionTaps?: number;
  /** Seed of the noise pattern. */
  seed?: number;
}

export interface BodycamEffects {
  /** Hand this to GameRenderer.setEffects(). */
  readonly build: (inputs: EffectInputs) => EffectStages;
  /** Copies params and per-frame values to the GPU. No allocation. */
  update(frame: FrameContext): void;
  readonly params: BodycamParams;
  /** What `params.look = 1` changes, for tuning. A parameter listed here ignores its value in `params` at look 1. */
  readonly tape: TapeParams;
  /**
   * Recording starts: ends `params.standby`; the exposure stops hunting and settles once, in under a
   * second. The picture never jumps. Set `params.standby = true` while the title screen is up.
   */
  settle(): void;
  /**
   * The next picture starts a new recording: a hard jump, one torn frame, two soft ones, and a light
   * meter that finds the new scene within a quarter of a second. Nothing waits for it. Call it together
   * with GameRenderer.cut() when the car is put back on the grid.
   */
  cut(): void;
  /** What the light meter found, read back from the GPU. For tuning and tests; not for every frame. */
  readMeter(renderer: Renderer): Promise<MeterReading | null>;
  dispose(): void;
}

export function createBodycamEffects(opts: BodycamOptions = {}): BodycamEffects {
  const params: BodycamParams = { ...defaultParams(), ...opts.params };
  const tape = tapeParams();
  const u = new PostUniforms(params, tape);
  const noise = createNoiseTexture(opts.seed ?? 1987);
  let light: LightNodes | null = null;
  let motion: MotionStage | null = null;
  let finish: FinishStage | null = null;

  const release = (): void => {
    light?.dispose();
    motion?.dispose();
    finish?.dispose();
    light = motion = finish = null;
  };

  return {
    params,
    tape,
    build(inputs) {
      release(); // the pipeline was rebuilt: old targets are no longer read
      const lightNodes = (light = createLight(inputs, u));
      motion = createMotionStage(inputs, lightNodes, u, opts.motionTaps ?? 10);
      return {
        image: motion.node,
        finish: (final) => {
          finish?.dispose();
          finish = createFinishStage(final, lightNodes, noise, u);
          return finish.node;
        },
        encoded: true,
      };
    },
    update(frame) {
      u.sync(frame);
    },
    settle() {
      params.standby = false;
    },
    cut() {
      u.startJoin();
    },
    readMeter: async (renderer) => light?.readMeter(renderer) ?? null,
    dispose() {
      release();
      noise.dispose();
    },
  };
}
