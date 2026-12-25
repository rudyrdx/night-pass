/**
 * The nine world materials. All are created once, at load.
 *
 *  1 concrete   walls, portals, parapets
 *  2 tunnel     tunnel lining
 *  3 metal      rails, posts, poles, housings, sign backs, marker-post bodies
 *  4 rock       rock faces and loose rocks
 *  5 terrain    ground beyond the road
 *  6 retro      sign faces and reflectors (answers the headlights)
 *  7 card       grass, scrub and tree cards; trunks and small stones (verge.ts)
 *  8 sky        overcast sky, glow, ridges
 *  9 glow       lamp lenses, far lamps, town lights
 *
 * Units: luminance in cd/m2, albedo linear.
 */
import {
  AdditiveBlending,
  DoubleSide,
  MeshBasicNodeMaterial,
  MeshLambertNodeMaterial,
  MeshStandardNodeMaterial,
  type Material,
  type Node,
  type Texture,
} from 'three/webgpu';
import {
  Fn,
  atan,
  attribute,
  cameraPosition,
  cameraProjectionMatrix,
  cameraViewMatrix,
  dFdx,
  dFdy,
  float,
  floor,
  fract,
  frontFacing,
  fwidth,
  hash,
  mix,
  normalMap,
  normalWorldGeometry,
  positionLocal,
  positionWorld,
  renderGroup,
  screenSize,
  smoothstep,
  texture,
  uniform,
  uv,
  varying,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { SkyMaterial } from '../render/sky';
import { headlightIlluminanceFrom, headlights } from '../lighting/shared';
import { CARD_HEIGHT, CARD_WIDTH } from './cards';
import { GLOW_MODE } from './lamps';
import { RAIL_HEIGHT } from './prepare';
import type { PbrSet, ReliefSet, WorldTextures } from './textures';

type F = Node<'float'>;
type V2 = Node<'vec2'>;
type V3 = Node<'vec3'>;
type V4 = Node<'vec4'>;

export const PANEL = 6;

/** Luminance of the night sky, cd/m2: at the horizon, 15 degrees up and higher, extra over the town, mist before far hills. */
const SKY = { horizon: 0.05, top: 0.035, town: 0.17, mist: 0.02 };
/** Mist before the slopes round the road: its luminance at full depth and the metres over which it builds up. */
const HILL_MIST = { light: 0.055, from: 15, depth: 25 };

/**
 * Reflectors beside a real road glint; they do not form a row of white dots to
 * the horizon. New sheeting gives back most when lamp and eye are nearly in
 * line, that is from far away, which cancels the fall of the light with
 * distance: every post then looks the same. Old, wet and dirty, it returns
 * little, spread over a wide angle, so what is near is bright and the rest fades.
 *   share  what is left of the return of new material
 *   angle  half-value angle between lamp and eye, degrees
 *   reach  metres of wet air and dirty glass that take away all but a third
 *   limit  brightest a face can get, cd/m2 (the camera clips at about 5)
 */
const RETRO = {
  patch: { share: 0.17, angle: 1.6, reach: 85, limit: 13 },
  board: { share: 0.34, angle: 1.0, reach: 140, limit: 6.5 },
};

export interface WorldMaterials {
  concrete: MeshStandardNodeMaterial;
  tunnel: MeshStandardNodeMaterial;
  metal: MeshStandardNodeMaterial;
  rock: MeshStandardNodeMaterial;
  terrain: MeshStandardNodeMaterial;
  retro: MeshStandardNodeMaterial;
  card: MeshLambertNodeMaterial;
  sky: SkyMaterial;
  glow: MeshBasicNodeMaterial;
  /** 0 dry .. 1 soaked: how wet the open-air surfaces look. */
  wetness: { value: number };
  /** Gain of all retroreflectors: 1 = as they are after years beside a wet road (RETRO). */
  retroGain: { value: number };
  /** Seconds; drives the beacon and the twinkle of far lights. */
  time: { value: number };
  list: Material[];
}

const sat = (x: F): F => x.clamp(0, 1) as F;
const rgb = (r: number, g: number, b: number): V3 => vec3(r, g, b) as V3;

/** Tangent-space normal from a map, strength-scaled, not yet turned into view space. */
const mapNormal = (t: Texture, at: V2, strength: number | F): V3 => {
  const n = texture(t, at).xyz.mul(2).sub(1);
  return vec3(n.xy.mul(strength), n.z) as V3;
};
const toView = (n: V3): V3 => normalMap(n.mul(0.5).add(0.5)) as unknown as V3;

/** Colour of a set relative to its own average, so the albedo is set by us. */
const relative = (set: ReliefSet, at: V2): V3 =>
  texture(set.diff, at).rgb.div(vec3(set.mean[0], set.mean[1], set.mean[2])) as V3;

/** Focal scale of the camera: clip units per unit of x/depth and y/depth. */
const focal = (): V2 => cameraProjectionMatrix.mul(vec4(1, 1, 0, 0)).xy as unknown as V2;

/** Dark line `width` metres wide at distance `d`, kept from flickering when it is thinner than a pixel. */
const line = (d: F, width: number, px: F): F => {
  const w = px.mul(0.75).max(width) as F;
  return float(1).sub(smoothstep(w.mul(0.45), w, d)).mul(float(width).div(w)) as F;
};

export function createWorldMaterials(
  tex: WorldTextures,
  signAtlas: Texture,
  cardAtlas: Texture,
  /** Red = strength of the town glow by compass direction, one row; see townGlow(). */
  glowMap: Texture,
): WorldMaterials {
  const noise = (at: V2): V4 => texture(tex.noise, at) as unknown as V4;
  const wetness = uniform(0.8).setGroup(renderGroup);
  const time = uniform(0).setGroup(renderGroup);
  const retroGain = uniform(1).setGroup(renderGroup);

  /**
   * The slopes above the road fill the whole windscreen at some bends. No lamp reaches
   * them, but the mist in front of them holds the glow of the sky, so they are never
   * as black as the cabin. Nothing within a few car lengths gets any.
   */
  const hillMist = Fn(() => {
    const metres = positionWorld.sub(cameraPosition).length();
    return rgb(1.571, 0.878, 0.523).mul(HILL_MIST.light).mul(metres.sub(HILL_MIST.from).max(0).div(-HILL_MIST.depth).exp().oneMinus());
  });

  // ------------------------------------------------------------------ concrete
  const concrete = new MeshStandardNodeMaterial();
  concrete.name = 'world concrete';
  {
    const p = uv() as V2;
    // x: height above the road, y: distance below the top edge of the wall.
    const edge = attribute('aEdge', 'vec2') as unknown as V2;
    const panel = floor(p.x.div(PANEL)) as F;
    const rnd = hash(panel.add(1000)) as unknown as F;
    const q = p.add(vec2(rnd.mul(17.3), rnd.mul(3.1))).toVar() as V2;
    const px = fwidth(p.x).toVar() as F;

    const macro = noise(p.div(vec2(23, 13)) as V2).toVar();
    const mid = noise(q.div(vec2(3.7, 4.3)) as V2).toVar();
    const runs = noise(vec2(p.x.mul(0.31), edge.y.mul(0.021).add(rnd)) as V2).toVar();
    const fine = texture(tex.concrete.diff, q.div(tex.concrete.size));

    // Kerbs and copings face up: no runs, no joints of the wall kind.
    const wall = smoothstep(0.75, 0.45, normalWorldGeometry.y.abs()).toVar();
    const toJoint = fract(p.x.div(PANEL)).toVar();
    const joint = toJoint.min(toJoint.oneMinus()).mul(PANEL).toVar() as F;
    const jointLine = line(joint.add(mid.g.sub(0.5).mul(0.012)) as F, 0.028, px).mul(wall);

    // Rain runs down from the coping: many thin runs, fewer reach the ground.
    const drips = texture(tex.grime, vec2(q.x, p.y).div(4)).toVar();
    const drips2 = texture(tex.grime, vec2(q.x.mul(0.43).add(0.3), p.y.mul(0.7)).div(4)).r;
    const runBase = drips.r.mul(0.6).add(drips2.mul(0.55)).add(runs.b.sub(0.5).mul(0.2)).toVar();
    const reach = edge.y.mul(0.1).add(macro.b.mul(0.3)).sub(0.08);
    const run = smoothstep(reach.add(0.16), reach.add(0.62), runBase).mul(wall).toVar() as F;
    // Lime bleeding from the joints.
    const lime = smoothstep(0.5, 0.0, joint.add(runs.g.mul(0.3)))
      .mul(smoothstep(0.45, 0.75, runs.b))
      .mul(smoothstep(0.35, 0.75, macro.b)) as F;
    const splash = smoothstep(0.75, 0.0, edge.x.add(mid.r.sub(0.5).mul(0.7))) as F;
    // Rubber and paint left by cars, only on some stretches and at bumper height.
    const band = smoothstep(0.24, 0.36, edge.x).mul(smoothstep(0.82, 0.62, edge.x));
    const scuff = smoothstep(0.62, 0.78, noise(vec2(p.x.mul(0.013), edge.x.mul(0.55)) as V2).g)
      .mul(band)
      .mul(smoothstep(0.5, 0.62, macro.r)) as F;

    const soak = sat(run.mul(0.6).add(smoothstep(0.2, 0.85, mid.b.mul(0.35).add(macro.b.mul(0.65)))).mul(wetness) as F)
      .toVar();

    let c: V3 = fine.rgb.div(vec3(...tex.concrete.mean)).mul(rgb(0.36, 0.35, 0.33)) as V3;
    c = c.mul(macro.r.mul(0.75).add(0.6)).mul(rnd.mul(0.22).add(0.88)) as V3;
    c = mix(c, c.mul(rgb(0.4, 0.385, 0.35)), run.mul(0.9)) as V3;
    c = c.mul(drips.g.mul(0.35).oneMinus()).mul(drips.b.mul(0.25).oneMinus()) as V3;
    c = mix(c, rgb(0.42, 0.41, 0.385), lime.mul(0.55)) as V3;
    c = mix(c, rgb(0.035, 0.031, 0.024), splash.mul(0.8)) as V3;
    c = mix(c, rgb(0.03, 0.038, 0.016), smoothstep(0.55, 0.8, mid.b).mul(smoothstep(0.35, 0.0, edge.y)).mul(wall).mul(0.7)) as V3;
    c = mix(c, rgb(0.012, 0.012, 0.012), scuff.mul(0.8)) as V3;
    c = c.mul(jointLine.mul(0.85).oneMinus()) as V3;
    // Beside the car the wall goes by so fast that only what runs ALONG it
    // survives motion blur. Without these it turns into a blank sheet: boards of
    // the formwork, each with its own tone, tide marks, and dirt that thickens
    // towards the road.
    const board = p.y.div(0.21).add(rnd.mul(0.4)).toVar();
    const boardTone = hash(floor(board).add(panel.mul(17)).add(4000)) as unknown as F;
    const seamAt = fract(board).sub(0.5).abs().oneMinus().sub(0.5).mul(0.21) as F;
    const seam = line(seamAt, 0.012, fwidth(p.y) as unknown as F);
    // Some seams are tight, some leaked: never a set of ruled lines.
    const seamDepth = hash(floor(board.add(0.5)).add(panel.mul(29)).add(7000)).pow(2).mul(0.4).mul(mid.g.add(0.5));
    const tide = noise(vec2(p.x.mul(0.011), p.y.mul(0.31)) as V2);
    const alongWall = boardTone
      .mul(0.4)
      .add(0.76)
      .mul(smoothstep(0.35, 0.65, tide.r).mul(0.34).add(0.8))
      .mul(seam.mul(seamDepth).oneMinus())
      .mul(smoothstep(1.5, 0.1, edge.x).mul(0.42).oneMinus());
    c = c.mul(mix(float(1), alongWall, wall)) as V3;
    concrete.colorNode = c.mul(soak.mul(0.48).oneMinus());

    const rough = texture(tex.concrete.arm, q.div(tex.concrete.size)).g.div(tex.concrete.meanRough);
    concrete.roughnessNode = mix(rough.mul(0.86), rough.mul(0.3), soak).add(splash.mul(0.1)).clamp(0.16, 1);
    concrete.metalnessNode = float(0);

    // The joint is a chamfered groove: its two faces catch the headlights differently.
    const side = toJoint.sub(0.5).sign().negate();
    const groove = smoothstep(0.05, 0.012, joint).mul(wall).mul(side).mul(0.7).mul(smoothstep(0.03, 0.01, px));
    const n = mapNormal(tex.concrete.nor, q.div(tex.concrete.size) as V2, soak.mul(-0.5).add(1.3) as F);
    concrete.normalNode = toView(vec3(n.x.add(groove), n.y, n.z).normalize() as V3);
  }

  // -------------------------------------------------------------------- tunnel
  const tunnel = new MeshStandardNodeMaterial();
  tunnel.name = 'world tunnel';
  tunnel.side = DoubleSide; // from outside, through a gap in the hill, the shell must hide the lit inside
  {
    const p = uv() as V2;
    // x: height above the road, y: metres inside from the nearest portal.
    const edge = attribute('aEdge', 'vec2') as unknown as V2;
    const px = fwidth(p.x).toVar() as F;
    const macro = noise(p.div(vec2(19, 11)) as V2).toVar();
    const mid = noise(p.div(vec2(3.1, 3.9)) as V2).toVar();
    const runs = noise(vec2(p.x.mul(0.27), edge.x.mul(0.017)) as V2).toVar();
    const at = p.div(tex.tunnel.size) as V2;
    const fine = relative(tex.tunnel, at);

    const toJoint = fract(p.x.div(12)).toVar();
    const joint = toJoint.min(toJoint.oneMinus()).mul(12) as F;
    const jointLine = line(joint, 0.035, px);

    const down = normalWorldGeometry.y.negate();
    const soot = sat(smoothstep(-0.1, 0.85, down).mul(0.75).add(macro.r.sub(0.5).mul(0.9)) as F).toVar();
    // Light paint on the lower wall, dirty and worn through in patches.
    const paintEdge = edge.x.add(mid.g.sub(0.5).mul(0.02));
    const flakes = texture(tex.grime, p.div(vec2(5.3, 4.1)));
    const worn = smoothstep(0.8, 0.5, macro.g.mul(0.12).add(macro.r.mul(0.42)).add(mid.b.mul(0.22)).add(flakes.b.mul(0.24)).add(flakes.g.mul(0.12)));
    const paint = smoothstep(2.62, 2.6, paintEdge).mul(worn).toVar() as F;
    // Some stretches are clean, some streaked: it must not repeat all the way along.
    const mood = noise(vec2(p.x.div(171), 0.37) as V2).toVar();
    const stained = smoothstep(0.3, 0.7, mood.r).mul(0.32).add(0.06);
    const spray = smoothstep(1.35, 0.0, edge.x.add(mid.b.sub(0.5).mul(mood.b.mul(0.9).add(0.2)))) as F;
    // Ground water comes in at the joints and at a few cracks.
    const seepAt = smoothstep(1.3, 0.0, joint.add(mid.r.sub(0.5).mul(0.9))).mul(smoothstep(0.4, 0.75, macro.b));
    const veins = smoothstep(0.35, 0.95, runs.g.mul(0.45).add(runs.b.mul(0.4)).add(flakes.r.mul(0.35)));
    const seep = sat(veins.mul(seepAt.add(smoothstep(0.55, 0.85, macro.r).mul(0.6))) as F).toVar();
    const blown = smoothstep(18, 0, edge.y).mul(wetness);

    let c: V3 = fine.mul(rgb(0.15, 0.142, 0.128)) as V3;
    c = mix(c, fine.mul(0.35).add(0.65).mul(rgb(0.56, 0.55, 0.5)), paint) as V3;
    c = c.mul(macro.b.mul(0.5).add(0.72)).mul(flakes.r.mul(stained).mul(smoothstep(-0.2, -0.05, down.abs().negate())).oneMinus()) as V3;
    c = mix(c, rgb(0.016, 0.014, 0.012), soot.mul(0.82)) as V3;
    c = mix(c, rgb(0.06, 0.052, 0.041), spray.mul(mood.b.mul(0.35).add(0.55))) as V3;
    c = mix(c, c.mul(0.35), seep) as V3;
    c = mix(c, rgb(0.36, 0.34, 0.3), smoothstep(0.2, 0.45, seep).mul(smoothstep(0.8, 0.45, seep)).mul(0.22)) as V3;
    c = c.mul(jointLine.mul(0.8).oneMinus()) as V3;
    tunnel.colorNode = c.mul(blown.mul(0.35).oneMinus()).mul(frontFacing.select(float(1), float(0)));

    const rough = texture(tex.tunnel.arm, at).g;
    tunnel.roughnessNode = mix(rough.mul(1.15), 0.42, paint.mul(0.7))
      .add(soot.mul(0.2))
      .mul(seep.mul(0.65).oneMinus())
      .mul(blown.mul(0.45).oneMinus())
      .clamp(0.16, 1);
    tunnel.metalnessNode = float(0);
    const n = mapNormal(tex.tunnel.nor, at, 1.1);
    tunnel.normalNode = toView(n.normalize() as V3);
  }

  // --------------------------------------------------------------------- metal
  const metal = new MeshStandardNodeMaterial();
  metal.name = 'world metal';
  metal.side = DoubleSide; // rails are single sheets, seen from behind across a hairpin
  {
    const p = uv() as V2;
    const tint = attribute('aTint', 'vec3') as unknown as V3;
    const surf = attribute('aSurf', 'vec4') as unknown as V4;
    const rail = surf.w;
    const px = fwidth(p.x).toVar() as F;
    const w = positionWorld;
    // World-anchored, so instances do not all carry the same dirt.
    const g1 = noise(vec2(w.x.add(w.z).mul(0.21), w.y.mul(0.35)) as V2).toVar();
    const g2 = noise(vec2(w.x.sub(w.z).mul(0.83), w.y.mul(0.09)) as V2).toVar();
    const at = p.div(tex.metal.size) as V2;
    const zinc = relative(tex.metal, at);
    // Plastic and paint on the same material get none of the zinc crystals.
    const bare = smoothstep(0.1, 0.5, surf.x).toVar() as F;

    // W-beam: sheets 4 m long, lapped, eight bolts at the lap.
    const lap = fract(p.x.div(4)).mul(4).toVar() as F;
    const lapLine = line(lap.sub(0.31).abs() as F, 0.008, px).mul(rail);
    const bx = lap.sub(0.16).abs().sub(0.09).abs();
    const by = p.y.sub(RAIL_HEIGHT / 2).abs().sub(0.1).abs();
    const bolt = smoothstep(0.016, 0.011, vec2(bx, by).length()).mul(smoothstep(0.02, 0.006, px)).mul(rail).toVar() as F;

    // Dirt: runs down posts and poles; on rails it lies along the sheet, in the
    // valley of the wave and on the lower half where the wheels throw it.
    const along = noise(vec2(p.x.mul(0.083), p.y.mul(0.9)) as V2).toVar();
    const valley = smoothstep(0.035, 0.0, p.y.sub(RAIL_HEIGHT / 2).abs());
    const lower = smoothstep(RAIL_HEIGHT * 0.62, 0.0, p.y);
    const railDirt = lower.mul(0.75).add(valley.mul(0.55)).mul(along.r.mul(0.9).add(0.35)).add(along.g.mul(g2.g).mul(0.5));
    const otherDirt = smoothstep(0.35, 0.8, g1.r.mul(0.5).add(g2.g.mul(0.5)));
    const dirt = sat(mix(otherDirt, railDirt, rail).mul(surf.z.mul(1.2)) as F).toVar();
    // Zinc rusts only where it was cut, drilled or stands in wet ground: the edge of
    // a lap, round its bolts and in a run below them, and the feet and heads of posts.
    // Not at every joint, and broken up by speckle.
    const speck = texture(tex.grime, p.mul(vec2(0.9, 0.55)).add(vec2(w.x.add(w.z).mul(0.017), 0))).toVar();
    const sheetNo = floor(p.x.sub(0.31).div(4)).toVar();
    const old = smoothstep(0.1, 0.75, hash(sheetNo.add(300)) as unknown as F);
    const atLap = line(lap.sub(0.31).abs() as F, 0.07, px);
    const atBolt = smoothstep(0.034, 0.014, vec2(bx, by).length());
    const under = float(RAIL_HEIGHT / 2 + 0.1).sub(p.y).toVar();
    const run = smoothstep(0.016, 0.004, bx).mul(smoothstep(0.09, 0, fract(under.div(0.2)).mul(0.2))).mul(smoothstep(0, 0.004, under));
    const near = smoothstep(0.02, 0.006, px);
    const joints = atLap.mul(0.8).add(atBolt.add(run.mul(0.5)).mul(near)).mul(old).mul(rail);
    const feet = smoothstep(0.16, 0.0, p.y).add(smoothstep(0.66, 0.74, p.y).mul(smoothstep(0.76, 0.74, p.y)).mul(0.6)).mul(rail.oneMinus()).mul(bare);
    const rust = sat(joints.add(feet.mul(0.85)).mul(smoothstep(0.06, 0.34, speck.b.mul(0.6).add(speck.g.mul(0.5)))) as F).toVar();

    const lum = mix(vec3(1), zinc, bare.mul(rail.mul(0.4).add(0.6)));
    let c: V3 = tint.mul(lum).mul(g1.b.mul(0.35).add(0.82)).mul(along.b.sub(0.5).mul(rail).mul(0.3).add(1)) as V3;
    c = mix(c, rgb(0.045, 0.038, 0.03), dirt.mul(0.7)) as V3;
    c = mix(c, rgb(0.13, 0.055, 0.022), rust.mul(0.85)) as V3;
    c = c.mul(lapLine.mul(0.55).oneMinus()).mul(bolt.mul(0.35).oneMinus()) as V3;
    metal.colorNode = c;
    metal.metalnessNode = surf.x.mul(dirt.mul(0.7).oneMinus()).mul(rust.oneMinus());
    const wetFilm = smoothstep(0.4, 0.65, g2.g).mul(wetness);
    const arm = texture(tex.metal.arm, at);
    metal.roughnessNode = surf.y
      .mul(mix(float(1), arm.g.div(tex.metal.meanRough), bare))
      .add(g1.g.sub(0.5).mul(0.16))
      .add(dirt.mul(0.25))
      .add(rust.mul(0.3))
      .sub(wetFilm.mul(0.2))
      .clamp(0.18, 1);
    // Every crystal is tilted a little: this is what makes zinc look like zinc. Dirt fills it in.
    metal.normalNode = toView(mapNormal(tex.metal.nor, at, bare.mul(dirt.mul(0.6).oneMinus()) as F).normalize() as V3);
  }

  // ---------------------------------------------------------------------- rock
  const rock = new MeshStandardNodeMaterial();
  rock.name = 'world rock';
  {
    const p = uv() as V2;
    const a = p.div(5.2) as V2;
    const b = vec2(p.y.mul(0.8).add(p.x.mul(0.6)), p.x.mul(-0.8).add(p.y.mul(0.6))).div(2.3) as V2;
    const macro = noise(p.div(vec2(17, 13)) as V2).toVar();
    const mid = noise(p.div(vec2(3.3, 2.7)) as V2).toVar();
    const pick = smoothstep(0.38, 0.62, macro.b.mul(0.6).add(mid.r.mul(0.4))).toVar();
    const ta = relative(tex.rock, a);
    const tb = relative(tex.rock, b);
    const runs = noise(vec2(p.x.mul(0.19), p.y.mul(0.03)) as V2);
    const run = smoothstep(0.5, 0.72, runs.g.mul(0.4).add(runs.b.mul(0.6))).toVar();
    const ledge = smoothstep(0.35, 0.8, normalWorldGeometry.y);
    const soak = sat(run.mul(0.8).add(0.35).mul(wetness) as F).toVar();

    // Weathered rock with a skin of lichen: much paler than the fresh stone of the texture, and matt where it is not running wet.
    let c: V3 = mix(ta, tb, pick).mul(rgb(0.4, 0.43, 0.365)) as V3;
    c = c.mul(macro.r.mul(1.1).add(0.4)) as V3;
    c = mix(c, rgb(0.105, 0.145, 0.052), ledge.mul(0.75).add(0.3).mul(smoothstep(0.42, 0.66, mid.b)).mul(0.85).clamp(0, 1)) as V3;
    rock.colorNode = c.mul(soak.mul(0.38).oneMinus());
    const ra = texture(tex.rock.arm, a);
    rock.roughnessNode = mix(ra.g.div(tex.rock.meanRough).mul(0.85), 0.34, soak.mul(0.75)).clamp(0.24, 1);
    rock.metalnessNode = float(0);
    rock.emissiveNode = hillMist();
    const na = mapNormal(tex.rock.nor, a, 2.3);
    const nb = mapNormal(tex.rock.nor, b, 1.9);
    rock.normalNode = toView(mix(na, nb, pick).normalize() as V3);
  }

  // ------------------------------------------------------------------- terrain
  const terrain = new MeshStandardNodeMaterial();
  terrain.name = 'world terrain';
  terrain.side = DoubleSide;
  {
    const p = positionWorld.xz as V2;
    const macro = noise(p.div(61) as V2).toVar();
    const mid = noise(p.div(5.3) as V2).toVar();
    const near = noise(p.div(0.9) as V2).toVar();
    const blades = noise(vec2(p.x.mul(0.9).add(p.y.mul(0.35)), p.y.mul(2.1).sub(p.x.mul(0.6))) as V2).g;
    const steep = smoothstep(0.82, 0.62, normalWorldGeometry.y.abs()).toVar();
    const stones = relative(tex.ground, p.div(2.6) as V2);
    // Tussocks: pale dead tips, dark between them.
    const tuft = smoothstep(0.3, 0.75, near.b.mul(0.55).add(blades.mul(0.45))).toVar();
    const grass = mix(rgb(0.017, 0.022, 0.009), mix(rgb(0.07, 0.1, 0.036), rgb(0.145, 0.135, 0.062), mid.r), tuft);
    const soil = stones.mul(rgb(0.085, 0.07, 0.052));
    const bare = sat(smoothstep(0.5, 0.68, macro.b.mul(0.5).add(mid.b.mul(0.5))).add(steep) as F).toVar();
    terrain.colorNode = mix(grass, soil, bare).mul(near.r.mul(0.8).add(0.55)).mul(macro.r.mul(0.7).add(0.6));
    terrain.roughnessNode = mix(float(0.95), float(0.62), bare.mul(wetness));
    const relief = mapNormal(tex.ground.nor, p.div(2.6) as V2, 1.1);
    const lumps = vec3(near.b.sub(0.5), 0, blades.sub(0.5)).mul(1.3);
    // Grass is a field of upright blades: light that only grazes the slope still meets them face on and comes back.
    const blade = cameraPosition.sub(positionWorld).normalize().mul(bare.oneMinus().mul(0.75).add(0.12));
    terrain.normalNode = cameraViewMatrix.transformDirection(
      normalWorldGeometry.add(vec3(relief.x, 0, relief.y.negate()).mul(bare.mul(0.7).add(0.3))).add(lumps.mul(bare.oneMinus())).add(blade).normalize(),
    ) as unknown as V3;
    terrain.metalnessNode = float(0);
    terrain.emissiveNode = hillMist();
  }

  // --------------------------------------------------------------------- retro
  const retro = new MeshStandardNodeMaterial();
  retro.name = 'world retro';
  {
    const cell = attribute('iCell', 'vec4') as unknown as V4;
    // x: peak retroreflection cd/(lx m2), or minus the luminance of a face lit from inside;
    // y: soiling 0..1, zw: width and height in metres
    const kind = attribute('iKind', 'vec4') as unknown as V4;
    const centre = attribute('iPos', 'vec3') as unknown as V3;

    // A reflector thinner than 1.5 pixels would flicker: draw it larger and dimmer by the same factor.
    const clipCentre = cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(centre, 1)));
    const want = clipCentre.w.mul(3).div(focal().y).div(screenSize.y);
    const grow = want.div(kind.zw).max(1).toVar();
    const offset = positionLocal.sub(centre).mul(vec3(grow.x, grow.y, grow.x));
    retro.vertexNode = cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(centre.add(offset), 1)));
    const share = varying(grow.x.mul(grow.y).reciprocal()) as unknown as F;

    const at = varying(cell.xy.add(uv().mul(cell.zw))) as unknown as V2;
    const face = texture(signAtlas, at).toVar();
    const vKind = varying(kind) as unknown as V4;
    const rnd = varying(centre.x.mul(0.37).add(centre.z.mul(0.61)).fract()) as unknown as F;
    const patch = vKind.z.lessThan(0.2);
    const local = uv();
    const dirtN = noise(local.mul(vec2(0.35, 0.22)).add(rnd.mul(7.1)) as V2);
    const drip = noise(vec2(local.x.mul(0.6).add(rnd), local.y.mul(0.05).add(rnd)) as V2);
    const soil = sat(
      smoothstep(0.35, 0.85, dirtN.r)
        .mul(0.7)
        .add(smoothstep(0.5, 0.75, drip.g).mul(0.45))
        .add(smoothstep(0.35, 0, local.y).mul(0.35))
        .mul(vKind.y) as F,
    ).toVar();

    const lamp = (side: 'left' | 'right'): V3 => {
      const pos = side === 'left' ? headlights.leftPosition : headlights.rightPosition;
      const toLamp = pos.sub(positionWorld).normalize();
      const toEye = cameraPosition.sub(positionWorld).normalize();
      // Angle between lamp and eye seen from the reflector, degrees. The chord
      // is used because acos loses all precision this close to zero.
      const alpha = toLamp.sub(toEye).length().mul(57.3);
      const observation = float(1.17).div(alpha.div(patch.select(float(RETRO.patch.angle), float(RETRO.board.angle))).pow(2.2).add(1));
      const cosIn = normalWorldGeometry.dot(toLamp).max(0).toVar();
      // Sheeting works to about 70 degrees, moulded prisms only to about 30.
      const sheet = cosIn.pow(1.5).mul(smoothstep(0.34, 0.45, cosIn));
      const prism = smoothstep(0.866, 0.985, cosIn).pow(1.6);
      return headlightIlluminanceFrom(side, positionWorld as unknown as V3)
        .mul(observation)
        .mul(patch.select(prism, sheet)) as V3;
    };
    const metres = positionWorld.sub(cameraPosition).length();
    const fade = metres.div(patch.select(float(RETRO.patch.reach), float(RETRO.board.reach))).negate().exp();
    // Small reflectors: a fifth is broken or caked with dirt, the others are soiled to different degrees.
    const life = smoothstep(0.17, 0.24, rnd).mul(fract(rnd.mul(7.3)).mul(0.75).add(0.25)).add(0.03);
    const worn = patch.select(life.mul(RETRO.patch.share), float(RETRO.board.share));
    const back = lamp('left').add(lamp('right')).mul(vKind.x.max(0)).mul(retroGain).mul(worn).mul(fade).mul(share);
    // Drops on the sheeting break the return into a slightly blotchy one.
    const drops = mix(float(1), dirtN.g.mul(0.8).add(0.4), wetness);
    // Bends towards its limit instead of running away from it: a board close by stays a board, not a white hole.
    const limit = patch.select(float(RETRO.patch.limit), float(RETRO.board.limit)).toVar();
    const returned = back.mul(drops).div(limit).negate().exp().oneMinus().mul(limit);
    // Lit boxes: brighter in the middle, where the tube is.
    const tube = local.sub(0.5).mul(vec2(1.1, 1.7)).length().oneMinus().mul(0.55).add(0.62);
    const inside = vKind.x.negate().mul(tube).mul(share);
    const own = vKind.x.lessThan(0).select(vec3(inside), returned) as unknown as V3;
    retro.emissiveNode = face.rgb.sub(0.012).max(0).mul(own).mul(soil.mul(0.8).oneMinus());
    retro.colorNode = vec4(mix(face.rgb.mul(0.6), rgb(0.04, 0.035, 0.028), soil.mul(0.8)), face.a);
    retro.roughnessNode = float(0.42);
    retro.metalnessNode = float(0);
    retro.alphaTest = 0.5;
  }

  // ---------------------------------------------------------------------- card
  const card = new MeshLambertNodeMaterial();
  card.name = 'world card';
  {
    const cell = attribute('iCell', 'vec4') as unknown as V4;
    // rgb: multiplies the texture. w: 1 = a solid thing (trunk, stone) with a shape of its own, 0 = foliage.
    const tone = varying(attribute('iTone', 'vec4')) as unknown as V4;
    const at = varying(cell.xy.add(uv().mul(cell.zw))) as unknown as V2;
    const s = texture(cardAtlas, at).toVar();
    // Mip levels eat thin foliage; give the coverage back with distance.
    const texel = at.mul(vec2(CARD_WIDTH, CARD_HEIGHT));
    const level = dFdx(texel).dot(dFdx(texel)).max(dFdy(texel).dot(dFdy(texel))).log2().mul(0.5).max(0);
    card.colorNode = vec4(s.rgb.mul(tone.rgb), s.a.mul(level.mul(0.28).add(1)));
    card.alphaTest = 0.42;
    card.emissiveNode = hillMist();
    card.side = DoubleSide;
    // Foliage has no single facing: light it as if it leaned towards the viewer and the sky.
    const soft = normalWorldGeometry
      .mul(0.25)
      .add(cameraPosition.sub(positionWorld).normalize().mul(0.7))
      .add(vec3(0, 0.35, 0))
      .normalize();
    card.normalNode = cameraViewMatrix.transformDirection(mix(soft, normalWorldGeometry, tone.w).normalize()) as unknown as V3;
  }

  // ----------------------------------------------------------------------- sky
  const sky = new SkyMaterial();
  sky.name = 'world sky';
  {
    const d = positionWorld.sub(cameraPosition).normalize().toVar();
    const flat = d.xz.div(d.xz.length().max(1e-4)).toVar();
    const el = d.y.toVar();

    // Low cloud lit from below. It must always read a little brighter than the cabin
    // roof (about 12/255 on screen), because it is what shows the player where the glass
    // is: 20/255 at the top of the windscreen (some 15 degrees up), 25 at the horizon,
    // 45 to 55 in the ten degrees above the town.
    const drift = time.mul(0.00019);
    const plane = d.xz.div(el.max(0).add(0.22)).mul(0.055).add(vec2(drift, drift.mul(0.4))) as V2;
    const cloud = noise(plane).r.mul(0.65).add(noise(plane.mul(2.7).add(0.31) as V2).b.mul(0.35)).toVar();
    const base = mix(float(SKY.horizon), float(SKY.top), smoothstep(0.0, 0.27, el));
    // Glow over each village, as strong as its lamps: from their own positions, see townGlow().
    const azimuth = atan(flat.x, flat.y.negate()).div(Math.PI * 2);
    const town = (texture(glowMap, vec2(azimuth, 0.5)) as unknown as V4).r.toVar();
    const lift = smoothstep(0.31, 0.08, el);
    // Where the glow is strong the clouds show more of their shape.
    const vary = cloud.sub(0.5).mul(town.mul(lift).mul(0.5).add(0.6)).add(1).clamp(0.75, 1.35);
    const cloudGlow = town.mul(lift).mul(SKY.town).toVar();
    let c: V3 = rgb(1.571, 0.878, 0.523).mul(base).add(rgb(1.72, 0.84, 0.44).mul(cloudGlow)).mul(vary) as V3;

    // Ridges, read as shapes against that glow. Azimuth runs over a circle in the
    // noise texture, so there is no seam. They stay low: on the steep downhill parts the
    // top of the glass looks only 10 degrees up, and higher ridges filled it with black.
    // Mist lies in the valley, so each one pales towards its foot and none is quite black.
    const ringA = noise(flat.mul(0.115).add(0.37) as V2);
    const ringB = noise(flat.mul(0.19).add(0.71) as V2);
    const trees = noise(flat.mul(2.4) as V2).g.sub(0.35).max(0).mul(0.0085);
    const nearTop = ringB.b.mul(0.045).add(0.004).add(noise(flat.mul(0.6).add(0.55) as V2).r.mul(0.03)).add(trees).toVar();
    const farTop = ringA.r.mul(0.05).add(0.038).add(noise(flat.mul(0.47).add(0.13) as V2).b.mul(0.034)).add(noise(flat.mul(0.83) as V2).g.mul(0.007)).toVar();
    const aa = fwidth(el).max(0.0006).mul(0.75);
    const mistLight = rgb(1.571, 0.878, 0.523).mul(SKY.mist).add(rgb(1.72, 0.84, 0.44).mul(town).mul(SKY.town * 0.32)).toVar();
    const far = mix(mistLight.mul(0.75), mistLight.mul(1.35), smoothstep(0, 0.045, farTop.sub(el)));
    const near = mix(mistLight.mul(0.45), mistLight.mul(1.1), smoothstep(0, 0.07, nearTop.sub(el)));
    c = mix(c, far, smoothstep(farTop.add(aa), farTop.sub(aa), el)) as V3;
    c = mix(c, near, smoothstep(nearTop.add(aa), nearTop.sub(aa), el)) as V3;
    // Deep below the horizon there is only the dark valley floor.
    c = c.mul(smoothstep(-0.5, -0.12, el).mul(0.6).add(0.4)) as V3;
    sky.colorNode = c;
  }

  // ---------------------------------------------------------------------- glow
  const glow = new MeshBasicNodeMaterial();
  glow.name = 'world glow';
  glow.fog = false;
  // Light adds to what is behind it; soft-edged points need no sorting this way.
  glow.transparent = true;
  glow.blending = AdditiveBlending;
  glow.depthWrite = false;
  glow.side = DoubleSide;
  {
    // Every vertex carries its own colour (cd/m2). `aCorner.xy` is the corner of
    // a point that faces the camera, `z` its radius in metres (0 = a real lens
    // surface, drawn where it is), `w` one of GLOW_MODE.
    const corner = attribute('aCorner', 'vec4') as unknown as V4;
    const light = attribute('aLight', 'vec3') as unknown as V3;
    const centre = attribute('position', 'vec3') as unknown as V3;
    const clip = cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(centre, 1))).toVar();
    // Half height of a pixel at this distance, in metres.
    const pixel = clip.w.div(focal().y).div(screenSize.y);
    const mode = corner.w;
    const isPoint = corner.z.greaterThan(0);
    const isHalo = mode.equal(GLOW_MODE.beaconHalo);
    const isBeacon = mode.greaterThan(GLOW_MODE.beacon - 0.5).and(mode.lessThan(GLOW_MODE.spill - 0.5));
    const least = isHalo.select(float(84), isBeacon.select(float(3.4), float(1.5)));
    const size = corner.z.max(pixel.mul(least)).toVar();
    // A point smaller than a pixel keeps its total light when it is drawn larger;
    // the beacon keeps its brightness instead, because it has to be found.
    const share = isBeacon.select(float(1), corner.z.div(size).pow(2));
    glow.vertexNode = vec4(clip.xy.add(corner.xy.mul(size).mul(focal())), clip.z, clip.w);

    // One second on, two off, with the soft rise and fall of a filament.
    const beat = fract(time.div(3)).mul(3);
    const blink = smoothstep(0, 0.28, beat).mul(smoothstep(1.45, 0.95, beat));
    const seed = centre.x.mul(0.013).add(centre.z.mul(0.017));
    const twinkle = time.mul(7).add(seed.mul(40)).sin().mul(time.mul(11.3).add(seed.mul(91)).sin()).mul(0.15).add(1);
    const alive = isBeacon.select(blink, mode.equal(GLOW_MODE.twinkle).select(twinkle, float(1)));
    const vLight = varying(light.mul(isPoint.select(share, float(1))).mul(alive)) as unknown as V3;
    const vCorner = varying(corner) as unknown as V4;
    glow.colorNode = Fn(() => {
      const r = vCorner.xy.length().toVar();
      const disc = smoothstep(1, 0.5, r);
      // Steep in the middle with a long faint skirt: scattered light has no rim.
      const fade = smoothstep(1, 0.35, r);
      const halo = r.mul(r).mul(26).add(1).reciprocal().mul(fade.mul(fade));
      const shape = vCorner.w.sub(GLOW_MODE.beaconHalo).abs().lessThan(0.5).select(halo, disc);
      const flat = vCorner.w.sub(GLOW_MODE.spill).abs().lessThan(0.5).select(halo, float(1));
      return vLight.mul(vCorner.z.greaterThan(0).select(shape, flat));
    })();
  }

  const list: Material[] = [concrete, tunnel, metal, rock, terrain, retro, card, sky, glow];
  return { concrete, tunnel, metal, rock, terrain, retro, card, sky, glow, wetness, retroGain, time, list };
}
