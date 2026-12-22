/** Material 8, `sky`: low cloud lit from below, the far skyline, searchlights. */
import { BackSide, MeshBasicNodeMaterial, Vector3, type Texture } from 'three/webgpu';
import { cameraPosition, float, fract, mix, positionWorld, smoothstep, texture, uniform, vec2, vec3 } from 'three/tsl';
import { COLOURS, SKY_GLOW } from './palette';
import { rgb, sat, type CityShading, type F, type V2, type V3 } from './shading';
import { SKYLINE_FOOT, SKYLINE_TOP, WINDOW_LIGHT } from './skyline';

export function createSkyMaterial(skyline: Texture, sh: CityShading): { material: MeshBasicNodeMaterial; brightSide: { value: Vector3 } } {
  const m = new MeshBasicNodeMaterial();
  m.name = 'city sky';
  m.side = BackSide;
  m.depthTest = false;
  m.depthWrite = false;
  m.fog = false;
  const brightSide = uniform(new Vector3(0, 0, -1));
  const t = sh.time;
  const d = positionWorld.sub(cameraPosition).normalize().toVar();
  const el = d.y.toVar() as F;
  const flat = d.xz.div(d.xz.length().max(1e-4)).toVar();
  const facing = flat.dot(brightSide.xz);

  // 0.6 to 1.7 cd/m2, brightest over the sign canyon: enough to stand the towers against, through a wet windscreen.
  const drift = t.mul(0.0004);
  const plane = d.xz.div(el.max(0).add(0.2)).mul(0.05).add(vec2(drift, drift.mul(0.4))) as unknown as V2;
  const cloud = sh.noise(plane).r.mul(0.62).add(sh.noise(plane.mul(2.9).add(0.31) as unknown as V2).b.mul(0.38)).toVar();
  const vary = cloud.sub(0.5).mul(1.7).add(1).clamp(0.45, 1.7);
  const level = mix(float(0.85), float(1.7), smoothstep(-0.7, 1, facing)).mul(mix(float(1.15), float(0.62), smoothstep(0.05, 0.9, el)));
  let c = rgb(...SKY_GLOW).mul(level).mul(vary) as unknown as V3;
  // Gaps between the clouds are thin and bluish, never black.
  c = mix(c, c.mul(rgb(0.55, 0.72, 1.05)), smoothstep(0.42, 0.25, cloud)) as unknown as V3;

  // Three slow searchlights, seen only as pale bars against the cloud.
  const beam = (azimuth: number, speed: number, width: number): F => {
    const swing = t.mul(speed).add(azimuth * 7).sin().mul(0.35);
    const foot = vec2(Math.cos(azimuth), Math.sin(azimuth));
    const side = flat.x.mul(foot.y).sub(flat.y.mul(foot.x));
    const front = smoothstep(0.6, 0.9, flat.dot(foot));
    const off = side.sub(el.mul(swing)).abs();
    return smoothstep(float(width).mul(el.mul(1.6).add(1)), 0, off).mul(front).mul(smoothstep(0.02, 0.1, el)).mul(smoothstep(0.55, 0.2, el)).mul(2) as unknown as F;
  };
  c = c.add(rgb(0.89, 1.01, 1.24).mul(beam(0.7, 0.045, 0.014).add(beam(2.9, 0.031, 0.011)).add(beam(4.6, 0.052, 0.012))).mul(0.16)) as unknown as V3;

  const azimuth = d.z.atan(d.x).div(Math.PI * 2);
  const angle = el.clamp(-1, 1).asin();
  const at = vec2(azimuth, angle.sub(SKYLINE_FOOT).div(SKYLINE_TOP - SKYLINE_FOOT));
  const below = smoothstep(SKYLINE_TOP, SKYLINE_TOP - 0.01, angle);
  const s = texture(skyline, at, 0).toVar();
  const hide = s.r.mul(below).toVar();
  // The haze between here and there: their feet drown in it, their heads reach the cloud.
  const haze = smoothstep(0.1, 0.0, angle).mul(0.5).add(smoothstep(0.16, 0.42, angle).mul(0.45));
  c = c.mul(hide.mul(haze.mul(0.75).oneMinus()).mul(0.93).oneMinus()) as unknown as V3;
  const cold = rgb(...COLOURS.cold);
  const tint = mix(mix(rgb(...COLOURS.warm), cold, sat(s.b.mul(2) as F)), rgb(...COLOURS.violet), sat(s.b.mul(2).sub(1) as F));
  c = c.add(tint.mul(s.g).mul(WINDOW_LIGHT).mul(hide.mul(0.5).add(0.12)).mul(haze.mul(0.8).oneMinus()).mul(below)) as unknown as V3;
  const beat = fract(t.div(3).add(floorOf(azimuth.mul(40)).mul(0.37)));
  const blink = smoothstep(0, 0.1, beat).mul(smoothstep(0.5, 0.34, beat));
  c = c.add(rgb(4.2, 0.13, 0.02).mul(s.a).mul(blink).mul(9).mul(below)) as unknown as V3;
  // Under the horizon there is only murk.
  m.colorNode = mix(c, rgb(...SKY_GLOW).mul(0.1), smoothstep(0.0, -0.05, el)) as unknown as V3;
  return { material: m, brightSide: brightSide as unknown as { value: Vector3 } };
}

const floorOf = (x: F): F => vec3(x, 0, 0).floor().x as unknown as F;
