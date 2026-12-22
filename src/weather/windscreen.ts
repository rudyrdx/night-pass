/**
 * Looking through wet glass: turns the water map into refraction, dark rims,
 * sparkle and wiper smear. One full-screen pass (the overlay node) plus a
 * half-size copy of what is outside the car, with mip levels, which the drops
 * sample: a drop squeezes a third of the view into a few pixels, so reading the
 * full-size image would only pick random pixels and flicker.
 *
 * Rule for everything here: water bends light and dims it a little. What brightness
 * it adds comes from a lamp or sign in view, in that light's colour, and falls off
 * with distance from it (glare.ts): a veil on the film, and beads that light up.
 * Glass far from any light shows nothing.
 *
 * The copy leaves the cabin out (alpha = "this is outside"), so a drop never
 * shows the dashboard, which is on the wrong side of the glass.
 */
import {
  HalfFloatType,
  LinearFilter,
  LinearMipmapLinearFilter,
  Node as NodeBase,
  NodeMaterial,
  NodeUpdateType,
  QuadMesh,
  RendererUtils,
  RenderTarget,
  Vector2,
  Vector4,
  type Node,
  type NodeBuilder,
  type NodeFrame,
  type PassNode,
} from 'three/webgpu';
import { Fn, If, context, float, hash, mix, mx_noise_vec3, passTexture, renderGroup, texture, uniform, uv, vec2, vec3, vec4 } from 'three/tsl';
import type { OverlayBuilder, OverlayInputs } from '../render/api';
import { Glare } from './glare';
import { ATLAS_HEIGHT, ATLAS_WIDTH, type Glass } from './glass';
import type { LensWater } from './lens';
import { NEVER, type GlassWater } from './water';

const quad = /*@__PURE__*/ new QuadMesh(new NodeMaterial());
const size = /*@__PURE__*/ new Vector2();
let saved: ReturnType<typeof RendererUtils.resetRendererState> | undefined;

/** A bead catching a lamp is a soft disc of up to about twice what clips the camera, cd/m2. */
const GLINT = 9;
/**
 * A bead lit by a lamp nearby: how many times the light the film scatters there, and the most it can reach,
 * cd/m2. The limit is about three times what clips the camera: more would only bleach its colour.
 */
const BEAD_GAIN = 65;
const BEAD_LIMIT = 15;
/** Scattered light below this lights no bead, cd/m2. */
const BEAD_FROM = 0.012;
/** Spacing of the beads on soaked glass, metres. */
const BEAD = 0.0085;

/** Radius of the defocus disc on the glass, in map uv (about 1.2 mm). */
const BLUR_U = 1.6 / ATLAS_WIDTH;
const BLUR_V = 1.4 / ATLAS_HEIGHT;

/** Smooth 1D noise, 0..1. */
const ripple = (x: Node<'float'>): Node<'float'> => {
  const i = x.floor();
  const f = x.fract();
  return mix(hash(i), hash(i.add(1)), f.mul(f).mul(float(3).sub(f.mul(2)))) as unknown as Node<'float'>;
};

/** Brightest value kept in the copy, cd/m2: about 40 times what clips the camera, enough to light a drop. */
const LAMP_LIMIT = 200;

/** Owns the small passes that must run before the full-screen one. */
class GlassPassNode extends NodeBase {
  static get type(): string {
    return 'GlassPassNode';
  }

  readonly outside: RenderTarget;
  readonly glare: Glare;
  private material: NodeMaterial | null = null;
  private readonly result: Node<'vec4'>;

  constructor(
    private readonly inputs: OverlayInputs,
    private readonly glass: Glass,
    private readonly water: GlassWater,
    private readonly outsideCar: Node<'float'>,
  ) {
    super('vec4');
    this.updateBeforeType = NodeUpdateType.FRAME;
    this.outside = new RenderTarget(960, 540, { depthBuffer: false, type: HalfFloatType });
    const t = this.outside.texture;
    t.name = 'outside the car';
    t.generateMipmaps = true;
    t.minFilter = LinearMipmapLinearFilter;
    t.magFilter = LinearFilter;
    this.glare = new Glare(inputs, glass, water, outsideCar);
    this.result = passTexture(this as unknown as PassNode, t) as unknown as Node<'vec4'>;
  }

  getTextureNode(): Node<'vec4'> {
    return this.result;
  }

  override updateBefore(frame: NodeFrame): undefined {
    const renderer = frame.renderer!;
    saved = RendererUtils.resetRendererState(renderer, saved as never);
    renderer.getDrawingBufferSize(size);
    this.outside.setSize(Math.max(2, size.x >> 1), Math.max(2, size.y >> 1));
    this.water.render(renderer as never, quad.camera);
    renderer.autoClear = true;
    renderer.setRenderTarget(this.outside);
    quad.material = this.material!;
    quad.name = 'outside the car';
    quad.render(renderer as never);
    // Outside the car there is no windscreen for the light to fall on.
    if ((this.outsideCar as unknown as { value: number }).value < 0.5) this.glare.render(renderer as never, quad);
    RendererUtils.restoreRendererState(renderer, saved as never);
    return undefined;
  }

  override setup(builder: NodeBuilder): Node<'vec4'> {
    const m = this.material ?? new NodeMaterial();
    const { color, viewDistance } = this.inputs;
    const glass = this.glass;
    const shared = context((builder as unknown as { getSharedContext(): object }).getSharedContext());
    (m as unknown as { contextNode: unknown }).contextNode = shared;
    this.glare.setup(shared);
    m.name = 'outside the car';
    m.fog = false;
    m.fragmentNode = Fn(() => {
      const at = uv();
      const h = glass.hit(at);
      const mask = viewDistance(at).greaterThan(h.t).select(float(1), float(0)).max(this.outsideCar);
      // Tame lamps so that one pixel does not rule a whole mip level, but keep their colour.
      const c = color.sample(at).rgb.toVar();
      const peak = c.r.max(c.g).max(c.b);
      return vec4(c.mul(float(LAMP_LIMIT).div(peak.max(LAMP_LIMIT))).mul(mask), mask);
    })();
    m.needsUpdate = true;
    this.material = m;
    return this.result;
  }

  override dispose(): void {
    super.dispose();
    this.outside.dispose();
    this.glare.dispose();
    this.material?.dispose();
  }
}

export interface WindscreenUniforms {
  /** 0..1, how wet the glass is overall (smooth, follows the rain with a delay). */
  wet: ReturnType<typeof uniform<'float', number>>;
  /** Strength of the bending of light in a drop, in image heights at the rim. */
  bend: ReturnType<typeof uniform<'float', number>>;
}

export function createWindscreen(glass: Glass, water: GlassWater, lens: LensWater) {
  /** 1 = the camera is outside the car: no windscreen in front of it, drops on its own lens instead. */
  const outsideCar = uniform(0).setGroup(renderGroup);
  const wet = uniform(0).setGroup(renderGroup);
  const bend = uniform(0.42).setGroup(renderGroup);
  /** Sheet of puddle water: amount on the left and right half, seconds since it hit, flow distance. */
  const sheet = uniform(new Vector4(0, 0, 60, 0)).setGroup(renderGroup);
  const soaked = uniform(0).setGroup(renderGroup);
  /** How far the wind blows the water sideways for every metre up the glass; + = to the right. */
  const slant = uniform(0).setGroup(renderGroup);
  /** 0..1, how much water and wet dirt the film on the glass holds: strength of the veil round lamps. */
  const film = uniform(0.7).setGroup(renderGroup);
  /** Trims for the veil and for the light in the beads; 1 = as tuned, 0 = none. */
  const veil = uniform(1).setGroup(renderGroup);
  const glint = uniform(1).setGroup(renderGroup);
  const passes: GlassPassNode[] = [];

  const overlay: OverlayBuilder = (inputs) => {
    const pass = new GlassPassNode(inputs, glass, water, outsideCar);
    passes.push(pass);
    const outside = pass.getTextureNode() as unknown as ReturnType<typeof texture>;
    const map = texture(water.target.texture);
    const ages = texture(water.age);
    const aspect = inputs.u.outputSize.x.div(inputs.u.outputSize.y);
    const spec = glass.spec;

    /** What is straight behind the glass at this pixel. Set at the start of the pass. */
    let behind = vec3(0) as unknown as Node<'vec3'>;
    /**
     * Outside light at an image position. Where that position is covered by the cabin, use what is
     * straight behind the glass instead: glass near a pillar is as clear as glass anywhere else.
     */
    const look = (at: Node<'vec2'>, level: Node<'float'>): Node<'vec3'> => {
      const s = (outside.sample(at.clamp(0.002, 0.998)).level(level) as unknown as Node<'vec4'>).toVar();
      return s.rgb.add(behind.mul(s.a.oneMinus())) as unknown as Node<'vec3'>;
    };

    /** Round, smooth blur: `radius` in image heights. Mip levels alone give square blocks around lamps. */
    const disc = (at: Node<'vec2'>, radius: number, taps: number): Node<'vec3'> => {
      const sum = vec3(0).toVar();
      let total = 0;
      // Each tap covers its share of the disc: pick the mip level whose texel has that size (540 texels high).
      const level = Math.max(0, Math.log2((radius * 540 * 1.77) / Math.sqrt(taps)));
      for (let i = 0; i < taps; i++) {
        const r = Math.sqrt((i + 0.5) / taps);
        const turn = i * 2.39996;
        const weight = Math.exp(-2.6 * r * r);
        total += weight;
        const offset = vec2(float(Math.cos(turn) * r * radius).div(aspect), Math.sin(turn) * r * radius);
        sum.addAssign(look(at.add(offset) as unknown as Node<'vec2'>, float(level)).mul(weight));
      }
      return sum.div(total) as unknown as Node<'vec3'>;
    };

    return Fn(() => {
      const at = uv().toVar();
      const base = inputs.below.rgb.toVar();
      behind = base.min(vec3(GLINT)).toVar() as unknown as Node<'vec3'>;
      const h = glass.hit(at);
      const throughGlass = inputs.viewDistance(at).greaterThan(h.t).and(h.inside.greaterThan(0.5)).and(outsideCar.lessThan(0.5));

      If(throughGlass, () => {
        const toImage = (slope: Node<'vec2'>): Node<'vec2'> => {
          const v = h.axisA.mul(slope.x).add(h.axisB.mul(slope.y));
          return vec2(v.x.div(aspect), v.y.negate()) as unknown as Node<'vec2'>;
        };

        // --- Film left behind the wiper blades -------------------------------------------------
        const smearing = float(0).toVar();
        /** What the wipers did to the film here: 0 = never reached, 1 = swept; grooves they left; the ridge at the edge of the arc. */
        const swept = float(0).toVar();
        const grooves = float(0).toVar();
        const ridge = float(0).toVar();
        /** Seconds since a blade last crossed this point. */
        const sinceWiped = float(NEVER).toVar();
        const across = vec2(0).toVar();
        If(h.front.greaterThan(0.5), () => {
          for (let j = 0; j < 2; j++) {
            const w = spec.wipers[j]!;
            const p = h.ab.sub(vec2(...w.pivot)).toVar();
            const r = p.length().toVar();
            const th = p.y.atan(p.x);
            const f = th.sub(w.parkAngle).div(w.endAngle - w.parkAngle).toVar();
            // A blade is not a ruler: it bows under the arm's pressure and its edge leaves a ragged line.
            const span = w.endAngle - w.parkAngle;
            const u = r.sub(w.inner).div(w.outer - w.inner).clamp();
            const bow = u.mul(u.oneMinus()).mul(0.07).add(ripple(r.mul(140)).mul(0.007)).add(ripple(r.mul(37)).mul(0.008));
            const fromPark = f.mul(span).mul(r);
            const fromEnd = float(1).sub(f).mul(span).mul(r).sub(bow);
            const tip = float(w.outer).sub(r).sub(ripple(th.mul(70)).mul(0.006));
            const band = r.smoothstep(w.inner, w.inner + 0.012).mul(tip.smoothstep(0, 0.011)).mul(fromPark.smoothstep(0, 0.008)).mul(fromEnd.smoothstep(0, 0.012)).toVar();
            const age = ages.sample(vec2(f, (j + 0.5) / 2)).r;
            sinceWiped.assign(sinceWiped.min(mix(float(NEVER), age, band)));
            If(band.greaterThan(swept), () => {
              swept.assign(band);
              // Coarse enough to survive the camera: arcs 4 to 16 mm wide that come and go along the sweep.
              grooves.assign(ripple(r.mul(210).add(f.mul(2.3)).add(j * 57)).mul(0.55).add(ripple(r.mul(63).sub(f.mul(1.7)).add(j * 31)).mul(0.75)));
            });
            // Water the blade pushed out lies along the edge of the arc and at the end of the stroke.
            const outer = tip.sub(0.001).div(0.0045).toVar();
            const end = fromEnd.sub(0.001).div(0.005).toVar();
            const onArc = fromPark.smoothstep(0.02, 0.06).mul(fromEnd.smoothstep(-0.004, 0.004));
            const onEnd = r.smoothstep(w.inner + 0.02, w.inner + 0.08).mul(tip.smoothstep(-0.004, 0.004));
            ridge.assign(ridge.max(outer.mul(outer).negate().exp().mul(onArc)).max(end.mul(end).negate().exp().mul(onEnd).mul(0.8)));
            // The rubber leaves water in fine arcs of uneven thickness.
            const lines = ripple(r.mul(850)).mul(0.6).add(ripple(r.mul(230).add(f.mul(1.5))).mul(0.6)).toVar();
            const fresh = age.mul(-4.5).exp().mul(0.6).add(0.03).mul(wet).mul(band).mul(lines.mul(0.9).add(0.4)).toVar();
            If(fresh.greaterThan(smearing), () => {
              smearing.assign(fresh);
              across.assign(p.div(r.max(0.01)));
            });
          }
        });
        If(smearing.greaterThan(0.004), () => {
          // Light is smeared across the arcs: every lamp gets a short streak pointing at the wiper pivot.
          const dir = toImage(across).toVar();
          const smear = vec3(0).toVar();
          const taps = 13;
          let total = 0;
          for (let i = 0; i < taps; i++) {
            const x = (i / (taps - 1)) * 2 - 1;
            const weight = Math.exp(-3.2 * Math.abs(x));
            total += weight;
            // Taps spread apart towards the ends of the streak; the mip level follows their spacing.
            smear.addAssign(look(at.add(dir.mul(x * Math.abs(x) * 0.055)), float(1 + 2.2 * Math.abs(x))).mul(weight));
          }
          base.assign(mix(base, smear.div(total).mul(0.94), smearing.min(0.5)));
        });

        // --- Soaked glass no blade has touched yet ----------------------------------------------------
        // Fat beads of every size with a thin, uneven film between them. Water only bends and dims.
        // The one thing that glows is a lamp: a round bloom about itself.
        const drowned = sinceWiped.smoothstep(NEVER * 0.4, NEVER * 0.6).mul(soaked).toVar();
        If(drowned.greaterThan(0.004), () => {
          const rough = mx_noise_vec3(vec3(h.ab.mul(vec2(210, 170)), 5)).toVar();
          const p = h.ab.mul(vec2(1 / BEAD, 0.8 / BEAD)).add(rough.xy.mul(0.09)).toVar();
          const cell = p.floor().toVar();
          const nearest = float(4).toVar();
          const from = vec2(0).toVar();
          for (let j = -1; j <= 1; j++) {
            for (let i = -1; i <= 1; i++) {
              const c = cell.add(vec2(i, j)).toVar();
              const k = c.x.add(500).add(c.y.add(500).mul(1009)).toVar();
              const roll = hash(k.add(31337)).toVar();
              // Radius in cells: many small, a few big ones that have swallowed their neighbours.
              const radius = roll.mul(roll).mul(roll).mul(0.5).add(0.13);
              const to = p.sub(c).sub(vec2(hash(k), hash(k.add(77777)))).div(radius).toVar();
              const d = to.dot(to).toVar();
              If(d.lessThan(nearest), () => {
                nearest.assign(d);
                from.assign(to);
              });
            }
          }
          const rho = nearest.sqrt().toVar();
          const film2 = look(at.add(toImage(rough.xy as unknown as Node<'vec2'>).mul(0.01)) as unknown as Node<'vec2'>, float(2.4));
          const lensed = look(at.sub(toImage(from).mul(0.24)) as unknown as Node<'vec2'>, float(3.4)).min(vec3(GLINT)).toVar();
          // The rim turns light away on one side and gathers it on the other; on average nothing is lost.
          const crescent = from.y.mul(rho.smoothstep(0.35, 0.95)).mul(0.45).add(1);
          const around = disc(at, 0.036, 14).toVar();
          const bloom = around.mul(around.r.max(around.g).smoothstep(0.6, 5)).mul(0.5);
          const view = mix(film2.min(vec3(GLINT)), lensed.mul(crescent), rho.smoothstep(1.25, 0.6));
          base.assign(mix(base, view.max(bloom), drowned));
        });

        // --- Veil: the light of lamps and signs, scattered by the film --------------------------------
        const glow = pass.glare.sample(at as unknown as Node<'vec2'>).toVar();
        const shine = glow.r.max(glow.g).max(glow.b).toVar();
        If(shine.greaterThan(0.002), () => {
          // Where no blade reaches the film is thick and has run down the glass; the swept part is
          // cleanest just before the next stroke, and carries a fresh film just after one.
          const runs = ripple(h.ab.x.add(2).mul(120).add(ripple(h.ab.y.add(1).mul(24)).mul(0.9))).mul(0.6).add(ripple(h.ab.x.add(2).mul(41).add(h.ab.y.mul(3))).mul(0.6)).add(0.4);
          const wiped = grooves.mul(grooves).mul(sinceWiped.mul(-1.4).exp().mul(1.4).add(0.6)).add(0.28);
          const thick = mix(runs, wiped, swept).add(ridge.mul(1.5)).mul(film).toVar();
          const added = glow.mul(thick).toVar();
          const top = added.r.max(added.g).max(added.b);
          // However many lamps are in view, the film never turns into a wall of light.
          base.addAssign(added.div(top.mul(0.45).add(1)).mul(veil));
        });

        // --- Drops ------------------------------------------------------------------------------
        // Out of focus: average the map over a small disc.
        const tap = (x: number, y: number) => map.sample(h.atlas.add(vec2(x * BLUR_U, y * BLUR_V))).level(float(0)) as unknown as Node<'vec4'>;
        const m = tap(0, 0).mul(2).add(tap(0.92, 0.38)).add(tap(-0.38, 0.92)).add(tap(-0.92, -0.38)).add(tap(0.38, -0.92)).div(6).toVar();
        /** 1 for a dashcam, a hand's width or less from the pane. */
        const close = h.t.smoothstep(0.3, 0.12).toVar();
        If(close.greaterThan(0.01), () => {
          // There the disc of confusion covers many pixels: more taps, wider, so that beads melt at the edges.
          const wide = vec4(0).toVar();
          for (let i = 0; i < 18; i++) {
            const r = Math.sqrt((i + 0.5) / 18) * 2.3;
            wide.addAssign(tap(Math.cos(i * 2.39996) * r, Math.sin(i * 2.39996) * r));
          }
          m.assign(mix(m, wide.div(18), close));
        });
        const cover = m.b.mul(1.6).sub(0.08).clamp().toVar();
        If(cover.greaterThan(0.004), () => {
          // Slopes were blended with dry glass along with the amount: undo that.
          const n = m.rg.mul(255 / 127).sub(vec2(128 / 127, 128 / 127)).div(cover.max(0.3)).toVar();
          const steep = n.length().min(1).toVar();
          // A drop is a tiny strong lens: the picture inside it is upside down and gathers light from
          // a third of the view, so it carries a glint of any lamp within about 25 degrees.
          const seen = at.sub(toImage(n).mul(bend)).toVar();
          const inside = look(seen, float(4)).mul(steep.smoothstep(0.6, 1).mul(-0.35).add(1.15)).min(vec3(GLINT));
          // Water does not glow and does not look like dirt: a bead shows only when it catches a light.
          // From a dashcam, centimetres away, the same bead is a big soft lens and plainly bends the picture.
          base.assign(mix(base, mix(base.max(inside), inside.mul(0.92), close), cover));
          // Every bead carries a tiny image of each lamp around it, far brighter than the film it sits on. Seen
          // from the driver's seat that is a point; from a dashcam the same light is spread over a wide disc.
          // The nearest light decides its colour: the mixture of all of them would be white in a street of signs.
          const tone = glow.div(shine.max(1e-4)).toVar();
          const most = shine.sub(BEAD_FROM).max(0).mul(BEAD_GAIN).toVar();
          const caught = tone.mul(tone.sqrt()).mul(most);
          const point = cover.smoothstep(0.05, 0.62);
          base.addAssign(caught.mul(float(BEAD_LIMIT).div(most.max(BEAD_LIMIT))).mul(point).mul(mix(float(1), float(1.5), close)).mul(glint));
        });

        // --- Sheet of water from a puddle ---------------------------------------------------------
        const amount = mix(sheet.x, sheet.y, h.ab.x.smoothstep(-0.45, 0.45)).mul(h.front).toVar();
        If(amount.greaterThan(0.004), () => {
          // Water driven up the glass by the wind: long streaks along the flow, torn edges as it thins.
          const p = vec2(h.ab.x.sub(h.ab.y.mul(slant)), h.ab.y).toVar();
          const streak = mx_noise_vec3(vec3(p.x.mul(24).add(p.y.mul(3)), p.y.mul(2.6).sub(sheet.w), 3)).toVar();
          const torn = mx_noise_vec3(vec3(p.x.mul(7), p.y.mul(3).sub(sheet.w.mul(0.8)), 9)).toVar();
          // The blade that passes after the hit takes the sheet with it.
          const kept = sinceWiped.sub(sheet.z).smoothstep(-0.03, 0.01).mul(0.92).add(0.08);
          // Never more than a little over half: the lane and the studs must stay readable through it.
          const c = amount.mul(1.7).add(torn.x.mul(0.8)).add(streak.z.mul(0.35)).sub(0.4).clamp().mul(amount.smoothstep(0, 0.12)).mul(kept).mul(0.62).toVar();
          // The view through it wobbles and tears between the streaks; it is not drawn out into a column.
          const side = toImage(vec2(streak.x.add(torn.y.mul(0.5)), streak.y.mul(0.35)) as unknown as Node<'vec2'>).mul(0.05).toVar();
          const along = toImage(vec2(slant, 1) as unknown as Node<'vec2'>).mul(0.014).toVar();
          const from = at.sub(side).toVar();
          const wash = look(from.add(along) as unknown as Node<'vec2'>, float(2.4)).add(look(from.sub(along) as unknown as Node<'vec2'>, float(2.4))).mul(0.5);
          base.assign(mix(base, wash.min(vec3(GLINT)).mul(streak.z.mul(0.15).add(0.85)), c));
        });
      }).ElseIf(outsideCar.greaterThan(0.5), () => {
        const place = vec2(at.x.sub(0.5).mul(aspect), at.y.sub(0.5).negate()) as unknown as Node<'vec2'>;
        const { cover, slope } = lens.sample(place);
        If(cover.greaterThan(0.004), () => {
          const seen = at.sub(vec2(slope.x.div(aspect), slope.y.negate()).mul(0.42)) as unknown as Node<'vec2'>;
          base.assign(mix(base, disc(seen, 0.03, 10).min(vec3(GLINT * 2)).mul(slope.length().smoothstep(0.4, 1.1).mul(-0.25).add(1)), cover.mul(0.92)));
        });
      });
      return vec4(base, 1);
    })() as unknown as Node<'vec4'>;
  };

  return {
    overlay,
    wet,
    bend,
    sheet,
    soaked,
    slant,
    film,
    veil,
    glint,
    /** Once per frame: lets the light on the glass follow what is in view. */
    update(dt: number): void {
      for (const p of passes) p.glare.update(dt);
    },
    /** A cut in the footage: forget the light of the last picture. */
    cut(): void {
      for (const p of passes) p.glare.cut();
    },
    outsideCar,
    dispose(): void {
      for (const p of passes) p.dispose();
      passes.length = 0;
    },
  };
}
