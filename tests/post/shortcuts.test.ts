/**
 * The post chain leaves out work by using that two ways of writing something are the same number. Here both ways are run, as the
 * shaders three.js makes of them, on the software device of tools/performance/soft.
 */
import { FloatType, NearestFilter, QuadMesh, RenderTarget, WebGPURenderer } from 'three/webgpu';
import type { Node, NodeMaterial } from 'three/webgpu';
import { float, int, ivec2, mx_noise_float, screenCoordinate, uv, vec2, vec3, vec4 } from 'three/tsl';
import { beforeAll, describe, expect, it } from 'vitest';
import { sheetNoise } from '../../src/post/haze';
import { quadMaterial } from '../../src/post/passes';
import { createRenderer, neutralFrame } from '../../src/render';
import type { SceneNodes } from '../../src/render/api';
import { dataOf, install, levelsOf, state } from '../../tools/performance/soft/device';

const { canvas } = install({ width: 96, height: 54 }) as unknown as { canvas: HTMLCanvasElement };
let three: WebGPURenderer;
let nodes: SceneNodes;

/** Every number of a picture whose pixels are `fragment`. */
function drawn(fragment: Node, w = 96, h = 54): Float32Array {
  const target = new RenderTarget(w, h, { depthBuffer: false, type: FloatType, magFilter: NearestFilter, minFilter: NearestFilter });
  const material: NodeMaterial = quadMaterial('test', fragment);
  three.setRenderTarget(target);
  new QuadMesh(material).render(three);
  three.setRenderTarget(null);
  const { texture: made } = (three.backend as unknown as { get(o: object): { texture: object } }).get(target.texture);
  return dataOf(levelsOf(made)[0]) as Float32Array;
}

const random = (() => { let a = 7; return () => (a = (Math.imul(a, 48271) >>> 0) % 2147483647) / 2147483647; })();

beforeAll(async () => {
  state.runs = /post_|Upscale|Render /;
  const depths = Array.from({ length: 4096 }, () => random());
  // What the scene pass leaves behind: any depth, any motion, a quarter of it empty sky.
  state.scene = (color: object, velocity: object, depth: object) => {
    const [c, v, d] = [color, velocity, depth].map((t) => dataOf(levelsOf(t)[0]) as Float32Array);
    for (let i = 0; i < c!.length; i += 4) {
      const n = depths[(i / 4) % 4096]!;
      c!.set([n, n, n, 1], i);
      d!.set([n < 0.25 ? 0 : Math.fround(n ** 6), 0, 0, 1], i);
      v!.set(n < 0.25 ? [0, 0, 0, 0] : [Math.fround(n - 0.6), Math.fround(0.4 - n), n, 1], i);
    }
  };
  const r = await createRenderer(canvas, { quality: 'low' });
  const frame = neutralFrame();
  r.render(frame);
  frame.camera.orientation = [0, Math.sin(0.02), 0, Math.cos(0.02)]; // turned: the sky moves
  r.render(frame);
  three = r.renderer;
  nodes = r.nodes;
});

describe('what the post chain leaves out makes no difference', () => {
  it('the noise in a sheet is three\'s noise at whole numbers of z, to the bit', () => {
    const at = uv().mul(vec2(61, 37)).sub(vec2(30, 11)) as Node<'vec2'>;
    const v = drawn(vec4(sheetNoise(at, int(7)), mx_noise_float(vec3(at, 7)), sheetNoise(at, int(0)), mx_noise_float(vec3(at, 0))) as Node);
    let size = 0;
    for (let i = 0; i < v.length; i += 4) {
      expect(v[i]).toBe(v[i + 1]);
      expect(v[i + 2]).toBe(v[i + 3]);
      size = Math.max(size, Math.abs(v[i]!));
    }
    expect(size).toBeGreaterThan(0.4);
  });

  it('closeness is one over the distance', () => {
    const texel = ivec2(screenCoordinate.xy) as Node<'ivec2'>;
    const { renderSize } = nodes.u;
    const v = drawn(vec4(nodes.closeness(texel), nodes.viewDistance(vec2(texel).add(0.5).div(renderSize) as Node<'vec2'>), 0, 1) as Node, 40, 30);
    for (let i = 0; i < v.length; i += 4) expect(Math.abs(v[i]! * v[i + 1]! - 1)).toBeLessThan(1e-6);
  });

  it('where nothing was drawn, the motion is that of the sky, and elsewhere what the scene wrote', () => {
    const at = uv() as Node<'vec2'>;
    const stored = nodes.velocity.load(nodes.texel(at));
    const empty = stored.w.lessThanEqual(0.5);
    const mine = empty.select(nodes.skyMotion(at), stored.xy.mul(vec2(0.5, -0.5)));
    const v = drawn(vec4(mine.sub(nodes.motion(at)).abs().dot(vec2(1)), nodes.motion(at).length(), empty.select(float(1), float(0)), 1) as Node);
    let sky = 0;
    for (let i = 0; i < v.length; i += 4) {
      expect(v[i]).toBe(0);
      expect(v[i + 1]).toBeGreaterThan(0);
      sky += v[i + 2]!;
    }
    expect(sky).toBeGreaterThan(500);
  });
});
