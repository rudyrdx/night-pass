import { RenderTarget } from 'three/webgpu';
import { expect, it } from 'vitest';
import { limitMipLevels } from './mipmaps';

it('keeps the base image and just the sampled levels, including after a tiny resize', () => {
  const target = new RenderTarget(640, 360, { generateMipmaps: true });
  try {
    for (const [width, height, levels] of [[640, 360, 5], [8, 5, 4], [2, 7, 3], [1, 1, 1], [800, 450, 5]]) {
      target.setSize(width, height);
      limitMipLevels(target, 4);
      expect(target.texture.mipmaps).toHaveLength(levels);
      expect(target.texture.generateMipmaps).toBe(true);
    }
  } finally {
    target.dispose();
  }
});
