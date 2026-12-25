/** The smallest renderer that gives post what src/render/api.ts promises. For the demo only. */
import { HalfFloatType, NoToneMapping, RenderPipeline, Vector2, Vector3, WebGPURenderer } from 'three/webgpu';
import type { Node, PerspectiveCamera, Scene, TextureNode } from 'three/webgpu';
import { ivec2, mrt, output, pass, rtt, sRGBTransferEOTF, uniform, uv, vec2, vec4, velocity } from 'three/tsl';
import { taau } from 'three/addons/tsl/display/TAAUNode.js';
import type { EffectInputs, EffectsBuilder, EffectStages, FrameUniforms, Vec2Node, Vec3Node } from '../../render/api';
import type { FrameContext } from '../../core/types';

export interface MiniRenderer {
  readonly three: WebGPURenderer;
  render(frame: FrameContext): void;
  /** No motion for the next frame. */
  cut(): void;
}

export async function createMiniRenderer(
  canvas: HTMLCanvasElement,
  scene: Scene,
  camera: PerspectiveCamera,
  build: EffectsBuilder | null,
): Promise<MiniRenderer> {
  const three = new WebGPURenderer({ canvas, antialias: false, reversedDepthBuffer: true, outputBufferType: HalfFloatType });
  await three.init();
  three.setPixelRatio(1);
  three.setSize(window.innerWidth, window.innerHeight, false);
  three.toneMapping = NoToneMapping;
  three.dithering = true;
  three.setClearColor(0x000000, 1);

  const scenePass = pass(scene, camera, { samples: 0 });
  scenePass.setMRT(mrt({ output, velocity: vec4(velocity as unknown as Node<'vec2'>, 0, 1) }));
  scenePass.setResolutionScale(0.75);
  const color = scenePass.getTextureNode('output') as unknown as TextureNode;
  const motionTexture = scenePass.getTextureNode('velocity') as unknown as TextureNode;
  const depth = scenePass.getTextureNode('depth') as unknown as TextureNode;
  const upscaled = taau(color, depth, motionTexture, camera).getTextureNode();

  const size = new Vector2(window.innerWidth, window.innerHeight);
  const renderSize = uniform(new Vector2(Math.floor(size.x * 0.75), Math.floor(size.y * 0.75)));
  const near = uniform(camera.near);
  const far = uniform(camera.far);
  const f = () => uniform(0);
  const u = {
    outputSize: uniform(size), renderSize, time: f(), dt: f(), frameIndex: f(), shutter: f(), shake: f(), fovY: f(),
    cameraVelocity: uniform(new Vector3()) as unknown as Vec3Node, cameraAngularVelocity: uniform(new Vector3()) as unknown as Vec3Node,
    rain: f(), mist: f(), enclosed: f(), wiper: f(), wiperDirection: f(), speed: f(), cut: f(),
  };
  const texel = (at?: Vec2Node) => ivec2((at ?? uv()).mul(renderSize).clamp(vec2(0), renderSize.sub(1))) as Node<'ivec2'>;
  const inputs: EffectInputs = {
    color: upscaled, depth, velocity: motionTexture, texel, u: u as unknown as FrameUniforms,
    viewDistance: (at) => near.mul(far).div(far.sub(near).mul(depth.load(texel(at)).r).add(near)) as Node<'float'>,
    closeness: (at) => depth.load(at).r.mul(far.sub(near).div(near.mul(far))).add(far.reciprocal()) as Node<'float'>,
    motion: (at) => motionTexture.load(texel(at)).xy.mul(vec2(0.5, -0.5)).mul(u.cut.oneMinus()) as Vec2Node,
    skyMotion: () => vec2(0) as Vec2Node, // everything here writes its motion
  };

  let cutPending = true;
  const pipeline = new RenderPipeline(three);
  if (build) {
    const stages = build(inputs);
    const { image, finish, encoded } = ('finish' in stages || 'image' in stages ? stages : { image: stages }) as EffectStages;
    const picture = image ? (rtt(image, null, null, { depthBuffer: false }) as unknown as TextureNode) : upscaled;
    const shown = finish?.({ ...inputs, color: picture });
    // This pipeline encodes for the screen by itself.
    pipeline.outputNode = !shown ? (picture as never) : encoded ? vec4(sRGBTransferEOTF(shown.rgb) as Vec3Node, 1) : shown;
  } else {
    pipeline.outputNode = vec4(upscaled.rgb, 1) as never;
  }

  return {
    three,
    render(frame) {
      u.dt.value = frame.dt;
      u.time.value = frame.env.time;
      u.shutter.value = frame.camera.shutter;
      u.frameIndex.value = (u.frameIndex.value + 1) % 1024;
      u.cut.value = cutPending ? 1 : 0;
      cutPending = false;
      pipeline.render();
    },
    cut() {
      cutPending = true;
    },
  };
}
