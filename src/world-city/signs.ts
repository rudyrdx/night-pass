/** Materials 4 and 5: lit signs of every kind, and boards that answer the headlights. */
import { MeshStandardNodeMaterial, type Texture } from 'three/webgpu';
import {
  attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, float, floor, fract, fwidth, hash, mix, normalWorldGeometry, positionLocal, positionWorld,
  screenSize, smoothstep, texture, uv, varying, vec2, vec3, vec4,
} from 'three/tsl';
import { headlightIlluminanceFrom, headlights } from '../lighting/shared';
import { between, focal, rgb, sat, type CityShading, type F, type V2, type V3, type V4 } from './shading';

export const SIGN_MODE = {
  /** Lit plastic face, dark print. */
  face: 0,
  /** Glass tubes in front of a dark board. */
  tube: 1,
  /** Dark box, letters lit from behind. */
  letters: 2,
  /** Coarse light-emitting diodes, the text creeping along. */
  led: 3,
  /** The tower screen: slow gradients and bars. */
  screen: 4,
  /** Shop window with a lamp on inside. */
  shop: 5,
} as const;

export const FAULT = { none: 0, flicker: 1, halfDead: 2, dead: 3 } as const;

export function createSignMaterial(atlas: Texture, sh: CityShading): MeshStandardNodeMaterial {
  const m = new MeshStandardNodeMaterial();
  m.name = 'city sign';
  const flat = <T>(n: unknown): T => (varying(n as F) as unknown as { setInterpolation(k: string): T }).setInterpolation('flat');
  const cell = attribute('iCell', 'vec4') as unknown as V4;
  const at = varying(cell.xy.add(uv().mul(cell.zw))) as unknown as V2;
  const first = flat<V3>(attribute('iColor', 'vec3'));
  const second = flat<V3>(attribute('iColor2', 'vec3'));
  // luminance averaged over the face, SIGN_MODE, seed 0..1, FAULT
  const data = flat<V4>(attribute('iData', 'vec4')).toVar();
  const size = flat<V2>(attribute('iSize', 'vec2')).toVar();
  const box = flat<V4>(attribute('iCell', 'vec4')).toVar();
  const lum = data.x;
  const seed = data.z;
  const is = (value: F, k: number): F => value.sub(k).abs().lessThan(0.5).select(float(1), float(0)) as unknown as F;
  const mode = (k: number): F => is(data.y as F, k);
  const t = sh.time;

  const local = uv();
  const metres = local.mul(size).toVar();
  const rim = metres.x.min(size.x.sub(metres.x)).min(metres.y.min(size.y.sub(metres.y))).toVar() as F;
  const pixel = fwidth(metres.x).max(fwidth(metres.y)).toVar() as F;

  // ------------------------------------------------------------------ faults
  // Healthy signs still breathe a little. A bad starter comes in bouts: fine for seconds, then a fit.
  const bout = smoothstep(0.62, 0.66, hash(floor(t.mul(0.45).add(seed.mul(311))).add(seed.mul(997).floor().mul(131)))) as unknown as F;
  const strike = hash(floor(t.mul(17)).add(seed.mul(8191).floor())).greaterThan(0.45).select(float(1), float(0.08));
  const flicker = mix(float(1), strike, bout.mul(is(data.w as F, FAULT.flicker)));
  const part = floor((size.y.greaterThan(size.x).select(local.y, local.x) as unknown as F).mul(5));
  const gone = hash(part.add(seed.mul(4093).floor().mul(7))).lessThan(0.45).select(float(0.012), float(1));
  const alive = flicker
    .mul(mix(float(1), gone, is(data.w as F, FAULT.halfDead)))
    .mul(is(data.w as F, FAULT.dead).oneMinus())
    .mul(t.mul(41).add(seed.mul(50)).sin().mul(0.025).add(1))
    .toVar();

  const ink = texture(atlas, at).toVar();
  const white = rgb(1, 1, 1);
  const lit = (c: V3, whiteShare: number): V3 => c.mul(1 - whiteShare).add(white.mul(whiteShare)) as unknown as V3;

  // ------------------------------------------------------------------ kinds
  // A lit face shows its tubes: brighter bars, darker ends, one tube tired.
  const barAt = metres.y.div(0.34).add(seed.mul(3)).toVar();
  const tubes = fract(barAt).sub(0.5).abs().mul(-0.7).add(1.15).mul(hash(floor(barAt).add(seed.mul(700).floor())).mul(0.5).add(0.62));
  const ends = smoothstep(0, 0.22, rim).mul(0.5).add(0.5);
  const print = ink.r.max(ink.b.mul(0.8)).toVar();
  // The print has to end up below the camera's clip as well, or the sign is a blank white sheet.
  const face = lit(first, 0.16).mul(tubes).mul(ends).mul(smoothstep(0.25, 0.7, print).mul(0.985).oneMinus()).mul(0.6);

  // Tubes: almost white where the glass is, their colour on the board behind.
  const glass = lit(first, 0.34).mul(smoothstep(0.35, 0.8, ink.r)).add(lit(second, 0.34).mul(smoothstep(0.35, 0.8, ink.b))).mul(7.5);
  const cast = first.mul(ink.g).mul(0.42);
  const tube = glass.add(cast);

  const letters = lit(first, 0.24).mul(ink.r).mul(3.1).add(lit(second, 0.3).mul(ink.b).mul(2.2)).add(first.mul(ink.g).mul(0.1));

  // Diodes 4 cm apart. The text creeps along the longer side.
  const tall = size.y.greaterThan(size.x).select(float(1), float(0)).toVar();
  const creep = floor(t.mul(5).add(seed.mul(90))).mul(0.045).div(size.x.max(size.y));
  const moved = vec2(local.x.add(creep.mul(tall.oneMinus())), local.y.sub(creep.mul(tall)));
  const dots = moved.mul(size).div(0.045).toVar();
  const ledAt = fract(floor(dots).add(0.5).mul(0.045).div(size));
  const ledInk = texture(atlas, box.xy.add(ledAt.mul(box.zw)), pixel.div(0.012).max(1).log2()).toVar();
  const dotShape = smoothstep(0.46, 0.3, fract(dots).sub(0.5).length()).mul(2.2);
  const dot = mix(dotShape, float(1), smoothstep(0.012, 0.035, pixel));
  const led = lit(first, 0.12).mul(ledInk.r).add(lit(second, 0.12).mul(ledInk.b)).mul(dot).mul(3.4).add(first.mul(0.012));

  // The tower screen: bands of colour sliding past each other. Never a picture, never words.
  const sx = local.x;
  const sy = local.y;
  const slow = t.mul(0.05);
  const bands = sy.mul(2.3).add(slow).add(sx.mul(0.6).add(slow.mul(1.7)).sin().mul(0.35)).sin().mul(0.5).add(0.5);
  const columnsAt = floor(sx.mul(9)).toVar();
  const barHeight = columnsAt.mul(1.7).add(t.mul(0.21)).sin().mul(columnsAt.mul(0.9).sub(t.mul(0.13)).sin()).mul(0.32).add(0.42);
  const barsOn = smoothstep(0.004, -0.004, sy.sub(barHeight)).mul(between(fract(sx.mul(9)) as F, 0.12, 0.88, float(0.01) as F));
  const drift = t.mul(0.037).sin().mul(0.5).add(0.5);
  const screenColour = mix(first, second, sat(bands.mul(0.8).add(drift.mul(0.3)) as F));
  const cabinets = fract(metres.div(1.5));
  const seams = smoothstep(0, 0.02, cabinets.x.min(cabinets.y)).mul(0.25).add(0.75);
  const cabinet = hash(floor(metres.x.div(1.5)).add(floor(metres.y.div(1.5)).mul(17)).add(9)).toVar();
  const cells = cabinet.lessThan(0.025).select(float(0.04), cabinet.mul(0.14).add(0.9));
  const pitch = fract(metres.div(0.06));
  const grain = mix(smoothstep(0.5, 0.25, pitch.sub(0.5).length()).mul(1.9), float(1), smoothstep(0.012, 0.04, pixel));
  const screen = lit(screenColour as unknown as V3, 0.07).mul(bands.mul(bands).mul(1.1).add(0.1)).mul(barsOn.mul(1.9).add(0.35)).mul(seams).mul(cells).mul(grain);

  // Shop window: a tube on the ceiling, shelves as dark shapes, dirty glass, often half shuttered.
  const shelf = fract(metres.y.div(0.52)).toVar();
  const goods = hash(floor(metres.x.div(0.17)).add(floor(metres.y.div(0.52)).mul(61)).add(seed.mul(5000).floor())).mul(0.75);
  const stock = smoothstep(0.02, -0.02, shelf.sub(goods)).mul(smoothstep(0.75, 0.6, local.y)).mul(0.8);
  const ceilingTube = smoothstep(0.03, 0.012, local.y.sub(0.86).abs()).mul(between(local.x, 0.15, 0.85, float(0.02) as F)).mul(7);
  const frame = between(fract(metres.x.div(1.33)) as F, 0.03, 0.97, pixel.max(0.01) as F);
  const shutter = local.y.greaterThan(seed.mul(1.6).sub(0.3).clamp(0, 0.75).oneMinus()).select(float(0.03), float(1));
  const shop = lit(first, 0.2)
    .mul(local.y.mul(0.8).add(0.35))
    .mul(stock.oneMinus())
    .add(ceilingTube)
    .mul(frame)
    .mul(shutter)
    .mul(sh.noise(metres.div(2.7) as unknown as V2).b.mul(0.6).add(0.55));

  const light = face
    .mul(mode(SIGN_MODE.face))
    .add(tube.mul(mode(SIGN_MODE.tube)))
    .add(letters.mul(mode(SIGN_MODE.letters)))
    .add(led.mul(mode(SIGN_MODE.led)))
    .add(screen.mul(mode(SIGN_MODE.screen)))
    .add(shop.mul(mode(SIGN_MODE.shop)));
  const framed = smoothstep(0.03, 0.045, rim.add(mode(SIGN_MODE.screen)));
  const soil = sh.noise(metres.div(vec2(3.1, 5.3)).add(seed.mul(9)) as unknown as V2);
  const film = smoothstep(0.3, 0.8, soil.r).mul(0.45).oneMinus();
  m.emissiveNode = light.mul(lum).mul(alive).mul(framed).mul(film);
  m.colorNode = rgb(0.03, 0.03, 0.032).mul(soil.b.add(0.5));
  m.roughnessNode = float(0.34);
  m.metalnessNode = float(0);
  return m;
}

/** Boards and reflectors that send the headlights back; the optics are those of src/world. */
export function createRetroMaterial(atlas: Texture, sh: CityShading): MeshStandardNodeMaterial {
  const m = new MeshStandardNodeMaterial();
  m.name = 'city retro';
  const cell = attribute('iCell', 'vec4') as unknown as V4;
  // x: peak retroreflection cd/(lx m2), y: soiling, zw: size in metres
  const kind = attribute('iKind', 'vec4') as unknown as V4;
  const centre = attribute('iPos', 'vec3') as unknown as V3;
  const inkColour = varying(attribute('iColor', 'vec3')) as unknown as V3;
  const paper = varying(attribute('iColor2', 'vec3')) as unknown as V3;

  // Never thinner than 1.5 pixels: drawn larger and dimmer by the same factor.
  const clipCentre = cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(centre, 1)));
  const want = clipCentre.w.mul(3).div(focal().y).div(screenSize.y);
  const grow = want.div(kind.zw).max(1).toVar();
  const offset = positionLocal.sub(centre).mul(vec3(grow.x, grow.y, grow.x));
  m.vertexNode = cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(centre.add(offset), 1)));
  const share = varying(grow.x.mul(grow.y).reciprocal()) as unknown as F;

  const at = varying(cell.xy.add(uv().mul(cell.zw))) as unknown as V2;
  const mask = texture(atlas, at);
  const printed = mix(mix(paper, inkColour, mask.r), rgb(0.6, 0.02, 0.01), mask.b).toVar();
  const vKind = varying(kind) as unknown as V4;
  const rnd = varying(centre.x.mul(0.37).add(centre.z.mul(0.61)).fract()) as unknown as F;
  const patch = vKind.z.lessThan(0.2);
  const local = uv();
  const dirt = sh.noise(local.mul(vec2(0.35, 0.22)).add(rnd.mul(7.1)) as unknown as V2);
  const soil = sat(smoothstep(0.35, 0.85, dirt.r).mul(0.7).add(smoothstep(0.35, 0, local.y).mul(0.35)).mul(vKind.y) as F).toVar();
  const lamp = (side: 'left' | 'right'): V3 => {
    const pos = side === 'left' ? headlights.leftPosition : headlights.rightPosition;
    const toLamp = pos.sub(positionWorld).normalize();
    const toEye = cameraPosition.sub(positionWorld).normalize();
    const alpha = toLamp.sub(toEye).length().mul(57.3);
    const observation = float(1.17).div(alpha.div(0.45).pow(2.2).add(1));
    const cosIn = normalWorldGeometry.dot(toLamp).max(0).toVar();
    const sheet = cosIn.pow(1.5).mul(smoothstep(0.34, 0.45, cosIn));
    const prism = smoothstep(0.866, 0.985, cosIn).pow(1.6);
    return headlightIlluminanceFrom(side, positionWorld as unknown as V3).mul(observation).mul(patch.select(prism, sheet)) as unknown as V3;
  };
  const back = lamp('left').add(lamp('right')).mul(vKind.x).mul(3).mul(share);
  m.emissiveNode = printed.sub(0.012).max(0).mul(back.mul(mix(float(1), dirt.g.mul(0.8).add(0.4), sh.wetness)).min(1400)).mul(soil.mul(0.8).oneMinus());
  m.colorNode = mix(printed.mul(0.6), rgb(0.04, 0.035, 0.028), soil.mul(0.8));
  m.roughnessNode = float(0.42);
  m.metalnessNode = float(0);
  return m;
}
