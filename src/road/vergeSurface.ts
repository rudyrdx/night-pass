/**
 * Kerbs and the gravel shoulder in one material, told apart by a per-vertex
 * flag so the verge costs one material.
 *
 * `vergeCoord`: x = metres along, y = metres across, z = 1 kerb / 0 shoulder, w = shelter.
 */
import {
  Fn,
  attribute,
  cameraViewMatrix,
  dFdx,
  dFdy,
  float,
  floor,
  fract,
  fwidth,
  hash,
  max,
  mix,
  normalWorldGeometry,
  positionWorld,
  smoothstep,
  texture,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { type Aggregate, lineCover, readDetail, roadUniforms, rot, unrot } from './roadSurface';
import type { RoadTextures } from './textures';
import { surf, type N } from './wetMaterial';

/** Length of one painted kerb block, metres. */
export const KERB_BLOCK = 1.0;

export interface VergeOptions {
  /** Grey kerb stones and paving instead of racing kerbs and gravel. */
  city?: boolean;
}

export function createVergeSurface(tex: RoadTextures, opts: VergeOptions = {}): () => N {
  const detailTex = texture(tex.detail) as N;
  const gravelTex = texture(tex.gravel) as N;
  const noiseTex = texture(tex.noise) as N;
  const U = roadUniforms as Record<keyof typeof roadUniforms, N>;

  return Fn(() => {
    const vcoord = attribute('vergeCoord', 'vec4') as N;
    const along = vcoord.x.toVar();
    const across = vcoord.y.toVar();
    const kerbFlag = vcoord.z.toVar();
    // In a city both are cast stone, so the shoulder takes the kerb's surface and only its colour differs.
    const isKerb = (opts.city ? float(1) : kerbFlag).toVar();
    const shelter = vcoord.w.clamp().toVar();
    const xz = positionWorld.xz.toVar() as N;
    const dxz = dFdx(xz).toVar() as N;
    const dyz = dFdy(xz).toVar() as N;

    const n1 = noiseTex.sample(xz.mul(1 / 2.3)).toVar();
    const n2 = noiseTex.sample(rot(xz, 0.9).mul(1 / 23)).toVar();
    const nFine = noiseTex.sample(rot(xz, 1.9).mul(1 / 0.61)).toVar();

    // Kerb: the asphalt photo stands in for rough concrete. Shoulder: loose stones at two sizes.
    const read = (t: N, p: N, k: number, a: number): Aggregate => {
      const g = readDetail(t.sample(rot(p, a).mul(k)).grad(rot(dxz, a).mul(k), rot(dyz, a).mul(k)));
      return { slope: unrot(g.slope, a), lum: g.lum, slope2: g.slope2 };
    };
    const A = read(gravelTex, xz, 1 / 1.7, 0.4);
    const B = read(gravelTex, xz, 1 / 3.9, 1.9);
    const K = read(detailTex, xz, 1 / 2.1, 1.1);
    const big = smoothstep(0.4, 0.62, n1.z.add(float(B.lum).sub(A.lum).mul(0.5))).toVar();
    const stoneSlope = mix(mix(A.slope, B.slope, big), K.slope, isKerb).toVar();
    const slope2 = mix(mix(A.slope2, B.slope2, big), K.slope2, isKerb).toVar();
    const lum = mix(mix(A.lum, B.lum, big), K.lum, isKerb).toVar();

    // --- gravel: grey stones, brown fines between them, moss and rotten leaves away from the traffic
    const nLong = noiseTex.sample(vec2(across.mul(1 / 2.9), along.mul(1 / 11))).toVar();
    const clump = lum.sub(0.36).mul(-0.7).add(nFine.z.sub(0.5).mul(0.35)).toVar();
    const mud = smoothstep(0.38, 0.66, nLong.z.add(n1.w.sub(0.5).mul(0.35)).add(clump)).toVar();
    const moss = smoothstep(0.52, 0.74, nLong.w.mul(0.55).add(across.mul(0.26)).add(n1.z.sub(0.5).mul(0.5)).add(clump.mul(0.8))).toVar();
    const gravelTone = float(0.115).mul(n1.z.sub(0.5).mul(0.35).add(1)).mul(n2.w.sub(0.5).mul(0.6).add(1));
    const stones = vec3(1.0, 0.96, 0.88).mul(gravelTone).mul(lum.mul(lum).mul(4.2).add(0.28));
    const dirt = vec3(0.058, 0.046, 0.032).mul(lum.mul(1.5).add(0.45)).mul(nFine.w.sub(0.5).mul(0.7).add(1));
    const green = vec3(0.03, 0.036, 0.014).mul(lum.add(0.6)).mul(nFine.w.sub(0.5).add(1));
    const gravel = mix(mix(stones, dirt, mud.mul(0.85)), green, moss.mul(0.85)).toVar();
    // The strip next to the asphalt is where spray, grit and rubber end up.
    gravel.mulAssign(smoothstep(0.02, 0.4, across.abs().add(n1.w.sub(0.5).mul(0.25))).mul(0.45).add(0.55));

    // --- kerb
    const fa = fwidth(along).max(1e-4).toVar();
    const block = floor(along.div(KERB_BLOCK)).toVar();
    const rnd = hash(block.add(400000)).toVar();
    const odd = fract(block.mul(0.5)).mul(2).toVar();
    const inBlock = fract(along.div(KERB_BLOCK)).sub(0.5).abs().mul(KERB_BLOCK).toVar(); // 0 centre .. 0.5 joint
    const jointLine = lineCover(inBlock.sub(KERB_BLOCK * 0.5), float(0.03), fa.max(0.004)).mul(2).clamp().toVar();
    // Far away the blocks blend instead of shimmering.
    const stripes = mix(odd, 0.5, smoothstep(0.35, 1.1, fa.div(KERB_BLOCK)));
    const red = vec3(0.34, 0.028, 0.018).mul(rnd.mul(0.35).add(0.75));
    const white = vec3(0.5, 0.485, 0.44).mul(rnd.mul(0.25).add(0.8));
    const flaked = smoothstep(
      0.58,
      0.76,
      n1.w.mul(0.55).add(nFine.z.mul(0.35)).add(lum.mul(0.22)).add(rnd.sub(0.5).mul(0.3)).add(U.paintWear.mul(0.12)),
    ).toVar();
    if (opts.city) flaked.assign(1);
    const rubber = smoothstep(0.52, 0.78, noiseTex.sample(vec2(along.mul(0.021), across.mul(0.9))).z).toVar();
    const concrete = vec3(0.17, 0.165, 0.15).mul(lum.mul(1.2).add(0.45));
    const kerb = mix(mix(red, white, stripes), concrete, flaked)
      .mul(float(1).sub(rubber.mul(0.6)))
      .mul(float(1).sub(jointLine.mul(0.75)))
      .mul(n2.z.sub(0.5).mul(0.5).add(0.88))
      .toVar();

    if (opts.city) {
      // Paving slabs 60 cm square, laid by hand: each a little different.
      const slab = floor(vec2(along, across).div(0.6)).toVar();
      const shade = hash(slab.x.mul(37).add(slab.y.mul(911)).add(500000)).mul(0.35).add(0.75);
      const gap = max(
        lineCover(fract(along.div(0.6)).sub(0.5).abs().sub(0.5).mul(0.6), float(0.016), fa.max(0.004)),
        lineCover(fract(across.div(0.6)).sub(0.5).abs().sub(0.5).mul(0.6), float(0.016), fwidth(across).max(0.004)),
      ).mul(2).clamp();
      const paving = vec3(0.15, 0.148, 0.142).mul(lum.mul(1.1).add(0.5)).mul(shade).mul(float(1).sub(gap.mul(0.7))).mul(n2.z.sub(0.5).mul(0.5).add(0.9));
      kerb.assign(mix(paving, kerb.mul(1.15), kerbFlag));
    }
    const open = float(1).sub(shelter);
    const wet = U.wetness.mul(open).toVar();
    const soaked = wet.mul(mix(float(0.75).add(mud.mul(0.4)), float(0.7).add(n1.z.mul(0.5)), isKerb)).clamp().toVar();
    const paintSealed = isKerb.mul(float(1).sub(flaked)).toVar();

    const base = mix(gravel, kerb, isKerb).toVar();
    base.mulAssign(mix(1, 0.5, soaked.mul(float(1).sub(paintSealed.mul(0.75)))));

    const relief = mix(0.9, float(0.8).sub(paintSealed.mul(0.4)), isKerb).toVar();
    const bumps = n1.xy.sub(0.502).mul(mix(0.16, 0.05, isKerb)).toVar();
    const solid = stoneSlope.mul(relief).mul(mix(1, 0.6, soaked)).add(bumps).toVar();
    const variance = (max(slope2.sub((stoneSlope as N).dot(stoneSlope)), 0) as N).mul(relief).mul(relief).toVar();
    const filmFlat = mix(1, 0.55, soaked).toVar();
    const film = stoneSlope.mul(relief).mul(filmFlat).add(bumps).toVar();
    const filmVar = variance.mul(filmFlat).mul(filmFlat).toVar();
    const toView = (slope: N): N =>
      (normalWorldGeometry as N).add(vec3(slope.x, 0, slope.y)).normalize().transformDirection(cameraViewMatrix);

    surf.solidNormal.assign(toView(solid));
    surf.filmNormal.assign(toView(film));
    surf.slopeVar.assign(variance);
    surf.submerged.assign(float(0));
    surf.shelter.assign(shelter);
    surf.gloss.assign(soaked.mul(0.85).add(0.06));
    surf.sharpness.assign(soaked.mul(soaked).mul(paintSealed.mul(0.25).add(0.1)));
    const micro = mix(0.65, mix(0.24, 0.13, paintSealed), soaked);
    surf.alphaWide.assign(micro.mul(micro).add(filmVar.mul(2)).sqrt().clamp(0.03, 1));
    surf.alphaSharp.assign(float(0.07 * 0.07).add(filmVar.mul(0.35)).sqrt().clamp(0.02, 1));
    // Loose stones stand up into the beam, so gravel sends back more than asphalt. Colour follows the surface.
    const strength = mix(mix(0.1, 0.026, soaked), mix(0.13, 0.04, soaked), isKerb);
    surf.retro.assign(base.mul(strength));
    surf.albedo.assign(base);
    return vec4(base, 1);
  }) as unknown as () => N;
}
