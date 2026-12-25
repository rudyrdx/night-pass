/**
 * Material and lighting model shared by the road and its verge.
 *
 * A surface function fills the `surf` properties; this file turns them into
 * light. It works with any punctual three.js light (point, spot, directional,
 * clustered, or a custom light node that calls `lightingModel.direct`).
 * RectAreaLights are ignored.
 *
 * Why not the standard material: two things decide whether a road at night
 * looks filmed, and the standard model has neither.
 *
 * 1. Rough ground throws headlight light back at the car. Road engineers
 *    measure it (coefficient of retroreflected luminance, RL): dry asphalt
 *    about 15, wet asphalt 1 to 5, wet paint 25 to 60 mcd/(m² lx). A Lambert
 *    surface at that grazing angle returns 0.7 and goes black 15 m ahead.
 *    `surf.retro` carries this (numbers: visual-spec.md section 6) and water
 *    takes it away, which is why a wet road looks darker under your own lights.
 * 2. A damp road is a mix of smooth water and rough stone inside every pixel,
 *    so lamps leave a sharp streak inside a wide soft one. Two lobes.
 */
import { LightingModel, MeshStandardNodeMaterial } from 'three/webgpu';
import { If, cameraWorldMatrix, float, mix, normalView, positionViewDirection, positionWorld, property, renderGroup, roughness, smoothstep, step, uniform, vec3 } from 'three/tsl';
import { Color, Vector2, Vector3 } from 'three/webgpu';

// TSL's published types do not follow values through long chains; nodes built
// here are checked by the shader compiler instead.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type N = any;

/** Filled by a surface function, read by the lighting model. */
export const surf = {
  albedo: property('vec3', 'npAlbedo') as N,
  /** View-space normal of the solid surface (stones). */
  solidNormal: property('vec3', 'npSolidNormal') as N,
  /** View-space normal of whatever is on top: water film or stone. */
  filmNormal: property('vec3', 'npFilmNormal') as N,
  /** GGX alpha of the smooth and of the wide lobe. */
  alphaSharp: property('float', 'npAlphaSharp') as N,
  alphaWide: property('float', 'npAlphaWide') as N,
  /** Share of the surface that is smooth water, 0..1. */
  sharpness: property('float', 'npSharpness') as N,
  /** Overall strength of the reflection: 0 matt, 1 closed water film. */
  gloss: property('float', 'npGloss') as N,
  /** Backscatter coefficient RL: luminance sent back towards the lamp per lux facing it, cd/(m² lx). */
  retro: property('vec3', 'npRetro') as N,
  /** Slope variance hidden by texture filtering. */
  slopeVar: property('float', 'npSlopeVar') as N,
  /** 0..1 water standing over the stones: light passes the water surface twice. */
  submerged: property('float', 'npSubmerged') as N,
  /** 0..1 shelter from the sky (tunnels). */
  shelter: property('float', 'npShelter') as N,
};

/** Faint light from the sky and the lit haze, in cd/m². What puddles show when no lamp is in them. */
export const skyGlow = {
  horizon: uniform(new Color(0.012, 0.0125, 0.0135)).setGroup(renderGroup),
  zenith: uniform(new Color(0.0022, 0.0025, 0.0032)).setGroup(renderGroup),
};

/**
 * The lit mouth of the next tunnel, as wet ground mirrors it. A lamp is a point the lighting model can reflect;
 * a glowing wall is not, so the mouth is handed over as a flat picture: an arch, bright below and sooty above.
 */
export const mouth = {
  /** Middle of the opening at road level, unit vectors into the tunnel and to the right. */
  centre: uniform(new Vector3()).setGroup(renderGroup),
  inward: uniform(new Vector3(0, 0, -1)).setGroup(renderGroup),
  right: uniform(new Vector3(1, 0, 0)).setGroup(renderGroup),
  /** Half width and height of the opening, metres. */
  size: uniform(new Vector2(4.5, 5.6)).setGroup(renderGroup),
  /** Luminance of the lit lower wall, cd/m², already faded for distance. 0 = no tunnel ahead. */
  color: uniform(new Color(0, 0, 0)).setGroup(renderGroup),
};

const mouthSeenAlong = (dir: N, blur: N): N => {
  const M = mouth as Record<keyof typeof mouth, N>;
  const p = positionWorld as N;
  const along = dir.dot(M.inward).toVar();
  const t = M.centre.sub(p).dot(M.inward).div(along.max(0.05)).toVar();
  const q = p.add(dir.mul(t)).sub(M.centre).toVar();
  const x = q.dot(M.right).div(M.size.x).toVar();
  const y = q.y.div(M.size.y).toVar();
  // Straight walls to 40 % of the height, a round vault above.
  const vault = y.sub(0.4).div(0.6).max(0);
  const r = x.mul(x).add(vault.mul(vault)).sqrt();
  const soft = t.mul(blur).div(M.size.x).add(0.04);
  const inside = float(1).sub(smoothstep(float(1).sub(soft), float(1).add(soft), r)).mul(smoothstep(soft.negate(), soft, y));
  const shade = mix(1, 0.22, smoothstep(0.3, 0.55, y));
  return vec3(M.color).mul(inside.mul(shade)).mul(step(0, t)).mul(step(0.05, along));
};

const PI = Math.PI;

const schlick = (f0: N, cos: N): N => {
  const m = float(1).sub(cos).clamp();
  const m2 = m.mul(m);
  return float(f0).add(float(1).sub(f0).mul(m2.mul(m2).mul(m)));
};

/** One lobe as this pixel is seen: the part of it that no lamp changes. `share` = its share of the reflection. */
interface Lobe {
  a2: N;
  rest: N;
  seen: N;
  above: N;
}
const lobe = (alpha: N, share: N, nv: N): Lobe => {
  const a2 = alpha.mul(alpha).toVar();
  const rest = float(1).sub(a2).toVar();
  return { a2, rest, seen: nv.mul(nv).mul(rest).add(a2).sqrt().toVar(), above: a2.mul(0.5).mul(share).toVar() };
};

/** GGX distribution times height-correlated visibility is lobe.above / below(lobe). */
const below = ({ a2, rest, seen }: Lobe, nh2: N, nl: N, nv: N): N => {
  const k = nh2.mul(a2.sub(1)).add(1).toVar();
  const gv = nl.mul(seen);
  const gl = nv.mul(nl.mul(nl).mul(rest).add(a2).sqrt());
  return k.mul(k).mul(PI).max(1e-7).mul(gv.add(gl).max(1e-5)).toVar();
};

/**
 * Real reflections, for whoever can supply them (src/reflections). Called once per pixel while the material is
 * built. `direction`: world direction the mirror looks along. `roughness`: 0 mirror .. 1 matt, for choosing a blur.
 * `lobes`: the same in full, the GGX alphas of the sharp and the wide lobe and the share of the sharp one.
 * Returns rgb = what is seen there in cd/m², a = how sure it is, 0..1; where a is 0 the sky and the tunnel mouth
 * are used as before. Do NOT weight by Fresnel, wetness or puddle depth: the road does that.
 */
export type MirrorSource = (direction: N, roughness: N, lobes: { alphaSharp: N; alphaWide: N; sharpness: N }) => N;

/** Strength of the mirror source, 0 = off. */
export const mirrorAmount = uniform(1).setGroup(renderGroup);

class WetLightingModel extends LightingModel {
  /**
   * What every lamp needs to know of this pixel and none of them changes. A road in the city is lit by a dozen lamps a
   * pixel, in loops, and the shader compiler does not move this out of them.
   */
  private pixel: { squarely: N; nv: N; wide: Lobe; sharp: Lobe; outOfWater: N } | null = null;

  constructor(private readonly mirror: MirrorSource | null) {
    super();
  }

  override start(builder: N): void {
    const V = positionViewDirection as N;
    const nvm = surf.solidNormal.dot(V).clamp(0.002, 1).toVar();
    const squarely = (normalView as N).dot(V).toVar();
    const nv = squarely.clamp(0.004, 1).toVar();
    this.pixel = {
      squarely, nv, wide: lobe(surf.alphaWide, float(1).sub(surf.sharpness), nv), sharp: lobe(surf.alphaSharp, surf.sharpness, nv),
      outOfWater: float(1).sub(surf.submerged.mul(schlick(0.02, nvm))).toVar(),
    };
    super.start(builder);
  }

  override direct({ lightDirection, lightColor, reflectedLight }: N): void {
    const { squarely, nv, wide, sharp, outOfWater } = this.pixel!;
    const L = vec3(lightDirection).toVar() as N;
    const V = positionViewDirection as N;
    const towards = L.dot(V).toVar();

    // --- light that enters the stone and comes back out
    const x = surf.solidNormal.dot(L).toVar();
    // Soft terminator. The full effect of unseen slopes is already in the measured `retro`.
    const facing = x.add(x.mul(x).add(surf.slopeVar.mul(0.05)).sqrt()).mul(0.5).toVar();
    const nlm = x.clamp(0.002, 1).toVar();
    // Only for a lamp close to the line of sight, i.e. the car's own.
    const lv = towards.clamp();
    const lv2 = lv.mul(lv);
    const lv4 = lv2.mul(lv2);
    const back = lv4.mul(lv4).mul(smoothstep(-0.02, 0.03, x));
    const throughWater = float(1)
      .sub(surf.submerged.mul(schlick(0.02, nlm)))
      .mul(outOfWater);
    const body = surf.albedo.mul(facing.mul(1 / PI)).add(surf.retro.mul(back)).mul(throughWater);
    reflectedLight.directDiffuse.addAssign(vec3(lightColor).mul(body));

    // --- light that bounces off the top
    const facingLamp = (normalView as N).dot(L).toVar();
    const nl = facingLamp.clamp().toVar();
    // The vector halfway between the two, H = (L + V) / |L + V|, is only asked for its products with them and with the
    // normal, and those follow from L . V: |L + V|^2 = 2 + 2 L . V.
    const half = towards.mul(2).add(2).max(1e-6).inverseSqrt().toVar();
    const nh = facingLamp.add(squarely).mul(half).clamp().toVar();
    const vh = towards.add(1).mul(half).clamp();
    // Both lobes over one division: a / x + b / y = (a y + b x) / (x y).
    const nh2 = nh.mul(nh).toVar();
    const wideBelow = below(wide, nh2, nl, nv), sharpBelow = below(sharp, nh2, nl, nv);
    const lobes = wide.above.mul(sharpBelow).add(sharp.above.mul(wideBelow)).div(wideBelow.mul(sharpBelow));
    const f = schlick(0.022, vh).mul(surf.gloss);
    reflectedLight.directSpecular.addAssign(vec3(lightColor).mul(lobes.mul(f).mul(nl)));
  }

  override indirectRadiance(radianceAt: N, builder: N): void {
    const dir = (positionViewDirection as N).negate().reflect(normalView).transformDirection(cameraWorldMatrix);
    builder.context.radiance.addAssign(radianceAt(dir, roughness));
  }

  override indirect(builder: N): void {
    const { irradiance, radiance, reflectedLight } = builder.context;
    reflectedLight.indirectDiffuse.addAssign(irradiance.mul(surf.albedo).mul(1 / PI));

    const V = positionViewDirection as N;
    const nv = (normalView as N).dot(V).clamp(0.004, 1);
    const seen = V.negate().reflect(normalView).transformDirection(cameraWorldMatrix).toVar();
    const up = seen.y.clamp();
    const sky = mix(vec3(skyGlow.horizon as N), vec3(skyGlow.zenith as N), up.mul(3).clamp().sqrt()).mul(float(1).sub(surf.shelter));
    // A rough film sees a blurred Fresnel: less mirror at grazing angles.
    const mirror = schlick(0.022, nv).mul(surf.gloss).mul(mix(0.35, 1, surf.sharpness));
    const lit = vec3(0).toVar();
    const mouthColor = vec3(mouth.color as N);
    If(mouthColor.x.add(mouthColor.y).add(mouthColor.z).greaterThan(0), () => {
      lit.assign(mouthSeenAlong(seen, mix(0.3, 0.05, surf.sharpness)).mul(surf.sharpness));
    });
    const painted = vec3(radiance).add(sky).add(lit).toVar();
    if (this.mirror) {
      const real = this.mirror(seen, mix(surf.alphaWide, surf.alphaSharp, surf.sharpness).sqrt(), surf).toVar();
      const sure = real.w.clamp().mul(mirrorAmount).toVar();
      painted.mulAssign(float(1).sub(sure));
      // Lamps, and the signs that are lamps too, already have their streak from direct(), which ran before this.
      // Where both draw the same thing the brighter one counts, not the sum.
      reflectedLight.indirectSpecular.addAssign(real.xyz.mul(sure).mul(mirror).sub(reflectedLight.directSpecular).max(0));
    }
    reflectedLight.indirectSpecular.addAssign(painted.mul(mirror));
  }
}

/** `surface` runs once per pixel and must assign every entry of `surf`; it returns the albedo. */
export class WetSurfaceMaterial extends MeshStandardNodeMaterial {
  constructor(name: string, surface: () => N, private readonly mirror: MirrorSource | null = null) {
    super();
    this.name = name;
    this.colorNode = surface();
    this.normalNode = surf.filmNormal;
    this.roughnessNode = surf.alphaWide.sqrt();
    this.metalness = 0;
  }

  override setupLightingModel(): N {
    return new WetLightingModel(this.mirror);
  }
}
