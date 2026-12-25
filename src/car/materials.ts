/**
 * The cabin's five materials. All unlit as far as three.js is concerned: the
 * light inside a car at night comes through the windows, and three's lights
 * would shine straight through the roof. So the cabin does its own lighting,
 * in the body frame:
 *
 *  - up to four road lamps. For every point the ray to the lamp is tested
 *    against the window openings, which gives the hard-edged patches of light
 *    that slide over the dash and the pillars as a lamp goes by;
 *  - the glow of the headlit road and the mist, seen through the windscreen:
 *    mostly a sheen on edges and on surfaces seen at a flat angle;
 *  - the instruments, which light the hood around them and the wheel.
 *
 * Units are photometric, as in src/lighting/shared.ts: candela, lux, cd/m2.
 */
import {
  CustomBlending, DataTexture, DoubleSide, LinearFilter, LinearMipmapLinearFilter, Matrix4, MeshBasicNodeMaterial, NoColorSpace, OneFactor, OneMinusSrcAlphaFactor, RepeatWrapping, RGBAFormat,
  Vector3, Vector4, type Texture,
} from 'three/webgpu';
import {
  attribute, dot, exp, float, Fn, If, max, mix, normalLocal, positionLocal, reflect, renderGroup, smoothstep, step, texture, uniform, uniformArray,
  uv, varying, vec2, vec3, vec4, frontFacing, select, wgslFn,
} from 'three/tsl';
import { ATLAS, GLOW } from './atlas';
import { CLUSTER, DASH_TOP, REAR, SIDE, STACK, WINDSCREEN } from './layout';
import type { GhostInMirror } from './ghost';
import { LAMP_SLOTS, MIRROR_SLOTS, type LampPicker } from './lamps';

// TSL's published types lose track of swizzles and operator results; the shader code below is typed loosely on purpose.
type N = any;

/** All in the block that materials share: compared and sent once a frame, not for each part of the cabin. */
export function createCabinUniforms(lamps: LampPicker, ghost: GhostInMirror) {
  return {
    lampPos: uniformArray(lamps.around.position, 'vec4').setGroup(renderGroup) as N,
    lampCol: uniformArray(lamps.around.color, 'vec4').setGroup(renderGroup) as N,
    /** The same for the lamps behind the car, which only the mirrors show, and what they add up to at the door mirror, lux. */
    rearPos: uniformArray(lamps.behind.position, 'vec4').setGroup(renderGroup) as N,
    rearCol: uniformArray(lamps.behind.color, 'vec4').setGroup(renderGroup) as N,
    rearLux: uniform(lamps.rearLux).setGroup(renderGroup) as N,
    /** The tunnel behind the car: where it starts and ends (metres behind), its axis in the body frame (x), 0..1 lit. */
    tunnel: uniform(new Vector4(0, 0, 0, 0)).setGroup(renderGroup) as N,
    /** 0..1 our own tail and brake lamps on the spray behind us; how much spray there is; metres driven (wraps). */
    redLight: uniform(0).setGroup(renderGroup) as N,
    spray: uniform(0).setGroup(renderGroup) as N,
    travelled: uniform(0).setGroup(renderGroup) as N,
    /** Which tape number the display shows: 0-based cell of the strip in the atlas. */
    tapeCell: uniform(0).setGroup(renderGroup) as N,
    /** The ghost's two headlamps behind the car: xyz in the body frame, w candela. */
    ghostLamp: uniformArray(ghost.lamps, 'vec4').setGroup(renderGroup) as N,
    /** Their light on the roof lining, lux. */
    ghostGlow: uniform(0).setGroup(renderGroup) as N,
    /** The camera, in the body frame. */
    eye: uniform(new Vector3()).setGroup(renderGroup) as N,
    /** Luminance of the headlit road as seen through the windscreen, and of the mist above it. cd/m2, linear RGB. */
    roadGlow: uniform(new Vector3(0.55, 0.4, 0.25)).setGroup(renderGroup) as N,
    mistGlow: uniform(new Vector3(0.05, 0.055, 0.065)).setGroup(renderGroup) as N,
    /** Light that is everywhere: keeps the blacks from being a hole. */
    ambient: uniform(new Vector3(0.012, 0.013, 0.016)).setGroup(renderGroup) as N,
    /** Luminance of the printed amber, cd/m2. */
    dialNits: uniform(14).setGroup(renderGroup) as N,
    rain: uniform(0).setGroup(renderGroup) as N,
    time: uniform(0).setGroup(renderGroup) as N,
    /** Brightness of each group of lit things, see parts.GLOW. */
    gains: null as N,
  };
}
export type CabinUniforms = ReturnType<typeof createCabinUniforms>;

/** Tiling 256 px map. xy = bump of moulded vinyl, z = dust and wear, w = water drops on glass (for the light that comes through). */
export function grainTexture(): DataTexture {
  const n = 256;
  let seed = 7;
  const rnd = (): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  // Cell pattern (leather grain): distance to the two nearest of a few hundred points, on a torus.
  const pts: [number, number][] = [];
  const cells = 22;
  for (let i = 0; i < cells; i++) for (let j = 0; j < cells; j++) pts.push([((i + rnd()) / cells) * n, ((j + rnd()) / cells) * n]);
  const h = new Float32Array(n * n);
  const cw = n / cells;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const ci = Math.floor(x / cw), cj = Math.floor(y / cw);
    let d1 = 1e9, d2 = 1e9;
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      const p = pts[((ci + a + cells) % cells) * cells + ((cj + b + cells) % cells)]!;
      let dx = Math.abs(p[0] - x), dy = Math.abs(p[1] - y);
      dx = Math.min(dx, n - dx);
      dy = Math.min(dy, n - dy);
      const d = Math.hypot(dx, dy);
      if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
    }
    h[y * n + x] = Math.min(1, (d2 - d1) / (cw * 0.35));
  }
  const smoothNoise = (freq: number): ((x: number, y: number) => number) => {
    const g = new Float32Array(freq * freq).map(() => rnd());
    return (x, y) => {
      const fx = (x / n) * freq, fy = (y / n) * freq;
      const ix = Math.floor(fx), iy = Math.floor(fy);
      const tx = fx - ix, ty = fy - iy, sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
      const at = (a: number, b: number): number => g[((b + freq) % freq) * freq + ((a + freq) % freq)]!;
      return (at(ix, iy) * (1 - sx) + at(ix + 1, iy) * sx) * (1 - sy) + (at(ix, iy + 1) * (1 - sx) + at(ix + 1, iy + 1) * sx) * sy;
    };
  };
  const n1 = smoothNoise(8), n2 = smoothNoise(19), n3 = smoothNoise(47);
  // Drops: soft bright discs with dark rims, many small and a few large.
  const drops = new Float32Array(n * n).fill(0.62);
  for (let i = 0; i < 260; i++) {
    const cx = rnd() * n, cy = rnd() * n, r = 2 + 9 * rnd() ** 3;
    const rr = Math.ceil(r * 1.3);
    for (let a = -rr; a <= rr; a++) for (let b = -rr; b <= rr; b++) {
      const d = Math.hypot(a, b) / r;
      if (d > 1.3) continue;
      const k = ((Math.floor(cy) + b + n) % n) * n + ((Math.floor(cx) + a + n) % n);
      const v = d < 0.45 ? 1 : d < 1 ? 0.18 : lerpN(0.18, 0.62, (d - 1) / 0.3);
      drops[k] = v;
    }
  }
  const data = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const at = (a: number, b: number): number => h[((b + n) % n) * n + ((a + n) % n)]!;
    const i = (y * n + x) * 4;
    data[i] = 128 + 100 * Math.max(-1, Math.min(1, at(x - 1, y) - at(x + 1, y)));
    data[i + 1] = 128 + 100 * Math.max(-1, Math.min(1, at(x, y - 1) - at(x, y + 1)));
    data[i + 2] = 255 * (0.5 * n1(x, y) + 0.3 * n2(x, y) + 0.2 * n3(x, y));
    data[i + 3] = 255 * drops[y * n + x]!;
  }
  const t = new DataTexture(data, n, n, RGBAFormat);
  t.name = 'cabin grain';
  t.colorSpace = NoColorSpace;
  t.wrapS = t.wrapT = RepeatWrapping;
  t.minFilter = LinearMipmapLinearFilter;
  t.magFilter = LinearFilter;
  t.anisotropy = 4;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}
/** Water beads on the door mirror. xy = position inside the bead (0..1), z = inside a bead. */
export function beadTexture(): DataTexture {
  const n = 256;
  let seed = 99;
  const rnd = (): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const data = new Uint8Array(n * n * 4).fill(128);
  for (let i = 0; i < n * n; i++) data[i * 4 + 2] = 0;
  const placed: [number, number, number][] = [];
  // Rain leaves crowds and bare patches: a few centres attract most of the beads.
  const crowd = Array.from({ length: 9 }, (): [number, number, number] => [rnd() * n, rnd() * n, 14 + 40 * rnd()]);
  for (let k = 0; k < 2600 && placed.length < 190; k++) {
    const r = 0.9 + 7.6 * rnd() ** 4.2;
    const g = crowd[Math.floor(rnd() * crowd.length)]!, turn = rnd() * 2 * Math.PI, away = g[2] * Math.sqrt(-2 * Math.log(1 - 0.98 * rnd())) * 0.7;
    const stray = rnd() < 0.22;
    const cx = stray ? rnd() * n : (g[0] + away * Math.cos(turn) + 4 * n) % n, cy = stray ? rnd() * n : (g[1] + away * Math.sin(turn) + 4 * n) % n;
    if (placed.some(([x, y, q]) => Math.hypot(Math.min(Math.abs(x - cx), n - Math.abs(x - cx)), Math.min(Math.abs(y - cy), n - Math.abs(y - cy))) < r + q + 0.3)) continue;
    placed.push([cx, cy, r]);
    // Big ones sag.
    const sag = r > 4 ? 1.25 : 1.05;
    for (let y = Math.floor(cy - r * 1.4 - 1); y <= cy + r * 1.4 + 1; y++) for (let x = Math.floor(cx - r - 1); x <= cx + r + 1; x++) {
      const u = (x - cx) / r, v = (y - cy) / (r * sag);
      const d = Math.hypot(u, v);
      if (d > 1.15) continue;
      const i = (((y + n) % n) * n + ((x + n) % n)) * 4;
      data[i] = 127.5 + 127 * Math.max(-1, Math.min(1, u));
      data[i + 1] = 127.5 + 127 * Math.max(-1, Math.min(1, v));
      data[i + 2] = 255 * Math.min(1, Math.max(0, (1.1 - d) * 4));
    }
  }
  const t = new DataTexture(data, n, n, RGBAFormat);
  t.name = 'mirror beads';
  t.colorSpace = NoColorSpace;
  t.wrapS = t.wrapT = RepeatWrapping;
  t.minFilter = LinearMipmapLinearFilter;
  t.magFilter = LinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}
const lerpN = (a: number, b: number, t: number): number => a + (b - a) * t;

const V = (v: readonly [number, number, number]): N => vec3(v[0], v[1], v[2]);

// ---------------------------------------------------------------------------
// Which part of a ray from inside the cabin gets out through glass
// ---------------------------------------------------------------------------

/** The tunnel as the mirrors draw it: a circle in cross-section, metres, body frame height. */
const TUBE_R = 5.4, TUBE_Y = 0.9;

/** Softness of the edge of a window's light patch, metres on the glass. A street lamp is a small source. */
const EDGE = 0.012;
const box = (x: N, lo: N, hi: N, e: N): N => smoothstep(float(lo).sub(e), float(lo).add(e), x).mul(smoothstep(float(hi).sub(e), float(hi).add(e), x).oneMinus());

/** Where a ray from p along d leaves through the plane of the windscreen: h from its lower edge, t metres on, dn = how squarely, b = height on the glass. */
const throughScreen = (p: N, d: N): { h: N; t: N; dn: N; b: N } => {
  const n = V(WINDSCREEN.normal), o = V(WINDSCREEN.origin);
  const dn = dot(d, n);
  const t = dot(o.sub(p), n).div(dn.min(-1e-4));
  const h = p.add(d.mul(t)).sub(o);
  return { h, t, dn, b: dot(h, V(WINDSCREEN.up)) };
};

/** A ray that goes forward, so that it can leave through the windscreen. */
const forward = (dn: N): N => dn.lessThanEqual(-1e-3);

/**
 * More than 0 where x is, in this pixel or in one of the three it is shaded together with; x is 0 or 1. Pixels are
 * worked out in blocks of 2 x 2 and a texture picks its level from the differences inside a block, so it may only be
 * read in a branch that a whole block takes or leaves. The fine derivatives are exactly those differences.
 */
const inBlock = wgslFn(`
  fn inBlock( x : f32 ) -> f32 {
    let row = x + abs( dpdxFine( x ) );
    return row + abs( dpdyFine( row ) );
  }
`) as unknown as (x: N) => N;

/** The drops on the windscreen where the ray from p along d crosses it, read only if `wanted`. For windowMask(). */
const screenDrops = (grain: Texture) => (p: N, d: N, wanted: N): N => {
  const { h, b, dn } = throughScreen(p, d);
  const wet = float(0).toVar();
  If(inBlock(select(wanted.and(forward(dn)), float(1), float(0))).greaterThan(0), () => {
    wet.assign((texture(grain, vec2(h.x, b).mul(1.9)) as N).bias(3.4).a);
  });
  return wet;
};

/** 0..1: how much light gets from outside along direction d (unit, pointing out) to p. `soft` widens the edges, `drops` is screenDrops() for the same ray. */
const windowMask = (u: CabinUniforms) =>
  Fn(([p, d, soft, drops]: [N, N, N, N]) => {
    const e = float(EDGE).add(soft);
    // Windscreen. Only for a ray that goes forward; the rear window below only for one that goes back.
    const { h, t, dn, b } = throughScreen(p, d);
    const front = float(0).toVar();
    If(forward(dn), () => {
      const half = mix(float(WINDSCREEN.halfWidthBottom), float(WINDSCREEN.halfWidthTop), b.div(WINDSCREEN.height)).sub(0.01);
      // The brow of the dash shades everything behind and below it.
      const tb = float(-0.43).sub(p.z).div(d.z.min(-1e-4));
      const brow = select(p.z.greaterThan(-0.415), smoothstep(float(DASH_TOP + 0.002).sub(e.mul(0.4)), float(DASH_TOP + 0.002).add(e.mul(0.4)), p.y.add(d.y.mul(tb))), smoothstep(DASH_TOP - 0.05, DASH_TOP - 0.012, p.y));
      front.assign(box(b, 0.012, WINDSCREEN.height - 0.012, e)
        .mul(smoothstep(half.sub(e), half.add(e), h.x.abs()).oneMinus())
        .mul(step(0, t)).mul(brow)
        .mul(mix(float(1), drops.mul(1.25), u.rain.mul(0.75).add(0.12).min(0.8))));
    });
    // Side glass, both doors of the side the ray leaves through.
    const sx = d.x.sign();
    const slope = (SIDE.x1 - SIDE.x0) / (SIDE.y1 - SIDE.y0);
    // Plane: sx * x = x0 + slope * (y - y0)
    const ts = float(SIDE.x0).add(p.y.sub(SIDE.y0).mul(slope)).sub(p.x.mul(sx)).div(d.x.abs().sub(d.y.mul(slope)).max(1e-3));
    const hy = p.y.add(d.y.mul(ts)), hz = p.z.add(d.z.mul(ts));
    const v = hy.sub(SIDE.y0).div(SIDE.y1 - SIDE.y0).toVar();
    const s2 = e.mul(1.0);
    // At the height of the glass, or above it on the roof and below it in the door.
    const sideWin = box(v, 0, 1, s2.mul(2.6)).mul(step(1e-3, ts)).toVar();
    If(sideWin.greaterThan(0), () => {
      const doorF = box(hz, mix(float(SIDE.front[0]), float(SIDE.front[1]), v), mix(float(SIDE.bPillar[0]), float(SIDE.bPillar[1]), v), s2);
      const doorR = box(hz, mix(float(SIDE.rearFront[0]), float(SIDE.rearFront[1]), v), mix(float(SIDE.rearEnd[0]), float(SIDE.rearEnd[1]), v), s2);
      // Under the dash there is a bulkhead between a point and the side windows too.
      const open = select(p.z.greaterThan(-0.5), float(1), smoothstep(DASH_TOP - 0.05, DASH_TOP - 0.012, p.y));
      sideWin.mulAssign(open.mul(doorF.add(doorR)));
    });
    // Rear window.
    const rear = float(0).toVar();
    If(d.z.greaterThanEqual(0.05), () => {
      const rn = vec3(0, REAR.z0 - REAR.z1, REAR.y1 - REAR.y0).normalize();
      const tr = dot(vec3(0, REAR.y0, REAR.z0 - 0.03).sub(p), rn).div(dot(d, rn).max(1e-3));
      const hr = p.add(d.mul(tr));
      const rv = hr.y.sub(REAR.y0).div(REAR.y1 - REAR.y0);
      rear.assign(box(rv, 0, 1, s2.mul(2.6)).mul(smoothstep(-0.02, 0.02, mix(float(REAR.halfWidthBottom), float(REAR.halfWidthTop), rv).sub(hr.x.abs()))));
    });
    return max(front, max(sideWin, rear)).clamp(0, 1).mul(0.86);
  });

/** 0..1: how far r points out ahead. Nothing glows anywhere else. */
const aheadOf = (r: N, blur: N): N => smoothstep(float(0.25).sub(blur), float(0.95), r.z.negate()) as N;

/** What is outside, seen from the car along r (unit, body frame): road pool ahead, mist above, darkness elsewhere. */
const outsideGlow = (u: CabinUniforms) =>
  Fn(([r, blur]: [N, N]) => {
    const ahead = aheadOf(r, blur);
    const w = blur.mul(0.45).add(0.055);
    const e = r.y.add(0.075);
    const pool = exp(e.mul(e).div(w.mul(w)).negate()).mul(float(0.055).div(w).add(0.12).min(1));
    const up = smoothstep(float(-0.1).sub(blur.mul(0.5)), float(0.12).add(blur.mul(0.5)), r.y).mul(exp(r.y.max(0).mul(-1.6)));
    return u.roadGlow.mul(pool).add(u.mistGlow.mul(up)).mul(ahead);
  });

// ---------------------------------------------------------------------------
// Shared lighting
// ---------------------------------------------------------------------------

/** Schlick's fifth power, without a logarithm. */
const fifth = (x: N): N => {
  const x2 = x.mul(x).toVar();
  return x2.mul(x2).mul(x);
};

interface SurfaceIn { p: N; n: N; v: N; albedo: N; rough: N; spec: N; outside: N }
interface Windows { mask: N; drops: (p: N, d: N, wanted: N) => N }

function cabinLight(s: SurfaceIn, u: CabinUniforms, { mask, drops }: Windows, glow: N): N {
  const { p, n, v, albedo, rough, spec, outside } = s;
  const a = rough.mul(rough).toVar();
  const nv = dot(n, v).clamp(0.02, 1).toVar();
  const f0 = float(0.04).mul(spec);
  const out = vec3(0).toVar();

  // Road lamps. An empty slot has no light, a surface that faces away gets none, and most of the cabin lies in the
  // shade of the roof and the doors: each of these ends the work for that lamp.
  for (let i = 0; i < LAMP_SLOTS; i++) {
    const lp = u.lampPos.element(i), lc = u.lampCol.element(i).xyz;
    If(lp.w.greaterThan(0), () => {
      const to = lp.xyz.sub(p).toVar();
      const d2 = dot(to, to).toVar();
      const l = to.div(d2.sqrt()).toVar();
      const nl = dot(n, l).clamp(0, 1).toVar();
      const wet = drops(p, l, nl.greaterThan(0));
      If(nl.greaterThan(0), () => {
        const open = mix(mask(p, l, float(0), wet), float(1), outside).toVar();
        If(open.greaterThan(0), () => {
          const E = lc.mul(lp.w.div(d2)).mul(nl).mul(open).toVar();
          const hv = l.add(v).normalize();
          const nh = dot(n, hv).clamp(0, 1), vh = dot(v, hv).clamp(0, 1);
          // A luminaire about 0.3 m across: widen the lobe a little.
          const a2 = a.mul(a).add(0.0006);
          const dd = nh.mul(nh).mul(a2.sub(1)).add(1);
          const D = a2.div(dd.mul(dd).mul(Math.PI));
          const vis = float(0.5).div(mix(nl.mul(nv).mul(2), nl.add(nv), a).max(0.02));
          const F = f0.add(float(1).sub(f0).mul(fifth(vh.oneMinus().toVar())));
          out.addAssign(E.mul(albedo.div(Math.PI).add(D.mul(vis).mul(F).min(60))));
        });
      });
    });
  }

  // Headlit road and mist: a sheen by reflection, and a little diffuse light on what faces forward.
  const r = reflect(v.negate(), n).toVar();
  const blur = a.mul(0.8).toVar();
  const Fenv = f0.add(max(rough.oneMinus(), f0).sub(f0).mul(fifth(nv.oneMinus().toVar())));
  const ray = r.normalize().toVar();
  // Only what mirrors the view ahead sees any of it.
  const ahead = aheadOf(r, blur).greaterThan(0).toVar();
  const wetAhead = drops(p, ray, ahead);
  If(ahead, () => {
    const through = mix(mask(p, ray, blur.mul(0.25), wetAhead), float(1), outside);
    out.addAssign(glow(r, blur).mul(Fenv).mul(through));
  });
  const fwd = n.z.negate().mul(0.75).add(n.y.mul(0.12)).add(0.18).max(0);
  out.addAssign(albedo.mul(u.roadGlow.mul(0.1).add(u.mistGlow.mul(0.5))).mul(fwd).mul(0.5));

  // Instruments: the dial plate and the console shine backwards on what is in front of them.
  const plate = (c: N, dir: N, col: N, strength: number): N => {
    const q = c.sub(p).toVar();
    const q2 = dot(q, q).add(0.0035);
    const ql = q.div(q2.sqrt());
    const face = dot(ql.negate(), dir).clamp(0, 1);
    const recv = dot(n, ql).mul(0.8).add(0.2).clamp(0, 1);
    return col.mul(u.dialNits.mul(strength).mul(face).mul(recv).div(q2));
  };
  const dialDir = vec3(0, Math.sin(CLUSTER.tilt), Math.cos(CLUSTER.tilt));
  const amber = vec3(1, 0.307, 0);
  const E2 = plate(V([CLUSTER.centre[0] - 0.09, CLUSTER.centre[1], CLUSTER.centre[2]]), dialDir, amber, 0.003)
    .add(plate(V([CLUSTER.centre[0] + 0.09, CLUSTER.centre[1], CLUSTER.centre[2]]), dialDir, amber, 0.003))
    .add(plate(V(STACK.centre), vec3(Math.sin(STACK.yaw), 0.25, 0.93), amber, 0.001));
  out.addAssign(E2.mul(albedo.add(0.006)).mul(outside.oneMinus()));

  // The ghost's headlamps, through the rear window: a breath of light on what is high up and faces back or down.
  const lining = n.z.mul(0.65).sub(n.y.mul(0.55)).max(0).mul(smoothstep(0.55, 0.84, p.y));
  out.addAssign(albedo.mul(vec3(1, 0.84, 0.62)).mul(u.ghostGlow).mul(lining).mul(outside.oneMinus()));

  return out.add(albedo.mul(u.ambient));
}

export interface CabinMaterials {
  trim: MeshBasicNodeMaterial;
  instruments: MeshBasicNodeMaterial;
  mirror: MeshBasicNodeMaterial;
  reflection: MeshBasicNodeMaterial;
  glass: MeshBasicNodeMaterial;
}

export function createMaterials(u: CabinUniforms, gains: number[], atlas: Texture, grain: Texture, beads: Texture): CabinMaterials {
  u.gains = uniformArray(gains, 'float').setGroup(renderGroup);
  const mask = windowMask(u), drops = screenDrops(grain);
  const windows: Windows = { mask, drops };
  const glow = outsideGlow(u);

  // Part space to body space. Fixed parts have no matrix in userData and use the identity.
  const identity = new Matrix4();
  const partMatrix = (uniform(new Matrix4()) as N).onObjectUpdate(({ object }: N) => (object.userData.toBody as Matrix4 | undefined) ?? identity);
  const bodyPos = varying(partMatrix.mul(vec4(positionLocal, 1)).xyz) as N;
  const bodyNormal = varying(partMatrix.mul(vec4(normalLocal, 0)).xyz) as N;

  // 1. Trim: everything solid.
  const trim = new MeshBasicNodeMaterial();
  trim.name = 'cabin-trim';
  trim.side = DoubleSide;
  trim.colorNode = Fn(() => {
    const surf = attribute('surf', 'vec4') as N;
    const base = attribute('color', 'vec3') as N;
    const p = bodyPos.toVar();
    const v = u.eye.sub(p).toVar();
    v.assign(v.normalize());
    const n0 = bodyNormal.normalize().mul(select(frontFacing, float(1), float(-1))).toVar();
    const g = texture(grain, uv().mul(24)) as N;
    const wear = (texture(grain, uv().mul(1.7)) as N).z;
    // The bump was meant to fade from 45 cm to 1.1 m away, before the grain gets smaller than a pixel. It never did: the
    // distance was taken of the unit vector, so it was 1 everywhere. This is the strength the cabin has always had.
    const bump = g.xy.sub(0.5).mul(surf.y).mul(0.36 * 0.2509786);
    const t1 = vec3(n0.y.abs(), n0.z.abs(), n0.x.abs()).cross(n0).normalize();
    const t2 = n0.cross(t1);
    const n = n0.add(t1.mul(bump.x)).add(t2.mul(bump.y)).normalize().toVar();
    const rough = surf.x.add(wear.sub(0.5).mul(0.14).mul(surf.y.min(1))).clamp(0.08, 1);
    return cabinLight({ p, n, v, albedo: base.mul(wear.mul(0.3).add(0.85)), rough, spec: surf.w, outside: surf.z }, u, windows, glow);
  })() as N;

  // 2. Instruments: printed light, plus road lamps falling on the plate.
  const instruments = new MeshBasicNodeMaterial();
  instruments.name = 'cabin-instruments';
  instruments.side = DoubleSide;
  instruments.colorNode = Fn(() => {
    const group = attribute('glow', 'float') as N;
    // The tape number is one of a strip of cells.
    const cell = step(GLOW.tape - 0.5, group).mul(step(group, GLOW.tape + 0.5)).mul(u.tapeCell).mul(ATLAS.tapeStep);
    const print = (texture(atlas, (uv() as N).add(vec2(cell as N, 0) as N)) as N).bias(0.1).rgb.toVar();
    const gain = u.gains.element(group.add(0.5).toInt()).toVar();
    const p = bodyPos.toVar();
    const v = u.eye.sub(p).normalize();
    const n = bodyNormal.normalize();
    const lit = cabinLight({ p, n, v, albedo: print.mul(select(group.lessThan(GLOW.firstLamp - 0.5), float(0.12), float(0.02))).add(0.008), rough: float(0.42), spec: float(1), outside: float(0) }, u, windows, glow);
    return print.mul(gain).mul(u.dialNits).add(lit);
  })() as N;

  // 3. Mirrors: no second render. Behind the car it is black, except for: the lamps just passed, shrinking away
  // over their streaks on the wet road; our own tail and brake lamps on the spray; the best lap's headlamps.
  const mirror = new MeshBasicNodeMaterial();
  mirror.name = 'cabin-mirror';
  mirror.colorNode = Fn(() => {
    const door = attribute('which', 'float') as N;
    const p = bodyPos.toVar();
    const n0 = bodyNormal.normalize().toVar();
    const c = uv().sub(0.5) as N;
    // Beads of water on the door mirror: xy = slope inside a bead, z = 1 inside one.
    const bead = (texture(beads, uv().mul(vec2(1, 0.64))) as N).toVar();
    const wetness = u.rain.mul(0.5).add(0.5).mul(door);
    const film = (texture(grain, uv().mul(vec2(0.31, 0.2))) as N).z.sub(0.5).mul(0.05).mul(door.mul(0.7).add(0.06)).toVar();
    // Slightly convex on the door.
    const n = n0.add(vec3(c.x.mul(0.1).add(film), c.y.mul(0.07).add(film.mul(0.6)), 0).mul(vec3(door, door, 0))).normalize();
    const v = u.eye.sub(p).normalize();
    const r = (reflect(v.negate(), n) as N).normalize().toVar() as N;
    // Where the mirrored ray meets the road (a plane half a metre below the centre of mass).
    const down = r.y.negate().max(0.004);
    const reach = p.y.add(0.5).div(down).min(400).toVar();
    const hx = p.x.add(r.x.mul(reach)).toVar(), hz = p.z.add(r.z.mul(reach)).toVar();
    const ground = smoothstep(0.004, 0.014, r.y.negate()).toVar();
    // Puddles and patches go by at road speed.
    const patch = (texture(grain, vec2(hx.mul(0.11), hz.sub(u.travelled).mul(0.021))) as N).bias(1.5).z.toVar();
    const water = smoothstep(0.3, 0.75, patch).mul(0.65).add(0.35).toVar();
    // Night sky above the horizon, next to nothing on the unlit ground below: the line between them gives the picture its shape.
    const col = vec3(0.024, 0.025, 0.029).mul(smoothstep(-0.008, 0.012, r.y).mul(0.97).add(0.03)).toVar();

    // Street lamps behind. (An empty slot, a road without a tunnel and a drive without a ghost skip their part.)
    for (let i = 0; i < MIRROR_SLOTS; i++) {
      const lp = u.rearPos.element(i), lc = u.rearCol.element(i).xyz;
      If(lp.w.greaterThan(0), () => {
        const to = lp.xyz.sub(p).toVar();
        const d2 = dot(to, to).toVar();
        const d = d2.sqrt().toVar();
        const l = to.div(d).toVar();
        const dx = r.x.sub(l.x).toVar(), dy = r.y.sub(l.y).toVar();
        const E = lp.w.div(d2).toVar();
        // The lantern: a small wide source, softened by the glass.
        const s2 = float(0.03).div(d2).add(0.0000028).add(door.mul(0.000008)).toVar();
        const face = exp(dx.mul(dx).add(dy.mul(dy).mul(2.2)).div(s2.mul(-2))).div(s2.mul(2 * Math.PI)).mul(0.02).min(60);
        const th2 = dx.mul(dx).add(dy.mul(dy)).toVar();
        // The glow round a lamp ends: beyond about 0.15 rad there is nothing left of it.
        const halo = float(0.0011).div(th2.add(0.0004)).mul(exp(th2.mul(-100)));
        // Its streak on the wet road: centred on the mirrored lamp, stretched towards us, thin.
        const ey = lp.y.add(1.5).negate().div(d);
        const long = r.y.sub(ey).div(ey.abs().mul(0.62).add(0.012));
        const wide = float(0.35).div(d).add(0.006);
        const streak = exp(dx.mul(dx).div(wide.mul(wide)).negate().sub(long.mul(long))).mul(ground).mul(water).mul(lp.w).mul(float(0.0016).div(d.mul(0.012).add(1)));
        // The pool it stands in.
        const gx = hx.sub(lp.x), gz = hz.sub(lp.z), hh = lp.y.add(0.5);
        const g2 = gx.mul(gx).add(gz.mul(gz)).add(hh.mul(hh));
        const pool = lp.w.mul(hh).div(g2.mul(g2.sqrt())).mul(0.016).mul(ground);
        col.addAssign(lc.mul(E.mul(face.add(halo)).add(streak).add(pool)).mul(smoothstep(0.02, 0.2, l.z)));
      });
    }

    // The tunnel behind: a tube cut off at the two portals. From inside it streams away; once we are out it is a
    // dim glow that shrinks. The ray meets the tube (a circle in cross-section) or the road, whichever is first.
    If(u.tunnel.w.greaterThan(0), () => {
      const ox = p.x.sub(u.tunnel.z), oy = p.y.sub(TUBE_Y);
      const qa = r.x.mul(r.x).add(r.y.mul(r.y)).add(1e-6), qb = ox.mul(r.x).add(oy.mul(r.y)), qc = ox.mul(ox).add(oy.mul(oy)).sub(TUBE_R * TUBE_R);
      const tw = qb.mul(qb).sub(qa.mul(qc)).max(0).sqrt().sub(qb).div(qa).min(600).toVar();
      // Where wall meets road the change is blurred like every other edge in this glass.
      const onRoad = smoothstep(0.86, 1.16, tw.div(reach)).mul(smoothstep(0, 0.01, r.y.negate())).toVar();
      const tt = mix(tw, reach, onRoad).toVar();
      const ty = p.y.add(r.y.mul(tt)), tz = p.z.add(r.z.mul(tt)).toVar();
      // Edges stay about a hundredth of a radian soft at any distance: this is a small wet mirror, not a window.
      const near = u.tunnel.x, far = u.tunnel.y;
      const soft = (z: N): N => float(0.4).add(z.mul(z).mul(0.0026).min(z.mul(0.4)));
      const within = smoothstep(near.sub(soft(near)), near.add(soft(near)), tz).mul(smoothstep(far.sub(soft(far)), far.add(soft(far)), tz).oneMinus());
      const world = tz.sub(u.travelled);
      // A lamp every ten metres, pale panels up to two metres, soot above. Detail drowns with distance.
      const detail = exp(tt.mul(-0.045)).toVar();
      const bay = world.mul(Math.PI / 5).cos().mul(0.24).mul(detail).add(0.72);
      const damp = (texture(grain, vec2(world.mul(0.023), ty.mul(0.09))) as N).bias(3).z.sub(0.5).mul(0.9).mul(detail).add(0.9);
      const tubeWall = mix(float(1), float(0.24), smoothstep(0.7, 2.3, ty)).mul(damp);
      const surface = mix(tubeWall, water.mul(0.3), onRoad).mul(bay).mul(exp(tt.mul(-0.005)));
      // From the mouth, light spills onto the wet road towards us, and a little into the air around it.
      const spill = exp(near.sub(tz).max(0).mul(-0.09)).mul(smoothstep(near.add(1), near.sub(1), tz)).mul(onRoad)
        .mul(exp(hx.sub(u.tunnel.z).mul(hx.sub(u.tunnel.z)).mul(-0.09))).mul(water).mul(0.22);
      const mouth = vec3(u.tunnel.z, 0.9, near.max(1)).sub(p).normalize();
      const off = float(1).sub(dot(r, mouth)).mul(near.mul(near)).div(26);
      const air = exp(off.negate()).mul(0.2).mul(exp(near.mul(-0.008)));
      col.addAssign(vec3(1.9, 0.79, 0.09).mul(surface.mul(within).add(spill).add(air.mul(step(1, near)))).mul(u.tunnel.w));
    });

    // Our own red light: on the road close behind and in the spray the wheels throw up, which billows.
    const billow = (texture(grain, vec2(r.x.mul(0.9).add(0.3), r.y.mul(1.3).sub(u.travelled.mul(0.013)))) as N).z;
    const plume = exp(r.x.mul(r.x).mul(-9)).mul(smoothstep(0.1, -0.12, r.y)).mul(billow.mul(1.5).sub(0.2).max(0));
    const wake = exp(hx.mul(hx).mul(-0.12)).mul(exp(hz.sub(3).max(0).mul(-0.2))).mul(ground).mul(water);
    col.addAssign(vec3(1, 0.022, 0.004).mul(u.redLight).mul(plume.mul(u.spray).mul(1.5).add(wake.mul(1.1)).mul(smoothstep(0.02, -0.38, c.y))));

    // The ghost's headlamps. A lamp is a small disc; the mirror, dipped for the night, shows it soft and twice:
    // the front face of its wedge of glass gives a second, fainter picture a little above the first.
    const tint = vec3(1, 0.84, 0.62);
    for (let i = 0; i < 2; i++) {
      const gp = u.ghostLamp.element(i);
      If(gp.w.greaterThan(0), () => {
        const to = gp.xyz.sub(p).toVar();
        const d2 = dot(to, to).toVar();
        const l = to.div(d2.sqrt()).toVar();
        const E = gp.w.div(d2);
        const dx = r.x.sub(l.x).toVar(), dy = r.y.sub(l.y).toVar();
        const s2 = float(0.0052).div(d2).add(0.0000022).add(door.mul(0.000012)).toVar();
        const near2 = exp(dx.mul(dx).add(dy.mul(dy)).div(s2.mul(-2)));
        const dy2 = dy.sub(0.0105);
        const twin = exp(dx.mul(dx).add(dy2.mul(dy2)).div(s2.mul(-2.6))).mul(0.018).mul(door.oneMinus());
        // Wet rear window: a glow around the lamp and a short vertical smear.
        const veil = float(0.0009).div(dx.mul(dx).add(dy.mul(dy)).add(0.0003))
          .add(exp(dx.mul(dx).div(s2.mul(3).add(0.000012)).negate().sub(dy.abs().mul(26))).mul(0.55));
        // Its beam on the wet road in front of it.
        const wetRoad = exp(dx.mul(dx).mul(-700)).mul(smoothstep(0.002, 0.03, dy.negate())).mul(exp(dy.mul(24))).mul(0.8).mul(water);
        col.addAssign(tint.mul(E).mul(near2.add(twin).div(s2.mul(2 * Math.PI)).mul(0.09).add(veil).add(wetRoad)));
      });
    }

    // The inside mirror looks out through the rear window; around it is the dark cabin.
    const seen = mix(mask(p, r, float(0.004), drops(p, r, door.lessThan(1))).mul(0.87).add(0.03), float(1), door);
    const out = col.mul(seen).toVar();
    // Each bead is a tiny wide-angle lens: dim inside, with one speck of everything that shines behind us.
    const ghostLux = u.ghostLamp.element(0).w.add(u.ghostLamp.element(1).w).div(dot(u.ghostLamp.element(0).xyz, u.ghostLamp.element(0).xyz).add(4));
    const all = u.rearLux.add(tint.mul(ghostLux)).add(vec3(1, 0.022, 0.004).mul(u.redLight.mul(u.spray)).mul(0.6));
    const at = bead.xy.sub(0.5).mul(2).sub(vec2(0.08, 0.42));
    const speck = exp(dot(at, at).mul(-7)).mul(0.5);
    const inBead = bead.z.mul(wetness);
    out.assign(mix(out, out.mul(0.72).add(all.mul(speck.add(0.02)).mul(0.5)), inBead));
    // The ground edge of the glass picks up a thread of light all the way round.
    const edge = smoothstep(0.465, 0.497, max(c.x.abs(), c.y.abs()));
    return out.mul(edge.mul(0.5).oneMinus()).mul(0.8).add(vec3(0.012, 0.0118, 0.012).mul(edge));
  })() as N;

  // 4. The windscreen seen from inside: the dash top mirrored in it, its black border and tinted strip.
  const reflection = new MeshBasicNodeMaterial();
  reflection.name = 'cabin-windscreen-reflection';
  reflection.transparent = true;
  reflection.depthWrite = false;
  reflection.side = DoubleSide;
  // One sheet of glass: no line of sight crosses it twice, so front and back need not be drawn one after the other.
  reflection.forceSinglePass = true;
  // Adds its colour and takes away what `opacity` says: light out of the glass, darkness from the print on it.
  reflection.blending = CustomBlending;
  reflection.blendSrc = OneFactor;
  reflection.blendDst = OneMinusSrcAlphaFactor;
  reflection.opacityNode = Fn(() => {
    const g = uv() as N;
    const b = g.y.mul(WINDSCREEN.height), top = float(WINDSCREEN.height).sub(b);
    const side = g.x.sub(0.5).abs().mul(-2).add(1).mul(mix(float(WINDSCREEN.halfWidthBottom), float(WINDSCREEN.halfWidthTop), g.y));
    // Black border fired onto the glass, then a tinted strip along the top.
    const border = smoothstep(0.022, 0.034, b.min(side)).min(smoothstep(0.012, 0.02, top)).oneMinus();
    const shade = smoothstep(0.1, 0.122, top).oneMinus().mul(0.5);
    // A plain square sticker in the far lower corner, seen from behind.
    const sticker = box(side, 0.045, 0.1, 0.0015).mul(box(b, 0.045, 0.1, 0.0015)).mul(step(0.5, g.x)).mul(0.96);
    return max(border, max(shade, sticker));
  })() as N;
  reflection.colorNode = Fn(() => {
    const p = positionLocal.toVarying() as N;
    const v = u.eye.sub(p).normalize().toVar();
    const n = V(WINDSCREEN.normal);
    const r = reflect(v.negate(), n).toVar();
    // Hit the dash top, a level plane.
    const t = float(DASH_TOP - 0.002).sub(p.y).div(r.y.min(-0.05));
    const q = p.add(r.mul(t)).toVar();
    // Half of the glass mirrors the space above the dash, and that is dark.
    const on = box(q.z, -0.8, -0.42, 0.006).mul(box(q.x, -0.7, 0.7, 0.01)).toVar();
    const light = vec3(0).toVar();
    If(inBlock(select(on.greaterThan(0), float(1), float(0))).greaterThan(0), () => {
      const wear = (texture(grain, q.xz.mul(1.7)) as N).z;
      // Dash top, the slot of the screen vents, and a folded ticket somebody left there.
      const slot = box(q.z, -0.7, -0.682, 0.003).mul(box(q.x.abs(), 0.06, 0.5, 0.004));
      const tk = vec2(q.x.sub(0.4).mul(0.94).add(q.z.add(0.6).mul(0.342)), q.z.add(0.6).mul(0.94).sub(q.x.sub(0.4).mul(0.342)));
      const ticket = box(tk.x, -0.045, 0.045, 0.006).mul(box(tk.y, -0.03, 0.03, 0.006));
      const albedo = mix(float(0.045).mul(wear.add(0.5)), float(0.2).add(wear.mul(0.1)), ticket).mul(slot.mul(0.8).oneMinus());
      const E = u.mistGlow.mul(0.8).add(u.roadGlow.mul(0.12)).toVar();
      for (let i = 0; i < LAMP_SLOTS; i++) {
        const lp = u.lampPos.element(i), lc = u.lampCol.element(i).xyz;
        If(lp.w.greaterThan(0), () => {
          const to = lp.xyz.sub(q).toVar();
          const d2 = dot(to, to).toVar();
          const l = to.div(d2.sqrt()).toVar();
          const lit = on.mul(l.y).greaterThan(0).toVar();
          const wet = drops(q, l, lit);
          If(lit, () => {
            E.addAssign(lc.mul(lp.w.div(d2)).mul(l.y.max(0)).mul(mask(q, l, float(0), wet)));
          });
        });
      }
      const c = dot(v, n).abs();
      const F = float(0.04).add(fifth(c.oneMinus().toVar()).mul(0.96)).mul(1.8);
      light.assign(E.mul(albedo).div(Math.PI).mul(F).mul(on));
    });
    return light;
  })() as N;

  // 5. Placeholder for the glass itself. Hidden until the weather module gives the meshes a real material.
  const glass = new MeshBasicNodeMaterial();
  glass.name = 'cabin-glass-placeholder';
  glass.transparent = true;
  glass.opacity = 0;
  glass.depthWrite = false;

  return { trim, instruments, mirror, reflection, glass };
}

