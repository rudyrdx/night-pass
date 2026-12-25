import type { Node, TextureNode } from 'three/webgpu';
import { Vector2 } from 'three/webgpu';
import { Fn, If, hash, int, ivec2, max, mix, sin, smoothstep, sqrt, texture, uv, vec2, vec3, vec4 } from 'three/tsl';
import type { EffectInputs } from '../render/api';
import type { LightNodes } from './light';
import { NOISE_SIGMA, NOISE_SIZE } from './noise';
import type { PostUniforms } from './uniforms';
import { SidePasses, everywhere, fit, quadMaterial, smallTarget } from './passes';

type F = Node<'float'>;
type V2 = Node<'vec2'>;
type V3 = Node<'vec3'>;

/** Lines the tape holds in one picture. */
const TAPE_LINES = 480;
/** Weights of five neighbours along a line (binomial). */
const ALONG = [1, 4, 6, 4, 1].map((w) => w / 16);
/** Where late colour comes from: distance to the left as a share of `tapeBleed`, and its weight. The rest is in place. */
const BLEED = [[0.7, 0.2], [1.25, 0.16], [1.85, 0.11], [2.6, 0.07]] as const;
const IN_PLACE = 1 - BLEED.reduce((sum, [, w]) => sum + w, 0);
const LUMA = vec3(0.299, 0.587, 0.114);

export interface Tape {
  /** Number of the tape line at this height. */
  line(y: F): F;
  /** Sideways shift of a line, in 1080-line pixels: no line starts at quite the same place as the one above it. */
  wobble(line: F): F;
  /** The recorded picture, as scene light. */
  picture(at: V2, pixel: V2, gain: F): V3;
  /** What the tape adds when it is played. `black` is the level that black is lifted to here. Levels (sRGB-encoded) in and out. */
  playBack(shown: V3, screen: V2, aspect: F, line: F, black: F): V3;
  dispose(): void;
}

/**
 * Recording to tape, `look` > 0. Its parts, all from one cause (too little bandwidth along a line, and a
 * mechanical transport): brightness blurred sideways with an overshoot after edges, colour far coarser
 * than brightness and late, so it runs to the right; coarse noise; raised black; lines that do not quite
 * line up; now and then a line that is lost.
 */
export function createTape(inputs: EffectInputs, light: LightNodes, noise: TextureNode, u: PostUniforms): Tape {
  const { p } = u;
  const { color } = inputs;

  // Half-size copy in the levels a recorder sees: clipped, then square root. Blurring light instead would let
  // one lamp, thousands of times brighter than white, fill the whole width of the blur. Blurring the full-size
  // picture with a few far-apart samples would turn every distant light into a pattern of dots.
  const target = smallTarget('tape');
  const material = quadMaterial(
    'tape',
    Fn(() => {
      const here = uv();
      const t = everywhere(vec2(0.5).div(vec2(color.size(int(0)) as Node<'ivec2'>)) as V2);
      const gain = everywhere(mix(p.manualGain, light.gain.load(ivec2(0, 0)).r, p.exposureOn).mul(u.huntGain) as F);
      const sum = vec3(0).toVar();
      for (const [x, y] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
        sum.addAssign(sqrt(color.sample(here.add(t.mul(vec2(x, y)))).rgb.mul(gain).clamp(0, 3)));
      }
      return vec4(sum.mul(0.25), 1);
    })(),
  );
  const size = new Vector2();
  const passes = new SidePasses('Bodycam tape', (draw, renderer) => {
    fit(target, renderer.getDrawingBufferSize(size), 2);
    if (p.look.value > 0) draw(material, target);
  });
  passes.addMaterial(material);
  const recorded = passes.output(target);

  return {
    line: (y) => y.mul(TAPE_LINES).floor() as F,

    wobble: (line) => hash(line.add(u.noiseStep.mul(613))).sub(0.5).mul(1.3)
      .add(sin(line.mul(0.043).add(u.noiseStep.mul(0.9))).mul(0.35))
      .add(sin(line.mul(0.011).sub(u.noiseStep.mul(0.37))).mul(0.45))
      .mul(p.tapeJitter) as F,

    picture(at, pixel, gain) {
      const near = (x: F): V3 => recorded.sample(at.add(vec2(pixel.x.mul(x), 0))).level(int(0)).rgb as V3;
      const sum = vec3(0).toVar();
      ALONG.forEach((w, i) => sum.addAssign(near(p.tapeSoftness.mul(i - 2) as F).mul(w)));
      const soft = sum.dot(LUMA).toVar();
      const colour = sum.mul(IN_PLACE).toVar();
      const left = BLEED.map(([x, w]) => {
        const c = near(p.tapeBleed.mul(-x) as F).toVar();
        colour.addAssign(c.mul(w));
        return c;
      });
      const tint = colour.sub(colour.dot(LUMA)); // the weights of LUMA add up to 1, so the brightness of the sum is taken off once
      // After an edge the line first goes too far, then a little the other way.
      const ring = soft.sub(left[0]!.dot(LUMA)).sub(soft.sub(left[1]!.dot(LUMA)).mul(0.45)).clamp(-0.5, 0.5);
      const bright = max(soft.add(ring.mul(p.tapeRinging)), 0);
      const mixed = max(vec3(bright).add(tint), vec3(0)).toVar();
      return mixed.mul(mixed).div(gain) as unknown as V3;
    },

    playBack(shown, screen, aspect, line, black) {
      const y = shown.dot(LUMA).toVar();
      const tint = shown.sub(y).mul(smoothstep(0.72, 0.98, y).mul(p.tapeWhite).oneMinus()).toVar();

      // Brightness noise lies along the lines; colour comes in bigger patches that drift and fade over.
      const px = screen.mul(vec2(aspect, 1)).mul(1080 / NOISE_SIZE).toVar();
      const grain = noise.sample(px.mul(vec2(0.85, 1.4)).add(u.noiseNow.wz)).level(int(0)).g.sub(0.5);
      const patch = (offset: V2) => noise.sample(px.mul(vec2(0.55, 0.8)).add(offset)).level(int(0)).ba.sub(0.5);
      const share = u.crawlMix;
      const other = share.oneMinus();
      const patches = patch(u.crawl.xy as V2).mul(share).add(patch(u.crawl.zw as V2).mul(other))
        .div(sqrt(share.mul(share).add(other.mul(other)))).toVar();
      const quiet = y.mul(0.55).oneMinus().toVar(); // bright parts hide it
      y.addAssign(grain.mul(p.tapeNoise.div(NOISE_SIGMA)).mul(quiet));
      const c = patches.mul(p.tapeChroma.div(NOISE_SIGMA)).mul(quiet).toVar();
      tint.addAssign(vec3(c.y.mul(1.4), c.x.mul(-0.34).sub(c.y.mul(0.71)), c.x.mul(1.77)));

      y.assign(y.mul(black.oneMinus()).add(black));

      // A flake missing from the tape: a pale streak one line high that dies away to the right.
      If(u.dropout.w.greaterThan(0).and(line.equal(u.dropout.x.mul(TAPE_LINES).floor())), () => {
        const along = screen.x.sub(u.dropout.y).div(u.dropout.z).toVar();
        const ragged = hash(screen.x.mul(300).floor().add(line)).mul(0.5).add(0.5);
        const lost = along.greaterThan(0).and(along.lessThan(1)).select(along.oneMinus().mul(u.dropout.w).mul(ragged), 0).toVar();
        y.assign(mix(y, 0.62, lost));
        tint.mulAssign(lost.oneMinus());
      });
      return vec3(y).add(tint).clamp(0, 1) as V3;
    },

    dispose: () => passes.dispose(),
  };
}
