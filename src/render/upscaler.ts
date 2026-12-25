/**
 * Temporal anti-aliasing and upscaling in one pass.
 *
 * The reconstruction kernel and jitter convention follow three.js r188 `TAAUNode` (MIT licence).
 * What differs, because of this game:
 * - History is validated in view-space metres with the surface's own depth motion. The stock node assumes a
 *   static world, so a dashboard travelling with the camera would lose its history on every frame.
 * - The motion of a nearer neighbour is borrowed only at outlines, never on slopes like the road.
 * - Each pixel remembers how many samples it holds, so areas revealed behind the pillars and the
 *   wheel converge in a few frames.
 * - Light is averaged as light, without the usual brightness weighting. Weighting hides single-pixel
 *   sparkles, but a 20,000 cd/m² lamp then loses most of its energy whenever its edge crosses a pixel, and
 *   the glow built from it pulses. Lamp test, total light over 48 frames, standard deviation / mean:
 *   1.1% and 1.5% this way (two runs), 3.8% and 4.8% with square- and cube-root weighting (one run each).
 * - History is read with a sharp filter; bilinear reads soften the road a little more each frame.
 * - The alpha of the colour stays 1, although the number of samples a pixel holds would fit there and make the second target half as
 *   wide: with a number of its own at every pixel a card packs the picture worse, and everybody who reads it pays (measured on a
 *   GTX 1060: this pass +4%, the light's first copy +18%).
 */
import { HalfFloatType, NearestFilter, NodeMaterial, NoBlending, QuadMesh, RenderTarget, RGFormat, Vector2 } from 'three/webgpu';
import type { Node, Texture, TextureNode, WebGPURenderer } from 'three/webgpu';
import { float, Fn, If, ivec2, max, mix, outputStruct, safeHalfFloat, smoothstep, struct, texture, uniform, uv, vec2, vec3, vec4 } from 'three/tsl';
import { haltonSequence } from 'three/addons/math/Halton.js';
import type { SceneNodes } from './api';

export const JITTER = haltonSequence(2, 3, 16).map(([x, y]) => [x! - 0.5, y! - 0.5] as const);

type StructFields = { get(name: string): Node };
const Resolved = struct({ color: 'vec4', held: 'vec2' });

const toYCoCg = (c: Node<'vec3'>) => {
  const sides = c.x.add(c.z).mul(0.25).toConst();
  const green = c.y.mul(0.5).toConst();
  return vec3(green.add(sides), c.x.sub(c.z).mul(0.5), green.sub(sides));
};
const fromYCoCg = (c: Node<'vec3'>) =>
  vec3(c.x.add(c.y).sub(c.z), c.x.add(c.z), c.x.sub(c.y).sub(c.z));

export class TemporalUpscaler {
  /** Upscaled linear HDR colour. Its `.value` alternates between two textures; always go through the node. */
  readonly color: TextureNode;
  readonly jitter = uniform(new Vector2());

  /** Tuning, live. */
  readonly tuning = {
    maxSamplesStill: uniform(24),
    maxSamplesMoving: uniform(10),
    clipStill: uniform(1.5),
    clipMoving: uniform(1.0),
    /** Samples a pixel keeps when its history looks like another surface. The colour clip removes what is wrong. */
    keepOnReveal: uniform(2),
    /** Depth change, relative, that counts as another surface. */
    revealDepth: uniform(0.06),
  };

  private current: RenderTarget;
  private previous: RenderTarget;
  private readonly historyColor: TextureNode;
  private readonly historyMeta: TextureNode;
  private readonly restart = uniform(1);
  private readonly quad: QuadMesh;

  constructor(sceneColor: TextureNode, nodes: SceneNodes) {
    this.current = makeTarget('A');
    this.previous = makeTarget('B');
    this.color = texture(this.current.textures[0]!);
    this.historyColor = texture(this.previous.textures[0]!);
    this.historyMeta = texture(this.previous.textures[1]!);

    const material = new NodeMaterial();
    material.name = 'Upscale';
    material.blending = NoBlending;
    material.depthTest = false;
    material.depthWrite = false;
    material.fragmentNode = this.build(sceneColor, nodes);
    this.quad = new QuadMesh(material);
    this.quad.name = 'Upscale';
  }

  setSize(width: number, height: number): boolean {
    if (this.current.width === width && this.current.height === height) return false;
    this.current.setSize(width, height);
    this.previous.setSize(width, height);
    return true;
  }

  render(renderer: WebGPURenderer, restart: boolean): void {
    const swap = this.previous;
    this.previous = this.current;
    this.current = swap;
    this.historyColor.value = this.previous.textures[0] as Texture;
    this.historyMeta.value = this.previous.textures[1] as Texture;
    this.color.value = this.current.textures[0] as Texture;
    this.restart.value = restart ? 1 : 0;
    renderer.setRenderTarget(this.current);
    this.quad.render(renderer);
    renderer.setRenderTarget(null);
  }

  dispose(): void {
    this.current.dispose();
    this.previous.dispose();
    (this.quad.material as NodeMaterial).dispose();
  }

  private build(sceneColor: TextureNode, nodes: SceneNodes) {
    const { renderSize, outputSize } = nodes.u;
    const result = (Fn(() => {
      const here = uv();
      const p = here.mul(renderSize).toConst();
      // Input texel (m, n) was rendered at (m + 0.5 + jitter).
      const centre = p.sub(0.5).sub(this.jitter).round().toConst();
      const last = renderSize.sub(1);
      const neighbour = (x: number, y: number) => centre.add(vec2(x, y)).clamp(vec2(0), last).toConst();

      // Depths around this pixel, as 1/distance: linear across any flat surface, however steep the view.
      const around = [-1, 0, 1].flatMap((y) => [-1, 0, 1].map((x) => {
        const texel = neighbour(x, y);
        return { texel, inverse: nodes.closeness(ivec2(texel) as Node<'ivec2'>).toConst() };
      }));
      const middle = around[4]!.inverse;
      const closest = around.map((a) => a.inverse).reduce((a, b) => a.max(b) as never).toConst();
      const furthest = around.map((a) => a.inverse).reduce((a, b) => a.min(b) as never).toConst();

      // Just outside the outline of something nearer: move with that thing, so its edge stays smooth.
      // Not on a plain slope, where one side is always "nearer". By calculation, borrowing its motion there
      // is off by up to a fifth of a pixel per frame on the near road, always the same way. The demo's error
      // figures did not change with this, so it is a precaution, not a proven gain.
      const outline = closest.sub(middle).greaterThan(middle.sub(furthest).mul(1.5).add(middle.mul(0.02))).toConst();
      const texel = around[4]!.texel.toVar();
      If(outline, () => {
        // The first of the nearest: from the last to the first, so that it has the last word.
        for (const a of [...around].reverse()) texel.assign(a.inverse.equal(closest).select(a.texel, texel));
      });
      const distance = outline.select(closest, middle).reciprocal().toConst();

      // On an unbroken surface, take the motion at exactly this point (the samples sit off the grid by the
      // jitter). At any break in depth a blend of two motions belongs to neither side, so take one texel's.
      const broken = closest.sub(middle).max(middle.sub(furthest))
        .greaterThan(closest.sub(middle).min(middle.sub(furthest)).mul(1.5).add(middle.mul(0.02))).toConst();
      const smoothMotion = nodes.velocity.sample(p.sub(this.jitter).div(renderSize)).toConst();
      const blend = broken.not().and(smoothMotion.w.greaterThan(0.99));
      const texelMotion = nodes.velocity.load(ivec2(texel)).toConst();
      const motion = blend.select(smoothMotion.xy, texelMotion.xy).mul(vec2(0.5, -0.5)).mul(nodes.u.cut.oneMinus()).toVar();
      If(blend.or(texelMotion.w.greaterThan(0.5)).not(), () => {
        motion.assign(nodes.skyMotion(texel.add(0.5).div(renderSize)));
      });
      const motionPixels = motion.mul(outputSize).length().toConst();
      const moving = smoothstep(0.25, 4, motionPixels).toConst();
      const from = here.sub(motion).toConst();

      // Where was this surface, in metres from the camera, one frame ago? Compare with what was stored.
      const expected = distance.add(texelMotion.z).max(0.01).toConst();
      const meta = this.historyMeta.sample(from).toConst();
      const occluder = expected.sub(meta.x).div(expected);
      const slack = closest.div(furthest).sub(1).add(this.tuning.revealDepth).toConst();
      const same = smoothstep(slack, slack.mul(2), occluder).oneMinus();
      const onScreen = from.greaterThanEqual(0).all().and(from.lessThanEqual(1).all());
      const held = onScreen.select(mix(meta.y.min(this.tuning.keepOnReveal), meta.y, same), 0)
        .mul(this.restart.oneMinus()).toConst();
      const hasHistory = held.greaterThan(0.5).toConst();

      // Lanczos-2 over the jittered samples, one output pixel wide once there is history to lean on.
      const widen = outputSize.x.div(renderSize.x).min(1.99);
      const kernel = hasHistory.select(widen, 1).toConst();
      const sum = vec3(0).toVar();
      const weight = float(0).toVar();
      const m1 = vec3(0).toVar();
      const m2 = vec3(0).toVar();
      const mixed = vec2(0).toVar();
      const low = vec3(1e9).toVar();
      const high = vec3(-1e9).toVar();
      // Squared distance to each column (x) and each row (y) of samples.
      const squares = [-1, 0, 1].map((k) => {
        const delta = p.sub(centre.add(k).add(0.5).add(this.jitter)).mul(kernel).toConst();
        return delta.mul(delta).toConst();
      });
      for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) {
        const d2 = squares[x + 1]!.x.add(squares[y + 1]!.y).toConst();
        const taper = d2.mul(0.25).oneMinus().max(0).toConst();
        const w = d2.oneMinus().mul(taper).mul(taper).mul(taper).toConst();
        // A broken number in the scene (NaN) becomes 0 here, by a comparison: what max() makes of it is up to the card.
        const c = toYCoCg(safeHalfFloat(sceneColor.load(ivec2(neighbour(x, y)))).rgb.toConst()).toConst();
        sum.addAssign(c.mul(w));
        weight.addAssign(w);
        m1.addAssign(c);
        m2.addAssign(c.mul(c));
        mixed.addAssign(c.yz.mul(c.x));
        low.assign(low.min(c));
        high.assign(high.max(c));
      }
      const mean = m1.div(9).toConst();
      const fresh = weight.greaterThan(0.02).select(sum.div(weight.max(0.02)), mean).clamp(low, high).toConst();

      // Pull history towards colours that exist here now. Brightness first, then hue: at an edge the colours
      // lie on a line between the two sides, so the hue that belongs to a brightness is known. A plain box
      // would let light from the headlight pool the edge has just left linger as a pale rim.
      const variance = m2.div(9).sub(mean.mul(mean)).max(0).toConst();
      const covariance = mixed.div(9).sub(mean.yz.mul(mean.x)).toConst();
      const slope = covariance.div(variance.x.add(1e-9)).toConst();
      const spare = variance.yz.sub(covariance.mul(slope)).max(0).sqrt();
      const gamma = mix(this.tuning.clipStill, this.tuning.clipMoving, moving).toConst();
      const reach = variance.x.sqrt().mul(gamma).toConst();
      const old = toYCoCg(this.sharpHistory(from, outputSize).toConst()).toConst();
      const light = old.x.clamp(low.x.max(mean.x.sub(reach)), high.x.min(mean.x.add(reach))).toConst();
      const hue = mean.yz.add(slope.mul(light.sub(mean.x))).toConst();
      const play = spare.mul(gamma).add(light.mul(0.004)).toConst();
      const clipped = vec3(light, old.yz.clamp(hue.sub(play), hue.add(play))).toConst();

      const contribution = weight.mul(kernel).mul(kernel).clamp(0.05, 2).toConst();
      const total = held.add(contribution).toConst();
      const blended = mix(fresh, clipped, held.div(total));
      const cap = mix(this.tuning.maxSamplesStill, this.tuning.maxSamplesMoving, moving);

      return Resolved(safeHalfFloat(vec4(fromYCoCg(blended), 1)), vec2(distance, total.min(cap)));
    })() as unknown as { toConst(): StructFields }).toConst();
    return outputStruct(result.get('color'), result.get('held'));
  }

  /** Catmull-Rom in five bilinear reads. */
  private sharpHistory(at: Node<'vec2'>, size: Node<'vec2'>): Node<'vec3'> {
    const pos = at.mul(size).toConst();
    const c = pos.sub(0.5).floor().add(0.5).toConst();
    const f = pos.sub(c).toConst();
    // The four weights of a Catmull-Rom curve, the two in the middle as one: with g = 1 - f they are -f g g / 2, 1 + f g / 2, -f f g / 2.
    const g = f.oneMinus().toConst();
    const bow = f.mul(g).mul(0.5).toConst();
    const w0 = bow.mul(g).negate().toConst();
    const w3 = bow.mul(f).negate().toConst();
    const w12 = bow.add(1).toConst();
    const w2 = f.mul(f.mul(f.mul(-1.5).add(2)).add(0.5)).toConst();
    const u0 = c.sub(1).div(size).toConst();
    const u12 = c.add(w2.div(w12)).div(size).toConst();
    const u3 = c.add(2).div(size).toConst();
    const read = (x: Node<'float'>, y: Node<'float'>) => this.historyColor.sample(vec2(x, y)).rgb;
    const kTop = w12.x.mul(w0.y).toConst();
    const kLeft = w0.x.mul(w12.y).toConst();
    const kMid = w12.x.mul(w12.y).toConst();
    const kRight = w3.x.mul(w12.y).toConst();
    const kBottom = w12.x.mul(w3.y).toConst();
    const sum = read(u12.x, u0.y).mul(kTop)
      .add(read(u0.x, u12.y).mul(kLeft))
      .add(read(u12.x, u12.y).mul(kMid))
      .add(read(u3.x, u12.y).mul(kRight))
      .add(read(u12.x, u3.y).mul(kBottom));
    return sum.div(kTop.add(kLeft).add(kMid).add(kRight).add(kBottom)).max(0);
  }
}

function makeTarget(name: string): RenderTarget {
  const target = new RenderTarget(1, 1, { count: 2, type: HalfFloatType, depthBuffer: false });
  target.textures[0]!.name = `Upscale ${name}`;
  const meta = target.textures[1]!;
  meta.name = `Upscale ${name} / depth and count`;
  meta.format = RGFormat;
  meta.minFilter = NearestFilter;
  meta.magFilter = NearestFilter;
  return target;
}
