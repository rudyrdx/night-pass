import { Vector2 } from 'three/webgpu';
import type { Node, Renderer, TextureNode } from 'three/webgpu';
import { Fn, Loop, exp2, float, int, ivec2, log2, luminance, max, min, mix, smoothstep, texture, uv, vec2, vec3, vec4 } from 'three/tsl';
import type { EffectInputs } from '../render/api';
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
  /** Scattered light at 1/8 size: all wide halos, already weighted. Add it. */
  halos: TextureNode;
  /** 1x1: the gain in r, the metered brightness in g, the colour of the main light in ba (see MeterReading). */
  gain: TextureNode;
  readMeter(renderer: Renderer): Promise<MeterReading>;
  dispose(): void;
}

const LEVELS = 6; // half, quarter, 1/8, 1/16, 1/32, 1/64
/** Fields of the light meter. */
const COLS = 48;
const ROWS = 27;
const CORNERS = [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const;

const texel = (map: TextureNode): Node<'vec2'> => vec2(1).div(vec2(map.size(int(0)) as Node<'ivec2'>)) as Node<'vec2'>;

/** The centre and four bilinear taps around it: a small tent, no blockiness. */
const shrink = (source: TextureNode): Node<'vec4'> =>
  Fn(() => {
    const p = uv();
    const t = texel(source).toVar();
    const sum = source.sample(p).mul(4).toVar();
    for (const [x, y] of CORNERS) sum.addAssign(source.sample(p.add(t.mul(vec2(x, y)))));
    return sum.div(8);
  })() as Node<'vec4'>;

/** 3x3 tent, for growing a small picture without visible texels. */
const grow = (source: TextureNode, p: Node<'vec2'>): Node<'vec4'> => {
  const t = texel(source);
  let sum: Node<'vec4'> = source.sample(p).mul(4) as Node<'vec4'>;
  for (const [x, y, w] of [[-1, 0, 2], [1, 0, 2], [0, -1, 2], [0, 1, 2], [-1, -1, 1], [1, -1, 1], [-1, 1, 1], [1, 1, 1]] as const) {
    sum = sum.add(source.sample(p.add(t.mul(vec2(x, y)))).mul(w)) as Node<'vec4'>;
  }
  return sum.div(16) as Node<'vec4'>;
};

/** Glow pyramid and light meter: 6 small passes down, 3 up, then metering. */
export function createLight(inputs: EffectInputs, u: PostUniforms): LightNodes {
  const { color } = inputs;
  const size = new Vector2();
  const down = Array.from({ length: LEVELS }, (_, i) => smallTarget(`light 1/${2 << i}`));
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
  const quarterMaterial = quadMaterial(
    'quarter',
    Fn(() => {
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
      return vec4(light.div(8), scattered.div(energy));
    })(),
  );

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
  const upLevels = up.map((t) => texture(t.texture));
  const here = uv() as Node<'vec2'>;
  const upMaterials = [
    quadMaterial('up2', Fn(() => grow(levels[2]!, here).mul(u.halo.x).add(grow(upLevels[1]!, here)))()),
    quadMaterial('up3', Fn(() => levels[3]!.sample(here).mul(u.halo.y).add(grow(upLevels[2]!, here)))()),
    quadMaterial('up4', Fn(() => levels[4]!.sample(here).mul(u.halo.z).add(grow(levels[5]!, here).mul(u.halo.w)))()),
  ];

  // --- colour of the light: every field of the meter looks at all the lit surfaces in it. Lamps and signs are left
  // out because they clip, the dark because it is noise. Each surface has nearly the same say however bright it is,
  // so a pool of light counts by its size.
  const colours = smallTarget('colours', { nearest: true });
  const coloursMaterial = quadMaterial(
    'colours',
    Fn(() => {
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
      return sum.div(25);
    })(),
  );
  const coloursNode = texture(colours.texture);

  // --- light meter: centre-weighted mean of the recorded picture outside the cabin, then a slow loop
  // Reduce each row independently. Column zero holds colour, column one holds brightness and weight.
  const rows = smallTarget('meter rows', { nearest: true, float32: true });
  rows.setSize(2, ROWS);
  const rowsMaterial = quadMaterial(
    'meter_rows',
    Fn(() => {
      const y = int(uv().y.mul(ROWS)).toVar();
      const colour = vec4(0).toVar();
      const brightness = vec2(0).toVar();
      Loop({ start: int(0), end: int(COLS), type: 'int', condition: '<' }, ({ i }) => {
        const p = vec2(float(i), float(y)).add(0.5).div(vec2(COLS, ROWS)).toVar();
        const d = p.sub(vec2(0.5, 0.42)).mul(vec2(1.8, 2.4)).toVar();
        const centre = exp2(d.dot(d).negate()).toVar();
        const outside = smoothstep(u.p.cabinDepth.mul(0.9), u.p.cabinDepth, inputs.viewDistance(p as Node<'vec2'>));
        const w = centre.mul(outside).toVar();
        colour.addAssign(coloursNode.load(ivec2(i, y)).mul(centre));
        brightness.addAssign(vec2(levels[3]!.sample(p).level(int(0)).a.mul(w), w));
      });
      return uv().x.lessThan(0.5).select(colour, vec4(brightness, 0, 0));
    })(),
  );
  const rowNode = texture(rows.texture);
  const meterMaterial = quadMaterial(
    'meter',
    Fn(() => {
      const colour = vec4(0).toVar();
      const brightness = vec2(0, 1e-3).toVar();
      Loop({ start: int(0), end: int(ROWS), type: 'int', condition: '<' }, ({ i }) => {
        colour.addAssign(rowNode.load(ivec2(0, i)));
        brightness.addAssign(rowNode.load(ivec2(1, i)).xy);
      });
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
    for (let i = 0; i < up.length; i++) fit(up[i]!, size, 8 << i);

    const swap = meterNow;
    meterNow = meterBefore;
    meterBefore = swap;
    beforeNode.value = meterBefore.texture;
    gain.value = meterNow.texture;

    draw(halfMaterial, down[0]!);
    for (let i = 0; i < downMaterials.length; i++) draw(downMaterials[i]!, down[i + 1]!);
    draw(upMaterials[2]!, up[2]!);
    draw(upMaterials[1]!, up[1]!);
    draw(upMaterials[0]!, up[0]!);
    if (colours.width !== COLS) colours.setSize(COLS, ROWS);
    draw(coloursMaterial, colours);
    draw(rowsMaterial, rows);
    draw(meterMaterial, meterNow);
  });
  for (const m of [halfMaterial, ...downMaterials, ...upMaterials, coloursMaterial, rowsMaterial, meterMaterial]) passes.addMaterial(m);
  for (const t of [...down, ...up, colours, rows, meterNow, meterBefore]) passes.own(t);

  const gain = passes.output(meterNow);
  return {
    half: passes.output(down[0]!),
    quarter: passes.output(down[1]!),
    halos: passes.output(up[0]!),
    gain,
    readMeter: async (renderer) => {
      const [value = 0, mean = 0, red = 0, blue = 0] = await renderer.readRenderTargetPixelsAsync(meterNow, 0, 0, 1, 1);
      return { gain: value, ev100: -Math.log2(1.2 * value), mean, red, blue };
    },
    dispose: () => passes.dispose(),
  };
}
