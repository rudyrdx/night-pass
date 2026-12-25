/** Render module entry point. The contract is documented in ./api.ts. */
import {
  CustomBlending, DepthTexture, FloatType, HalfFloatType, LinearSRGBColorSpace, Matrix3, Matrix4, NoBlending, NodeMaterial, NoToneMapping, OneFactor,
  OneMinusSrcAlphaFactor, PerspectiveCamera, QuadMesh, Quaternion, RenderTarget, Scene, SrcAlphaFactor, SRGBColorSpace, Vector2, Vector3, WebGPURenderer,
  ZeroFactor,
} from 'three/webgpu';
import type { Material, Mesh, Node, Object3D, TextureNode } from 'three/webgpu';
import {
  ivec2, renderOutput, sRGBTransferEOTF, sRGBTransferOETF, texture, uniform, uv, vec2, vec3, vec4,
} from 'three/tsl';
import { GpuClock } from './gpuClock';
import { roadReflections } from '../reflections';
import type { SceneModule } from '../core/scene';
import type { QualityLevel } from '../core/project';
import type { FrameContext } from '../core/types';
import type {
  AddOptions, EffectInputs, EffectsBuilder, EffectStages, FrameUniforms, GameRenderer, OverlayBuilder, OverlayPatch, RendererOptions, RenderStats,
  SceneNodes, Vec2Node, Vec3Node, Vec4Node,
} from './api';
import { neutralFrame } from './neutralFrame';
import { QUALITY, type QualityAware, type QualitySettings } from './quality';
import { takeShortcuts } from './shortcuts';
import { Submissions } from './submissions';
import { UniformSheets } from './uploads';
import { JITTER, TemporalUpscaler } from './upscaler';
import { beginMotionFrame, keepBackgroundMotion, leaveMotionAlone, sceneOutputs } from './velocity';

export type * from './api';
export { keepBackgroundMotion } from './velocity';
export { neutralFrame } from './neutralFrame';
export { QUALITY } from './quality';

/** three.js layer of objects drawn at full resolution after the effects (rain streaks). */
export const OVERLAY_LAYER = 1;

export async function createRenderer(canvas: HTMLCanvasElement, opts: RendererOptions = {}): Promise<GameRenderer> {
  if (!navigator.gpu) throw new Error('WebGPU is not available in this browser.');
  const three = new WebGPURenderer({
    canvas, antialias: false, alpha: false, reversedDepthBuffer: true, powerPreference: 'high-performance',
    outputBufferType: HalfFloatType,
  });
  await three.init();
  if ((three.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend !== true) {
    three.dispose();
    throw new Error('WebGPU is not available: no adapter for this GPU.');
  }
  takeShortcuts(three);
  const submissions = new Submissions(three);
  new UniformSheets(three, submissions);
  return new Renderer(canvas, three, submissions, opts);
}

type StageKind = 'effects' | 'overlay' | 'finish';

interface Stage {
  quad: QuadMesh;
  target: RenderTarget | null;
  kind: StageKind;
  /** Another way to draw it: over the picture before it, see OverlayPatch. */
  patch?: { quad: QuadMesh; when(): boolean };
}

class Renderer implements GameRenderer {
  readonly scene = new Scene();
  readonly camera: PerspectiveCamera;
  readonly nodes: SceneNodes;
  readonly upscaler: TemporalUpscaler;
  readonly reflections = roadReflections;
  quality: QualitySettings;
  private readonly qualityListeners = new Set<(settings: QualitySettings) => void>();

  private readonly sceneTarget: RenderTarget;
  private readonly imageTarget = colorTarget('Effects image');
  private readonly overlayTarget = colorTarget('Overlay image');
  /** The picture with the overlays: in the overlay target, or in the image target if they were drawn over it. */
  private readonly overlaid = texture(this.overlayTarget.texture);
  private readonly mrt = sceneOutputs();
  private readonly u;
  private readonly exposure;

  private readonly modules: SceneModule[] = [];
  private hasOverlayObjects = false;
  private effects: EffectsBuilder | null = null;
  private overlays: OverlayBuilder[] = [];
  private readonly overlayDisposers: Array<() => void> = [];
  private stages: Stage[] = [];
  private stale = true;

  private scaleValue: number;
  private readonly maxPixelRatio: number;
  private readonly size = new Vector2(1, 1);
  private wanted: { width: number; height: number } | null = null;
  private readonly observer: ResizeObserver | null;

  private frameNumber = 0;
  private cutPending = true;
  private restart = true;
  /** Warming up: whatever has two ways to be drawn is drawn both ways, so that neither has to be compiled later. */
  private warming = false;
  private readonly lastView = new Matrix4();
  private readonly lastProjection = new Vector2(1, 1);
  private readonly projection = new Matrix4();
  private readonly jitterMatrix = new Matrix4();
  private readonly turn = new Matrix4();
  private readonly quaternion = new Quaternion();
  private readonly vector = new Vector3();

  private readonly gpu: GpuClock;
  private cpuMs = 0;
  private sceneDraws = 0;
  private draws = 0;
  private triangles = 0;

  constructor(private readonly canvas: HTMLCanvasElement, readonly renderer: WebGPURenderer, private readonly submissions: Submissions, opts: RendererOptions) {
    this.quality = QUALITY[opts.quality ?? 'medium'];
    this.scaleValue = clampScale(opts.quality ? this.quality.scale : opts.scale ?? this.quality.scale);
    this.maxPixelRatio = opts.maxPixelRatio ?? 1;
    this.camera = new PerspectiveCamera(60, 1, opts.near ?? 0.05, opts.far ?? 6000);
    this.camera.matrixAutoUpdate = true;
    this.exposure = uniform(opts.exposure ?? 0.208);

    const three = this.renderer;
    three.frameAutoUpdate = false;
    three.dithering = true;
    // Model-view matrices in double precision: the cabin is half a metre from the eye, kilometres from the origin.
    three.highPrecision = true;
    three.setClearColor(0x000000, 1);
    this.gpu = new GpuClock(three);
    leaveMotionAlone(three);

    // Attachment names must match the names in the MRT. (three's pass() is not used: any node that reads
    // its textures would make it draw the scene a second time.)
    const depthTexture = new DepthTexture(1, 1, FloatType);
    depthTexture.name = 'Scene depth';
    this.sceneTarget = new RenderTarget(1, 1, { count: 2, type: HalfFloatType, depthTexture });
    this.sceneTarget.textures[0]!.name = 'output';
    this.sceneTarget.textures[1]!.name = 'velocity';
    const color = texture(this.sceneTarget.textures[0]!);
    const velocity = texture(this.sceneTarget.textures[1]!);
    const depth = texture(depthTexture);

    const near = uniform(this.camera.near);
    const far = uniform(this.camera.far);
    const { u, turnNode, project, lastProject } = frameUniforms();
    this.u = { ...u, turnNode, project, lastProject };

    const texel = (at?: Vec2Node) => ivec2((at ?? uv()).mul(u.renderSize).clamp(vec2(0), u.renderSize.sub(1))) as Node<'ivec2'>;
    /** How far a point infinitely far away moved, in NDC. */
    const sky = (where: Vec2Node) => {
      const ndc = vec2(where.x.mul(2).sub(1), where.y.mul(2).sub(1).negate()).toConst();
      const before = turnNode.mul(vec3(ndc.div(project), -1)).toConst();
      return ndc.sub(before.xy.mul(lastProject).div(before.z.negate().max(1e-3)));
    };
    this.nodes = {
      depth, velocity, texel, u: u as unknown as FrameUniforms,
      viewDistance: (at) => {
        // Reversed depth: 1 at the near plane, 0 at the far plane.
        const d = depth.load(texel(at)).r;
        return near.mul(far).div(far.sub(near).mul(d).add(near)) as Node<'float'>;
      },
      closeness: (at) => depth.load(at).r.mul(far.sub(near).div(near.mul(far))).add(far.reciprocal()) as Node<'float'>,
      motion: (at) => {
        const where = (at ?? uv()).toConst();
        const v = velocity.load(texel(where)).toConst();
        return v.w.greaterThan(0.5).select(v.xy, sky(where)).mul(vec2(0.5, -0.5)).mul(u.cut.oneMinus()) as Vec2Node;
      },
      skyMotion: (at) => sky((at ?? uv()).toConst()).mul(vec2(0.5, -0.5)).mul(u.cut.oneMinus()) as Vec2Node,
    };

    this.upscaler = new TemporalUpscaler(color, this.nodes);
    roadReflections.attach({ color: this.upscaler.color, depth });
    roadReflections.setLevel(this.quality.roadReflections);

    this.observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => this.followCanvas());
    this.observer?.observe(canvas);
    this.followCanvas();
    this.applySize(true);
  }

  add(module: SceneModule, options: AddOptions = {}): void {
    if (this.modules.includes(module)) return;
    this.modules.push(module);
    if (options.layer === 'overlay') module.root.traverse((o) => o.layers.set(OVERLAY_LAYER));
    this.scene.add(module.root);
    this.stale = true;
  }

  remove(module: SceneModule): void {
    const i = this.modules.indexOf(module);
    if (i < 0) return;
    this.modules.splice(i, 1);
    module.root.removeFromParent();
    this.stale = true;
  }

  setEffects(builder: EffectsBuilder | null): void {
    this.effects = builder;
    this.stale = true;
  }

  addOverlay(builder: OverlayBuilder): () => void {
    this.overlays.push(builder);
    this.stale = true;
    return () => {
      this.overlays = this.overlays.filter((b) => b !== builder);
      this.stale = true;
    };
  }

  cut(): void {
    this.cutPending = true;
  }

  resize(width: number, height: number): void {
    this.observer?.disconnect();
    if (width > 0 && height > 0) this.wanted = { width: Math.round(width), height: Math.round(height) };
  }

  private followCanvas(): void {
    const ratio = Math.min(window.devicePixelRatio || 1, this.maxPixelRatio);
    const { clientWidth: w, clientHeight: h } = this.canvas;
    if (w > 0 && h > 0) this.wanted = { width: Math.round(w * ratio), height: Math.round(h * ratio) };
  }

  setScale(scale: number): void {
    this.scaleValue = clampScale(scale);
    this.applySize(true);
  }

  setQuality(level: QualityLevel): void {
    this.quality = QUALITY[level];
    this.setScale(this.quality.scale);
    roadReflections.setLevel(this.quality.roadReflections);
    for (const m of this.modules) (m as Partial<QualityAware>).setQuality?.(this.quality);
    for (const listener of this.qualityListeners) listener(this.quality);
    this.stale = true;
  }

  onQuality(listener: (settings: QualitySettings) => void): () => void {
    this.qualityListeners.add(listener);
    listener(this.quality);
    return () => void this.qualityListeners.delete(listener);
  }

  async warmup(frame: FrameContext = neutralFrame(), onProgress?: (done: number, total: number) => void): Promise<void> {
    this.beginFrame(frame);
    this.markTransparent(this.scene);
    const restore = showEverything(this.scene);
    const report = (offset: number, share: number) => (e: ProgressEvent) =>
      onProgress?.(Math.round((offset + (share * e.loaded) / Math.max(1, e.total)) * 100), 100);
    const { renderer: three } = this;
    try {
      three.setRenderTarget(this.sceneTarget);
      three.setMRT(this.mrt);
      const sceneReady = three.compileAsync(this.scene, this.camera, null, report(0, 0.8));
      three.setRenderTarget(null);
      three.setMRT(null);
      await sceneReady;
      if (this.hasOverlayObjects) {
        this.camera.layers.set(OVERLAY_LAYER);
        three.setRenderTarget(this.imageTarget);
        const overlayReady = three.compileAsync(this.scene, this.camera, null, report(0.8, 0.1));
        three.setRenderTarget(null);
        this.camera.layers.set(0);
        await overlayReady;
      }
      // Full-screen passes and whatever compileAsync cannot see (nodes with their own passes) compile here.
      this.warming = true;
      for (let i = 0; i < 4; i++) {
        this.render(frame);
        await this.gpuIdle();
        onProgress?.(90 + i * 3, 100);
      }
    } finally {
      this.warming = false;
      restore();
    }
    for (let i = 0; i < 2; i++) this.render(frame);
    await this.gpuIdle();
    this.cut();
    onProgress?.(100, 100);
  }

  render(frame: FrameContext): void {
    const start = performance.now();
    this.beginFrame(frame);
    this.submissions.hold();
    try {
      this.draw(frame);
    } finally {
      this.submissions.release();
    }
    this.cpuMs += (performance.now() - start - this.cpuMs) * 0.1;
  }

  private draw(frame: FrameContext): void {
    const { renderer: three, camera, gpu } = this;
    gpu.beginFrame(this.frameNumber);

    // What the wet road mirrors, from last frame's picture. Before the jitter and before that picture is replaced.
    gpu.begin('reflections');
    roadReflections.render(three, camera, this.sceneTarget.width, this.sceneTarget.height, this.restart);
    gpu.end();
    const drawsBefore = three.info.render.drawCalls;

    // Scene, jittered by less than a pixel so successive frames sample different points.
    const [jx, jy] = JITTER[this.frameNumber % JITTER.length]!;
    this.upscaler.jitter.value.set(jx, jy);
    this.projection.copy(camera.projectionMatrix);
    const { width, height } = this.sceneTarget;
    camera.projectionMatrix.premultiply(this.jitterMatrix.makeTranslation((-2 * jx) / width, (2 * jy) / height, 0));
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();

    gpu.begin('scene');
    three.setMRT(this.mrt);
    three.setRenderTarget(this.sceneTarget);
    three.render(this.scene, camera);
    three.setMRT(null);
    gpu.end();
    this.submissions.flush(); // The card draws the scene while the rest is written down.
    three.setRenderTarget(null);
    let sceneDraws = three.info.render.drawCalls - drawsBefore;

    camera.projectionMatrix.copy(this.projection);
    camera.projectionMatrixInverse.copy(this.projection).invert();

    // Everything after this point is full-screen.
    gpu.begin('upscale');
    this.upscaler.render(three, this.restart);
    gpu.end();
    this.restart = false;

    for (const stage of this.stages) {
      gpu.begin(stage.kind);
      const { patch } = stage;
      const inPlace = patch !== undefined && patch.when();
      if (inPlace || (patch !== undefined && this.warming)) {
        three.setRenderTarget(this.imageTarget);
        three.autoClear = false;
        patch.quad.render(three);
        three.autoClear = true;
        three.setRenderTarget(null);
      }
      // Where the next stage finds the picture.
      if (patch !== undefined) this.overlaid.value = (inPlace ? this.imageTarget : this.overlayTarget).texture;
      if (inPlace && !this.warming) {
        // Nothing to copy.
      } else if (stage.target !== null) {
        three.setRenderTarget(stage.target);
        stage.quad.render(three);
        if (stage.kind === 'effects' && this.hasOverlayObjects) {
          const before = three.info.render.drawCalls;
          three.autoClear = false;
          camera.layers.set(OVERLAY_LAYER);
          this.scene.matrixWorldAutoUpdate = false; // already done for the scene pass
          three.render(this.scene, camera);
          this.scene.matrixWorldAutoUpdate = true;
          camera.layers.set(0);
          three.autoClear = true;
          sceneDraws += three.info.render.drawCalls - before;
        }
        three.setRenderTarget(null);
      } else {
        // The finish stage encodes sRGB and dithers itself, so the renderer must pass its output through untouched.
        three.toneMapping = NoToneMapping;
        three.outputColorSpace = 'srgb-linear';
        three.dithering = false;
        three.depth = false;
        stage.quad.render(three);
        three.depth = true;
        three.dithering = true;
        three.outputColorSpace = SRGBColorSpace;
      }
      gpu.end();
    }
    gpu.endFrame();

    this.sceneDraws = sceneDraws;
    this.draws = three.info.render.drawCalls;
    this.triangles = three.info.render.triangles;
    this.lastView.copy(camera.matrixWorldInverse);
    this.lastProjection.set(this.projection.elements[0]!, this.projection.elements[5]!);
    this.frameNumber++;
  }

  stats(): RenderStats {
    const { memory } = this.renderer.info;
    const materials = new Set<string>();
    this.scene.traverse((o) => { for (const x of materialsOf(o)) materials.add(x.uuid); });
    return {
      backend: 'webgpu', drawCalls: this.draws, sceneDrawCalls: this.sceneDraws, triangles: Math.round(this.triangles),
      materials: materials.size, textures: memory.textures, textureBytes: memory.texturesSize,
      geometries: memory.geometries, programs: memory.programs, gpuMs: this.gpu.total, gpuPasses: this.gpu.passes, cpuMs: this.cpuMs,
      scale: this.scaleValue, internalWidth: this.sceneTarget.width, internalHeight: this.sceneTarget.height,
      outputWidth: this.size.x, outputHeight: this.size.y,
    };
  }

  dispose(): void {
    this.observer?.disconnect();
    for (const m of [...this.modules]) this.remove(m);
    this.clearStages();
    this.upscaler.dispose();
    roadReflections.dispose();
    this.sceneTarget.dispose();
    this.imageTarget.dispose();
    this.overlayTarget.dispose();
    this.renderer.dispose();
  }

  // -------------------------------------------------------------------------

  /** Everything that has to be right before the first draw of a frame. */
  private beginFrame(frame: FrameContext): void {
    if (this.wanted) this.applySize();
    if (this.stale) this.rebuild();
    this.renderer.updateFrame(frame.dt);

    const { camera, u } = this;
    const { position: p, orientation: q, fovY, velocity: v, angularVelocity: w } = frame.camera;
    camera.position.set(p[0], p[1], p[2]);
    camera.quaternion.set(q[0], q[1], q[2], q[3]);
    const fov = (fovY * 180) / Math.PI;
    if (Math.abs(fov - camera.fov) > 1e-6) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }
    camera.updateMatrixWorld();

    const cut = this.cutPending;
    this.cutPending = false;
    if (cut) this.restart = true;
    const px = camera.projectionMatrix.elements[0]!;
    const py = camera.projectionMatrix.elements[5]!;
    beginMotionFrame(
      camera.matrixWorldInverse, px, py, this.lastView, this.lastProjection.x, this.lastProjection.y, cut,
    );
    // Rotation from this frame's view space to the previous one, for empty sky.
    this.turn.copy(this.lastView).setPosition(0, 0, 0)
      .multiply(this.jitterMatrix.copy(camera.matrixWorld).setPosition(0, 0, 0));
    u.turnNode.value.setFromMatrix4(this.turn);
    u.project.value.set(px, py);
    u.lastProject.value.copy(this.lastProjection);
    u.cut.value = cut ? 1 : 0;

    this.quaternion.copy(camera.quaternion).invert();
    u.cameraVelocity.value.copy(this.vector.set(v[0], v[1], v[2]).applyQuaternion(this.quaternion));
    u.cameraAngularVelocity.value.copy(this.vector.set(w[0], w[1], w[2]).applyQuaternion(this.quaternion));
    u.time.value = frame.env.time;
    u.dt.value = frame.dt;
    u.frameIndex.value = this.frameNumber % 1024;
    u.shutter.value = frame.camera.shutter;
    u.shake.value = frame.camera.shake;
    u.fovY.value = fovY;
    u.rain.value = frame.env.rain;
    u.mist.value = frame.env.mist;
    u.enclosed.value = frame.env.enclosed;
    u.wiper.value = frame.env.wiper;
    u.wiperDirection.value = frame.env.wiperDirection;
    u.speed.value = frame.vehicle.speed;
  }

  private applySize(force = false): void {
    if (this.wanted) {
      const { width: w, height: h } = this.wanted;
      this.wanted = null;
      if (w === this.size.x && h === this.size.y && !force) return;
      this.size.set(w, h);
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(w, h, false);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
    } else if (!force) return;
    const { x: w, y: h } = this.size;
    this.sceneTarget.setSize(Math.max(1, Math.round(w * this.scaleValue)), Math.max(1, Math.round(h * this.scaleValue)));
    this.upscaler.setSize(w, h);
    this.imageTarget.setSize(w, h);
    this.overlayTarget.setSize(w, h);
    this.u.outputSize.value.set(w, h);
    this.u.renderSize.value.set(this.sceneTarget.width, this.sceneTarget.height);
    this.restart = true;
  }

  /** Builds the chain of full-screen passes; stages nobody asked for do not exist. */
  private rebuild(): void {
    this.stale = false;
    this.clearStages();
    this.hasOverlayObjects = false;
    this.scene.traverse((o) => { if (o.layers.isEnabled(OVERLAY_LAYER)) this.hasOverlayObjects = true; });
    let color: TextureNode = this.upscaler.color;
    const inputs = (): EffectInputs => ({ ...this.nodes, color });

    const made = this.effects?.(inputs()) ?? null;
    const { image, finish, encoded } = made === null ? {} as EffectStages
      : 'isNode' in made ? { image: made as Vec4Node } as EffectStages
        : made as EffectStages;

    if (image || this.hasOverlayObjects) {
      this.stage('effects', image ?? color, this.imageTarget);
      color = texture(this.imageTarget.texture);
    }
    if (this.overlays.length > 0) {
      let below = color as unknown as Vec4Node;
      const onDispose = (release: () => void) => { this.overlayDisposers.push(release); };
      const offers: OverlayPatch[] = [];
      // Two overlays need each other's result, and without effects the picture is the upscaler's own history.
      const patch = this.overlays.length === 1 && color !== this.upscaler.color ? (p: OverlayPatch) => { offers.push(p); } : undefined;
      for (const build of this.overlays) below = build({ ...inputs(), below, onDispose, patch });
      const stage = this.stage('overlay', vec4(below.rgb, 1), this.overlayTarget);
      if (offers[0]) stage.patch = { quad: patchQuad(offers[0].node), when: offers[0].when };
      this.overlaid.value = this.overlayTarget.texture;
      color = this.overlaid;
    }
    const display = finish ? finish(inputs()) : plainFinish(color.rgb.mul(this.exposure));
    const space = finish && encoded ? LinearSRGBColorSpace : SRGBColorSpace; // the working space: no conversion
    this.stage('finish', renderOutput(vec4(display.rgb.clamp(0, 1) as Vec3Node, 1), NoToneMapping, space, true), null);
  }

  private stage(kind: StageKind, node: Node, target: RenderTarget | null): Stage {
    const material = new NodeMaterial();
    material.name = `Render ${kind}`;
    material.blending = NoBlending;
    material.depthTest = false;
    material.depthWrite = false;
    material.fragmentNode = node as Vec4Node;
    const quad = new QuadMesh(material);
    quad.name = material.name;
    const stage: Stage = { quad, target, kind };
    this.stages.push(stage);
    return stage;
  }

  private clearStages(): void {
    for (const { quad, patch } of this.stages) for (const q of [quad, patch?.quad]) (q?.material as NodeMaterial | undefined)?.dispose();
    this.stages = [];
    for (const release of this.overlayDisposers) release();
    this.overlayDisposers.length = 0;
  }

  private markTransparent(root: Object3D): void {
    root.traverse((o) => {
      for (const m of materialsOf(o)) {
        if (!m.transparent) continue;
        // They read the depth buffer while they are drawn into the same pass (src/lighting/behind.ts).
        if (m.depthWrite) throw new Error(`Material "${m.name || m.type}" is see-through and writes depth. Set depthWrite = false.`);
        keepBackgroundMotion(m);
      }
    });
  }

  private async gpuIdle(): Promise<void> {
    const { device } = this.renderer.backend as unknown as { device: GPUDevice };
    await device.queue.onSubmittedWorkDone();
  }
}

/** Used until the post module supplies its own: the camera curve and black pedestal of visual-spec section 14. */
function plainFinish(x: Vec3Node): Vec4Node {
  const curve = x.lessThan(0.7).select(x, x.sub(0.7).div(0.3).tanh().mul(0.3).add(0.7));
  const encoded = (sRGBTransferOETF(curve) as Vec3Node).mul(0.96).add(0.04);
  return vec4(sRGBTransferEOTF(encoded) as Vec3Node, 1);
}

function frameUniforms() {
  return {
    u: {
      outputSize: uniform(new Vector2(1, 1)), renderSize: uniform(new Vector2(1, 1)),
      time: uniform(0), dt: uniform(0), frameIndex: uniform(0), shutter: uniform(0), shake: uniform(0), fovY: uniform(1),
      cameraVelocity: uniform(new Vector3()), cameraAngularVelocity: uniform(new Vector3()),
      rain: uniform(0), mist: uniform(0), enclosed: uniform(0), wiper: uniform(0), wiperDirection: uniform(0),
      speed: uniform(0), cut: uniform(1),
    },
    turnNode: uniform(new Matrix3()),
    project: uniform(new Vector2(1, 1)),
    lastProject: uniform(new Vector2(1, 1)),
  };
}

function colorTarget(name: string): RenderTarget {
  const t = new RenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });
  t.texture.name = name;
  return t;
}

/** Draws a node over what is there: its alpha is how much it covers. */
function patchQuad(node: Vec4Node): QuadMesh {
  const material = new NodeMaterial();
  material.name = 'Render overlay in place';
  material.transparent = true;
  material.blending = CustomBlending;
  material.blendSrc = SrcAlphaFactor;
  material.blendDst = OneMinusSrcAlphaFactor;
  material.blendSrcAlpha = ZeroFactor;
  material.blendDstAlpha = OneFactor;
  material.depthTest = false;
  material.depthWrite = false;
  material.fragmentNode = node;
  const quad = new QuadMesh(material);
  quad.name = material.name;
  return quad;
}

function clampScale(s: number): number {
  return Math.min(1, Math.max(0.5, s));
}

function materialsOf(object: Object3D): Material[] {
  const m = (object as Mesh).material as Material | Material[] | undefined;
  return m === undefined ? [] : Array.isArray(m) ? m : [m];
}

/** Makes hidden and off-screen objects draw, so that their materials compile. Lights are left alone. */
function showEverything(root: Object3D): () => void {
  const undo: (() => void)[] = [];
  root.traverse((o) => {
    if ((o as { isLight?: boolean }).isLight) return;
    const { visible, frustumCulled } = o;
    if (visible && !frustumCulled) return;
    o.visible = true;
    o.frustumCulled = false;
    undo.push(() => { o.visible = visible; o.frustumCulled = frustumCulled; });
  });
  return () => { for (const f of undo) f(); };
}
