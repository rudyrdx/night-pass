/**
 * Lamp fittings for `geometry.lights`, and every small light far away. The
 * light a lamp throws belongs to the lighting module; here are only the parts
 * you can look at.
 */
import { BufferAttribute, BufferGeometry, DataTexture, LinearFilter, Matrix4, RepeatWrapping, Vector3 } from 'three/webgpu';
import type { LightInstance, Track, TrackFrame, Vec3 } from '../core/types';
import { DARK_STEEL, GALVANISED, PartBuilder, type Surf } from './geo';
import { rng } from './noise';

/** Luminance of a lit lens, cd/m2 (visual-spec.md section 4). */
export const LENS = { sodium: 20000, tunnel: 10000, led: 60000 };
/** High-pressure sodium at the fixed camera white balance, linear, luminance 1. */
const SODIUM: Vec3 = [2.027, 0.791, 0.043];

export const blankFrame = (): TrackFrame => ({
  s: 0,
  position: [0, 0, 0],
  tangent: [0, 0, -1],
  right: [1, 0, 0],
  up: [0, 1, 0],
  halfWidth: 4,
  leftLimit: -5,
  rightLimit: 5,
  leftBarrier: 'none',
  rightBarrier: 'none',
  curvature: 0,
  grade: 0,
  bank: 0,
});

/** How a point behaves; read by the glow material. */
export const GLOW_MODE = {
  steady: 0,
  /** Far light seen through moving mist: slight irregular twinkle. */
  twinkle: 1,
  /** Core of the warning beacon: blinks, keeps its brightness at any distance. */
  beacon: 2,
  /** Soft halo round the beacon. */
  beaconHalo: 3,
  /** Light lying on a wall round a small lit fitting; fades out from the middle of the quad. */
  spill: 4,
} as const;

/** Collects lens surfaces and camera-facing points for the one glow material. */
export class GlowBuilder {
  private pos: number[] = [];
  private corner: number[] = [];
  private light: number[] = [];
  private idx: number[] = [];

  /** Lit surface; corners in order round the edge. */
  surface(corners: readonly Vector3[], rgb: Vec3): void {
    const i = this.pos.length / 3;
    for (const p of corners) {
      this.pos.push(p.x, p.y, p.z);
      this.corner.push(0, 0, 0, GLOW_MODE.steady);
      this.light.push(...rgb);
    }
    this.idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }

  /** Soft patch of light on a wall. Corners in order from bottom left. */
  spill(corners: readonly [Vector3, Vector3, Vector3, Vector3], rgb: Vec3): void {
    const i = this.pos.length / 3;
    const at = [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ] as const;
    corners.forEach((p, k) => {
      this.pos.push(p.x, p.y, p.z);
      this.corner.push(at[k]![0], at[k]![1], 0, GLOW_MODE.spill);
      this.light.push(...rgb);
    });
    this.idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }

  /** Point that always faces the camera and never gets smaller than a pixel. */
  point(x: number, y: number, z: number, radius: number, rgb: Vec3, mode: number = GLOW_MODE.steady): void {
    const i = this.pos.length / 3;
    for (const [cx, cy] of [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ] as const) {
      this.pos.push(x, y, z);
      this.corner.push(cx, cy, radius, mode);
      this.light.push(...rgb);
    }
    this.idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }

  get count(): number {
    return this.idx.length / 6;
  }

  build(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('aCorner', new BufferAttribute(new Float32Array(this.corner), 4));
    g.setAttribute('aLight', new BufferAttribute(new Float32Array(this.light), 3));
    g.setIndex(new BufferAttribute(new Uint32Array(this.idx), 1));
    g.computeBoundingSphere();
    return g;
  }
}

/** Colour of a light scaled so that its luminance is `luminance`. */
function scaled(color: Vec3, luminance: number): Vec3 {
  const y = Math.max(1e-4, 0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2]);
  const k = luminance / y;
  return [color[0] * k, color[1] * k, color[2] * k];
}

/** Orange lamps get the exact sodium colour, whatever shade the track wrote down. */
const lensColor = (color: Vec3): Vec3 => (color[0] > color[2] * 2 ? SODIUM : color);

/** Lens of a lamp that is off. */
const DEAD_GLASS: Surf = { tint: [0.1, 0.095, 0.08], metal: 0, rough: 0.25, grime: 0.9 };

const LAMP_BODY: Surf = { tint: [0.16, 0.165, 0.17], metal: 0.35, rough: 0.5, grime: 0.8 };

export function isTunnelLamp(light: LightInstance, track: Track): boolean {
  if (/tunnel|gallery/i.test(light.kind)) return true;
  if (/street|road|mast|pole/i.test(light.kind)) return false;
  return track.zones.some((z) => z.kind !== 'bridge' && light.s >= z.startS && light.s <= z.endS);
}

/**
 * Fittings for all lamps, split into a few meshes along the course so they can
 * be culled. Poles stand outside the barrier on the side the lamp hangs over.
 */
export function buildLamps(
  lights: readonly LightInstance[],
  track: Track,
  glow: GlowBuilder,
  /** Foot of the beacon's mast; without one it stands at the height of the road beside it. */
  mastFoot: Vec3 | null = null,
  groups = 5,
): BufferGeometry[] {
  const builders = Array.from({ length: groups }, () => new PartBuilder());
  const f = blankFrame();
  const m = new Matrix4();
  const right = new Vector3();
  const up = new Vector3(0, 1, 0);
  const back = new Vector3();
  const at = new Vector3();
  for (const light of lights) {
    const dead = light.intensity <= 0 || /dead|broken/i.test(light.kind);
    if (/beacon/i.test(light.kind)) {
      track.frameAt(light.s, f);
      buildBeacon(light, mastFoot?.[1] ?? f.position[1], builders[Math.min(groups - 1, Math.floor((light.s / track.length) * groups))]!, glow);
      continue;
    }
    const b = builders[Math.min(groups - 1, Math.floor((light.s / track.length) * groups))]!;
    track.frameAt(light.s, f);
    at.set(...light.position);
    const tunnel = isTunnelLamp(light, track);
    const tone = lensColor(light.color);
    const lum = tunnel ? LENS.tunnel : tone === SODIUM ? LENS.sodium : LENS.led;
    const rel = new Vector3(at.x - f.position[0], 0, at.z - f.position[2]);
    right.set(f.right[0], 0, f.right[2]).normalize();
    const d = rel.dot(right);
    const side = Math.sign(d) || 1;
    back.set(-f.tangent[0], 0, -f.tangent[2]).normalize();
    if (tunnel) {
      back.set(-f.tangent[0], -f.tangent[1], -f.tangent[2]).normalize();
      m.makeBasis(right, new Vector3().crossVectors(back, right), back).setPosition(at);
      b.matrix.copy(m);
      // Long sheet-steel trough on two hangers, lens underneath.
      b.box(0, 0.1, 0, 0.3, 0.14, 1.25, LAMP_BODY, 0.8);
      b.box(-0.155, 0.02, 0, 0.014, 0.07, 1.25, LAMP_BODY);
      b.box(0.155, 0.02, 0, 0.014, 0.07, 1.25, LAMP_BODY);
      b.box(0, 0.46, -0.42, 0.03, 0.66, 0.05, DARK_STEEL);
      b.box(0, 0.46, 0.42, 0.03, 0.66, 0.05, DARK_STEEL);
      const quad = (x: number, y0: number, y1: number, z0: number, z1: number): Vector3[] =>
        [
          [-x, y0, z0],
          [x, y0, z0],
          [x, y1, z1],
          [-x, y1, z1],
        ].map((p) => new Vector3(...(p as Vec3)));
      const lens = [quad(0.13, 0.018, 0.018, -0.58, 0.58), quad(0.12, -0.015, 0.03, -0.59, -0.59), quad(0.12, -0.015, 0.03, 0.59, 0.59)];
      if (dead) {
        for (const c of lens) b.quad(c[0]!, c[1]!, c[2]!, c[3]!, DEAD_GLASS);
        continue;
      }
      // The lens bulges below the trough, so it shows from the front as well.
      lens.forEach((c, k) => glow.surface(c.map((p) => p.applyMatrix4(m)), scaled(tone, k ? lum * 0.5 : lum)));
    } else {
      // Local frame: +x points from the pole towards the road.
      const x = right.clone().multiplyScalar(-side);
      m.makeBasis(x, up, new Vector3().crossVectors(x, up)).setPosition(at);
      b.matrix.copy(m);
      const limit = side > 0 ? f.rightLimit : -f.leftLimit;
      const arm = Math.max(0.7, limit + 0.75 - Math.abs(d));
      const height = at.y - f.position[1] + 0.6;
      // Head: a flattened, tapered shell.
      b.box(-0.02, 0.105, 0, 0.62, 0.12, 0.27, LAMP_BODY, 0.72);
      b.box(-0.42, 0.1, 0, 0.26, 0.09, 0.12, LAMP_BODY, 0.8);
      b.rod(new Vector3(-0.5, 0.1, 0), new Vector3(-arm + 0.12, -0.12, 0), 0.03, 0.036, 8, GALVANISED);
      b.rod(new Vector3(-arm + 0.12, -0.12, 0), new Vector3(-arm, -0.5, 0), 0.036, 0.045, 8, GALVANISED);
      b.rod(new Vector3(-arm, -height, 0), new Vector3(-arm, -0.5, 0), 0.085, 0.045, 10, GALVANISED);
      b.box(-arm, -height + 0.75, 0.085, 0.1, 0.42, 0.03, DARK_STEEL);
      b.box(-arm, -height + 0.02, 0, 0.36, 0.1, 0.36, { ...GALVANISED, tint: [0.2, 0.19, 0.175], metal: 0, rough: 0.9 });
      const lens = (y: number, hx: number, hz: number): Vector3[] =>
        [
          [-hx, y, -hz],
          [hx, y, -hz],
          [hx, y, hz],
          [-hx, y, hz],
        ].map((p) => new Vector3(...(p as Vec3)).applyMatrix4(m));
      const rgb = scaled(tone, dead ? 0 : lum);
      const top = lens(0.045, 0.25, 0.11);
      const low = lens(-0.02, 0.17, 0.07);
      glow.surface(low, rgb);
      for (let k = 0; k < 4; k++) glow.surface([low[k]!, low[(k + 1) % 4]!, top[(k + 1) % 4]!, top[k]!], rgb);
    }
    // From far away the lens is thinner than a pixel; the point keeps it visible and steady.
    if (!dead) glow.point(at.x, at.y - 0.03, at.z, tunnel ? 0.07 : 0.11, scaled(tone, lum * 0.6));
  }
  return builders.filter((b) => b.vertexCount > 0).map((b) => b.build());
}

/** Deep red of an aviation warning light, linear, luminance 1. */
const BEACON_RED: Vec3 = [4.2, 0.13, 0.02];

/**
 * The one fixed landmark: a thin three-legged lattice mast with a slow red
 * warning light on top. The mast is a silhouette; the light is a point with a
 * halo, bright enough to find through rain from most of the lap.
 */
function buildBeacon(light: LightInstance, ground: number, b: PartBuilder, glow: GlowBuilder): void {
  const [x, y, z] = light.position;
  // A little into the ground, so it never ends in the air.
  const height = Math.max(5, y - ground + 0.5);
  b.matrix.makeTranslation(x, y - 0.9, z);
  const steel: Surf = { ...DARK_STEEL, tint: [0.035, 0.036, 0.04], rough: 0.7 };
  const leg = (i: number, h: number): Vector3 => {
    const a = (i * Math.PI * 2) / 3 + 0.3;
    const r = 0.26 - (h / height) * 0.95; // h runs from 0 at the top down to -height
    return new Vector3(Math.cos(a) * r, h, Math.sin(a) * r);
  };
  const bays = Math.max(6, Math.round(height / 2.2));
  for (let i = 0; i < 3; i++) {
    b.rod(leg(i, -height), leg(i, 0), 0.055, 0.04, 5, steel);
    for (let k = 0; k < bays; k++) {
      const h0 = -(k * height) / bays;
      const h1 = -((k + 1) * height) / bays;
      b.rod(leg(i, k % 2 ? h0 : h1), leg((i + 1) % 3, k % 2 ? h1 : h0), 0.02, 0.02, 4, steel);
      b.rod(leg(i, h0), leg((i + 1) % 3, h0), 0.018, 0.018, 4, steel);
    }
  }
  b.rod(new Vector3(0, -0.6, 0), new Vector3(0, 0.62, 0), 0.035, 0.03, 6, steel);
  const scale = (k: number): Vec3 => [BEACON_RED[0] * k, BEACON_RED[1] * k, BEACON_RED[2] * k];
  glow.point(x, y, z, 0.16, scale(60), GLOW_MODE.beacon);
  glow.point(x, y, z, 2.2, scale(0.7), GLOW_MODE.beaconHalo);
}

/**
 * Lights of villages and roads in the valley: `dir` is the horizontal
 * direction of the valley, `floor` a height for its ground.
 */
export function addTownLights(glow: GlowBuilder, dir: { x: number; z: number }, floor: number, seed = 7): DataTexture {
  const r = rng(seed);
  const seen: { azimuth: number; light: number }[] = [];
  const lamp = (x: number, y: number, z: number, radius: number, rgb: Vec3): void => {
    glow.point(x, y, z, radius, rgb, GLOW_MODE.twinkle);
    const luminance = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
    seen.push({ azimuth: Math.atan2(x, -z), light: (luminance * radius * radius) / Math.hypot(x, z) });
  };
  const base = Math.atan2(dir.x, -dir.z);
  const place = (azimuth: number, distance: number): [number, number] => [
    Math.sin(base + azimuth) * distance,
    -Math.cos(base + azimuth) * distance,
  ];
  const sodium = (k: number): Vec3 => [2.027 * k, 0.791 * k, 0.043 * k];
  const warm = (k: number): Vec3 => [1.292 * k, 0.958 * k, 0.56 * k];
  const cool = (k: number): Vec3 => [0.887 * k, 1.009 * k, 1.244 * k];
  const level = (): number => 1.6 + 26 * Math.pow(r(), 3);

  // Villages: dense in the middle, thinning out, stretched along the valley road.
  const villages: [number, number, number, number][] = [];
  for (let i = 0; i < 7; i++) villages.push([(r() - 0.5) * 1.7, 1700 + r() * 3300, 90 + r() * 330, 16 + Math.floor(r() * 46)]);
  for (const [az, dist, size, n] of villages) {
    const [cx, cz] = place(az, dist);
    const a = r() * Math.PI;
    for (let i = 0; i < n; i++) {
      const u = (r() + r() + r() - 1.5) * size * 1.5;
      const v = (r() + r() + r() - 1.5) * size * 0.5;
      const x = cx + Math.cos(a) * u - Math.sin(a) * v;
      const z = cz + Math.sin(a) * u + Math.cos(a) * v;
      const k = r();
      const rgb = k < 0.7 ? sodium(level()) : k < 0.85 ? warm(level() * 0.7) : cool(level() * 0.8);
      lamp(x, floor + (dist - 1700) * -0.02 + r() * 22, z, 1.6 + r() * 0.7, rgb);
    }
  }
  // The valley road and two side roads: evenly spaced lamps, which the eye picks up as a line.
  const road = (az0: number, d0: number, az1: number, d1: number, gap: number): void => {
    const [x0, z0] = place(az0, d0);
    const [x1, z1] = place(az1, d1);
    const len = Math.hypot(x1 - x0, z1 - z0);
    const n = Math.floor(len / gap);
    for (let i = 0; i <= n; i++) {
      if (r() < 0.16) continue;
      const t = i / n;
      const bend = Math.sin(t * 5.2 + az0 * 9) * len * 0.045;
      const nx = -(z1 - z0) / len;
      const nz = (x1 - x0) / len;
      lamp(x0 + (x1 - x0) * t + nx * bend, floor + 6, z0 + (z1 - z0) * t + nz * bend, 1.8, sodium(5 + r() * 4));
    }
  };
  road(-0.85, 2700, 0.8, 3300, 62);
  road(-0.12, 2900, 0.26, 5200, 80);
  road(0.42, 3000, 0.5, 1700, 55);
  // Single farms up the far slope.
  for (let i = 0; i < 6; i++) {
    const [x, z] = place((r() - 0.5) * 2.6, 2600 + r() * 2900);
    lamp(x, floor + 20 + r() * r() * 330, z, 1.8, r() < 0.5 ? warm(6 + r() * 14) : sodium(6 + r() * 12));
  }
  return townGlow(seen);
}

/**
 * How brightly the cloud glows in each compass direction (0..1, red channel, one row,
 * u = clockwise turn from -Z), from the lamps under it, so the glow always stands over
 * the lights that make it.
 */
function townGlow(lamps: readonly { azimuth: number; light: number }[]): DataTexture {
  const N = 256;
  const SPREAD = 0.2; // radians: a glow is much wider than the village below it
  const sum = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const a = ((i + 0.5) / N) * Math.PI * 2;
    for (const l of lamps) {
      const off = Math.atan2(Math.sin(a - l.azimuth), Math.cos(a - l.azimuth));
      sum[i]! += l.light * Math.exp(-0.5 * (off / SPREAD) ** 2);
    }
  }
  const top = Math.max(1e-9, ...sum);
  const data = new Uint8Array(N * 4);
  for (let i = 0; i < N; i++) data.set([Math.round((sum[i]! / top) * 255), 0, 0, 255], i * 4);
  const t = new DataTexture(data, N, 1);
  t.name = 'town glow';
  t.wrapS = RepeatWrapping;
  t.minFilter = t.magFilter = LinearFilter;
  t.needsUpdate = true;
  return t;
}
