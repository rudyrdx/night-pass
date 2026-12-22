/**
 * Material 7, `glow`: every light that adds to what is behind it. Lamp glass,
 * warning lights, halos on walls, steam, see-through advertising panels and the
 * little moving lights far off. One material, a few meshes.
 */
import { AdditiveBlending, BufferAttribute, BufferGeometry, DoubleSide, MeshBasicNodeMaterial, Vector3, type Node } from 'three/webgpu';
import {
  Fn, If, attribute, cameraProjectionMatrix, cameraViewMatrix, float, fract, hash, mix, screenSize, smoothstep, varying, vec2, vec3, vec4,
} from 'three/tsl';
import { headlightIlluminance, lampIlluminance, surfaceDistance } from '../lighting/shared';
import type { Vec3 } from '../core/types';
import { focal, type CityShading, type F, type V2, type V3, type V4 } from './shading';

export const GLOW = {
  steady: 0,
  /** Far light seen through moving mist. */
  twinkle: 1,
  /** Red warning light: one second on, two off. */
  beacon: 2,
  beaconHalo: 3,
  /** Light on a wall round a lit fitting. */
  spill: 4,
  /** Junction signal: `phase` 0 or 1 is the group of the light in front of it (blinkLevel in src/lighting). */
  signal: 5,
  /** Puff of steam: `extra` = phase, rise, width, seed. */
  steam: 6,
  /** Large see-through advertising panel. */
  panel: 7,
  /** Flying light: `extra` = metres of travel in x, y, z and seconds per pass. */
  mover: 8,
} as const;

const ZERO = [0, 0, 0, 0] as const;
const AROUND = [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const;

export class GlowBuilder {
  private pos: number[] = [];
  private corner: number[] = [];
  private light: number[] = [];
  private extra: number[] = [];
  private idx: number[] = [];

  private quad(at: readonly Vector3[], corners: readonly (readonly [number, number])[], radius: number, mode: number, rgb: Vec3, extra: readonly number[]): void {
    const i = this.pos.length / 3;
    at.forEach((p, k) => {
      this.pos.push(p.x, p.y, p.z);
      this.corner.push(corners[k]![0], corners[k]![1], radius, mode);
      this.light.push(...rgb);
      this.extra.push(...(extra as [number, number, number, number]));
    });
    this.idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }

  /** Lit surface; corners in order round the edge. */
  surface(corners: readonly Vector3[], rgb: Vec3, mode: number = GLOW.steady, phase = 0): void {
    this.quad(corners, AROUND, 0, mode, rgb, [phase, 0, 0, 0]);
  }
  /** Soft patch of light on a wall. */
  spill(corners: readonly Vector3[], rgb: Vec3, seed = 0): void {
    this.quad(corners, AROUND, 0, GLOW.spill, rgb, [seed, 0, 0, 0]);
  }
  panel(corners: readonly Vector3[], rgb: Vec3, width: number, height: number, seed: number): void {
    this.quad(corners, AROUND, 0, GLOW.panel, rgb, [seed, width, height, 0]);
  }
  /** Point that faces the camera and never gets smaller than a pixel. */
  point(x: number, y: number, z: number, radius: number, rgb: Vec3, mode: number = GLOW.steady, extra: readonly number[] = ZERO): void {
    const c = new Vector3(x, y, z);
    this.quad([c, c, c, c], AROUND, radius, mode, rgb, extra);
  }
  /** One vent: a column of puffs, all alive at once at different ages. */
  steam(x: number, y: number, z: number, rise: number, width: number, seed: number, puffs = 9): void {
    for (let k = 0; k < puffs; k++) this.point(x, y, z, width, [1, 1, 1], GLOW.steam, [k / puffs, rise, width, (seed * 7.13 + k * 0.37) % 1]);
  }

  get count(): number {
    return this.idx.length / 6;
  }

  build(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('aCorner', new BufferAttribute(new Float32Array(this.corner), 4));
    g.setAttribute('aLight', new BufferAttribute(new Float32Array(this.light), 3));
    g.setAttribute('aExtra', new BufferAttribute(new Float32Array(this.extra), 4));
    g.setIndex(new BufferAttribute(new Uint32Array(this.idx), 1));
    g.computeBoundingSphere();
    return g;
  }
}

export function createGlowMaterial(sh: CityShading): MeshBasicNodeMaterial {
  const m = new MeshBasicNodeMaterial();
  m.name = 'city glow';
  m.fog = false;
  m.transparent = true;
  m.blending = AdditiveBlending;
  m.depthWrite = false;
  m.side = DoubleSide;

  const corner = attribute('aCorner', 'vec4') as unknown as V4;
  const light = attribute('aLight', 'vec3') as unknown as V3;
  const extra = attribute('aExtra', 'vec4') as unknown as V4;
  const base = attribute('position', 'vec3') as unknown as V3;
  const mode = corner.w;
  const is = (k: number): Node<'bool'> => mode.sub(k).abs().lessThan(0.5) as unknown as Node<'bool'>;
  const t = sh.time;

  // Age of a puff 0..1: it rises, slows, spreads, and leans over with the wind and the draught of the street.
  const age = fract(t.mul(0.16).add(extra.x)).toVar() as F;
  const climb = age.pow(0.72).mul(extra.y);
  const lean = vec3(age.mul(age).mul(1.9).add(t.mul(0.7).add(extra.w.mul(20)).sin().mul(age).mul(0.3)), climb, age.mul(age).mul(-0.8));
  const travel = extra.xyz.mul(fract(t.div(extra.w.max(1)).add(base.x.mul(0.0137))).sub(0.5));
  const centre = base.add(is(GLOW.steam).select(lean, vec3(0))).add(is(GLOW.mover).select(travel, vec3(0))).toVar();
  const view = cameraViewMatrix.mul(vec4(centre, 1)).toVar();
  const clip = cameraProjectionMatrix.mul(view).toVar();
  const pixel = clip.w.div(focal().y).div(screenSize.y);
  const least = is(GLOW.beaconHalo).select(float(60), is(GLOW.beacon).select(float(3), float(1.5)));
  const radius = is(GLOW.steam).select(corner.z.mul(age.mul(0.85).add(0.32)), corner.z);
  const size = radius.max(pixel.mul(least)).toVar();
  const isPoint = corner.z.greaterThan(0);
  const keeps = is(GLOW.beacon).or(is(GLOW.beaconHalo)).or(is(GLOW.steam));
  const share = keeps.select(float(1), corner.z.div(size).pow(2));
  m.vertexNode = vec4(clip.xy.add(isPoint.select(corner.xy.mul(size).mul(focal()), vec2(0))), clip.z, clip.w);

  const beat = fract(t.div(3).add(base.x.mul(0.031))).mul(3);
  const blink = smoothstep(0, 0.28, beat).mul(smoothstep(1.45, 0.95, beat));
  const flash = extra.x.lessThan(0.5).select(sh.signals.x, sh.signals.y);
  const seed = base.x.mul(0.013).add(base.z.mul(0.017));
  const twinkle = t.mul(7).add(seed.mul(40)).sin().mul(t.mul(11.3).add(seed.mul(91)).sin()).mul(0.15).add(1);
  const alive = is(GLOW.beacon).or(is(GLOW.beaconHalo)).select(blink, is(GLOW.signal).select(flash, is(GLOW.twinkle).select(twinkle, float(1))));
  // Steam is only as bright as what shines on it: the signs round it, the lamps, the car.
  const onSteam = sh.signLux(centre as unknown as V3).add(lampIlluminance(centre as unknown as V3)).add(headlightIlluminance(centre as unknown as V3).mul(0.5));
  const metres = view.xyz.length();
  const clear = metres.mul(sh.density).negate().exp();
  const vLight = varying(is(GLOW.steam).select(onSteam.mul(1 / (4 * Math.PI)), light.mul(isPoint.select(share, float(1))).mul(alive)).mul(clear)) as unknown as V3;
  const vCorner = varying(corner) as unknown as V4;
  const vExtra = varying(extra) as unknown as V4;
  const vAge = varying(age) as unknown as F;
  const vDepth = varying(view.z.negate()) as unknown as F;

  m.colorNode = Fn(() => {
    const k = vCorner.w.toVar();
    const at = (n: number): Node<'bool'> => k.sub(n).abs().lessThan(0.5) as unknown as Node<'bool'>;
    const r = vCorner.xy.length().toVar();
    const fade = smoothstep(1, 0.35, r);
    const halo = r.mul(r).mul(26).add(1).reciprocal().mul(fade.mul(fade));
    const disc = smoothstep(1, 0.5, r);
    const shape = vCorner.z.greaterThan(0).select(disc, float(1)).toVar();
    If(at(GLOW.beaconHalo).or(at(GLOW.spill)), () => {
      shape.assign(halo);
    });
    If(at(GLOW.steam), () => {
      const s = vExtra.w;
      const q = vCorner.xy.mul(0.19).add(vec2(s.mul(3.7), s.mul(1.9).sub(vAge.mul(0.3)))) as unknown as V2;
      const thick = sh.noise(q).r.mul(0.6).add(sh.noise(q.mul(2.7) as unknown as V2).b.mul(0.55));
      const body = smoothstep(0.42, 0.95, thick.add(smoothstep(1, 0.0, r).mul(0.55)).sub(0.25)).mul(smoothstep(1, 0.55, r));
      const life = smoothstep(0, 0.07, vAge).mul(smoothstep(1, 0.35, vAge));
      // Fades where it meets the road, and out of the way of the lens.
      const gap = surfaceDistance.sub(vDepth);
      shape.assign(body.mul(life).mul(0.55).mul(smoothstep(0, 0.6, gap)).mul(smoothstep(0.6, 3.5, vDepth)));
    });
    If(at(GLOW.panel), () => {
      // A film of diodes on glass: loose rows of light with the building showing through.
      const p = vCorner.xy.mul(0.5).add(0.5).toVar();
      const s = vExtra.x;
      const m2 = p.mul(vExtra.yz).toVar();
      const wave = p.y.mul(5).add(p.x.mul(2.2).add(t.mul(0.11)).sin()).add(t.mul(0.17)).add(s.mul(6)).sin().mul(0.5).add(0.5);
      const ring = smoothstep(0.03, 0, p.sub(vec2(0.5, 0.62)).mul(vec2(1, vExtra.z.div(vExtra.y))).length().sub(t.mul(0.09).add(s).sin().mul(0.05).add(0.3)).abs());
      const rows = smoothstep(0.5, 0.1, fract(m2.y.div(0.16)).sub(0.5).abs()).mul(1.8);
      const dropOut = hash(m2.y.div(1.2).floor().add(s.mul(900).floor())).lessThan(0.12).select(float(0.1), float(1));
      const px = vDepth.mul(0.0016);
      const line = mix(rows, float(0.75), smoothstep(0.03, 0.08, px));
      const rim = smoothstep(0, 0.03, p.x.min(p.x.oneMinus()).min(p.y.min(p.y.oneMinus())));
      shape.assign(wave.mul(0.5).add(ring.mul(1.6)).add(0.06).mul(line).mul(dropOut).mul(rim));
    });
    return vLight.mul(shape);
  })();
  return m;
}
