/**
 * What the paved road is made of at every pixel: aggregate, wheel tracks,
 * patches, seams, cracks, paint, damp and standing water.
 *
 * Coordinates: d = metres right of the centreline, s = metres along it (from
 * the `roadCoord` attribute), and world x/z for everything that should not
 * line up with the direction of view.
 */
import {
  Fn,
  If,
  abs,
  attribute,
  cameraPosition,
  cameraViewMatrix,
  dFdx,
  dFdy,
  float,
  fract,
  fwidth,
  hash,
  ivec2,
  max,
  min,
  mix,
  normalWorldGeometry,
  positionView,
  positionWorld,
  renderGroup,
  sin,
  smoothstep,
  step,
  texture,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import type { RoadTextures } from './textures';
import { CRACK_SPAN, SLOPE2_SCALE } from './textures';
import { sampleSurfaceMap, type SurfaceMap } from './surfaceMap';
import { surf, type N } from './wetMaterial';
import type { Texture } from 'three/webgpu';
import { RUT_OFFSETS, ROAD_MARKINGS } from './markings';
import { cityPaint, laneCoords } from './cityPaint';
import { PATCH_CELL } from './patches';
import type { RoadStyle } from '../core/types';

/** Live controls. The module writes time and rain each frame; the rest are look settings. */
export const roadUniforms = {
  time: uniform(0).setGroup(renderGroup),
  /** 0..1 falling rain: drives the ripples. */
  rain: uniform(0.6).setGroup(renderGroup),
  /** 0 dry .. 1 soaked. */
  wetness: uniform(0.75).setGroup(renderGroup),
  /** Paint: 0 fresh .. 1 almost gone. */
  paintWear: uniform(0.5).setGroup(renderGroup),
  /** Where the start/finish band is, metres along the course. */
  startS: uniform(-100).setGroup(renderGroup),
};

export const rot = (p: N, a: number): N => {
  const c = Math.cos(a);
  const k = Math.sin(a);
  return vec2(p.x.mul(c).sub(p.y.mul(k)), p.x.mul(k).add(p.y.mul(c)));
};
/** Rotate a slope sampled at rot(p, a) back into the frame of p. */
export const unrot = (v: N, a: number): N => rot(v, -a);

export interface Aggregate {
  slope: N;
  lum: N;
  slope2: N;
}
export const readDetail = (t: N): Aggregate => ({
  slope: t.xy.sub(0.50196).mul(2.00787),
  lum: t.z,
  slope2: t.w.div(SLOPE2_SCALE),
});

/** 1 below lo, 0 above hi. (WGSL rejects smoothstep with its edges swapped.) */
export const fall = (lo: number, hi: number, x: N): N => float(1).sub(smoothstep(lo, hi, x));

/** Exact coverage of a pixel of width fw by a line of width w centred on x = 0. */
export const lineCover = (x: N, w: N, fw: N): N => x.add(w.mul(0.5)).div(fw).add(0.5).clamp().sub(x.sub(w.mul(0.5)).div(fw).add(0.5).clamp());

/** Slopes of rain rings, summed over four drifting layers. */
export const rippleSlope = (tex: N, p: N, rain: N, time: N, dx: N, dy: N): N => {
  const total = vec2(0).toVar();
  const layers: [number, number, number, number, number][] = [
    // scale (1/m), offset u, offset v, rate (1/s), phase
    [0.92, 0.0, 0.0, 1.0, 0.0],
    [1.07, 0.37, 0.61, 1.13, 0.31],
    [0.81, 0.71, 0.19, 0.89, 0.57],
    [1.21, 0.13, 0.83, 1.21, 0.83],
  ];
  layers.forEach(([k, ou, ov, rate, ph], i) => {
    const t = tex.sample(p.mul(k).add(vec2(ou, ov))).grad(dx.mul(k), dy.mul(k)) as N;
    const frac = fract(t.w.add(time.mul(rate)).add(ph));
    const age = frac.sub(1).add(t.x);
    const on = rain.mul(4).sub(i).clamp();
    const amp = float(0.25).add(on.mul(0.75)).sub(frac).clamp().mul(on).mul(t.x);
    const ring = sin(age.mul(9).clamp(0, 3).mul(Math.PI));
    total.addAssign(t.yz.sub(0.5).mul(2).mul(ring.mul(amp)));
  });
  return total;
};

interface PatchHit {
  /** Signed distance to the patch edge, metres, negative inside. */
  sd: N;
  id: N;
}

/** The repair nearest to this stretch of road; see patches.ts for the table. */
const patchAt = (table: N, row: number, d: N, s: N, wobble: N): PatchHit => {
  const box = table.load(ivec2(s.div(PATCH_CELL).toInt(), row)).toVar() as N; // s0, s1, d0, d1
  const q = max(vec2(box.x, box.z).sub(vec2(s, d)), vec2(s, d).sub(vec2(box.y, box.w)));
  return { sd: max(q.x, q.y).add(wobble), id: hash(box.x.mul(16).add(row * 977)) };
};

export interface RoadSurfaceOptions {
  /** The track's own puddle / patch / polish colours, or null when it has none. */
  map: SurfaceMap | null;
  /** Lanes and marks of a track with a `roadStyle`. Null draws the mountain road. */
  city?: { style: RoadStyle; marks: Texture | null } | null;
  /** Coloured roads only have a second table row when they carry timing loops. */
  timingLoops: boolean;
}

export function createRoadSurface(tex: RoadTextures, patches: Texture, opts: RoadSurfaceOptions): () => N {
  const detailTex = texture(tex.detail) as N;
  const noiseTex = texture(tex.noise) as N;
  const crackTex = texture(tex.cracks) as N;
  const rippleTex = texture(tex.ripples) as N;
  const patchTable = texture(patches) as N;
  const mapTex = opts.map ? (texture(opts.map.texture) as N) : null;
  const U = roadUniforms as Record<keyof typeof roadUniforms, N>;

  return Fn(() => {
    const rc = attribute('roadCoord', 'vec4') as N; // d, s, half width, shelter
    const d = rc.x.toVar();
    const s = rc.y.toVar();
    const hw = rc.z;
    const shelter = rc.w.clamp().toVar();
    const xz = positionWorld.xz.toVar() as N;
    const dist = (positionView as N).z.negate().toVar();
    const fd = fwidth(d).max(1e-4).toVar();
    const fs = fwidth(s).max(1e-4).toVar();
    const dxz = dFdx(xz).toVar() as N;
    const dyz = dFdy(xz).toVar() as N;

    // --- broad fields
    const n1 = noiseTex.sample(xz.mul(1 / 3.1)).toVar(); // 0.8 m bumps and blotches
    const n2 = noiseTex.sample(rot(xz, 0.7).mul(1 / 31)).toVar(); // drying patches, puddle shapes
    const n3 = noiseTex.sample(rot(xz, 2.1).mul(1 / 171)).toVar(); // whole stretches of road
    const nFine = noiseTex.sample(rot(xz, 1.3).mul(1 / 0.83)).toVar();
    // Traffic and running water work along the road, so wear and shorelines are drawn out that way. Isotropic
    // noise, squeezed by the low viewpoint, turns into rungs across the road instead.
    const nLong = noiseTex.sample(vec2(d.mul(1 / 1.7), s.mul(1 / 13))).toVar();

    // --- wheel tracks: a car is about 1.45 m wide at the tyres
    const lanes = opts.city ? laneCoords(d, hw) : null;
    const laneD = (lanes ? lanes.fromMiddle : abs(d).sub((RUT_OFFSETS[0] + RUT_OFFSETS[1]) / 2)).add(n3.w.sub(0.5).mul(0.25)).toVar();
    const inTrack = abs(abs(laneD).sub((RUT_OFFSETS[1] - RUT_OFFSETS[0]) / 2)).toVar();
    const rutShape = inTrack.div(0.3).pow(2).negate().exp().toVar();
    const colors = mapTex && opts.map ? (sampleSurfaceMap(mapTex, opts.map, d.div(hw).mul(0.5).add(0.5), s).toVar() as N) : null;
    // RULE (lead, design): what shines is slippery. When the track supplies colours they alone decide where
    // the road is polished (B), patched (G) and under water (R), because the tyres feel exactly those. The
    // noise fields may then only fray outlines and vary the colour, never add shine.
    const own = colors ? 0 : 1;
    const rut = (colors ? colors.z : rutShape.mul(n3.z.mul(0.7).add(0.5))).clamp().toVar();

    // --- repairs
    const wobble = nFine.z.sub(0.5).mul(0.05).add(n1.w.sub(0.5).mul(0.08)).toVar();
    const pa = patchAt(patchTable, 0, d, s, wobble);
    const pb = colors ? null : patchAt(patchTable, 1, d, s, wobble);
    const patchSd = (pb ? min(pa.sd, pb.sd) : pa.sd).toVar();
    const patchId = (pb ? pa.sd.lessThan(pb.sd).select(pa.id, pb.id) : pa.id).toVar();
    const fp = max(fd, fs).toVar();
    const patch = float(0.5).sub(patchSd.div(fp.max(0.012))).clamp().toVar();
    const patchSeam = lineCover(patchSd, float(0.035).add(n1.z.sub(0.5).mul(0.05)).max(0.012), fp.max(0.015)).toVar();

    // --- aggregate: two sizes of stone from one photo, turned against each other
    const shift = patch.greaterThan(0.5).select(vec2(patchId.mul(7.3), patchId.mul(3.1)), vec2(0)).toVar();
    const A = readDetail(detailTex.sample(xz.mul(1 / 2.7).add(shift)).grad(dxz.mul(1 / 2.7), dyz.mul(1 / 2.7)));
    const ra = 2.23;
    const B = readDetail(
      detailTex.sample(rot(xz, ra).mul(1 / 4.6).add(shift.yx)).grad(rot(dxz, ra).mul(1 / 4.6), rot(dyz, ra).mul(1 / 4.6)),
    );
    const lumA = float(A.lum).toVar();
    const lumB = float(B.lum).toVar();
    const coarse = smoothstep(0.42, 0.62, (colors ? n2.z.sub(0.5).mul(0.35).add(0.62).sub(rut.mul(0.4)) : n2.z).add(lumB.sub(lumA).mul(0.35)).add(patch.mul(-0.4))).toVar();
    const stoneSlope = mix(A.slope, unrot(B.slope, ra), coarse).toVar();
    const slope2 = mix(A.slope2, B.slope2, coarse).toVar();
    const lum = mix(lumA, lumB, coarse).toVar();
    const height = lum.mul(1.5).sub(0.12).clamp().toVar(); // bright chips stand proud of the binder

    // --- cracks and tar, each set shown only on some stretches
    // The two halves of the road read different parts of the map; the paver joint hides the change.
    const right = step(0.16, d).toVar();
    const cuv = vec2(d.div(CRACK_SPAN[0]).add(right.mul(0.37)), s.div(CRACK_SPAN[1]).add(right.mul(0.41)));
    const cdx = vec2(dFdx(d).div(CRACK_SPAN[0]), dFdx(s).div(CRACK_SPAN[1]));
    const cdy = vec2(dFdy(d).div(CRACK_SPAN[0]), dFdy(s).div(CRACK_SPAN[1]));
    const ck = crackTex.sample(cuv).grad(cdx, cdy).toVar();
    const old = smoothstep(0.38, 0.62, n3.z.add(n2.w.sub(0.5).mul(0.3))).toVar();
    const notPatch = float(1).sub(patch).toVar();
    const crack = max(ck.x.mul(old), ck.z.mul(smoothstep(0.5, 0.66, n2.w)).mul(0.8)).mul(notPatch).mul(float(1.25).sub(height.mul(0.8)).clamp()).toVar();
    // The joint where two paver passes meet, a little off centre and never straight.
    const jointD = d.sub(0.16).sub(n2.w.sub(0.5).mul(0.12)).sub(nFine.w.sub(0.5).mul(0.03));
    const joint = lineCover(jointD, float(0.028), fd).mul(notPatch).mul(smoothstep(0.3, 0.6, n1.w.add(old.mul(0.3)))).toVar();
    const tarEdge = nFine.w.sub(0.5).mul(0.5).add(height.mul(0.35));
    const tar = max(ck.y.mul(smoothstep(0.52, 0.6, n2.z)).mul(notPatch), patchSeam.mul(step(0.35, patchId)).mul(0.9)).sub(tarEdge.max(0)).mul(1.4).clamp().toVar();
    // Timing loops: a 4 cm saw-cut across the road, filled with sealant.
    if (colors && opts.timingLoops) {
      const loop = patchAt(patchTable, 1, d, s, float(0));
      tar.assign(max(tar, lineCover(loop.sd.add(0.02), float(0.04), fs).mul(0.85)));
    }
    crack.assign(max(crack, joint.mul(0.8)));

    // --- paint
    const M = ROAD_MARKINGS;
    const width = hw.mul(2);
    // Sprayed by a machine on a rough surface: the borders wander by a centimetre or two.
    const ragged = nFine.w.sub(0.5).mul(0.022).add(n1.w.sub(0.5).mul(0.02)).add(height.sub(0.4).mul(0.018)).toVar();
    const edgeLine = lineCover(hw.sub(abs(d)).add(ragged).sub(width.mul((M.edgeOuter + M.edgeInner) / 2)), width.mul(M.edgeInner - M.edgeOuter), fd);
    const ph = fract(s.div(M.centrePeriod)).mul(M.centrePeriod).toVar();
    const dash = ph.div(fs).add(0.5).clamp().sub(ph.sub(M.centreDash).div(fs).add(0.5).clamp());
    const centreLine = lineCover(d.add(ragged), width.mul(M.centreHalf * 2), fd).mul(mix(dash, M.centreDash / M.centrePeriod, smoothstep(2.5, 6, fs)));
    const startBand = lineCover(s.sub(U.startS).sub(M.startBand / 2), float(M.startBand), fs);
    const city = opts.city && lanes ? cityPaint(opts.city.style, opts.city.marks, lanes, d, s, hw, fd, fs, mix(dash, M.centreDash / M.centrePeriod, smoothstep(2.5, 6, fs)), ragged) : null;
    const painted = max(city ? city.painted : max(edgeLine, centreLine), startBand).mul(float(1).sub(patch.mul(step(0.4, patchId)))).toVar();
    // Wear: stones poke through first, then whole flakes go; tyres speed it up.
    const wearField = U.paintWear
      .mul(0.98)
      .add(nLong.z.sub(0.5).mul(1.15))
      .add(nFine.z.sub(0.5).mul(0.3))
      .add(n2.w.sub(0.5).mul(0.5))
      .add(rut.mul(0.12))
      // Tyres meet the near end of a dash first and lift it first; and no two dashes are equally old.
      .add(step(city ? city.fromLine : abs(d), 0.4).mul(fall(0, 1.6, ph).mul(0.3).add(hash(s.div(M.centrePeriod)).sub(0.5).mul(0.35))))
      .toVar();
    const sharpWear = float(0.24).add(fp.mul(2)).min(0.6);
    const paintKeep = smoothstep(sharpWear.negate(), sharpWear, float(0.62).sub(wearField).add(height.sub(0.4).mul(-0.9)));
    const paint = painted.mul(paintKeep).mul(float(1).sub(crack)).mul(float(1).sub(tar.mul(0.8))).toVar();

    // --- water
    const open = float(1).sub(shelter);
    const wet = U.wetness.mul(open).toVar();
    // Shorelines are smooth curves, so they come from a blurred level of the noise.
    const shore = noiseTex.sample(vec2(d.mul(1 / 2.6).add(0.31), s.mul(1 / 17))).level(3).toVar();
    const breakup = shore.w.sub(0.5).add(shore.z.sub(0.5).mul(0.4)).toVar();
    let damp: N;
    let pool: N;
    let level: N;
    if (colors) {
      // An even film, thicker and closed on the polished line, thin over the coarse edges.
      damp = wet.mul(1.3).clamp().mul(rut.mul(0.2).add(0.84).add(n1.z.sub(0.5).mul(0.16))).clamp().toVar();
      pool = colors.x.toVar();
      level = pool.mul(1.25).add(0.04).add(breakup.mul(0.6).mul(fall(0.5, 1, pool))).mul(smoothstep(0.02, 0.2, pool)).toVar();
    } else {
      // The film thins and thickens over metres; wheel tracks and patches hold it, crowns shed it.
      damp = wet
        .mul(float(0.62).add(n2.z.sub(0.5).mul(1.1)).add(rut.mul(0.35)).add(patch.mul(0.12)).add(n1.z.sub(0.5).mul(0.35)))
        .add(wet.sub(0.5).mul(0.5))
        .clamp()
        .toVar();
      pool = smoothstep(0.66, 0.86, n2.w.add(rut.mul(0.16)).add(fall(0.1, 0.7, hw.sub(abs(d))).mul(0.1)).add(n3.z.sub(0.5).mul(0.2))).toVar();
      level = pool.mul(1.25).add(breakup.mul(0.6)).add(rut.sub(0.35).mul(0.2)).mul(smoothstep(0.02, 0.25, pool)).mul(wet.mul(1.35).clamp()).toVar();
    }
    // The outline finally follows single stones.
    const flood = smoothstep(-0.2, 0.2, level.sub(0.3).sub(height.mul(0.55))).toVar();
    const soaked = max(damp, smoothstep(0.0, 0.5, level)).toVar(); // dark halo round a puddle
    // Between the stones the film stands as thousands of tiny pools. This is what makes asphalt look wet.
    const micro = smoothstep(-0.2, 0.2, soaked.mul(rut.mul(0.45).add(0.5)).sub(height.mul(1.05)).sub(0.02)).mul(soaked).toVar();

    // --- colour
    const tone = float(0.088)
      .mul(n3.z.sub(0.5).mul(0.55).add(1))
      .mul(n2.z.sub(0.5).mul(0.5).add(1))
      .mul(n1.z.sub(0.5).mul(0.3).add(1))
      .mul(step(0, d).mul(0.14).add(0.93)) // the two lanes were laid on different days
      .toVar();
    tone.mulAssign(mix(1, mix(0.5, 1.15, patchId), patch));
    tone.mulAssign(float(1).sub(rut.mul(0.26)));
    tone.mulAssign(float(1).sub(laneD.div(0.28).pow(2).negate().exp().mul(0.16))); // oil drip line
    const chips = lum.mul(2.1).add(0.22).toVar();
    const base = vec3(1.02, 1.0, 0.96).mul(mix(1, 0.97, n3.w)).mul(tone).mul(chips).toVar();
    // Grit and mud washed to the edges.
    const edge = hw.sub(abs(d)).add(n1.w.sub(0.5).mul(0.42)).add(nFine.z.sub(0.5).mul(0.22)).toVar();
    const grit = fall(0.02, 0.2, edge.add(lumB.sub(0.36).mul(-0.3))).toVar();
    if (opts.city) grit.mulAssign(0.35); // gutters are swept
    base.assign(mix(base, vec3(0.12, 0.1, 0.075).mul(lumB.mul(2.4).add(0.12)), grit));
    base.mulAssign(float(1).sub(crack.mul(0.85)));
    base.assign(mix(base, vec3(0.022, 0.022, 0.023).mul(chips.mul(0.5).add(0.5)), tar.mul(0.85)));
    const paintColour = vec3(0.58, 0.565, 0.51).mul(n1.z.sub(0.5).mul(0.3).add(0.95)).mul(lum.mul(0.7).add(0.68));
    base.assign(mix(base, paintColour, paint));
    // Wet stone is darker because light gets trapped under the film; paint is sealed and barely changes.
    const porous = float(1).sub(paint.mul(0.8)).mul(float(1).sub(tar.mul(0.6)));
    base.mulAssign(mix(1, mix(0.46, 0.38, rut), soaked.mul(porous)));
    // A puddle is nearly as bright as the damp road round it. What marks it is shine, not blackness: a dark
    // shape reads as a hole or an object, and the player must read it as water.
    base.mulAssign(float(1).sub(micro.mul(porous).mul(0.35).mul(float(1).sub(flood.mul(0.5)))));
    base.mulAssign(mix(1, 0.95, flood));

    // --- shape of the solid and of what lies on it
    const relief = float(1).sub(paint.mul(0.6)).mul(float(1).sub(tar.mul(0.75))).mul(float(1.15).sub(rut.mul(0.6))).toVar();
    const bumps = n1.xy.sub(0.502).mul(0.052).add(rot(n2.xy.sub(0.502), -0.7).mul(0.018)).toVar();
    // Seen through the film the stones are flatter too: light is bent towards the vertical on its way in and out.
    const solid = stoneSlope.mul(relief).mul(mix(1, 0.3, soaked)).add(bumps.mul(0.5)).toVar();
    const variance = (max(slope2.sub((stoneSlope as N).dot(stoneSlope)), 0) as N).mul(relief).mul(relief).toVar();

    // Water hides the small slopes first.
    const filmFlat = mix(1, mix(0.52, 0.32, rut), soaked).toVar();
    const film = stoneSlope.mul(relief).mul(filmFlat).mul(float(1).sub(micro.mul(0.7))).add(bumps).mul(float(1).sub(flood)).toVar();
    const filmVar = variance.mul(filmFlat).mul(filmFlat).mul(float(1).sub(micro.mul(0.6))).mul(float(1).sub(flood)).toVar();

    // Rain rings, only where they can be seen.
    const ringy = max(flood, smoothstep(0.75, 1, soaked).mul(rut).mul(0.25)).mul(U.rain).mul(open).toVar();
    const near = fall(12, 34, dist).toVar();
    If(ringy.mul(near).greaterThan(0.01), () => {
      film.addAssign(rippleSlope(rippleTex, xz, U.rain.sqrt(), U.time, dxz, dyz).mul(ringy).mul(near).mul(0.4));
      // Rain keeps the whole surface trembling between the rings; this is what breaks a lamp's image into pieces.
      const drift = (k: number, vx: number, vy: number): N =>
        noiseTex.sample(xz.mul(k).add(vec2(U.time.mul(vx), U.time.mul(vy)))).grad(dxz.mul(k), dyz.mul(k)).xy.sub(0.502);
      film.addAssign(drift(1.45, 0.11, 0.07).add(drift(1.9, -0.08, 0.12)).mul(ringy).mul(near).mul(0.13));
    });
    // The same ripples focus and spread the headlight on the ground below: this makes the rain visible in a
    // puddle even where no lamp is reflected.
    const towardsEye = ((cameraPosition as N).xz.sub(xz) as N).normalize() as N;
    base.mulAssign(float(1).add(film.dot(towardsEye).mul(flood).mul(near).mul(4)).clamp(0.55, 1.7));

    // Where the water thins out its surface curves down to the stones. The side that leans towards a lamp catches
    // it as a thin bright line. The direction comes from the slope of the water level on screen.
    const lx = dFdx(level) as N;
    const ly = dFdy(level) as N;
    const det = dxz.x.mul(dyz.y).sub(dxz.y.mul(dyz.x)).toVar();
    const grad = vec2(lx.mul(dyz.y).sub(ly.mul(dxz.y)), ly.mul(dxz.x).sub(lx.mul(dyz.x))).mul(det.sign()).toVar();
    const rim = flood.mul(float(1).sub(flood)).mul(4).mul(smoothstep(0.02, 0.2, pool)).mul(fall(8, 24, dist)).toVar();
    film.addAssign(grad.div(grad.length().max(1e-6)).mul(rim).mul(-0.09));

    // Farther away the rings are too small to draw: they roughen the mirror instead.
    filmVar.addAssign(ringy.mul(float(1).sub(near)).mul(0.0012));

    const toView = (slope: N): N =>
      (normalWorldGeometry as N).add(vec3(slope.x, 0, slope.y)).normalize().transformDirection(cameraViewMatrix);

    surf.solidNormal.assign(toView(solid));
    surf.filmNormal.assign(toView(film));
    surf.slopeVar.assign(variance);
    // Clean still water would send over half of a grazing beam away; rain-beaten, dirty water does not.
    surf.submerged.assign(flood.mul(0.12));
    surf.shelter.assign(shelter);
    surf.gloss.assign(max(flood.mul(1.25), soaked.mul(0.92).add(0.08)).mul(float(1).sub(crack.mul(0.5))));
    // Water in the rain is a mirror and a soft sheen at once: ripples too small to draw, and the halo every lamp
    // has in wet air. The sheen must be at least that of the damp road, or a puddle near a lamp turns into a
    // black hole. So water sets the share of the two instead of raising the mirror at the sheen's expense.
    surf.sharpness.assign(mix(micro.mul(rut.mul(0.6).add(tar.mul(0.3 * own)).add(0.22)).add(soaked.mul(paint).mul(0.3)).min(1), 0.42, flood));
    const polish = mix(mix(0.62, mix(0.25, 0.13, rut), soaked), 0.1, max(tar.mul(own), paint.mul(0.8)).mul(soaked));
    const wide = mix(polish, 0.29, flood);
    surf.alphaWide.assign(wide.mul(wide).add(filmVar.mul(1.3)).sqrt().clamp(0.03, 1));
    const sharp = mix(0.07, 0.018, flood);
    surf.alphaSharp.assign(sharp.mul(sharp).add(filmVar.mul(0.35)).sqrt().clamp(0.018, 1));
    const backAsphalt = mix(0.012, mix(0.001, 0.0005, rut), soaked).mul(tone.div(0.088)).mul(chips.mul(chips)).mul(float(1).sub(micro.mul(0.45).mul(float(1).sub(flood.mul(0.7)))));
    const backPaint = mix(0.09, 0.019, soaked).mul(lum.mul(0.9).add(0.65));
    const backSolid = mix(backAsphalt.mul(float(1).sub(tar.mul(0.8))).mul(float(1).sub(crack.mul(0.8))), backPaint, paint).add(grit.mul(float(1).sub(paint)).mul(0.006).mul(lumB.mul(2)));
    surf.retro.assign(vec3(backSolid.mul(mix(1, 0.95, flood))));
    surf.albedo.assign(base);
    return vec4(base, 1);
  }) as unknown as () => N;
}
