/** Shader pieces shared by the city materials, and the few values that change per frame. */
import { Vector2, Vector3, type Node, type Texture } from 'three/webgpu';
import { Fn, cameraPosition, cameraProjectionMatrix, float, normalMap, positionWorld, renderGroup, smoothstep, texture, uniform, vec2, vec3, vec4 } from 'three/tsl';
import { SKY_GLOW } from './palette';
import type { SignLight } from './signlight';

export type F = Node<'float'>;
export type V2 = Node<'vec2'>;
export type V3 = Node<'vec3'>;
export type V4 = Node<'vec4'>;

export const sat = (x: F): F => x.clamp(0, 1) as F;
export const rgb = (r: number, g: number, b: number): V3 => vec3(r, g, b) as V3;

/** Tangent-space normal from a map, strength-scaled. */
export const mapNormal = (t: Texture, at: V2, strength: number | F): V3 => {
  const n = texture(t, at).xyz.mul(2).sub(1);
  return vec3(n.xy.mul(strength), n.z) as V3;
};
export const toView = (n: V3): V3 => normalMap(n.normalize().mul(0.5).add(0.5)) as unknown as V3;

/** Focal scale of the camera: clip units per unit of x/depth and y/depth. */
export const focal = (): V2 => cameraProjectionMatrix.mul(vec4(1, 1, 0, 0)).xy as unknown as V2;

/** Dark line `width` metres wide at distance `d`, kept from flickering when thinner than a pixel. */
export const line = (d: F, width: number, px: F): F => {
  const w = px.mul(0.75).max(width) as F;
  return float(1).sub(smoothstep(w.mul(0.45), w, d)).mul(float(width).div(w)) as F;
};

const num = (v: F | number): F => (typeof v === 'number' ? (float(v) as unknown as F) : v);

/** 1 between lo and hi, with edges `px` soft. */
export const between = (x: F, lo: F | number, hi: F | number, px: F): F =>
  smoothstep(num(lo).sub(px), num(lo).add(px), x).mul(smoothstep(num(hi).add(px), num(hi).sub(px), x)) as F;

export interface CityShading {
  noise(at: V2): V4;
  /** 0 dry .. 1 soaked. */
  wetness: { value: number } & F;
  time: { value: number } & F;
  /** Per metre, from the lighting module's hazeDensity(). */
  density: { value: number } & F;
  /** How bright the two groups of junction signals are right now, 0..1. */
  signals: { value: Vector2 } & V2;
  /** Lux, linear RGB, that the signs throw on something at `p`. */
  signLux(p: V3): V3;
  /** What `metres` of lit city air do to `seen`: for surfaces and lights that skip the scene fog. */
  throughAir(seen: V3): V3;
}

export function createShading(noiseMap: Texture, signs: SignLight): CityShading {
  const wetness = uniform(0.8).setGroup(renderGroup);
  const time = uniform(0).setGroup(renderGroup);
  const density = uniform(0.005).setGroup(renderGroup);
  const signals = uniform(new Vector2(1, 0)).setGroup(renderGroup);
  const signFrame = uniform(signs.frame).setGroup(renderGroup);
  const glow = uniform(new Vector3(...SKY_GLOW)).setGroup(renderGroup);

  const signLux = Fn(([p]: [V3]) => {
    const s = texture(signs.texture, p.xz.sub(signFrame.xy).mul(signFrame.z), 0).toVar();
    return s.rgb.mul(p.y.sub(s.a).abs().div(-11).exp());
  }) as unknown as (p: V3) => V3;

  const throughAir = Fn(([seen]: [V3]) => {
    const ray = positionWorld.sub(cameraPosition).toVar();
    const metres = ray.length().toVar();
    // Towers go up into the cloud: the air thickens above the street lamps' reach.
    const high = positionWorld.y.sub(55).max(0).div(75).toVar();
    const clear = metres.mul(density).mul(high.mul(0.9).add(1)).negate().sub(high.mul(high).mul(0.35)).exp().toVar();
    // The air is lit from below by the city: brighter towards the cloud than at eye level.
    const level = smoothstep(-0.02, 0.5, ray.y.div(metres.max(0.1))).mul(0.85).add(0.28);
    return seen.mul(clear).add(vec3(glow).mul(level).mul(clear.oneMinus()));
  }) as unknown as (seen: V3) => V3;

  return {
    noise: (at) => texture(noiseMap, at) as unknown as V4,
    wetness: wetness as unknown as CityShading['wetness'],
    time: time as unknown as CityShading['time'],
    signals: signals as unknown as CityShading['signals'],
    density: density as unknown as CityShading['density'],
    signLux,
    throughAir,
  };
}

/** World position as a plain vec3 node (three types it more loosely). */
export const worldPoint = positionWorld as unknown as V3;
export const planar = (x: F, y: F): V2 => vec2(x, y) as V2;
