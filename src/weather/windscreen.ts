/**
 * Looking through wet glass: turns the water map into refraction, dark rims,
 * sparkle and wiper smear. One full-screen pass (the overlay node) plus a
 * quarter-size copy of what is outside the car, with mip levels, which the drops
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
import { Discard, Fn, If, context, float, mix, passTexture, renderGroup, texture, uniform, uv, vec2, vec3, vec4 } from 'three/tsl';
import type { OverlayBuilder, OverlayInputs } from '../render/api';
import { LINE_ROWS, ROW } from './blades';
import { Glare } from './glare';
import { ATLAS_HEIGHT, ATLAS_WIDTH, type Glass, type GlassHit } from './glass';
import type { LensWater } from './lens';
import { limitMipLevels } from './mipmaps';
import { GlassNoise, type Grid } from './noise';
import { NEVER, NICKS, type GlassWater } from './water';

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
/** Steps to the metre of the crumpled film between them, across and up. */
const CRUMPLE = [210, 170] as const;
/** The sheet of puddle water has flowed this far when its clock starts again, see index.ts. */
export const FLOW = 256;

/**
 * Exposure over which the ridge in front of a moving blade is smeared, seconds. The camera's own is 1/60; with
 * all of it the ridge would dissolve in the middle of a stroke, and it is the thing to see.
 */
const RIDGE_SMEAR = 1 / 260;
/** Height of a wiper blade above the glass, metres. The ridge is drawn in front of all of it, not under it. */
const BLADE_HEIGHT = 0.018;
/** Out of focus, metres: how wide the edge of a strand of water is. */
const STRAND_SOFT = 0.0011;

/**
 * Where a wiper has anything to show, metres. The windscreen pass works a wiper out only there: that is most of the
 * arithmetic of the pass, and much of the glass is out of reach of both.
 */
export const REACH = {
  /** Water thrown past the tip lies within 18 mm of it, and the ridge along the arc, a bell of 4.5 mm, is nothing there. */
  pastTip: 0.02,
  /** From the inner end of the rubber towards the pivot. */
  beforeInner: 0.01,
  /** In front of a moving blade: its ridge of water ends at 60 mm. */
  ahead: 0.07,
  /** The ragged edge takes at most 6 mm off the tip of the arc and 20 mm off its end. Farther in than this it changes nothing. */
  raggedTip: 0.03,
  raggedEnd: 0.04,
  /** The line a nick in the rubber leaves is a bell too; this is in units of its width. */
  nick: 6,
} as const;

/** Radius of the defocus disc on the glass, in map uv (about 1.2 mm). */
const BLUR_U = 1.6 / ATLAS_WIDTH;
const BLUR_V = 1.4 / ATLAS_HEIGHT;

/** Brightest value kept in the copy, cd/m2: about 40 times what clips the camera, enough to light a drop. */
const LAMP_LIMIT = 200;
/**
 * Sizes of the copy: level 1 is a quarter of the picture, every level after it half the one before. Nothing reads a
 * finer one, so level 1 is the first that is drawn. The droplet interior uses the coarsest; discs, streaks and film
 * lie between.
 */
const FINEST_LEVEL = 1;
const INSIDE_LEVEL = 4;

/** Owns the small passes that must run before the full-screen one. */
class GlassPassNode extends NodeBase {
  static get type(): string {
    return 'GlassPassNode';
  }

  readonly outside: RenderTarget;
  readonly glare: Glare;
  private material: NodeMaterial | null = null;
  private readonly result: Node<'vec4'>;
  /** Half the size of the picture, pixels. The copy averages over points this far apart. */
  private readonly half = uniform(new Vector2(960, 540)).setGroup(renderGroup);
  /** The copy holds a picture, and what draws it has been compiled. */
  private drawn = false;

  constructor(
    private readonly inputs: OverlayInputs,
    private readonly glass: Glass,
    private readonly water: GlassWater,
    private readonly outsideCar: Node<'float'>,
    private readonly lens: LensWater,
  ) {
    super('vec4');
    this.updateBeforeType = NodeUpdateType.FRAME;
    this.outside = new RenderTarget(480, 270, { depthBuffer: false, type: HalfFloatType });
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
    const { value: half } = this.half;
    half.set(Math.max(2, size.x >> 1), Math.max(2, size.y >> 1));
    if (this.outside.width !== half.x >> 1 || this.outside.height !== half.y >> 1) this.drawn = false;
    this.outside.setSize(half.x >> 1, half.y >> 1);
    limitMipLevels(this.outside, INSIDE_LEVEL - FINEST_LEVEL);
    this.water.render(renderer as never, quad.camera);
    const behindGlass = (this.outsideCar as unknown as { value: number }).value < 0.5;
    // From the bumper only a drop on the lens shows this view. It is drawn once in any case, so that it is ready.
    if (behindGlass || this.lens.wet || !this.drawn) {
      renderer.autoClear = true;
      renderer.setRenderTarget(this.outside);
      quad.material = this.material!;
      quad.name = 'outside the car';
      quad.render(renderer as never);
      this.drawn = true;
    }
    // Outside the car there is no windscreen for the light to fall on.
    if (behindGlass) this.glare.render(renderer as never, quad);
    RendererUtils.restoreRendererState(renderer, saved as never);
    return undefined;
  }

  override setup(builder: NodeBuilder): Node<'vec4'> {
    // Two materials read the copy, the one behind the glass and the one from the bumper: once is enough.
    if (this.material) return this.result;
    const m = new NodeMaterial();
    const { color, viewDistance } = this.inputs;
    const glass = this.glass;
    const shared = context((builder as unknown as { getSharedContext(): object }).getSharedContext());
    (m as unknown as { contextNode: unknown }).contextNode = shared;
    this.glare.setup(shared);
    m.name = 'outside the car';
    m.fog = false;
    m.fragmentNode = Fn(() => {
      // The four points of a half-size picture round this one, weighted as a card blends between pixels.
      const place = uv().mul(this.half).sub(0.5).toVar();
      const first = place.floor().toVar();
      const share = place.sub(first).toVar();
      const sum = vec4(0).toVar();
      for (const [i, j] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
        const at = first.add(vec2(i, j)).clamp(vec2(0), this.half.sub(1)).add(0.5).div(this.half).toVar();
        const { t } = glass.ray(at);
        // What the cabin hides counts as nothing.
        If(viewDistance(at).greaterThan(t).or(this.outsideCar.greaterThan(0.5)), () => {
          // Tame lamps so that one pixel does not rule a whole mip level, but keep their colour.
          const c = color.sample(at).rgb.toVar();
          const peak = c.r.max(c.g).max(c.b);
          const weight = (i ? share.x : share.x.oneMinus()).mul(j ? share.y : share.y.oneMinus());
          sum.addAssign(vec4(c.mul(float(LAMP_LIMIT).div(peak.max(LAMP_LIMIT))), 1).mul(weight));
        });
      }
      return sum;
    })();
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

/** Smallest and largest. */
const span = (values: number[]): [number, number] => [Math.min(...values), Math.max(...values)];
/** Corners of a noise grid needed for places from `from` to `to`, `scale` steps to the metre, with one to spare. */
const grid = ([from, to]: [number, number], scale: number): Grid['x'] => [Math.floor(from * scale) - 1, Math.floor(to * scale) + 2];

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
  /** The wiper blades: position 0..1, the way they move (+1 out, -1 back, 0 parked), strokes per second. */
  const blade = uniform(new Vector4()).setGroup(renderGroup);
  const glint = uniform(1).setGroup(renderGroup);
  const passes = new Set<GlassPassNode>();

  // The still patterns, over the panes they are asked for on.
  const noise = new GlassNoise();
  const ripple = (x: Node<'float'>): Node<'float'> => noise.ripple(x);
  const [front] = glass.panes;
  const across = span(glass.panes.flatMap((p) => [p.a0, p.a1]));
  const up = span(glass.panes.flatMap((p) => [p.b0, p.b1]));
  /** Unevenness of the film on soaked glass. */
  const crumple = noise.slice('glass crumple', { x: grid(across, CRUMPLE[0]), y: grid(up, CRUMPLE[1]), z: 5 }, false);
  /** The bead in a cell of soaked glass: its place, and its radius in cells: many small, a few big ones that have swallowed their neighbours. */
  const cellsX = grid(across, 1 / BEAD);
  const cellsY = grid(up, 0.8 / BEAD);
  const beadIn = noise.cells('glass beads', [cellsX[0] - 1, cellsY[0] - 1], [cellsX[1] - cellsX[0] + 3, cellsY[1] - cellsY[0] + 3], (roll) => Math.fround(Math.fround(Math.fround(Math.fround(roll * roll) * roll) * 0.5) + Math.fround(0.13)));
  // The sheet of puddle water flows for 256 units and starts again; the wind leans it by at most its own height.
  const leaning = Math.max(Math.abs(front.a0), front.a1) + front.b1;
  const streaks = noise.slice('glass streaks', { x: grid([-leaning * 24 + 3 * front.b0, leaning * 24 + 3 * front.b1], 1), y: grid([2.6 * front.b0 - FLOW, 2.6 * front.b1], 1), z: 3 }, true);
  const tears = noise.slice('glass tears', { x: grid([-leaning, leaning], 7), y: grid([3 * front.b0 - 0.8 * FLOW, 3 * front.b1], 1), z: 9 }, false);

  const overlay: OverlayBuilder = ({ onDispose, patch, ...inputs }) => {
    const pass = new GlassPassNode(inputs, glass, water, outsideCar, lens);
    passes.add(pass);
    onDispose?.(() => {
      if (passes.delete(pass)) pass.dispose();
    });
    const outside = pass.getTextureNode() as unknown as ReturnType<typeof texture>;
    const map = texture(water.target.texture);
    const ages = texture(water.age);
    const strands = texture(water.blades.map);
    const aspect = inputs.u.outputSize.x.div(inputs.u.outputSize.y);
    const spec = glass.spec;

    /** What is straight behind the glass at this pixel. Set at the start of the pass. */
    let behind = vec3(0) as unknown as Node<'vec3'>;
    /** The copy of the view: light, and the share of it that is outside the car. `level`: 0 = half the size of the picture, see FINEST_LEVEL. */
    const copy = (at: Node<'vec2'>, level: number): Node<'vec4'> =>
      outside.sample(at.clamp(0.002, 0.998)).level(float(level - FINEST_LEVEL)) as unknown as Node<'vec4'>;
    /**
     * Light from reads of the copy added up, `weight` in all. Where they are covered by the cabin, use what is
     * straight behind the glass instead: glass near a pillar is as clear as glass anywhere else.
     */
    const fill = (sum: Node<'vec4'>, weight: number): Node<'vec3'> =>
      sum.rgb.add(behind.mul(float(weight).sub(sum.a))) as unknown as Node<'vec3'>;
    /** Outside light at an image position. */
    const look = (at: Node<'vec2'>, level: number): Node<'vec3'> => fill(copy(at, level).toVar(), 1);

    /** Round, smooth blur: `radius` in image heights. Mip levels alone give square blocks around lamps. */
    const disc = (at: Node<'vec2'>, radius: number, taps: number): Node<'vec3'> => {
      const sum = vec4(0).toVar();
      let total = 0;
      // Each tap covers its share of the disc: pick the mip level whose texel has that size (540 texels high).
      const level = Math.max(FINEST_LEVEL, Math.log2((radius * 540 * 1.77) / Math.sqrt(taps)));
      for (let i = 0; i < taps; i++) {
        const r = Math.sqrt((i + 0.5) / taps);
        const turn = i * 2.39996;
        const weight = Math.exp(-2.6 * r * r);
        total += weight;
        const offset = vec2(float(Math.cos(turn) * r * radius).div(aspect), Math.sin(turn) * r * radius);
        sum.addAssign(copy(at.add(offset) as unknown as Node<'vec2'>, level).mul(weight));
      }
      return fill(sum, total).div(total) as unknown as Node<'vec3'>;
    };

    /** The drops on the camera's own lens, for the bumper mount: where they cover the picture, how much, and what they show. */
    const onLens = (at: Node<'vec2'>, draw: (shown: Node<'vec3'>, cover: Node<'float'>) => void): void => {
      const place = vec2(at.x.sub(0.5).mul(aspect), at.y.sub(0.5).negate()) as unknown as Node<'vec2'>;
      const { cover, slope } = lens.sample(place);
      If(cover.greaterThan(0.004), () => {
        const seen = at.sub(vec2(slope.x.div(aspect), slope.y.negate()).mul(0.42)) as unknown as Node<'vec2'>;
        const shown = disc(seen, 0.03, 10).min(vec3(GLINT * 2)).mul(slope.length().smoothstep(0.4, 1.1).mul(-0.25).add(1));
        draw(shown as unknown as Node<'vec3'>, cover.mul(0.92) as unknown as Node<'float'>);
      });
    };

    // From the bumper a few soft drops cover little of the picture and read only the small copy of it.
    patch?.({
      when: () => outsideCar.value > 0.5,
      node: Fn(() => {
        behind = vec3(0) as unknown as Node<'vec3'>; // Outside the car the cabin covers nothing of the copy.
        const out = vec4(0).toVar();
        onLens(uv().toVar() as unknown as Node<'vec2'>, (shown, cover) => out.assign(vec4(shown, cover)));
        Discard(out.a.lessThanEqual(0));
        return out;
      })() as unknown as Node<'vec4'>,
    });

    return Fn(() => {
      const at = uv().toVar();
      const base = inputs.below.rgb.toVar();
      behind = base.min(vec3(GLINT)).toVar() as unknown as Node<'vec3'>;

      /** What the water does to the view at a pixel that looks through a pane at `h`. */
      const lookThrough = (h: GlassHit, t: Node<'float'>): void => {
        const toImage = (slope: Node<'vec2'>): Node<'vec2'> => {
          const v = h.axisA.mul(slope.x).add(h.axisB.mul(slope.y));
          return vec2(v.x.div(aspect), v.y.negate()) as unknown as Node<'vec2'>;
        };

        /** 1 for a dashcam, a hand's width or less from the pane. */
        const close = t.smoothstep(0.3, 0.12).toVar();
        /** From there everything on the glass is far out of focus. */
        const blurred = close.mul(2.4).add(1).mul(STRAND_SOFT).toVar();

        // --- Film left behind the wiper blades -------------------------------------------------
        const smearing = float(0).toVar();
        /** What the wipers did to the film here: 0 = never reached, 1 = swept; grooves they left; the ridge at the edge of the arc. */
        const swept = float(0).toVar();
        const grooves = float(0).toVar();
        const ridge = float(0).toVar();
        /** Seconds since a blade last crossed this point. */
        const sinceWiped = float(NEVER).toVar();
        const across = vec2(0).toVar();
        /** Strands of water the blades push and leave (blades.ts), and the film behind them: cover 0..1, slope, how much of a lamp it catches. */
        const strand = float(0).toVar();
        const strandSlope = vec2(0).toVar();
        const strandGlint = float(1).toVar();
        /** Arcs of film behind the blade, 0..1: they glow round a lamp and fade with distance from it. */
        const arcs = float(0).toVar();
        /** 0 where the body of a blade hides the glass. */
        const open = float(1).toVar();
        /** Metres in front of a moving blade, for the bow wave in a sheet of puddle water. */
        const ahead = float(9).toVar();
        const line = (x: Node<'float'>, row: number): Node<'vec2'> => strands.sample(vec2(x, (row + 0.5) / LINE_ROWS)).level(float(0)).rg as unknown as Node<'vec2'>;
        /**
         * One strand: `d` metres beyond its near edge, `width` metres wide, `out` the direction of d on the glass.
         * `heaped` = piled against a blade: highest at the near edge, steep in front. Otherwise a round bead of water.
         */
        const lay = (d: Node<'float'>, width: Node<'float'>, soft: Node<'float'>, out: Node<'vec2'>, along: Node<'vec2'>, lump: Node<'float'>, share: Node<'float'>, heaped: boolean): void => {
          const c = d.smoothstep(soft.negate(), soft).mul(d.sub(width).smoothstep(soft, soft.negate())).mul(share).toVar();
          If(c.greaterThan(strand), () => {
            const x = d.div(width.max(5e-4)).clamp().toVar();
            const face = heaped ? x.mul(x).mul(0.85).add(0.1) : x.mul(2).sub(1).mul(0.6);
            const crest = x.mul(x.oneMinus()).mul(4).toVar();
            strand.assign(c);
            strandSlope.assign(out.mul(face).add(along.mul(lump.sub(0.5).mul(0.8))));
            // Light runs along the water in broken glints, never as one even line.
            strandGlint.assign((heaped ? lump.smoothstep(0.3, 0.75) : lump.smoothstep(0.42, 0.85)).mul(crest.mul(crest).mul(0.85).add(0.12)).mul(0.95).add(0.03));
          });
        };
        If(h.front.greaterThan(0.5), () => {
          /** The wave in a sheet of puddle water reaches far ahead of the blades: then nothing may be left out. */
          const flooded = sheet.x.max(sheet.y).greaterThan(0.004).toVar();
          /** From a blade's rubber to its top edge, which stands clear of the glass, as seen from here: metres along the glass. */
          const lean = h.slip.mul(BLADE_HEIGHT).toVar();
          /** A blade moves and hides nothing farther ahead of it than this, metres along its arc. */
          const reach = lean.length().mul(Math.PI).add(REACH.ahead).toVar();
          for (let j = 0; j < 2; j++) {
            const w = spec.wipers[j]!;
            const span = w.endAngle - w.parkAngle;
            const p = h.ab.sub(vec2(...w.pivot)).toVar();
            const r = p.length().toVar();
            // Most of the glass is out of reach of this wiper, much of it of both. Nothing below would add anything there.
            If(r.lessThan(w.outer + REACH.pastTip).and(r.greaterThan(w.inner - REACH.beforeInner)), () => {
              const th = p.y.atan(p.x).toVar();
              const f = th.sub(w.parkAngle).div(span).toVar();
              const over = p.add(lean).toVar();
              /** Seen below its pivot a blade turns up on the other side: no short cuts there. */
              const whole = flooded.or(over.y.lessThan(0)).toVar();
              If(f.sub(1).mul(span).mul(r).lessThan(reach).or(whole), () => {
                // A blade is not a ruler: it bows under the arm's pressure and its edge leaves a ragged line.
                // The rags only show near the two ends.
                const u = r.sub(w.inner).div(w.outer - w.inner).clamp();
                const bow = u.mul(u.oneMinus()).mul(0.02).toVar();
                const toEnd = float(1).sub(f).mul(span).mul(r).toVar();
                If(toEnd.lessThan(REACH.raggedEnd), () => {
                  bow.addAssign(ripple(r.mul(140)).mul(0.007));
                  bow.addAssign(ripple(r.mul(37)).mul(0.008));
                });
                const fromPark = f.mul(span).mul(r).toVar();
                const fromEnd = toEnd.sub(bow).toVar();
                const tip = float(w.outer).sub(r).toVar();
                If(tip.lessThan(REACH.raggedTip), () => {
                  tip.subAssign(ripple(th.mul(70)).mul(0.006));
                });
                const band = r.smoothstep(w.inner, w.inner + 0.012).mul(tip.smoothstep(0, 0.011)).mul(fromPark.smoothstep(0, 0.008)).mul(fromEnd.smoothstep(0, 0.012)).toVar();
                const age = ages.sample(vec2(f, (j + 0.5) / 2)).level(float(0)).r.toVar();
                sinceWiped.assign(sinceWiped.min(mix(float(NEVER), age, band)));
                If(band.greaterThan(swept), () => {
                  swept.assign(band);
                  // Coarse enough to survive the camera: arcs 4 to 16 mm wide that come and go along the sweep.
                  grooves.assign(ripple(r.mul(210).add(f.mul(2.3)).add(j * 57)).mul(0.55).add(ripple(r.mul(63).sub(f.mul(1.7)).add(j * 31)).mul(0.75)));
                });
                // Water the blade pushed out lies along the edge of the arc and at the end of the stroke.
                const outer = tip.sub(0.001).div(0.0045).toVar();
                const onArc = fromPark.smoothstep(0.02, 0.06).mul(fromEnd.smoothstep(-0.004, 0.004));
                ridge.assign(ridge.max(outer.mul(outer).negate().exp().mul(onArc).mul(0.45)));

                // --- What the blade moves --------------------------------------------------------------
                const outwards = p.div(r.max(0.01)).toVar();
                /** Towards the far end of the stroke. */
                const onwards = vec2(outwards.y.negate(), outwards.x).toVar();
                const place = r.sub(w.inner).div(w.outer - w.inner).toVar();
                const onBlade = place.smoothstep(-0.012, 0.012).mul(place.smoothstep(1.015, 0.99)).toVar();
                If(onBlade.greaterThan(0.01), () => {
                  const way = blade.y;
                  const onGlass = f.sub(blade.x).mul(way).mul(span).mul(r).toVar();
                  If(way.abs().greaterThan(0.5).and(onGlass.greaterThan(-0.02)).and(onGlass.lessThan(reach).or(whole)), () => {
                    // The same through the top of the blade.
                    const front = onGlass.min(over.y.atan(over.x).sub(w.parkAngle).div(span).sub(blade.x).mul(way).mul(span).mul(r)).toVar();
                    If(onGlass.greaterThan(-0.002).and(front.lessThan(0.002)), () => {
                      open.assign(0);
                    });
                    If(front.greaterThan(-0.02), () => {
                      ahead.assign(ahead.min(front));
                      If(front.lessThan(0.06), () => {
                        const q = line(place, ROW.ridge + j).toVar();
                        // The lumps travel outwards with the water.
                        const lump = ripple(r.sub(q.y).mul(125).add(j * 41 + 300)).mul(0.65).add(ripple(r.sub(q.y).mul(52).add(j * 17 + 200)).mul(0.35)).toVar();
                        const width = q.x.mul(1e-3).mul(lump.mul(lump).mul(1.5).add(0.8)).toVar();
                        const soft = blade.z.mul(span * RIDGE_SMEAR).mul(r).mul(0.5).add(blurred);
                        lay(front, width, soft, onwards.mul(way) as unknown as Node<'vec2'>, outwards, lump, onBlade.mul(q.x.smoothstep(0.5, 1.8)) as unknown as Node<'float'>, true);
                      });
                    });
                  });
                  // Left where the blade turned round.
                  const beyondEnd = f.sub(1).mul(span).mul(r).toVar();
                  const beyondPark = f.negate().mul(span).mul(r).toVar();
                  for (const [d, row, sign] of [[beyondEnd, ROW.end, 1], [beyondPark, ROW.park, -1]] as const) {
                    If(d.greaterThan(-0.012).and(d.lessThan(0.034)), () => {
                      const q = line(place, row + j).toVar();
                      const lump = ripple(r.mul(83).add(row * 29 + j * 13)).toVar();
                      lay(d.sub(q.y.mul(1e-3)), q.x.mul(1e-3).mul(lump.mul(lump).mul(1.4).add(0.6)), blurred, onwards.mul(sign) as unknown as Node<'vec2'>, outwards, lump, onBlade.mul(q.x.smoothstep(1, 4)) as unknown as Node<'float'>, false);
                    });
                  }
                  // The film behind the blade: thin arcs that break up within a second, and the lines of a nicked edge, which last.
                  If(band.greaterThan(0), () => {
                    const fray = ripple(f.mul(13).add(r.mul(260)).add(j * 71)).mul(0.75).add(0.25).toVar();
                    const film = age.mul(-2.4).exp().mul(ripple(r.mul(330).add(f.mul(1.6)).add(j * 57)).smoothstep(0.55, 1)).mul(fray).mul(0.6).toVar();
                    for (const n of NICKS[j]!) {
                      const line = place.sub(n).mul((w.outer - w.inner) / 0.0017).toVar();
                      If(line.abs().lessThan(REACH.nick), () => {
                        const off = line.add(ripple(f.mul(31)).sub(0.5)).toVar();
                        film.assign(film.max(off.mul(off).negate().exp().mul(age.mul(-0.8).exp()).mul(ripple(f.mul(47).add(n * 90)).smoothstep(0.2, 0.7)).mul(1.5)));
                      });
                    }
                    film.mulAssign(band.mul(wet));
                    arcs.assign(arcs.max(film));
                    const thin = film.min(1).mul(0.6).toVar();
                    If(thin.greaterThan(strand), () => {
                      strand.assign(thin);
                      strandSlope.assign(outwards.mul(ripple(r.mul(420).add(j * 7)).sub(0.5).mul(1.6)));
                      strandGlint.assign(0.02);
                    });
                  });
                });
                // Thrown past the tip: it lies along the arc.
                const past = r.sub(w.outer).toVar();
                If(past.greaterThan(-0.004).and(past.lessThan(0.018)).and(f.greaterThan(-0.01)).and(f.lessThan(1.01)), () => {
                  const q = line(f, ROW.rim + j).toVar();
                  const lump = ripple(f.mul(span * 74).add(j * 19)).mul(0.6).add(ripple(f.mul(span * 23).add(j * 5)).mul(0.4)).toVar();
                  const inFan = f.smoothstep(-0.01, 0.01).mul(f.smoothstep(1.01, 0.99)).mul(q.x.smoothstep(1, 4));
                  lay(past.sub(q.y.mul(1e-3)), q.x.mul(1e-3).mul(lump.mul(lump).mul(2).add(0.45)), blurred, outwards, onwards, lump, inFan as unknown as Node<'float'>, false);
                });
                // The rubber leaves water in fine arcs of uneven thickness.
                If(band.greaterThan(0), () => {
                  const lines = ripple(r.mul(850)).mul(0.6).add(ripple(r.mul(230).add(f.mul(1.5))).mul(0.6)).toVar();
                  const fresh = age.mul(-4.5).exp().mul(0.6).add(0.03).mul(wet).mul(band).mul(lines.mul(0.9).add(0.4)).toVar();
                  If(fresh.greaterThan(smearing), () => {
                    smearing.assign(fresh);
                    across.assign(outwards);
                  });
                });
              });
            });
          }
        });
        If(smearing.greaterThan(0.004), () => {
          // Light is smeared across the arcs: every lamp gets a short streak pointing at the wiper pivot.
          const dir = toImage(across).toVar();
          const smear = vec4(0).toVar();
          const taps = 13;
          let total = 0;
          for (let i = 0; i < taps; i++) {
            const x = (i / (taps - 1)) * 2 - 1;
            const weight = Math.exp(-3.2 * Math.abs(x));
            total += weight;
            // Taps spread apart towards the ends of the streak; the mip level follows their spacing.
            smear.addAssign(copy(at.add(dir.mul(x * Math.abs(x) * 0.055)) as unknown as Node<'vec2'>, 1 + 2.2 * Math.abs(x)).mul(weight));
          }
          base.assign(mix(base, fill(smear, total).mul(0.94 / total), smearing.min(0.5)));
        });

        // --- Soaked glass no blade has touched yet ----------------------------------------------------
        // Fat beads of every size with a thin, uneven film between them. Water only bends and dims.
        // The one thing that glows is a lamp: a round bloom about itself.
        const drowned = sinceWiped.smoothstep(NEVER * 0.4, NEVER * 0.6).mul(soaked).toVar();
        If(drowned.greaterThan(0.004), () => {
          const rough = crumple(h.ab.mul(vec2(...CRUMPLE)) as unknown as Node<'vec2'>).toVar();
          const p = h.ab.mul(vec2(1 / BEAD, 0.8 / BEAD)).add(rough.xy.mul(0.09)).toVar();
          const cell = p.floor().toVar();
          const nearest = float(4).toVar();
          const from = vec2(0).toVar();
          for (let j = -1; j <= 1; j++) {
            for (let i = -1; i <= 1; i++) {
              const c = cell.add(vec2(i, j)).toVar();
              const bead = beadIn(c as unknown as Node<'vec2'>).toVar();
              const to = p.sub(c).sub(bead.xy).div(bead.z).toVar();
              const d = to.dot(to).toVar();
              If(d.lessThan(nearest), () => {
                nearest.assign(d);
                from.assign(to);
              });
            }
          }
          const rho = nearest.sqrt().toVar();
          const film2 = look(at.add(toImage(rough.xy as unknown as Node<'vec2'>).mul(0.01)) as unknown as Node<'vec2'>, 2.4);
          const lensed = look(at.sub(toImage(from).mul(0.24)) as unknown as Node<'vec2'>, 3.4).min(vec3(GLINT)).toVar();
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
          const runs = float(0).toVar();
          If(swept.lessThan(1), () => {
            runs.assign(ripple(h.ab.x.add(2).mul(120).add(ripple(h.ab.y.add(1).mul(24)).mul(0.9))).mul(0.6).add(ripple(h.ab.x.add(2).mul(41).add(h.ab.y.mul(3))).mul(0.6)).add(0.4));
          });
          const wiped = grooves.mul(grooves).mul(sinceWiped.mul(-1.4).exp().mul(1.4).add(0.6)).add(0.28);
          const thick = mix(runs, wiped, swept).add(ridge.mul(1.5)).add(arcs.mul(10)).mul(film).toVar();
          const added = glow.mul(thick).toVar();
          const top = added.r.max(added.g).max(added.b);
          // However many lamps are in view, the film never turns into a wall of light.
          base.addAssign(added.div(top.mul(0.45).add(1)).mul(veil));
        });

        // --- Drops ------------------------------------------------------------------------------
        // Out of focus: average the map over a small disc.
        const tap = (x: number, y: number) => map.sample(h.atlas.add(vec2(x * BLUR_U, y * BLUR_V))).level(float(0)) as unknown as Node<'vec4'>;
        const m = vec4(0).toVar();
        If(close.lessThan(1), () => {
          m.assign(tap(0, 0).mul(2).add(tap(0.92, 0.38)).add(tap(-0.38, 0.92)).add(tap(-0.92, -0.38)).add(tap(0.38, -0.92)).div(6));
        });
        If(close.greaterThan(0.01), () => {
          // There the disc of confusion covers many pixels: more taps, wider, so that beads melt at the edges.
          const wide = vec4(0).toVar();
          for (let i = 0; i < 18; i++) {
            const r = Math.sqrt((i + 0.5) / 18) * 2.3;
            wide.addAssign(tap(Math.cos(i * 2.39996) * r, Math.sin(i * 2.39996) * r));
          }
          m.assign(mix(m, wide.div(18), close));
        });
        const beads = m.b.mul(1.6).sub(0.08).clamp().mul(open).toVar();
        const cover = beads.max(strand).toVar();
        If(cover.greaterThan(0.004), () => {
          /** How much of the water here belongs to a strand: that swallows the beads it lies on. */
          const joined = strand.div(cover).toVar();
          // Slopes were blended with dry glass along with the amount: undo that.
          const n = mix(m.rg.mul(255 / 127).sub(vec2(128 / 127, 128 / 127)).div(beads.max(0.3)), strandSlope, joined).toVar();
          const steep = n.length().min(1).toVar();
          // A drop is a tiny strong lens: the picture inside it is upside down and gathers light from
          // a third of the view, so it carries a glint of any lamp within about 25 degrees.
          // The faces of a strand are long and shallow: it moves the picture about, a bead turns it over.
          const seen = at.sub(toImage(n).mul(bend).mul(joined.mul(-0.68).add(1))).toVar();
          const inside = look(seen, INSIDE_LEVEL).mul(steep.smoothstep(0.6, 1).mul(-0.35).add(1.15)).min(vec3(GLINT));
          // Water does not glow and does not look like dirt: a bead shows only when it catches a light.
          // From a dashcam, centimetres away, the same bead is a big soft lens and plainly bends the picture.
          // So does a strand of water a finger wide: the road bends and wavers in it.
          base.assign(mix(base, mix(base.max(inside), inside.mul(0.92), close.max(joined.mul(0.55))), cover));
          // Every bead carries a tiny image of each lamp around it, far brighter than the film it sits on. Seen
          // from the driver's seat that is a point; from a dashcam the same light is spread over a wide disc.
          // The nearest light decides its colour: the mixture of all of them would be white in a street of signs.
          const tone = glow.div(shine.max(1e-4)).toVar();
          const most = shine.sub(BEAD_FROM).max(0).mul(mix(float(BEAD_GAIN), float(BEAD_GAIN * 0.4), joined)).toVar();
          const caught = tone.mul(tone.sqrt()).mul(most);
          const point = cover.smoothstep(0.05, 0.62);
          base.addAssign(caught.mul(float(BEAD_LIMIT).div(most.max(BEAD_LIMIT))).mul(point).mul(mix(float(1), mix(float(1.5), float(0.7), joined), close)).mul(mix(float(1), strandGlint, joined)).mul(glint));
        });

        // --- Sheet of water from a puddle ---------------------------------------------------------
        const amount = mix(sheet.x, sheet.y, h.ab.x.smoothstep(-0.45, 0.45)).mul(h.front).toVar();
        If(amount.greaterThan(0.004), () => {
          // Water driven up the glass by the wind: long streaks along the flow, torn edges as it thins.
          const p = vec2(h.ab.x.sub(h.ab.y.mul(slant)), h.ab.y).toVar();
          const streak = streaks(vec2(p.x.mul(24).add(p.y.mul(3)), p.y.mul(2.6).sub(sheet.w)) as unknown as Node<'vec2'>).toVar();
          const torn = tears(vec2(p.x.mul(7), p.y.mul(3).sub(sheet.w.mul(0.8))) as unknown as Node<'vec2'>).toVar();
          // The blade that passes after the hit takes the sheet with it.
          const kept = sinceWiped.sub(sheet.z).smoothstep(-0.03, 0.01).mul(0.95).add(0.05);
          // In front of it the sheet piles up into a wave.
          const wave = ahead.max(0).mul(-15).exp().mul(ahead.smoothstep(-0.004, 0.002));
          // Never more than a little over half: the lane and the studs must stay readable through it.
          const c = amount.mul(wave.mul(2.2).add(1.7)).add(torn.x.mul(0.8)).add(streak.z.mul(0.35)).sub(0.4).clamp().mul(amount.smoothstep(0, 0.12)).mul(kept).mul(0.62).toVar();
          // The view through it wobbles and tears between the streaks; it is not drawn out into a column.
          const side = toImage(vec2(streak.x.add(torn.y.mul(0.5)), streak.y.mul(0.35)) as unknown as Node<'vec2'>).mul(0.05).toVar();
          const along = toImage(vec2(slant, 1) as unknown as Node<'vec2'>).mul(0.014).toVar();
          const from = at.sub(side).toVar();
          const wash = look(from.add(along) as unknown as Node<'vec2'>, 2.4).add(look(from.sub(along) as unknown as Node<'vec2'>, 2.4)).mul(0.5);
          base.assign(mix(base, wash.min(vec3(GLINT)).mul(streak.z.mul(0.15).add(0.85)), c));
          // Its crests catch the lamps, most where a blade piles it up: that is what is seen being shoved aside.
          base.addAssign(glow.mul(c).mul(streak.x.abs().oneMinus().max(0).pow(4)).mul(wave.mul(6).add(1.8)));
        });
      };

      const indoors = (): void => {
        const { t, hit } = glass.ray(at as unknown as Node<'vec2'>, glass.ownWay());
        // The cabin hides nearly half of the glass: there the picture stays as it is.
        If(inputs.viewDistance(at).greaterThan(t), () => {
          const h = hit();
          If(h.inside.greaterThan(0.5), () => lookThrough(h, t));
        });
      };
      if (patch) indoors();
      else If(outsideCar.greaterThan(0.5), () => onLens(at, (shown, cover) => base.assign(mix(base, shown, cover)))).Else(indoors);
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
    blade,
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
      passes.clear();
      noise.dispose();
    },
  };
}
