/**
 * Public contract of the render module. Owner: render.
 *
 * The base interface is `GameRenderer` in src/core/scene.ts; this adds the post and weather seams.
 *
 * ORDER OF ONE FRAME (`GameRenderer.render(frame)`)
 *   1. Camera copied from frame.camera. The caller has already called update(frame) on every module.
 *   1b. ROAD REFLECTIONS (src/reflections), off at quality 'low': traced against the previous frame's picture and
 *      depth, only where the road is; the road's own material reads the result in step 2.
 *   2. SCENE at internal scale (default 0.75), HDR linear, jittered. Writes colour, depth, velocity.
 *   3. UPSCALE + anti-alias to canvas size (temporal).
 *   4. EFFECTS  builder from setEffects(): motion blur, glow... reads the upscaled image.
 *   5. OVERLAY OBJECTS  meshes on layer OVERLAY_LAYER (`mesh.layers.set(OVERLAY_LAYER)`): rain streaks,
 *      full resolution, no temporal filter, no motion blur. There is no depth buffer in this step: hide
 *      what is behind the scene with `nodes.viewDistance(screenUV)`. Unlit, transparent materials only.
 *   6. OVERLAY NODES  builders from addOverlay(): windscreen water. May sample the image anywhere.
 *      An overlay that covers little of the picture may be blended over it in place instead, see OverlayPatch.
 *   7. FINISH  the `finish` stage returned by the effects builder: lens, exposure, tone curve, noise.
 *   8. sRGB encoding + output dithering to the canvas. Nobody else may do these two, except a `finish` stage that
 *      works in encoded levels anyway: it says so (`encoded`) and spares every pixel the way there and back.
 *
 * All colour before step 7 is LINEAR scene light in cd/m², unexposed (visual-spec section 0). All uv are 0..1 with y DOWN
 * (three's `uv()` in a full-screen pass, same as `screenUV`).
 */
import type { Material, Node, PerspectiveCamera, Scene, TextureNode, WebGPURenderer } from 'three/webgpu';
import type { GameRenderer as CoreGameRenderer, SceneModule } from '../core/scene';
import type { FrameContext, RenderStats as CoreRenderStats } from '../core/types';
import type { QualityLevel } from '../core/project';
import type { RoadReflections } from '../reflections';
import type { QualitySettings } from './quality';

export type { QualityAware, QualitySettings } from './quality';

/** three.js layer of objects drawn in step 5. The value is fixed; other modules may write the number. */
export type OverlayLayer = 1;

export type FloatNode = Node<'float'>;
export type Vec2Node = Node<'vec2'>;
export type Vec3Node = Node<'vec3'>;
export type Vec4Node = Node<'vec4'>;

/** Uniforms the renderer fills from the FrameContext every frame. Read them; never write them. */
export interface FrameUniforms {
  /** Canvas size in physical pixels, and the internal render size. */
  outputSize: Vec2Node;
  renderSize: Vec2Node;
  /** env.time, seconds. */
  time: FloatNode;
  dt: FloatNode;
  /** Whole number, +1 every frame, wraps at 1024. Use it to seed noise. */
  frameIndex: FloatNode;
  /** camera.shutter, camera.shake, camera.fovY. */
  shutter: FloatNode;
  shake: FloatNode;
  fovY: FloatNode;
  /** Camera velocity (m/s) and angular velocity (rad/s) in CAMERA space: x right, y up, z back. */
  cameraVelocity: Vec3Node;
  cameraAngularVelocity: Vec3Node;
  /** From EnvState. */
  rain: FloatNode;
  mist: FloatNode;
  enclosed: FloatNode;
  wiper: FloatNode;
  wiperDirection: FloatNode;
  /** vehicle.speed, m/s. */
  speed: FloatNode;
  /** 1 on the frame after `cut()` (respawn, camera jump), else 0. `motion()` is already zeroed then. */
  cut: FloatNode;
}

/** Scene data every builder can read, at any uv. Works in overlay-object materials too: pass `screenUV`. */
export interface SceneNodes {
  /** Distance in front of the camera along the view axis, metres, positive. Empty sky returns camera.far. */
  viewDistance(uv?: Vec2Node): FloatNode;
  /** 1 / viewDistance of one texel of `depth`: a straight line in what is stored there, so it costs no division. */
  closeness(texel: Node<'ivec2'>): FloatNode;
  /**
   * How far the surface at `uv` moved across the image since the previous frame, in uv units:
   * it was at `uv - motion` one frame ago. Full frame interval: multiply by `u.shutter` for exposure.
   */
  motion(uv?: Vec2Node): Vec2Node;
  /** The same for a place where nothing was drawn (`velocity.w` = 0): infinitely far away, it only moves because the camera turns. */
  skyMotion(uv?: Vec2Node): Vec2Node;
  /** Where `uv` lies in `depth` and `velocity`. */
  texel(uv?: Vec2Node): Node<'ivec2'>;
  /** Raw textures, INTERNAL resolution, unfiltered. Prefer the two functions above. */
  depth: TextureNode;
  velocity: TextureNode;
  u: FrameUniforms;
}

export interface EffectInputs extends SceneNodes {
  /** The upscaled image. Linear HDR, canvas size, bilinear, clamped. A texture: `.sample(uv)` anywhere. */
  color: TextureNode;
}

export interface OverlayInputs extends SceneNodes {
  /** The image after effects and overlay objects. Linear HDR, canvas size. A texture: sample it anywhere to refract. */
  color: TextureNode;
  /** This pixel after the overlays registered before this one. Start from it if you only add or tint. */
  below: Vec4Node;
  /** Register cleanup for this build. Called when the renderer rebuilds or discards the overlay stage. */
  onDispose?(release: () => void): void;
  /** Offer another way to draw this overlay. Only there while it is the only one. */
  patch?(patch: OverlayPatch): void;
}

/**
 * An overlay that at times covers only parts of the picture. Then it is blended over the picture where it stands, and
 * the pass that copies the whole of it from one full-size target to another is left out.
 */
export interface OverlayPatch {
  /** rgb = the new colour, a = how much of the old one it covers, 0..1. Must not read `color` or `below`; discard what stays as it is. */
  node: Vec4Node;
  /** Asked before the stage is drawn, every frame: draw it this way now? */
  when(): boolean;
}

export interface EffectStages {
  /** Step 4. Linear HDR in, linear HDR out. Omit to pass the image through (saves a full-screen pass). */
  image?: Vec4Node;
  /**
   * Step 7, sees the rain. Gets the finished HDR image as a texture. Must return DISPLAY-LINEAR colour, 0..1,
   * already exposed and tone-mapped, NOT sRGB-encoded. Omit to use a plain fixed exposure and shoulder.
   */
  finish?: (inputs: EffectInputs) => Vec4Node;
  /** True: `finish` ends in the levels a screen is sent, already sRGB-encoded. Step 8 then only dithers. */
  encoded?: boolean;
}

/**
 * Called once when the pipeline is (re)built, never per frame. Return either one vec4 node (= `image`)
 * or stages. Nodes with their own passes (BloomNode and similar) work: pass them `inputs.color`.
 * Drive animation with uniforms: `inputs.u`, or your own.
 */
export type EffectsBuilder = (inputs: EffectInputs) => Vec4Node | EffectStages;

/** Called once when the pipeline is (re)built. Returns the new linear HDR colour of the pixel, vec4, alpha 1. */
export type OverlayBuilder = (inputs: OverlayInputs) => Vec4Node;

export interface AddOptions {
  /** 'overlay' puts every mesh of the module on OVERLAY_LAYER. Default: the meshes keep their own layers. */
  layer?: 'scene' | 'overlay';
}

export interface RendererOptions {
  /** Default 'medium'. When given it decides the internal scale, and `scale` below is ignored. */
  quality?: QualityLevel;
  /** Internal scale, 0.5..1. Default: what the quality level says. */
  scale?: number;
  /** Upper limit for devicePixelRatio while the renderer follows the canvas by itself. Default 1. */
  maxPixelRatio?: number;
  /** Camera planes, metres. Default 0.05 and 6000 (reversed float depth, so far is cheap). */
  near?: number;
  far?: number;
  /** Exposure of the built-in finish. Unused once an effects builder supplies `finish`. Default 0.208 (EV100 = 2). */
  exposure?: number;
}

export interface RenderStats extends CoreRenderStats {
  /** Without the full-screen passes. `drawCalls` includes them. */
  sceneDrawCalls: number;
  /** Distinct materials on objects in the scene. */
  materials: number;
  /** Everything on the GPU, render targets included. */
  textures: number;
  textureBytes: number;
  geometries: number;
  programs: number;
  /** GPU milliseconds per step, smoothed. Sampled a few times a second. */
  gpuPasses: { reflections: number; scene: number; upscale: number; effects: number; overlay: number; finish: number } | null;
}

export interface GameRenderer extends CoreGameRenderer {
  readonly renderer: WebGPURenderer;
  readonly scene: Scene;
  /** Written by render() from frame.camera. Read-only for everyone else. */
  readonly camera: PerspectiveCamera;
  readonly nodes: SceneNodes;
  /** What the wet road mirrors: level, live tuning, statistics. The quality level sets the level. */
  readonly reflections: RoadReflections;

  /** Puts module.root in the scene. Add everything before warmup(). Does not call module.update(). */
  add(module: SceneModule, options?: AddOptions): void;
  remove(module: SceneModule): void;

  setEffects(builder: EffectsBuilder | null): void;
  /** Returns a function that removes the overlay. Overlays run in the order they were added. */
  addOverlay(builder: OverlayBuilder): () => void;

  /**
   * Compiles every material (hidden and off-screen objects included), then renders a few frames.
   * Pass the first real frame if there is one, after updating the modules with it.
   */
  warmup(frame?: FrameContext, onProgress?: (done: number, total: number) => void): Promise<void>;
  render(frame: FrameContext): void;

  /** Call after respawn or any jump of the camera: drops image history and motion for one frame. */
  cut(): void;

  /** Physical pixels. Until the first call the renderer follows the canvas's CSS size by itself. */
  resize(width: number, height: number): void;
  setScale(scale: number): void;

  /** The level in force and what it asks of each module. */
  readonly quality: QualitySettings;
  /**
   * Sets the internal scale, then calls `setQuality(settings)` on every added module that has that method, and
   * the onQuality() listeners. Modules may rebuild materials: call it from a menu and `await warmup(frame)`.
   */
  setQuality(level: QualityLevel): void;
  /** For parts that are not scene modules (post). Called at once with the current level, then on every change. */
  onQuality(listener: (settings: QualitySettings) => void): () => void;
  /** A fresh object each call; do not call it every frame. */
  stats(): RenderStats;
  dispose(): void;
}

/**
 * Rules for materials drawn in the scene layer
 * - Opaque and alpha-tested materials need nothing: velocity is written for them, instancing included.
 *   Vertices moved by a shader over time (positionNode with time in it) smear unless you say where they were:
 *   Give the material's `userData.previousPositionNode` the local position one frame ago.
 * - Transparent materials must have depthWrite false: once the first that reads the depth behind it is drawn, the
 *   depth buffer is read-only for the rest of the scene pass. They (mist, beams, halos) automatically keep the motion of
 *   what is behind them. This is applied in warmup(); for materials added later, call
 *   `keepBackgroundMotion(material)` from this module. They cannot write motion of their own: it would be
 *   blended like their colour.
 * - Emitters and reflectors: draw them at least 1.5 output pixels wide and scale the light down by the
 *   true area over the drawn area. Anything thinner than a sample is missed on some frames and blinks.
 * - Never toggle `light.visible` or add lights while driving: it recompiles every lit material.
 *   Set the intensity to 0 instead.
 * - Do not set tone mapping, colour space or dithering on anything.
 */
export type KeepBackgroundMotion = (material: Material) => void;
