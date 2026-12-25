/**
 * What becomes of a broken number (NaN, infinity) that the scene pass leaves behind. min(), max() and clamp() may keep a NaN or drop
 * it, and there are cards of both kinds, so whatever is a guard has to be a comparison. Runs the shaders three.js makes, on the
 * software device of tools/performance/soft, as both kinds of card.
 */
import { FloatType, NearestFilter, QuadMesh, RenderTarget } from 'three/webgpu';
import type { Node, NodeMaterial, Texture, WebGPURenderer } from 'three/webgpu';
import { Fn, safeHalfFloat, texture, uv, vec4 } from 'three/tsl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultParams, tapeParams } from '../../src/post/params';
import { quadMaterial } from '../../src/post/passes';
import { TILES_X, TILES_Y, createTiles, motionLengths } from '../../src/post/tiles';
import { PostUniforms } from '../../src/post/uniforms';
import { createRenderer, neutralFrame } from '../../src/render';
import type { GameRenderer } from '../../src/render/api';
import { dataOf, half, install, levelsOf, state } from '../../tools/performance/soft/device';

vi.setConfig({ testTimeout: 60_000 }); // every pixel is worked out on the processor, which may be busy

const WIDTH = 96;
const HEIGHT = 54;
type Paint = (color: Float32Array, velocity: Float32Array, depth: Float32Array) => void;

/** A renderer whose scene pass leaves behind what `paint` puts there. */
async function rendererOf(paint: Paint, nanStays: boolean): Promise<GameRenderer> {
  const { canvas } = install({ width: WIDTH, height: HEIGHT }) as unknown as { canvas: HTMLCanvasElement };
  state.runs = /post_|Upscale|Render /;
  state.nanStays = nanStays;
  state.scene = (color: object, velocity: object, depth: object) => {
    const [c, v, d] = [color, velocity, depth].map((t) => dataOf(levelsOf(t)[0]) as Float32Array);
    paint(c!, v!, d!);
    for (let i = 0; i < c!.length; i++) {
      c![i] = half(c![i]!);
      v![i] = half(v![i]!);
    }
  };
  return createRenderer(canvas, { quality: 'low' });
}
const numbersOf = (three: WebGPURenderer, map: Texture): Float32Array => {
  const { texture } = (three.backend as unknown as { get(o: object): { texture: object } }).get(map);
  return (dataOf(levelsOf(texture)[0]) as Float32Array).slice();
};
function drawn(three: WebGPURenderer, material: NodeMaterial, target: RenderTarget): Float32Array {
  three.setRenderTarget(target);
  new QuadMesh(material).render(three);
  three.setRenderTarget(null);
  return numbersOf(three, target.texture);
}
const floats = (w: number, h: number): RenderTarget => new RenderTarget(w, h, { depthBuffer: false, type: FloatType, magFilter: NearestFilter, minFilter: NearestFilter });

/** A wall with a pattern, a lamp on it, everything moving a little. */
const wall: Paint = (color, velocity, depth) => {
  for (let i = 0; i < color.length; i += 4) {
    const n = ((i / 4) * 7919) % 101;
    color.set([0.2 + n / 100, 0.3, 0.1 + n / 200, 1], i);
    velocity.set([0.01, -0.004, 0.01, 1], i);
    depth.set([Math.fround(0.004), 0, 0, 1], i);
  }
  color.set([9000, 5000, 1200, 1], 4 * 777);
};
const BROKEN: [number, number][] = [[NaN, 0], [Infinity, 65504], [-Infinity, 0], [-3, 0]];

afterEach(() => {
  state.nanStays = true;
});

describe.each([['keeps', true], ['drops', false]])('on a card whose min() and max() %s broken numbers', (_, nanStays) => {
  it('the upscaler takes a broken colour for black, and an infinite one for the brightest there is', async () => {
    const after = async (repaired: boolean): Promise<Float32Array> => {
      const r = await rendererOf((color, velocity, depth) => {
        wall(color, velocity, depth);
        // Beside the lamp, on it, and in open wall; one channel or all three.
        BROKEN.forEach(([broken, stands], k) => {
          color[4 * (776 + 2 * k)] = repaired ? stands : broken;
          color.fill(repaired ? stands : broken, 4 * (1500 + 5 * k), 4 * (1500 + 5 * k) + 3);
        });
      }, nanStays);
      const frame = neutralFrame();
      for (let i = 0; i < 4; i++) r.render(frame); // broken numbers would stay in the history
      return numbersOf(r.renderer, (r as unknown as { upscaler: { color: { value: Texture } } }).upscaler.color.value);
    };
    const broken = await after(false);
    expect(broken.every(Number.isFinite)).toBe(true);
    expect(broken).toEqual(await after(true));
    expect(Math.max(...broken)).toBeGreaterThan(1000); // the lamp is still there
  });

  it('that is what three\'s own guard makes of them', async () => {
    const r = await rendererOf((color, velocity, depth) => {
      wall(color, velocity, depth);
      BROKEN.forEach(([broken], k) => color.fill(broken, 4 * k, 4 * k + 3));
    }, nanStays);
    r.render(neutralFrame());
    const scene = (r as unknown as { sceneTarget: RenderTarget }).sceneTarget;
    const out = drawn(r.renderer, quadMaterial('test', safeHalfFloat(texture(scene.texture).load(r.nodes.texel(uv() as Node<'vec2'>)) as never) as unknown as Node), floats(scene.width, scene.height));
    BROKEN.forEach(([, stands], k) => expect(out[4 * k]).toBe(stands));
  });

  it('the search for the fastest motion passes over a speed that is no number', async () => {
    const fastest = async (speed: number): Promise<Float32Array> => {
      const r = await rendererOf((color, velocity, depth) => {
        wall(color, velocity, depth);
        for (let i = 0; i < velocity.length; i += 4 * 37) velocity[i] = speed;
      }, nanStays);
      r.render(neutralFrame());
      r.render(neutralFrame());
      const u = new PostUniforms(defaultParams(), tapeParams());
      u.output.value.set(WIDTH, HEIGHT);
      const tiles = createTiles({ ...r.nodes, color: r.nodes.velocity }, u);
      for (const pass of tiles.passes) drawn(r.renderer, pass.material, pass.target);
      return drawn(r.renderer, quadMaterial('test', tiles.fastest), floats(TILES_X, TILES_Y));
    };
    // Standing still instead of broken: neither may win against the wall.
    expect(await fastest(NaN)).toEqual(await fastest(0));
  });

  it('a surface whose speed is no number covers nothing, as when the shader clamped it', async () => {
    const r = await rendererOf((color, velocity, depth) => {
      wall(color, velocity, depth);
      [Infinity, -Infinity, NaN, 60000].forEach((speed, k) => { velocity[4 * (10 + k)] = speed; });
    }, nanStays);
    r.render(neutralFrame());
    r.render(neutralFrame());
    const scene = (r as unknown as { sceneTarget: RenderTarget }).sceneTarget;
    const u = new PostUniforms(defaultParams(), tapeParams());
    u.output.value.set(WIDTH, HEIGHT);
    const { pxLength, reachesAt, limit } = motionLengths({ ...r.nodes, color: r.nodes.velocity }, u);
    const at = uv() as Node<'vec2'>;
    const covers = (reach: Node<'float'>): Node<'float'> => reach.sub(0.25).add(1).clamp(0, 1) as Node<'float'>;
    const v = drawn(r.renderer, quadMaterial('test', Fn(() => {
      const now = reachesAt([at])[0]!;
      const before = pxLength(limit(r.nodes.motion(at))).mul(0.5) as Node<'float'>;
      return vec4(covers(now), covers(before), now, before);
    })() as Node), floats(scene.width, scene.height));
    for (let k = 0; k < 3; k++) expect(v[4 * (10 + k)]).toBe(0);
    expect(v[4 * 13]).toBe(1); // fast, but a number
    for (let i = 0; i < v.length; i += 4) {
      // The old way depended on the card: a NaN went on, or became 0 as now.
      if (Number.isNaN(v[i + 1])) expect(nanStays && v[i] === 0).toBe(true);
      else expect(Math.abs(v[i]! - v[i + 1]!)).toBeLessThan(1e-4);
      if (Number.isFinite(v[i + 3])) expect(Math.abs(v[i + 2]! - v[i + 3]!)).toBeLessThan(1e-3);
    }
  });
});
