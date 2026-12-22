/**
 * The shape every drawable module takes. Owner: the lead.
 * This is the only file in core that refers to three.js, and only for types.
 */
import type { Object3D, PerspectiveCamera, Scene } from 'three';
import type {
  CameraRig,
  FrameContext,
  GameAudio,
  GameMusic,
  InputSource,
  RenderStats,
  Track,
  TrackGeometry,
  VehicleSim,
} from './types';

export interface SceneModule {
  /** Added to the scene by whoever assembles the game. World space unless the module moves it. */
  readonly root: Object3D;
  /** Called once per rendered frame, before drawing. No allocation. */
  update(frame: FrameContext): void;
  dispose(): void;
}

// ---------------------------------------------------------------------------
// Added by the integration architect (additive)
// ---------------------------------------------------------------------------

/**
 * What src/render returns. The assembler (main.ts / the game loop) owns the
 * order of work each frame:
 *   1. fill FrameContext (pose, camera, env, headlights)
 *   2. call update(frame) on every SceneModule, lighting first
 *   3. call renderer.render(frame)
 * The renderer never calls module.update() itself.
 */
export interface GameRenderer {
  readonly scene: Scene;
  readonly camera: PerspectiveCamera;
  /** The three.js WebGPURenderer. Typed loosely so core does not import three/webgpu. */
  readonly renderer: unknown;
  /** Put a module's root in the scene. */
  add(module: SceneModule): void;
  /** Compile every material and draw warm-up frames. Call after all modules are added, before driving. */
  warmup(): Promise<void>;
  /** Copy frame.camera onto the camera and draw one frame through the whole pipeline. */
  render(frame: FrameContext): void;
  /** Output size in physical pixels. */
  resize(width: number, height: number): void;
  /** Internal render scale, 0.5..1. */
  setScale(scale: number): void;
  stats(): RenderStats;
  dispose(): void;
}

/** What the game module's createGame(deps) receives. Everything is already built. */
export interface GameDeps {
  canvas: HTMLCanvasElement;
  track: Track;
  /** Built once by the assembler and shared with the drawable modules. */
  geometry: TrackGeometry;
  sim: VehicleSim;
  input: InputSource;
  camera: CameraRig;
  renderer: GameRenderer;
  /** In update order: lighting, road, world, car, weather. */
  modules: SceneModule[];
  audio: GameAudio | null;
  music: GameMusic | null;
  /** Which implementation of each module is running, for the boot report and stats(). */
  moduleStatus: Record<string, 'real' | 'stub' | 'failed'>;
}
