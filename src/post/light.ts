import { FloatType, NearestFilter, RGFormat, Vector2 } from 'three/webgpu';
import type { Node, Renderer, TextureNode } from 'three/webgpu';
import { Fn, Loop, exp2, float, int, ivec2, log2, luminance, max, min, mix, outputStruct, smoothstep, struct, texture, uniform, uv, vec2, vec3, vec4 } from 'three/tsl';
import type { EffectInputs } from '../render/api';
import { glassHaze } from './haze';
import { TILES_X, TILES_Y, createTiles } from './tiles';
import type { PostUniforms } from './uniforms';
import { SidePasses, fit, quadMaterial, smallTarget } from './passes';

export interface MeterReading {
  gain: number;
  ev100: number;
  /** Mean brightness of what is outside the cabin, screen-encoded, 0..1. */
  mean: number;
  /** Colour of the main light as the white balance holds it now: red and blue against green, stops. */
  red: number;
  blue: number;
}

export interface LightNodes {
  /** Half-size picture, lamps limited to `lampClip`. */
  half: TextureNode;
  /** Quarter-size picture. */
  quarter: TextureNode;
  /** The same size: how far this place is seen through the car's glass, and the film on it (see glassHaze). */
  haze: TextureNode;
  /** Scattered light at 1/8 size: all wide halos, already weighted. Add it. */
  halos: TextureNode;
  /** 1x1: the gain in r, the metered brightness in g, the colour of the main light in ba (see MeterReading). */
  gain: TextureNode;
  /** The fastest motion around every tile (see createTiles). */
  fastest: TextureNode;
  readMeter(renderer: Renderer): Promise<MeterReading>;
  dispose(): void;
}

const LEVELS = 5; // half, quarter, 1/8, 1/16, 1/32; 1/64 is worked out where it is used
/** Fields of the light meter: the tiles of the motion search, because one pass does both. */
const COLS = TILES_X;
const ROWS = TILES_Y;
const Quarter = struct({ picture: 'vec4', haze: 'vec2' });
const Field = struct({ colour: 'vec4', brightness: 'vec2', fastest: 'vec4' });
const CORNERS = [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const;

type Built = { toConst(): { get(name: string): Node } };

const texel = (map: TextureNode): Node<'vec2'> => vec2(1).div(vec2(map.size(int(0)) as Node<'ivec2'>)) as Node<'vec2'>;

/** The centre and four bilinear taps around it: a small tent, no blockiness. */
const shrunk = (source: TextureNode, p: Node<'vec2'>, t: Node<'vec2'>): Node<'vec4'> =>
  CORNERS.reduce((sum, [x, y]) => sum.add(source.sample(p.add(t.mul(vec2(x, y))))) as Node<'vec4'>, source.sample(p).mul(4) as Node<'vec4'>).div(8) as Node<'vec4'>;
export const shrink = (source: TextureNode): Node<'vec4'> =>
  Fn(() => shrunk(source, uv() as Node<'vec2'>, texel(source).toVar() as Node<'vec2'>))() as Node<'vec4'>;

/** 3x3 tent, for growing a small picture without visible texels. */
export const grow = (source: TextureNode, p: Node<'vec2'>): Node<'vec4'> => {
  const t = texel(source);
  let sum: Node<'vec4'> = source.sample(p).mul(4) as Node<'vec4'>;
  for (const [x, y, w] of [[-1, 0, 2], [1, 0, 2], [0, -1, 2], [0, 1, 2], [-1, -1, 1], [1, -1, 1], [-1, 1, 1], [1, 1, 1]] as const) {
    sum = sum.add(source.sample(p.add(t.mul(vec2(x, y)))).mul(w)) as Node<'vec4'>;
  }
  return sum.div(16) as Node<'vec4'>;
};

/**
 * grow() of the next smaller picture, `size` texels, without a pass that draws it: the sixteen texels the tent reaches are
 * worked out from `source` here. Only for the smallest picture, where this costs less than the pause before a pass of its own.
 */
export const growNext = (source: TextureNode, size: Node<'vec2'>, p: Node<'vec2'>): Node<'vec4'> => {
  const t = texel(source).toVar() as Node<'vec2'>;
  const x = p.mul(size).sub(0.5).toVar();
  const first = x.floor().toVar();
  const f = x.sub(first).toVar();
  // Weights 1 2 1 of three reads between the texels, each split over the two it lies between.
  const across = [f.oneMinus(), f.negate().add(2), f.add(1), f].map((w) => w.mul(0.25).toVar() as Node<'vec2'>);
  let sum = vec4(0) as Node<'vec4'>;
  for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
    const at = first.add(vec2(i - 1, j - 1)).clamp(vec2(0), size.sub(1)).add(0.5).div(size).toVar() as Node<'vec2'>;
    sum = sum.add(shrunk(source, at, t).mul(across[i]!.x.mul(across[j]!.y))) as Node<'vec4'>;
  }
  return sum;
};

/**
 * All the small pictures: glow pyramid (5 passes down, 3 up), light meter, and what the motion blur and the milk on the glass need.
 * Every pass costs something of its own, however small it is, so what has the same size is drawn together.
 */
export function createLight(inputs: EffectInputs, u: PostUniforms): LightNodes {
  const { color } = inputs;
  const size = new Vector2();
  const tiles = createTiles(inputs, u);
  const down = Array.from({ length: LEVELS }, (_, i) => smallTarget(`light 1/${2 << i}`, { count: i === 1 ? 2 : 1 }));
  const haze = down[1]!.textures[1]!;
  haze.name = 'post / haze';
  haze.format = RGFormat;
  const up = [2, 3, 4].map((i) => smallTarget(`halos 1/${2 << i}`)); // same sizes as down[2..4]
  let meterNow = smallTarget('meter A', { float32: true, nearest: true });
  let meterBefore = smallTarget('meter B', { float32: true, nearest: true });

  const beforeNode = texture(meterBefore.texture);
  const gainBefore = max(beforeNode.load(ivec2(0, 0)).r, 1e-4);

  // --- half: limit lamps. Alpha: share of this light that the air scatters on its way here. It grows
  // with distance, so the nearest of the four depths is used: a lamp's edge must not count as sky.
  const halfMaterial = quadMaterial(
    'half',
    Fn(() => {
      const p = uv();
      const t = texel(color).toVar();
      const sum = vec3(0).toVar();
      const nearest = float(1e5).toVar();
      for (const [x, y] of CORNERS) {
        const q = p.add(t.mul(vec2(x, y))).toVar();
        sum.addAssign(color.sample(q).rgb);
        nearest.assign(min(nearest, inputs.viewDistance(q as Node<'vec2'>)));
      }
      const c = max(sum.div(4), vec3(0)).toVar();
      const peak = max(max(c.r, c.g), max(c.b, 1e-6)).mul(gainBefore);
      c.mulAssign(min(u.p.lampClip.div(peak), 1));
      return vec4(c, u.air.mul(nearest).negate().exp().oneMinus());
    })(),
  );
  const levels = down.map((t) => texture(t.texture));

  // --- quarter: the air's share is averaged by energy, so the lamp decides and not the dark around it
  const quarter = (Fn(() => {
      const p = uv();
      const t = texel(levels[0]!).toVar();
      const light = vec3(0).toVar();
      const scattered = float(0).toVar();
      const energy = float(1e-6).toVar();
      const take = (at: Node<'vec2'>, w: number): void => {
        const s = levels[0]!.sample(at).toVar();
        const e = luminance(s.rgb).mul(w).toVar();
        light.addAssign(s.rgb.mul(w));
        scattered.addAssign(s.a.mul(e));
        energy.addAssign(e);
      };
      take(p as Node<'vec2'>, 4);
      for (const [x, y] of CORNERS) take(p.add(t.mul(vec2(x, y))) as Node<'vec2'>, 1);
      return Quarter(vec4(light.div(8), scattered.div(energy)), glassHaze(inputs, u));
    })() as unknown as Built).toConst();
  const quarterMaterial = quadMaterial('quarter', outputStruct(quarter.get('picture'), quarter.get('haze')) as unknown as Node);

  // --- 1/8: from here down rgb holds only the light that leaves its path, alpha what the meter sees
  const scatterMaterial = quadMaterial(
    'scatter',
    Fn(() => {
      const p = uv();
      const t = texel(levels[1]!).toVar();
      const light = vec3(0).toVar();
      const recorded = float(0).toVar();
      const take = (at: Node<'vec2'>, w: number): void => {
        const s = levels[1]!.sample(at).toVar();
        light.addAssign(s.rgb.mul(s.a.add(u.wide)).mul(w));
        recorded.addAssign(luminance(s.rgb).mul(gainBefore).clamp(0, 1).pow(1 / 2.2).mul(w));
      };
      take(p as Node<'vec2'>, 4);
      for (const [x, y] of CORNERS) take(p.add(t.mul(vec2(x, y))) as Node<'vec2'>, 1);
      return vec4(light, recorded).div(8);
    })(),
  );
  const downMaterials = [quarterMaterial, scatterMaterial, ...levels.slice(2, -1).map((n, i) => quadMaterial(`down${i + 3}`, shrink(n)))];

  // --- back up, adding one halo per step
  /** Texels of the 1/64 picture. */
  const smallest = uniform(new Vector2(1, 1));
  const upLevels = up.map((t) => texture(t.texture));
  const here = uv() as Node<'vec2'>;
  const upMaterials = [
    quadMaterial('up2', Fn(() => grow(levels[2]!, here).mul(u.halo.x).add(grow(upLevels[1]!, here)))()),
    quadMaterial('up3', Fn(() => levels[3]!.sample(here).mul(u.halo.y).add(grow(upLevels[2]!, here)))()),
    quadMaterial('up4', Fn(() => levels[4]!.sample(here).mul(u.halo.z).add(growNext(levels[4]!, smallest, here).mul(u.halo.w)))()),
  ];

  // --- colour of the light: every field of the meter looks at all the lit surfaces in it. Lamps and signs are left
  // out because they clip, the dark because it is noise. Each surface has nearly the same say however bright it is,
  // so a pool of light counts by its size.
  //
  // In the same pass, for the meter below: how bright the recorded picture is in this field, outside the cabin. The middle of the
  // picture counts most, for both.
  const fields = smallTarget('colours', { count: 3 });
  fields.setSize(COLS, ROWS);
  const measured = fields.textures[1]!;
  measured.name = 'post / brightness';
  measured.format = RGFormat;
  const nearby = fields.textures[2]!;
  nearby.name = 'post / motion around tiles';
  nearby.type = FloatType;
  nearby.magFilter = nearby.minFilter = NearestFilter;
  const field = (Fn(() => {
      const p = uv();
      const sum = vec4(0).toVar();
      for (let j = 0; j < 5; j++) {
        for (let i = 0; i < 5; i++) {
          const q = p.add(vec2((i - 2) / 5 / COLS, (j - 2) / 5 / ROWS)).toVar();
          const c = levels[1]!.sample(q).rgb.mul(gainBefore).toVar();
          const peak = max(max(c.r, c.g), c.b).toVar();
          const outside = smoothstep(u.p.cabinDepth.mul(0.9), u.p.cabinDepth, inputs.viewDistance(q as Node<'vec2'>));
          const lit = smoothstep(0.02, 0.1, peak).mul(smoothstep(0.7, 1.4, peak).oneMinus()).mul(outside).toVar();
          sum.addAssign(vec4(c.div(peak.add(0.05)), 1).mul(lit));
        }
      }
      const d = p.sub(vec2(0.5, 0.42)).mul(vec2(1.8, 2.4)).toVar();
      const centre = exp2(d.dot(d).negate()).toVar();
      const w = centre.mul(smoothstep(u.p.cabinDepth.mul(0.9), u.p.cabinDepth, inputs.viewDistance(p as Node<'vec2'>))).toVar();
      return Field(sum.div(25).mul(centre), vec2(levels[3]!.sample(p).level(int(0)).a.mul(w), w), tiles.fastest);
    })() as unknown as Built).toConst();
  const fieldsMaterial = quadMaterial('colours', outputStruct(field.get('colour'), field.get('brightness'), field.get('fastest')) as unknown as Node);
  const colourNode = texture(fields.texture);
  const brightnessNode = texture(measured);

  // --- light meter: centre-weighted mean of the recorded picture outside the cabin, then a slow loop
  const meterMaterial = quadMaterial(
    'meter',
    Fn(() => {
      const colour = vec4(0).toVar();
      const brightness = vec2(0).toVar();
      // The sum of all fields. A read between two of them is half their sum, and the reads of half a row do not wait for each other.
      Loop({ start: int(0), end: int(ROWS * 2), type: 'int', condition: '<' }, ({ i }) => {
        const y = float(i.div(int(2))).add(0.5).div(ROWS).toVar();
        const half = float(i.mod(int(2))).mul(COLS / 2).toVar();
        const places = Array.from({ length: COLS / 4 }, (_, k) => vec2(half.add(k * 2 + 1).div(COLS), y));
        const some = places.map((at) => ({ c: colourNode.sample(at).level(int(0)).toVar(), b: brightnessNode.sample(at).level(int(0)).rg.toVar() }));
        colour.addAssign(some.map((s) => s.c as Node).reduce((a, b) => (a as Node<'vec4'>).add(b as Node<'vec4'>) as never) as Node<'vec4'>);
        brightness.addAssign(some.map((s) => s.b as Node).reduce((a, b) => (a as Node<'vec2'>).add(b as Node<'vec2'>) as never) as Node<'vec2'>);
      });
      colour.mulAssign(2);
      brightness.assign(brightness.mul(2).add(vec2(0, 1e-3)));
      const mean = max(brightness.x.div(brightness.y), 1e-3).toVar();

      const start = beforeNode.load(ivec2(0, 0)).r;
      const current = log2(start.greaterThan(0).select(start, u.p.manualGain)).toVar();
      const ev = log2(float(1 / 1.2)).sub(current);
      // A camera lets a bright place look brighter instead of correcting it fully.
      const wanted = log2(u.p.target).add(ev.sub(2).mul(u.p.compensation).div(2.2)).min(log2(float(0.6)));
      const error = wanted.sub(log2(mean)).mul(2.2).div(u.p.compensation.add(1)).toVar();
      const beyond = max(error.abs().sub(u.p.deadband), 0).mul(error.sign());
      const rate = mix(error.lessThan(0).select(u.rateToBright, u.rateToDark), float(0.5), u.settle);
      const next = current.add(beyond.mul(rate)).clamp(log2(u.gainMin), log2(u.gainMax));

      // White balance: follows the light slowly, ignores small errors, and holds still when little is lit.
      const e = max(colour.rgb, vec3(1e-4)).toVar();
      const light = vec2(log2(e.r.div(e.g)).clamp(-1, 1.5), log2(e.b.div(e.g)).clamp(-3, 1.5));
      const held = beforeNode.load(ivec2(0, 0)).ba.toVar();
      const off = light.sub(held).toVar();
      const heed = max(off.length().sub(u.p.whiteBalanceDeadband), 0).div(max(off.length(), 1e-4));
      const sure = smoothstep(0.004, 0.03, colour.a.div(COLS * ROWS));
      const turned = held.add(off.mul(heed).mul(mix(u.rateOfColour, float(0.5), u.settle)).mul(sure));
      return vec4(exp2(next), mean, turned);
    })(),
  );

  const passes = new SidePasses('Bodycam light', (draw, renderer: Renderer) => {
    renderer.getDrawingBufferSize(size);
    u.output.value.copy(size);
    for (let i = 0; i < LEVELS; i++) fit(down[i]!, size, 2 << i);
    smallest.value.set(Math.max(1, Math.round(size.x / 64)), Math.max(1, Math.round(size.y / 64)));
    for (let i = 0; i < up.length; i++) fit(up[i]!, size, 8 << i);

    const swap = meterNow;
    meterNow = meterBefore;
    meterBefore = swap;
    beforeNode.value = meterBefore.texture;
    gain.value = meterNow.texture;

    for (const pass of tiles.passes) draw(pass.material, pass.target);
    draw(halfMaterial, down[0]!);
    for (let i = 0; i < downMaterials.length; i++) draw(downMaterials[i]!, down[i + 1]!);
    draw(upMaterials[2]!, up[2]!);
    draw(upMaterials[1]!, up[1]!);
    draw(upMaterials[0]!, up[0]!);
    draw(fieldsMaterial, fields);
    draw(meterMaterial, meterNow);
  });
  for (const m of [...tiles.passes.map((pass) => pass.material), halfMaterial, ...downMaterials, ...upMaterials, fieldsMaterial, meterMaterial]) passes.addMaterial(m);
  for (const t of [...tiles.passes.map((pass) => pass.target), ...down, ...up, fields, meterNow, meterBefore]) passes.own(t);

  const gain = passes.output(meterNow);
  return {
    half: passes.output(down[0]!),
    quarter: passes.output(down[1]!),
    haze: passes.output(down[1]!, 1),
    halos: passes.output(up[0]!),
    gain,
    fastest: passes.output(fields, 2),
    readMeter: async (renderer) => {
      const [value = 0, mean = 0, red = 0, blue = 0] = await renderer.readRenderTargetPixelsAsync(meterNow, 0, 0, 1, 1);
      return { gain: value, ev100: -Math.log2(1.2 * value), mean, red, blue };
    },
    dispose: () => passes.dispose(),
  };
}
