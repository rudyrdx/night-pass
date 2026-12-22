/** Materials 2, 3, 6 and 9: concrete, metal, paint on the road, and the canal. */
import { DoubleSide, MeshStandardNodeMaterial, type Texture } from 'three/webgpu';
import {
  attribute, cameraPosition, float, floor, fract, frontFacing, fwidth, hash, mix, normalWorldGeometry, positionWorld, reflect, smoothstep, texture, uv, vec2, vec3, vec4,
  cameraViewMatrix,
} from 'three/tsl';
import { SKY_GLOW } from './palette';
import { between, line, mapNormal, planar, rgb, sat, toView, worldPoint, type CityShading, type F, type V2, type V3, type V4 } from './shading';
import { SKYLINE_FOOT, SKYLINE_TOP, WINDOW_LIGHT } from './skyline';
import type { CityTextures } from './textures';

const PANEL = 6;

/** What `aSurf.w` of the metal material means. */
export const METAL_FORM = { plain: 0, grate: 1, cover: 2, joint: 3 } as const;

export function createConcreteMaterial(tex: CityTextures, sh: CityShading): MeshStandardNodeMaterial {
  const m = new MeshStandardNodeMaterial();
  m.name = 'city concrete';
  m.side = DoubleSide;
  const p = uv() as V2;
  // x: height above the road, y: distance below the top edge, z: 1 = lining of the underpass
  const edge = attribute('aEdge', 'vec3') as unknown as V3;
  const lining = smoothstep(0.4, 0.6, edge.z).toVar() as F;
  const px = fwidth(p.x).toVar() as F;
  const ny = normalWorldGeometry.y;
  const wall = smoothstep(0.75, 0.45, ny.abs()).toVar() as F;
  const paved = smoothstep(0.8, 0.95, ny).toVar() as F;
  const under = smoothstep(0.6, 0.9, ny.negate()).toVar() as F;

  const panel = floor(p.x.div(PANEL)) as F;
  const rnd = hash(panel.add(1000)) as unknown as F;
  const q = p.add(vec2(rnd.mul(17.3), rnd.mul(3.1))).toVar() as unknown as V2;
  const macro = sh.noise(p.div(vec2(23, 13)) as unknown as V2).toVar();
  const mid = sh.noise(q.div(vec2(3.7, 4.3)) as unknown as V2).toVar();
  const runs = sh.noise(planar(p.x.mul(0.31) as F, edge.y.mul(0.021).add(rnd) as F)).toVar();
  const at = q.div(tex.concrete.size) as unknown as V2;
  const fine = texture(tex.concrete.diff, at);

  const toJoint = fract(p.x.div(PANEL)).toVar();
  const joint = toJoint.min(toJoint.oneMinus()).mul(PANEL).toVar() as F;
  const jointLine = line(joint.add(mid.g.sub(0.5).mul(0.012)) as F, 0.028, px).mul(wall);

  const drips = texture(tex.grime, vec2(q.x, p.y).div(4)).toVar();
  const drips2 = texture(tex.grime, vec2(q.x.mul(0.43).add(0.3), p.y.mul(0.7)).div(4)).r;
  const reach = edge.y.mul(0.1).add(macro.b.mul(0.3)).sub(0.08);
  const run = smoothstep(reach.add(0.16), reach.add(0.62), drips.r.mul(0.6).add(drips2.mul(0.55)).add(runs.b.sub(0.5).mul(0.2))).mul(wall).toVar() as F;
  const splash = smoothstep(0.75, 0.0, edge.x.add(mid.r.sub(0.5).mul(0.7))).mul(wall) as F;
  const band = smoothstep(0.24, 0.36, edge.x).mul(smoothstep(0.82, 0.62, edge.x));
  const scuff = smoothstep(0.6, 0.76, sh.noise(planar(p.x.mul(0.013) as F, edge.x.mul(0.55) as F)).g).mul(band).mul(smoothstep(0.45, 0.6, macro.r)).mul(wall);
  const soak = sat(run.mul(0.6).add(smoothstep(0.2, 0.85, mid.b.mul(0.35).add(macro.b.mul(0.65)))).mul(sh.wetness).mul(under.mul(0.8).oneMinus()) as F).toVar();

  let c: V3 = fine.rgb.div(vec3(...tex.concrete.mean)).mul(rgb(0.3, 0.29, 0.275)) as unknown as V3;
  c = c.mul(macro.r.mul(0.75).add(0.6)).mul(rnd.mul(0.22).add(0.88)) as unknown as V3;
  c = mix(c, c.mul(rgb(0.36, 0.34, 0.31)), run.mul(0.92)) as unknown as V3;
  c = c.mul(drips.g.mul(0.35).oneMinus()).mul(drips.b.mul(0.25).oneMinus()) as unknown as V3;
  c = mix(c, rgb(0.035, 0.031, 0.026), splash.mul(0.8)) as unknown as V3;
  c = mix(c, rgb(0.012, 0.012, 0.012), scuff.mul(0.8)) as unknown as V3;
  // Boards of the formwork: what still shows when the wall goes by at speed (see src/world).
  const board = p.y.div(0.23).add(rnd.mul(0.4)).toVar();
  const tone = hash(floor(board).add(panel.mul(17)).add(4000)) as unknown as F;
  const seam = line(fract(board).sub(0.5).abs().oneMinus().sub(0.5).mul(0.23) as F, 0.012, fwidth(p.y) as unknown as F);
  c = c.mul(mix(float(1), tone.mul(0.36).add(0.78).mul(seam.mul(0.25).oneMinus()).mul(smoothstep(1.5, 0.1, edge.x).mul(0.4).oneMinus()), wall)) as unknown as V3;
  // Undersides: soot, and rust where water comes through the deck joints.
  c = mix(c, c.mul(0.45).add(rgb(0.02, 0.009, 0.003).mul(smoothstep(0.5, 0.8, mid.r))), under) as unknown as V3;

  // Pavement: slabs of 60 cm, dark joints, chewed and patched, with a film of water standing on it.
  const slabAt = p.div(0.6).toVar();
  const slabF = fract(slabAt).toVar() as unknown as V2;
  const slabPx = fwidth(p.y).max(px).toVar() as F;
  const slabEdge = slabF.x.min(slabF.x.oneMinus()).min(slabF.y.min(slabF.y.oneMinus())).mul(0.6) as F;
  const slabLine = line(slabEdge, 0.012, slabPx);
  const slabTone = hash(floor(slabAt.x).add(500).toUint().add(floor(slabAt.y).add(500).toUint().mul(977))) as unknown as F;
  const slabs = fine.rgb.div(vec3(...tex.concrete.mean)).mul(rgb(0.15, 0.145, 0.138)).mul(slabTone.mul(0.45).add(0.75)).mul(mid.b.mul(0.8).add(0.55)).mul(slabLine.mul(0.75).oneMinus());
  const film = smoothstep(0.5, 0.62, macro.r.mul(0.55).add(mid.r.mul(0.45))).mul(sh.wetness).mul(paved).toVar() as F;
  c = mix(c, slabs.mul(film.mul(0.45).oneMinus()), paved) as unknown as V3;

  // Underpass lining: light panels to 2.6 m, sooty concrete above, water coming in at the joints.
  const lat = p.div(tex.lining.size) as unknown as V2;
  const lfine = texture(tex.lining.diff, lat).rgb.div(vec3(...tex.lining.mean));
  const worn = smoothstep(0.75, 0.45, macro.g.mul(0.2).add(macro.r.mul(0.4)).add(drips.b.mul(0.3)));
  const paint = smoothstep(2.62, 2.6, edge.x).mul(worn).mul(wall);
  const seep = sat(smoothstep(1.2, 0, joint.add(mid.r.sub(0.5))).mul(smoothstep(0.35, 0.8, runs.g.mul(0.5).add(drips.r.mul(0.6)))) as F).toVar();
  let l: V3 = mix(lfine.mul(rgb(0.14, 0.134, 0.12)), lfine.mul(0.35).add(0.65).mul(rgb(0.5, 0.49, 0.45)), paint) as unknown as V3;
  l = l.mul(macro.b.mul(0.5).add(0.7)).mul(drips.r.mul(0.3).oneMinus()) as unknown as V3;
  l = mix(l, rgb(0.05, 0.044, 0.036), smoothstep(1.3, 0, edge.x.add(mid.b.sub(0.5).mul(0.7))).mul(wall).mul(0.7)) as unknown as V3;
  l = mix(l, l.mul(0.35), seep) as unknown as V3;
  c = mix(c, l, lining) as unknown as V3;
  c = c.mul(jointLine.mul(0.85).oneMinus()) as unknown as V3;
  const albedo = c.mul(soak.mul(lining.oneMinus()).mul(0.45).oneMinus()).toVar();
  // The lining's back must not show its lit inside through a gap.
  m.colorNode = albedo.mul(mix(float(1), frontFacing.select(float(1), float(0)), lining));

  const rough = texture(tex.concrete.arm, at).g.div(tex.concrete.meanRough);
  const open = mix(mix(rough.mul(0.86), rough.mul(0.3), soak).add(splash.mul(0.1)), mix(float(0.42), float(0.05), film), paved);
  m.roughnessNode = mix(open, mix(float(0.8), float(0.4), paint).mul(seep.mul(0.6).oneMinus()), lining).clamp(0.05, 1);
  m.metalnessNode = float(0);
  const side = toJoint.sub(0.5).sign().negate();
  const groove = smoothstep(0.05, 0.012, joint).mul(wall).mul(side).mul(0.7).mul(smoothstep(0.03, 0.01, px));
  const nn = mapNormal(tex.concrete.nor, at, mix(soak.mul(-0.5).add(1.3), film.mul(-0.95).add(1), paved) as unknown as F);
  m.normalNode = toView(vec3(nn.x.add(groove), nn.y, nn.z) as unknown as V3);
  m.emissiveNode = albedo.mul(sh.signLux(worldPoint)).mul(0.25 / Math.PI).mul(lining.oneMinus());
  return m;
}

export function createMetalMaterial(tex: CityTextures, sh: CityShading): MeshStandardNodeMaterial {
  const m = new MeshStandardNodeMaterial();
  m.name = 'city metal';
  m.side = DoubleSide;
  const p = uv() as V2;
  const tint = attribute('aTint', 'vec3') as unknown as V3;
  // metal, roughness, grime, METAL_FORM
  const surf = attribute('aSurf', 'vec4') as unknown as V4;
  const form = surf.w;
  const isForm = (k: number): F => form.sub(k).abs().lessThan(0.5).select(float(1), float(0)) as unknown as F;
  const w = positionWorld;
  const g1 = sh.noise(planar(w.x.add(w.z).mul(0.21) as F, w.y.mul(0.35) as F)).toVar();
  const g2 = sh.noise(planar(w.x.sub(w.z).mul(0.83) as F, w.y.mul(0.09).add(w.x.mul(0.1)) as F)).toVar();
  const sheet = texture(tex.steel.diff, p.div(tex.steel.size));
  const dirt = sat(smoothstep(0.35, 0.8, g1.r.mul(0.5).add(g2.g.mul(0.5))).mul(surf.z.mul(1.2)) as F).toVar();
  const rust = sat(smoothstep(0.62, 0.85, g1.b.mul(0.8).add(g2.r.mul(0.3))).mul(surf.z).mul(surf.x.mul(1.4).add(0.2)) as F).toVar();
  const lum = sheet.g.div(tex.steel.mean[1]).sub(1).mul(0.5).add(1);
  let c: V3 = tint.mul(lum).mul(g1.b.mul(0.35).add(0.82)) as unknown as V3;
  c = mix(c, rgb(0.04, 0.036, 0.03), dirt.mul(0.7)) as unknown as V3;
  c = mix(c, rgb(0.13, 0.055, 0.022), rust.mul(0.85)) as unknown as V3;
  // Grates: slots across the strip. Covers: a cast pattern of raised squares.
  const px = fwidth(p.x).max(fwidth(p.y)).toVar() as F;
  // Joints: two steel combs, their teeth meeting along a zigzag.
  const slot = between(fract(p.y.div(0.05)) as F, 0.3, 0.85, px.mul(12) as F)
    .mul(isForm(METAL_FORM.grate))
    .add(line(p.y.sub(0.15).sub(fract(p.x.div(0.09)).sub(0.5).abs().sub(0.25).mul(0.3)).abs() as F, 0.022, px).mul(isForm(METAL_FORM.joint)))
    .mul(smoothstep(0.03, 0.008, px));
  const stud = vec2(fract(p.x.div(0.06)).sub(0.5).abs(), fract(p.y.div(0.06)).sub(0.5).abs());
  const cast = smoothstep(0.32, 0.26, stud.x.max(stud.y)).mul(line(p.length().sub(0.3).abs() as F, 0.02, px).oneMinus()).mul(isForm(METAL_FORM.cover)).mul(smoothstep(0.03, 0.008, px)).toVar();
  c = c.mul(slot.mul(0.93).oneMinus()).mul(isForm(METAL_FORM.cover).mul(cast.oneMinus()).mul(0.45).oneMinus()) as unknown as V3;
  m.colorNode = c;
  m.metalnessNode = surf.x.mul(dirt.mul(0.7).oneMinus()).mul(rust.oneMinus()).mul(slot.oneMinus());
  m.roughnessNode = surf.y.add(g1.g.sub(0.5).mul(0.16)).add(dirt.mul(0.25)).add(rust.mul(0.3)).sub(smoothstep(0.4, 0.65, g2.g).mul(sh.wetness).mul(0.2)).add(slot.mul(0.5)).clamp(0.1, 1);
  m.emissiveNode = c.mul(sh.signLux(worldPoint)).mul(0.3 / Math.PI);
  return m;
}

export function createDecalMaterial(tex: CityTextures, sh: CityShading): MeshStandardNodeMaterial {
  const m = new MeshStandardNodeMaterial();
  m.name = 'city road paint';
  m.transparent = true;
  m.depthWrite = false;
  const w = positionWorld.xz as unknown as V2;
  const macro = sh.noise(w.div(7.3) as unknown as V2);
  const fine = sh.noise(w.div(0.61) as unknown as V2);
  const chips = sh.noise(w.div(0.17) as unknown as V2);
  // Tyres wear it off in patches down to the stones, never evenly.
  const left = smoothstep(0.2, 0.5, macro.r.mul(0.45).add(fine.b.mul(0.35)).add(chips.g.mul(0.3)));
  const dirty = texture(tex.grime, w.div(4)).g;
  m.colorNode = vec4(rgb(0.42, 0.415, 0.39).mul(dirty.mul(0.45).oneMinus()).mul(fine.r.mul(0.3).add(0.75)), left.mul(0.94));
  m.roughnessNode = mix(float(0.42), float(0.14), smoothstep(0.4, 0.65, fine.r).mul(sh.wetness));
  m.metalnessNode = float(0);
  return m;
}

/** Black water: the far city stretched into streaks, broken by wind and rain. */
export function createWaterMaterial(skyline: Texture, sh: CityShading): MeshStandardNodeMaterial {
  const m = new MeshStandardNodeMaterial();
  m.name = 'city canal';
  const w = positionWorld.xz as unknown as V2;
  const t = sh.time;
  const a = sh.noise(w.div(9).add(vec2(t.mul(0.011), t.mul(0.007))) as unknown as V2);
  const b = sh.noise(w.div(2.1).sub(vec2(t.mul(0.03), t.mul(-0.021))) as unknown as V2);
  const slope = vec2(a.r.sub(0.5).mul(0.05).add(b.g.sub(0.5).mul(0.07)), a.b.sub(0.5).mul(0.05).add(b.b.sub(0.5).mul(0.07)));
  const normal = vec3(slope.x, 1, slope.y).normalize().toVar();
  const view = positionWorld.sub(cameraPosition).normalize();
  const r = reflect(view, normal).toVar();
  const azimuth = r.z.atan(r.x).div(Math.PI * 2);
  const elevation = r.y.abs().asin();
  // Waves smear a reflection up and down far more than sideways: a few reads along the elevation.
  let far: V3 = vec3(0) as unknown as V3;
  const reads = [0.6, 0.85, 1.1, 1.4, 1.8];
  for (const k of reads) {
    const s = texture(skyline, vec2(azimuth, elevation.mul(k).add(0.012).sub(SKYLINE_FOOT).div(SKYLINE_TOP - SKYLINE_FOOT)), 0);
    const sky = rgb(...SKY_GLOW).mul(smoothstep(-0.1, 0.5, elevation).mul(0.35).add(0.22)).mul(s.r.oneMinus());
    far = far.add(sky.add(mix(rgb(1.29, 0.96, 0.56), rgb(0.89, 1.01, 1.24), sat(s.b.mul(2) as unknown as F)).mul(s.g).mul(WINDOW_LIGHT))) as unknown as V3;
  }
  const mirror = float(0.02).add(view.y.negate().max(0).oneMinus().pow(5).mul(0.98));
  m.colorNode = rgb(0.004, 0.005, 0.006);
  m.roughnessNode = float(0.12);
  m.metalnessNode = float(0);
  m.normalNode = cameraViewMatrix.transformDirection(normal) as unknown as V3;
  m.emissiveNode = far.div(reads.length).mul(mirror);
  return m;
}
