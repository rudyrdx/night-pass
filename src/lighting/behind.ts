/**
 * The depth of what is behind a see-through pixel, read from the scene's own depth buffer.
 *
 * three's viewport depth node copies the whole depth buffer first, because a buffer that is being drawn into may not
 * be read. But everything see-through only tests against the depth and never writes it, and for that WebGPU has a
 * read-only depth buffer: tested against and read in the same pass. So where three would copy, the pass is closed and
 * opened again with the depth buffer read-only. It stays so to the end of the pass: from there on NO MATERIAL MAY
 * WRITE DEPTH, or the graphics device refuses the whole pass (the renderer checks this at warm-up).
 *
 * This reaches into three 0.188's WebGPU backend, in the way its own copyFramebufferToTexture() does it. Look here
 * first when three is upgraded. Where there is no depth texture to read, three's copy is made as before.
 */
import { DepthTexture, FloatType, type Node } from 'three/webgpu';
import { screenUV, viewportDepthTexture } from 'three/tsl';

/** What is used of three's WebGPU backend. */
interface PassData {
  currentPass: { end(): void } | null;
  encoder: { beginRenderPass(descriptor: unknown): PassData['currentPass'] };
  descriptor: {
    colorAttachments: { loadOp: string }[];
    depthStencilAttachment?: { depthReadOnly: boolean; depthLoadOp: string | undefined; depthStoreOp: string | undefined };
  };
}
interface Context {
  viewport: boolean;
  scissor: boolean;
}
interface Backend {
  get(context: Context): PassData;
  updateViewport(context: Context): void;
  updateScissor(context: Context): void;
  _continueTimestampQuery(descriptor: PassData['descriptor']): void;
  _resetRenderContextData(data: PassData): void;
}
interface Renderer {
  backend: Backend;
  getRenderTarget(): { depthTexture: DepthTexture | null } | null;
  _currentRenderContext: Context | null;
  _precompilationState: unknown;
}

/** Ends the pass that is being drawn and goes on in one that may read its own depth buffer. */
export function continueWithReadOnlyDepth(renderer: Renderer): void {
  const { backend, _currentRenderContext: context } = renderer;
  const data = backend.get(context!);
  const { descriptor } = data;
  const depth = descriptor.depthStencilAttachment!;
  data.currentPass!.end();
  for (const color of descriptor.colorAttachments) color.loadOp = 'load';
  // Nothing is loaded or stored of a buffer that cannot change; naming either would be an error.
  depth.depthReadOnly = true;
  depth.depthLoadOp = depth.depthStoreOp = undefined;
  backend._continueTimestampQuery(descriptor);
  data.currentPass = data.encoder.beginRenderPass(descriptor);
  // three keeps this description for the next frame.
  depth.depthReadOnly = false;
  depth.depthLoadOp = 'load';
  depth.depthStoreOp = 'store';
  backend._resetRenderContextData(data);
  if (context!.viewport) backend.updateViewport(context!);
  if (context!.scissor) backend.updateScissor(context!);
}

/** three's own copy is a 24-bit texture, which cannot receive the 32-bit float depth a reversed depth buffer uses. */
const copy = new DepthTexture(1, 1);
copy.type = FloatType;
copy.name = 'scene depth copy (transparent materials)';

interface ViewportNode {
  value: DepthTexture;
  updateReference(frame: { renderer: Renderer }): DepthTexture;
  updateBefore(frame: { renderer: Renderer }): boolean | undefined;
}

const node = (viewportDepthTexture as unknown as (uv: Node, level: null, copy: DepthTexture) => ViewportNode)(screenUV, null, copy);
const { updateReference, updateBefore } = node;
const depthOf = (renderer: Renderer): DepthTexture | null => renderer.getRenderTarget()?.depthTexture ?? null;

node.updateReference = function (frame) {
  const own = depthOf(frame.renderer);
  return own ? (this.value = own) : updateReference.call(this, frame);
};
node.updateBefore = function (frame) {
  if (!depthOf(frame.renderer)) return updateBefore.call(this, frame);
  if (frame.renderer._precompilationState !== null) return false;
  continueWithReadOnlyDepth(frame.renderer);
  return undefined;
};

/** Reversed depth of the nearest opaque surface at this pixel. For see-through materials in the scene pass. */
export const depthBehind = (node as unknown as Node<'vec4'> & { r: Node<'float'> }).r;
