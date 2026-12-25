/**
 * Light that bright sources throw on the glass itself.
 *
 * Wet, dirty glass scatters a little of every lamp and sign over the whole pane.
 * That scattered light is what a driver sees as a veil around a lamp, and it is
 * what lights the beads near it. Two small passes work it out once per frame:
 *
 *   sources  256 x 128 with mip levels: only what is far brighter than a lit road,
 *            in its own colour, without the cabin
 *   spread   320 x 180: that light spread out over the glass, falling off with
 *            distance to the power 1.5 as measured in real footage (still a tenth
 *            of white at 17 times the radius of the lamp), plus a streak across
 *            the grooves a wiper blade has just left in the film
 *
 * The second picture remembers a little: a lamp that slides behind the edge of the
 * roof still shines on the glass for a moment, so its veil fades instead of
 * vanishing from one frame to the next.
 *
 * windscreen.ts decides how much of it the film shows at each point of the glass.
 */
import {
  AddEquation,
  CustomBlending,
  HalfFloatType,
  LinearFilter,
  LinearMipmapLinearFilter,
  NodeMaterial,
  OneMinusSrcAlphaFactor,
  RenderTarget,
  SrcAlphaFactor,
  type Node,
  type QuadMesh,
  type WebGPURenderer,
} from 'three/webgpu';
import { Fn, If, float, renderGroup, texture, uniform, uv, vec2, vec3, vec4 } from 'three/tsl';
import type { OverlayInputs } from '../render/api';
import type { Glass } from './glass';
import { limitMipLevels } from './mipmaps';
import type { GlassWater } from './water';

/**
 * Level 0 of the bright sources: 3 x 3 points of the picture for each of its texels. Powers of two, so that every mip
 * level is an exact average and a moving lamp does not pulse. Nothing reads level 0 itself, so the first that is drawn
 * is level 1, four of those texels at once.
 */
const SOURCES: [number, number] = [512, 256];
const FINEST_LEVEL = 1;
const SPREAD: [number, number] = [320, 180];

/**
 * Light below this does not count as a source, cd/m2. The lining of a lit tunnel reaches about 8 and fills half
 * the view: counted, it would lay a grey veil over the dark mouth. Signs are 60 to 150, lamps 20,000.
 */
const KNEE = 14;
/** Lamp glass is 20,000 cd/m2 in a handful of pixels; keep one pixel from deciding everything. */
const BRIGHTEST = 4000;

/**
 * Mip levels that make up the veil. Level n is a blur of about 2^n / 256 image heights. The finer ones are
 * left out: the camera's own glow (post) covers the first few lamp widths, and doing it twice fattens the lamp.
 */
const LEVELS = [4, 5, 6, 7];

/** Seconds in which the light on the glass follows what is in view. */
const FOLLOW = 0.08;

export class Glare {
  /** Share of a source's light that the film spreads over the glass. */
  readonly amount = uniform(0.045).setGroup(renderGroup);
  /** Strength of the streak across fresh wiper grooves. */
  readonly streak = uniform(0.035).setGroup(renderGroup);

  /** Share of the new picture in the light on the glass, from the frame time. */
  private readonly share = uniform(1).setGroup(renderGroup);
  private forget = true;

  private readonly sources = new RenderTarget(SOURCES[0] >> FINEST_LEVEL, SOURCES[1] >> FINEST_LEVEL, { depthBuffer: false, type: HalfFloatType });
  private readonly spread = new RenderTarget(...SPREAD, { depthBuffer: false, type: HalfFloatType });
  private readonly gather = new NodeMaterial();
  private readonly scatter = new NodeMaterial();

  constructor(
    private readonly inputs: OverlayInputs,
    private readonly glass: Glass,
    private readonly water: GlassWater,
    private readonly outsideCar: Node<'float'>,
  ) {
    const s = this.sources.texture;
    s.name = 'bright sources';
    s.generateMipmaps = true;
    // The streak reads up to level 5, the veil up to the coarsest LEVELS entry.
    limitMipLevels(this.sources, Math.max(5, ...LEVELS) - FINEST_LEVEL);
    s.minFilter = LinearMipmapLinearFilter;
    s.magFilter = LinearFilter;
    const v = this.spread.texture;
    v.name = 'light on the glass';
    v.generateMipmaps = false;
    v.minFilter = LinearFilter;
    v.magFilter = LinearFilter;
  }

  /** Builds the two materials. `shared` is the context of the pass that reads the result. */
  setup(shared: unknown): void {
    const { color, viewDistance, u } = this.inputs;
    const aspect = u.outputSize.x.div(u.outputSize.y);
    const { glass, outsideCar } = this;
    for (const [m, name] of [[this.gather, 'bright sources'], [this.scatter, 'light on the glass']] as const) {
      (m as unknown as { contextNode: unknown }).contextNode = shared;
      m.name = name;
      m.fog = false;
      m.needsUpdate = true;
    }

    const m = this.scatter;
    m.transparent = true;
    m.depthTest = false;
    m.depthWrite = false;
    m.blending = CustomBlending;
    m.blendEquation = AddEquation;
    m.blendSrc = SrcAlphaFactor;
    m.blendDst = OneMinusSrcAlphaFactor;

    this.gather.fragmentNode = Fn(() => {
      const sum = vec3(0).toVar();
      for (const [x, y] of [[-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]] as const) {
        const at = uv().add(vec2(x / SOURCES[0], y / SOURCES[1])).toVar();
        const { t } = glass.ray(at);
        // The centre mask applies to the whole footprint, even at the edge of a pillar.
        If(viewDistance(at).greaterThan(t).or(outsideCar.greaterThan(0.5)), () => {
          for (let j = -1; j <= 1; j++) {
            for (let i = -1; i <= 1; i++) {
              const p = at.add(vec2(i / (3 * SOURCES[0]), j / (3 * SOURCES[1]))).toVar();
              const c = color.sample(p).level(float(0)).rgb.max(vec3(0)).min(vec3(60000)).toVar();
              const peak = c.r.max(c.g).max(c.b).toVar();
              const kept = peak.sub(KNEE).max(0).min(BRIGHTEST).div(peak.max(1e-3));
              sum.addAssign(c.mul(kept));
            }
          }
        });
      }
      return vec4(sum.div(9 * 4), 1);
    })();

    const from = texture(this.sources.texture);
    /** 3 x 3 tent on one mip level: no visible texels, however coarse the level. */
    const soft = (at: Node<'vec2'>, level: number): Node<'vec3'> => {
      const t = [2 ** level / SOURCES[0], 2 ** level / SOURCES[1]] as const;
      const sum = vec3(0).toVar();
      for (const [x, y, w] of [[0, 0, 4], [-1, 0, 2], [1, 0, 2], [0, -1, 2], [0, 1, 2], [-1, -1, 1], [1, -1, 1], [-1, 1, 1], [1, 1, 1]] as const) {
        sum.addAssign(from.sample(at.add(vec2(x * t[0], y * t[1]))).level(float(level - FINEST_LEVEL)).rgb.mul(w / 16));
      }
      return sum as unknown as Node<'vec3'>;
    };
    const ages = texture(this.water.age);

    this.scatter.fragmentNode = Fn(() => {
      const at = uv().toVar();
      const light = vec3(0).toVar();
      // Blurs of doubling width, each weighted by the root of its width: together a fall-off with r^-1.5.
      LEVELS.forEach((level) => light.addAssign(soft(at as unknown as Node<'vec2'>, level).mul(2 ** ((level - 2) / 2))));
      light.mulAssign(this.amount);

      const h = glass.hit(at);
      If(h.front.greaterThan(0.5).and(outsideCar.lessThan(0.5)), () => {
        // Fine grooves scatter light at right angles to themselves: a streak through the lamp towards the pivot.
        const fresh = float(0).toVar();
        const across = vec2(0).toVar();
        glass.spec.wipers.forEach((w, j) => {
          const p = h.ab.sub(vec2(...w.pivot)).toVar();
          const r = p.length().toVar();
          const f = p.y.atan(p.x).sub(w.parkAngle).div(w.endAngle - w.parkAngle).toVar();
          const swept = r.smoothstep(w.inner, w.inner + 0.02).mul(r.smoothstep(w.outer, w.outer - 0.015)).mul(f.smoothstep(0, 0.03)).mul(f.smoothstep(1, 0.96));
          const mine = ages.sample(vec2(f.clamp(), (j + 0.5) / 2)).r.mul(-1.3).exp().mul(0.75).add(0.25).mul(swept).toVar();
          If(mine.greaterThan(fresh), () => {
            fresh.assign(mine);
            across.assign(p.div(r.max(0.01)));
          });
        });
        If(fresh.greaterThan(0.01), () => {
          const v = h.axisA.mul(across.x).add(h.axisB.mul(across.y));
          const dir = vec2(v.x.div(aspect), v.y.negate()).toVar();
          const line = vec3(0).toVar();
          const TAPS = 17;
          let total = 0;
          for (let i = 0; i < TAPS; i++) {
            const x = (i / (TAPS - 1)) * 2 - 1;
            const weight = Math.exp(-2.6 * Math.abs(x)) * (0.12 + Math.abs(x));
            total += weight;
            line.addAssign(from.sample(at.add(dir.mul(x * Math.abs(x) * 0.42))).level(float(1.6 - FINEST_LEVEL + 3.4 * Math.abs(x))).rgb.mul(weight));
          }
          light.addAssign(line.mul(fresh).mul(this.streak).div(total));
        });
      });
      return vec4(light, this.share);
    })();
  }

  /** Once per frame, before drawing. */
  update(dt: number): void {
    this.share.value = this.forget ? 1 : 1 - Math.exp(-Math.max(0, dt) / FOLLOW);
  }

  /** A cut in the footage: nothing of the last picture stays on the glass. */
  cut(): void {
    this.forget = true;
  }

  /** Expects renderer state to be saved and restored by the caller. */
  render(renderer: WebGPURenderer, quad: QuadMesh): void {
    renderer.autoClear = true;
    renderer.setRenderTarget(this.sources);
    quad.material = this.gather;
    quad.name = 'bright sources';
    quad.render(renderer as never);
    renderer.setRenderTarget(this.spread);
    renderer.autoClear = this.forget;
    this.forget = false;
    quad.material = this.scatter;
    quad.name = 'light on the glass';
    quad.render(renderer as never);
  }

  /** TSL: the light scattered on the glass at an image position, cd/m2. Four taps hide the small picture's texels. */
  sample(at: Node<'vec2'>): Node<'vec3'> {
    const map = texture(this.spread.texture);
    const x = 0.5 / SPREAD[0];
    const y = 0.5 / SPREAD[1];
    const tap = (i: number, j: number) => map.sample(at.add(vec2(i * x, j * y))).level(float(0)).rgb;
    return tap(1, 1).add(tap(-1, -1)).add(tap(1, -1)).add(tap(-1, 1)).mul(0.25) as unknown as Node<'vec3'>;
  }

  dispose(): void {
    this.sources.dispose();
    this.spread.dispose();
    this.gather.dispose();
    this.scatter.dispose();
  }
}
