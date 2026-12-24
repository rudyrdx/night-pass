import type { RenderTarget } from 'three/webgpu';

/**
 * Three r188 uses a render target's mipmaps.length for the allocation, including
 * the base level. WebGPU then generates one pass per additional level. The
 * target owns the images, so no CPU mip data is needed. Call after resizing.
 */
export function limitMipLevels(target: RenderTarget, lastLevel: number): void {
  const maxLevel = Math.floor(Math.log2(Math.max(target.width, target.height)));
  target.texture.mipmaps.length = 1 + Math.min(lastLevel, maxLevel);
}
