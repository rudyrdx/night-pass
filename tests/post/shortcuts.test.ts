/**
 * The post chain leaves out work by using that two ways of writing something are the same number. Here both ways are run, as the
 * shaders three.js makes of them, on the software device of tools/performance/soft.
 */
import { DataTexture, FloatType, LinearFilter, NearestFilter, QuadMesh, RenderTarget, RGBAFormat, WebGPURenderer } from 'three/webgpu';
import type { Node, NodeMaterial } from 'three/webgpu';
import { Fn, float, int, ivec2, mx_noise_float, screenCoordinate, texture, uv, vec2, vec3, vec4 } from 'three/tsl';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { sheetNoise } from '../../src/post/haze';
import { grow, growNext, shrink } from '../../src/post/light';
import { defaultParams, tapeParams } from '../../src/post/params';
import { quadMaterial } from '../../src/post/passes';
import { TILES_X, TILES_Y, createTiles } from '../../src/post/tiles';
import { PostUniforms } from '../../src/post/uniforms';
import { createRenderer, neutralFrame } from '../../src/render';
import type { SceneNodes } from '../../src/render/api';
import { dataOf, install, levelsOf, state } from '../../tools/performance/soft/device';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 }); // every pixel is worked out on the processor, which may be busy

const { canvas } = install({ width: 96, height: 54 }) as unknown as { canvas: HTMLCanvasElement };
let three: WebGPURenderer;
let nodes: SceneNodes;

function draw(material: NodeMaterial, target: RenderTarget): void {
  three.setRenderTarget(target);
  new QuadMesh(material).render(three);
  three.setRenderTarget(null);
}

/** Every number of a picture whose pixels are `fragment`. */
function drawn(fragment: Node, w = 96, h = 54): Float32Array {
  const target = new RenderTarget(w, h, { depthBuffer: false, type: FloatType, magFilter: NearestFilter, minFilter: NearestFilter });
  draw(quadMaterial('test', fragment), target);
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

  it.each([[23, 12, 11, 6], [40, 23, 20, 11], [34, 34, 17, 17], [2, 1, 1, 1]])('the smallest picture of the glow, never drawn (from %i x %i to %i x %i)', (w, h, w2, h2) => {
    const map = new DataTexture(Float32Array.from({ length: w * h * 4 }, () => random() * 4), w, h, RGBAFormat, FloatType);
    map.magFilter = map.minFilter = LinearFilter;
    map.needsUpdate = true;
    const source = texture(map);
    const next = new RenderTarget(w2, h2, { depthBuffer: false, type: FloatType, magFilter: LinearFilter, minFilter: LinearFilter });
    const { filterSteps } = state;
    state.filterSteps = 0; // textures filtered by the fraction itself, not by a card's 256 steps of it
    try {
      draw(quadMaterial('test', shrink(source)), next);
      const off = drawn(Fn(() => {
        const at = uv() as Node<'vec2'>;
        return growNext(source, vec2(w2, h2) as Node<'vec2'>, at).sub(grow(texture(next.texture), at)).abs();
      })() as Node, w, h);
      expect(Math.max(...off)).toBeLessThan(2e-5);
    } finally {
      state.filterSteps = filterSteps;
    }
  });

  it('the fastest motion around a tile is the fastest of all its samples', () => {
    const u = new PostUniforms(defaultParams(), tapeParams());
    u.output.value.set(canvas.width, canvas.height);
    u.p.maxBlur.value = 1e6; // the length itself, not where it is cut off
    const { passes, fastest } = createTiles({ ...nodes, color: nodes.velocity }, u);
    for (const pass of passes) draw(pass.material, pass.target);
    const found = drawn(fastest, TILES_X, TILES_Y);
    // The same by hand: 24 x 24 places in each tile, the length of the motion there in px of a 1080-line picture.
    const n = 24;
    const all = drawn(nodes.motion(uv() as Node<'vec2'>).mul(vec2(canvas.width / canvas.height, 1).mul(1080)).length().mul(vec4(1)) as Node, TILES_X * n, TILES_Y * n);
    const tile = Float32Array.from({ length: TILES_X * TILES_Y }, (_, k) => {
      const x = (k % TILES_X) * n;
      const y = Math.floor(k / TILES_X) * n;
      let most = 0;
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) most = Math.max(most, all[((y + j) * TILES_X * n + x + i) * 4]!);
      return most;
    });
    for (let y = 0; y < TILES_Y; y++) for (let x = 0; x < TILES_X; x++) {
      let most = 0;
      for (let j = Math.max(0, y - 1); j <= Math.min(TILES_Y - 1, y + 1); j++) for (let i = Math.max(0, x - 1); i <= Math.min(TILES_X - 1, x + 1); i++) most = Math.max(most, tile[j * TILES_X + i]!);
      const got = found[(y * TILES_X + x) * 4 + 2]!;
      expect(Math.abs(got / most - 1)).toBeLessThan(5e-4); // 16 bits
    }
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
