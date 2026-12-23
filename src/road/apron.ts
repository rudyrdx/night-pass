/**
 * The ground of the practice yard: bays of old concrete with tarred joints, repairs, tyre marks, paint and standing
 * water. One draw, one material, no lanes and no direction: everything is laid out in world x and z.
 *
 * The rule of the roads holds here too: what shines is slippery. Water and polish come from the table the tyres feel
 * (src/track-yard/ground.ts); noise only frays outlines and varies the colour.
 */
import { BufferAttribute, BufferGeometry, ClampToEdgeWrapping, DataTexture, LinearFilter, RGBAFormat, UnsignedByteType, type Texture } from 'three/webgpu';
import {
  Fn, If, attribute, cameraPosition, cameraViewMatrix, dFdx, dFdy, float, floor, fract, hash, max, min, mix, normalWorldGeometry, positionView, positionWorld,
  smoothstep, step, texture, vec2, vec3, vec4,
} from 'three/tsl';
import type { MeshBuffers } from '../core/types';
import { puddleDepth } from '../track';
import { BAY, GROUND_CELL, GROUND_HALF, GROUND_NODES, STYLE, type YardTrack } from '../track-yard';
import { fall, lineCover, readDetail, rippleSlope, roadUniforms, rot } from './roadSurface';
import type { RoadTextures } from './textures';
import { surf, type N } from './wetMaterial';

/** R puddle depth, G patch of asphalt (unused), B polish; one texel per node of the ground table. */
function waterMap(ground: YardTrack['ground']): Texture {
  const data = new Uint8Array(GROUND_NODES * GROUND_NODES * 4);
  for (let i = 0; i < GROUND_NODES * GROUND_NODES; i++) {
    data[i * 4] = Math.round(puddleDepth(ground.table[i * 3 + 1]!) * 255);
    data[i * 4 + 2] = Math.round(ground.table[i * 3 + 2]! * 255);
    data[i * 4 + 3] = 255;
  }
  const t = new DataTexture(data, GROUND_NODES, GROUND_NODES, RGBAFormat, UnsignedByteType);
  t.name = 'yard water';
  t.wrapS = t.wrapT = ClampToEdgeWrapping;
  t.minFilter = t.magFilter = LinearFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}

/** Cubic B-spline in four bilinear taps: a shoreline without corners. */
function smoothMap(map: N, xz: N): N {
  const p = xz.add(GROUND_HALF).div(GROUND_CELL).toVar() as N;
  const i = p.floor().toVar();
  const f = p.sub(i).toVar();
  const g = f.oneMinus().toVar();
  const w0 = g.mul(g).mul(g).div(6);
  const w1 = f.mul(f).mul(f.mul(3).sub(6)).add(4).div(6);
  const w3 = f.mul(f).mul(f).div(6);
  const lo = w0.add(w1).toVar();
  const hi = lo.oneMinus().toVar();
  const a = i.sub(0.5).add(w1.div(lo)).div(GROUND_NODES).toVar();
  const b = i.add(1.5).add(w3.div(hi)).div(GROUND_NODES).toVar();
  const tap = (x: N, y: N): N => map.sample(vec2(x, y)).level(0);
  return mix(mix(tap(a.x, a.y), tap(b.x, a.y), hi.x), mix(tap(a.x, b.y), tap(b.x, b.y), hi.x), hi.y);
}

export function createApronSurface(tex: RoadTextures, water: Texture): () => N {
  const detailTex = texture(tex.detail) as N;
  const noiseTex = texture(tex.noise) as N;
  const crackTex = texture(tex.cracks) as N;
  const rippleTex = texture(tex.ripples) as N;
  const mapTex = texture(water) as N;
  const U = roadUniforms as Record<keyof typeof roadUniforms, N>;

  return Fn(() => {
    const xz = positionWorld.xz.toVar() as N;
    const dist = (positionView as N).z.negate().toVar();
    const dxz = dFdx(xz).toVar() as N;
    const dyz = dFdy(xz).toVar() as N;
    /** Metres one pixel covers along x and along z. */
    const foot = dxz.abs().add(dyz.abs()).max(1e-4).toVar() as N;
    const n1 = noiseTex.sample(xz.mul(1 / 3.1)).toVar();
    const n2 = noiseTex.sample(rot(xz, 0.7).mul(1 / 31)).toVar();
    const nFine = noiseTex.sample(rot(xz, 1.3).mul(1 / 0.83)).toVar();

    // --- the bays: each was poured on its own day, a few have been dug out and filled with asphalt
    const cell = floor(xz.div(BAY)).toVar() as N;
    const id = hash(cell.x.mul(157).add(cell.y.mul(311)).add(40000)).toVar();
    const id2 = hash(cell.x.mul(71).add(cell.y.mul(523)).add(90000)).toVar();
    const inBay = xz.sub(cell.mul(BAY)).toVar();
    const toJoint = (min(inBay, float(BAY).sub(inBay)) as N).toVar() as N; // on each axis
    const filled = step(0.945, id).toVar();
    const wander = nFine.zw.sub(0.5).mul(0.014);
    const jx = lineCover(toJoint.x.add(wander.x), float(0.085), foot.x);
    const jz = lineCover(toJoint.y.add(wander.y), float(0.085), foot.y);
    // The sealant has come out here and there.
    const joint = max(jx, jz).mul(smoothstep(0.24, 0.4, n1.w).mul(0.55).add(0.45)).toVar();
    // Edges have crumbled: a pale, ragged lip along some of the joints.
    const spall = fall(0.05, 0.17, min(toJoint.x, toJoint.y).add(nFine.z.sub(0.5).mul(0.16)).add(n1.z.sub(0.5).mul(0.14)).add(0.03)).mul(step(0.45, id2)).mul(filled.oneMinus()).toVar();

    // --- surface: fine brushed cement, or the stones of the asphalt filling
    const shift = vec2(id.mul(7.3), id2.mul(5.1)).toVar();
    const A = readDetail(detailTex.sample(xz.mul(1 / 2.7).add(shift)).grad(dxz.mul(1 / 2.7), dyz.mul(1 / 2.7)));
    const lum = float(A.lum).toVar();
    const height = lum.mul(1.5).sub(0.12).clamp().toVar();
    const grain = mix(0.42, 1, max(filled, spall)).toVar();

    // --- cracks, only in some bays, running a different way in each
    const across = step(0.5, id2).toVar();
    const cuv = mix(inBay, inBay.yx, across).div(vec2(4.6, 21)).add(shift).toVar();
    const cdx = mix(dxz, dxz.yx, across).div(vec2(4.6, 21));
    const cdy = mix(dyz, dyz.yx, across).div(vec2(4.6, 21));
    const crack = crackTex.sample(cuv).grad(cdx, cdy).x.mul(smoothstep(0.5, 0.75, fract(id.mul(13.7)))).mul(filled.oneMinus()).toVar();

    // --- paint and rubber, on strips of their own: metres across, along, to the far end, STYLE * 10 + half width
    const strip = attribute('apronPaint', 'vec4') as N;
    const code = floor(strip.w.div(10).add(0.001)).toVar();
    const half = strip.w.sub(code.mul(10)).toVar();
    const fa = dFdx(strip.x).abs().add(dFdy(strip.x).abs()).max(1e-4).toVar();
    const fl = dFdx(strip.y).abs().add(dFdy(strip.y).abs()).max(1e-4).toVar();
    const ragged = nFine.w.sub(0.5).mul(0.02).add(height.sub(0.4).mul(0.016)).toVar();
    const isRubber = code.sub(STYLE.rubber).abs().lessThan(0.5).select(float(1), float(0)).toVar();
    const isYellow = code.sub(STYLE.yellow).abs().lessThan(0.5).select(float(1), float(0));
    const ends = min(strip.y, strip.z).add(ragged).div(fl).add(0.5).clamp();
    const phase = fract(strip.y.div(9)).mul(9);
    const dash = mix(phase.div(fl).add(0.5).clamp().sub(phase.sub(4).div(fl).add(0.5).clamp()), float(4 / 9), smoothstep(2.5, 6, fl));
    const cover = lineCover(strip.x.add(ragged), half.mul(2), fa)
      .mul(ends)
      .mul(code.sub(STYLE.dashed).abs().lessThan(0.5).select(dash, float(1)))
      .mul(step(0.001, half))
      .toVar();
    // Somebody renewed the marks not long ago: worn at the joints and in patches, never gone.
    const keep = smoothstep(-0.25, 0.25, float(0.6).sub(n1.z.mul(0.55)).sub(nFine.z.mul(0.28)).sub(height.sub(0.4).mul(0.5))).mul(0.9).add(0.1);
    const paint = cover.mul(isRubber.oneMinus()).mul(keep).mul(joint.mul(0.8).oneMinus()).mul(crack.mul(0.8).oneMinus()).toVar();
    const lengthwise = smoothstep(0, 6, strip.y).mul(smoothstep(0, 9, strip.z));
    const rubber = cover.mul(isRubber).mul(lengthwise).mul(n1.w.mul(0.7).add(0.35)).mul(height.mul(0.5).add(0.5)).clamp().toVar();

    // --- water
    const map = smoothMap(mapTex, xz).toVar();
    const polish = map.z.toVar();
    const wet = U.wetness;
    const pool = map.x.toVar();
    // Joints are the lowest places: water creeps out along them.
    const creep = fall(0, 0.5, min(toJoint.x, toJoint.y)).mul(0.12).mul(smoothstep(0.02, 0.2, pool));
    const breakup = n1.w.sub(0.5).add(n1.z.sub(0.5).mul(0.5)).toVar();
    const damp = wet.mul(1.3).clamp().mul(polish.mul(0.25).add(0.82).add(n1.z.sub(0.5).mul(0.24)).add(n2.z.sub(0.5).mul(0.3))).clamp().toVar();
    const level = pool.mul(1.25).add(0.04).add(creep).add(breakup.mul(0.5).mul(fall(0.5, 1, pool))).mul(smoothstep(0.02, 0.2, pool)).toVar();
    const flood = smoothstep(-0.2, 0.2, level.sub(0.3).sub(height.mul(0.35))).toVar();
    const soaked = max(damp, smoothstep(0.0, 0.5, level)).toVar();
    const micro = smoothstep(-0.2, 0.2, soaked.mul(polish.mul(0.45).add(0.5)).sub(height.mul(1.05)).sub(0.02)).mul(soaked).toVar();

    // --- colour
    const farOff = smoothstep(1.5, 5, max(foot.x, foot.y));
    const day = mix(id.mul(0.85).add(0.52), 0.94, farOff);
    const tone = mix(float(0.15), float(0.062), filled).mul(day)
      .mul(n2.z.sub(0.5).mul(0.55).add(1))
      .mul(n1.z.sub(0.5).mul(0.35).add(1))
      .toVar();
    // Dark drips and washed-out dirt.
    tone.mulAssign(float(1).sub(smoothstep(0.56, 0.78, n2.w.add(n1.w.sub(0.5).mul(0.3))).mul(0.38)));
    const chips = mix(lum.mul(0.9).add(0.62), lum.mul(2.1).add(0.22), max(filled, spall.mul(0.6))).toVar();
    const base = vec3(1.03, 1.0, 0.93).mul(tone).mul(chips).mul(spall.mul(0.3).add(1)).toVar();
    base.mulAssign(float(1).sub(crack.mul(0.8)));
    base.assign(mix(base, vec3(0.02, 0.02, 0.021), joint.mul(0.92)));
    base.mulAssign(float(1).sub(rubber.mul(0.78)));
    const paintColour = mix(vec3(0.56, 0.55, 0.51), vec3(0.6, 0.36, 0.04), isYellow).mul(n1.z.sub(0.5).mul(0.3).add(0.95)).mul(lum.mul(0.5).add(0.76));
    base.assign(mix(base, paintColour, paint));
    const porous = float(1).sub(paint.mul(0.8)).mul(float(1).sub(joint.mul(0.6)));
    base.mulAssign(mix(1, mix(0.5, 0.42, polish), soaked.mul(porous)));
    base.mulAssign(float(1).sub(micro.mul(porous).mul(0.3).mul(float(1).sub(flood.mul(0.5)))));
    base.mulAssign(mix(1, 0.95, flood));

    // --- shape of the solid and of the water on it
    const relief = grain.mul(float(1).sub(paint.mul(0.4))).mul(float(1.1).sub(polish.mul(0.5))).toVar();
    const bumps = n1.xy.sub(0.502).mul(0.034).add(rot(n2.xy.sub(0.502), -0.7).mul(0.02)).toVar();
    const solid = A.slope.mul(relief).mul(mix(1, 0.3, soaked)).add(bumps.mul(0.5)).toVar();
    const variance = (max(A.slope2.sub((A.slope as N).dot(A.slope)), 0) as N).mul(relief).mul(relief).toVar();
    const filmFlat = mix(1, mix(0.55, 0.34, polish), soaked).toVar();
    const film = A.slope.mul(relief).mul(filmFlat).mul(float(1).sub(micro.mul(0.7))).add(bumps).mul(float(1).sub(flood)).toVar();
    const filmVar = variance.mul(filmFlat).mul(filmFlat).mul(float(1).sub(micro.mul(0.6))).mul(float(1).sub(flood)).toVar();

    const ringy = max(flood, smoothstep(0.75, 1, soaked).mul(polish).mul(0.2)).mul(U.rain).toVar();
    const near = fall(12, 34, dist).toVar();
    If(ringy.mul(near).greaterThan(0.01), () => {
      film.addAssign(rippleSlope(rippleTex, xz, U.rain.sqrt(), U.time, dxz, dyz).mul(ringy).mul(near).mul(0.4));
      const drift = (k: number, vx: number, vy: number): N =>
        noiseTex.sample(xz.mul(k).add(vec2(U.time.mul(vx), U.time.mul(vy)))).grad(dxz.mul(k), dyz.mul(k)).xy.sub(0.502);
      film.addAssign(drift(1.45, 0.11, 0.07).add(drift(1.9, -0.08, 0.12)).mul(ringy).mul(near).mul(0.13));
    });
    const towardsEye = ((cameraPosition as N).xz.sub(xz) as N).normalize() as N;
    base.mulAssign(float(1).add(film.dot(towardsEye).mul(flood).mul(near).mul(4)).clamp(0.55, 1.7));
    filmVar.addAssign(ringy.mul(float(1).sub(near)).mul(0.0012));

    const toView = (slope: N): N => (normalWorldGeometry as N).add(vec3(slope.x, 0, slope.y)).normalize().transformDirection(cameraViewMatrix);
    surf.solidNormal.assign(toView(solid));
    surf.filmNormal.assign(toView(film));
    surf.slopeVar.assign(variance);
    surf.submerged.assign(flood.mul(0.12));
    surf.shelter.assign(0);
    surf.gloss.assign(max(flood.mul(1.25), soaked.mul(0.92).add(0.08)).mul(float(1).sub(crack.mul(0.5))).mul(float(1).sub(paint.mul(0.35))));
    surf.sharpness.assign(mix(micro.mul(polish.mul(0.6).add(0.22)).min(1), 0.42, flood));
    const wide = mix(mix(0.6, mix(0.27, 0.16, polish), soaked), 0.29, flood);
    surf.alphaWide.assign(wide.mul(wide).add(filmVar.mul(1.3)).sqrt().clamp(0.03, 1));
    const sharp = mix(0.07, 0.018, flood);
    surf.alphaSharp.assign(sharp.mul(sharp).add(filmVar.mul(0.35)).sqrt().clamp(0.018, 1));
    const backGround = mix(0.014, mix(0.0014, 0.0007, polish), soaked).mul(tone.div(0.12)).mul(chips).mul(float(1).sub(joint)).mul(float(1).sub(rubber.mul(0.7)));
    const backPaint = mix(0.09, 0.017, soaked).mul(mix(1, 0.62, isYellow));
    surf.retro.assign(vec3(mix(backGround, backPaint, paint).mul(mix(1, 0.95, flood))));
    surf.albedo.assign(base);
    return vec4(base, 1);
  }) as unknown as () => N;
}

/** The painted strips and the concrete in one draw. Strips first: where they lie, the concrete below is never shaded. */
export function apronGeometry(meshes: readonly MeshBuffers[]): { geometry: BufferGeometry; triangles: number } {
  const order = [...meshes].sort((a, b) => Number(!!b.colors) - Number(!!a.colors));
  const count = order.reduce((n, m) => n + m.positions.length / 3, 0);
  const position = new Float32Array(count * 3);
  const normal = new Float32Array(count * 3);
  const strip = new Float32Array(count * 4);
  const index = new Uint32Array(order.reduce((n, m) => n + m.indices.length, 0));
  let v = 0;
  let k = 0;
  for (const m of order) {
    const n = m.positions.length / 3;
    position.set(m.positions, v * 3);
    normal.set(m.normals, v * 3);
    if (m.colors) {
      for (let i = 0; i < n; i++) {
        const along = m.uvs[i * 2 + 1]!;
        strip.set([m.uvs[i * 2]!, along, m.colors[i * 3 + 2]! - along, m.colors[i * 3 + 1]! * 10 + m.colors[i * 3]!], (v + i) * 4);
      }
    }
    for (let i = 0; i < m.indices.length; i++) index[k++] = m.indices[i]! + v;
    v += n;
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(position, 3));
  g.setAttribute('normal', new BufferAttribute(normal, 3));
  g.setAttribute('apronPaint', new BufferAttribute(strip, 4));
  g.setIndex(new BufferAttribute(index, 1));
  g.computeBoundingSphere();
  return { geometry: g, triangles: k / 3 };
}

export function createApron(meshes: readonly MeshBuffers[], ground: YardTrack['ground'], tex: RoadTextures): { geometry: BufferGeometry; triangles: number; surface: () => N; water: Texture } {
  const water = waterMap(ground);
  return { ...apronGeometry(meshes), surface: createApronSurface(tex, water), water };
}

