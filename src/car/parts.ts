/** Things that move, and the glass. All geometry; no materials here. */
import { BufferAttribute, BufferGeometry, Matrix4 } from 'three/webgpu';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Vec3 } from '../core/types';
import { ATLAS, clusterRect, consoleRect, DIAL, dialLampRects, displayRect, GLOW, tapeRect, type Rect } from './atlas';
import { facing, loft, pad, PartBuilder, ringAt, roundedPolygon, roundedRect, tube, turned, type P2, type Ring, type Surf } from './geo';
import { CLUSTER, DOOR_MIRROR, INNER_MIRROR, lerp, SIDE, sideX, smooth, STACK, WHEEL, windscreenPoint, WIPERS } from './layout';
import { apply, DOOR_MIRROR_FRAME, INNER_MIRROR_FRAME, OUT_RUBBER, PLASTIC, RIGHT_MIRROR_FRAME } from './shell';

const LEATHER: Surf = { color: [0.021, 0.02, 0.019], rough: 0.4, grain: 0.8 };

// ---------------------------------------------------------------------------
// Steering wheel. Local frame: +Z towards the driver, +Y up.
// ---------------------------------------------------------------------------

export function buildSteeringWheel(): BufferGeometry {
  const b = new PartBuilder();
  const R = WHEEL.radius;
  const rim: Ring[] = [];
  const n = 120;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    // Thicker where the thumbs rest, at ten to two.
    const grip = Math.exp(-(((Math.abs(Math.atan2(Math.cos(a), Math.sin(a))) - 1.0) / 0.2) ** 2));
    const r = 0.0152 + 0.0012 * grip;
    const ring: Ring = [];
    for (let j = 0; j < 14; j++) {
      const p = (j / 14) * Math.PI * 2;
      // Finger notches on the back of the rim.
      const notch = Math.sin(p) < -0.3 ? 0.0009 * Math.cos(a * 60) : 0;
      const rr = R + (r + notch) * Math.cos(p) * 0.95;
      ring.push([rr * Math.cos(a), rr * Math.sin(a), (r + notch) * Math.sin(p) * 1.08]);
    }
    rim.push(ring);
  }
  b.add(loft(rim, { closedPath: true }), LEATHER, 1.2);
  // Three flat spokes, dished towards the column.
  for (const a of [0.06, Math.PI - 0.06, -Math.PI / 2]) {
    const rings: Ring[] = [];
    for (let i = 0; i <= 14; i++) {
      const t = i / 14;
      const r = lerp(0.04, R - 0.004, t);
      const w = lerp(0.031, 0.0135, smooth(0, 0.75, t)) + 0.009 * smooth(0.86, 1, t);
      const z = -0.034 * (1 - smooth(0.25, 1, t)) - 0.002;
      const th = 0.0075;
      const c = Math.cos(a), s = Math.sin(a);
      rings.push(roundedRect(w, th, 0.0055, 4, 0, 3).map(([u, v]) => [r * c - u * s, r * s + u * c, z + v]));
    }
    b.add(loft(rings), LEATHER, 0.9);
    // Slot pressed into each spoke.
    const m = new Matrix4().makeRotationZ(a).multiply(new Matrix4().makeTranslation(0.103, 0, -0.0135));
    b.add(pad(0.024, 0.0055, 0.0045, 0.002, 0.0012), PLASTIC, 0.8, m);
  }
  // Horn pad: soft rectangle, domed, with a stepped edge.
  const rr = (i: number): P2[] => roundedRect(0.074 - i, 0.05 - i, 0.02 - i * 0.4, 7, 0.004, 5);
  b.add(loft([
    ringAt(rr(0.012), -0.055), ringAt(rr(0.004), -0.045), ringAt(rr(0), -0.032), ringAt(rr(0), -0.022), ringAt(rr(0.0018), -0.0185),
    ringAt(rr(0.005), -0.017), ringAt(rr(0.0065), -0.0185), ringAt(rr(0.008), -0.0165), ringAt(rr(0.014), -0.013), ringAt(rr(0.028), -0.0095), ringAt(rr(0.044), -0.0085),
  ], { capStart: true, capEnd: true }), { ...LEATHER, rough: 0.52, grain: 1 }, 0.7);
  return b.build('steering-wheel');
}

// ---------------------------------------------------------------------------
// Gear lever. Local origin at its pivot, +Y up.
// ---------------------------------------------------------------------------

export function buildLever(): BufferGeometry {
  const b = new PartBuilder();
  // Gaiter: folded cone.
  const folds: Ring[] = [];
  for (let i = 0; i <= 10; i++) {
    const t = i / 10;
    const r = lerp(0.052, 0.012, Math.pow(t, 0.7)) + (i % 2 ? 0.004 : 0) * (1 - t);
    folds.push(roundedRect(r, r * 1.15, r * 0.6, 4, 0, 2).map(([x, z]) => [x, 0.0 + 0.075 * t, z]));
  }
  b.add(loft(folds), { color: [0.018, 0.017, 0.016], rough: 0.62, grain: 1 }, 0.9);
  b.add(tube([[0, 0.06, 0], [0, 0.1, 0.003], [0, 0.148, 0.01]], 0.0055, 10), { color: [0.25, 0.25, 0.25], rough: 0.3, spec: 4 }, 1.2);
  // Knob: squat, slightly waisted.
  const knob = turned([[0.0085, 0], [0.0125, 0.006], [0.0165, 0.018], [0.0205, 0.032], [0.0215, 0.04], [0.02, 0.048], [0.0155, 0.0535], [0.008, 0.056]], 28);
  b.add(knob, LEATHER, 0.9, new Matrix4().makeTranslation(0, 0.138, 0.009).multiply(new Matrix4().makeRotationX(-Math.PI / 2 + 0.12)));
  return b.build('gear-lever');
}

// ---------------------------------------------------------------------------
// Wiper: +X from the pivot along the blade, +Z into the cabin (the glass is at z = 0).
// ---------------------------------------------------------------------------

export function buildWiper(): BufferGeometry {
  const b = new PartBuilder();
  const { inner, outer } = WIPERS[0];
  const mid = (inner + outer) / 2;
  const strip = (x0: number, x1: number, hw: number, z0: number, z1: number, tipTaper = 0.8): void => {
    const rings: Ring[] = [];
    for (let i = 0; i <= 10; i++) {
      const t = i / 10;
      const k = i === 0 || i === 10 ? tipTaper : 1;
      rings.push(roundedRect(hw * k, Math.abs(z1 - z0) / 2, Math.min(hw * k, Math.abs(z1 - z0) / 2) * 0.6, 3, 0, 1)
        .map(([y, z]) => [lerp(x0, x1, t), y, (z0 + z1) / 2 + z]));
    }
    b.add(loft(rings, { capStart: true, capEnd: true }), OUT_RUBBER, 0.7);
  };
  strip(inner, outer, 0.0016, -0.0008, -0.0085);
  strip(inner + 0.004, outer - 0.004, 0.0042, -0.0085, -0.0125);
  // Yokes: one long bow carrying two short ones.
  const bow = (x0: number, x1: number, h0: number, h1: number, hw: number): void => {
    const rings: Ring[] = [];
    for (let i = 0; i <= 16; i++) {
      const t = i / 16;
      const z = -lerp(h0, h1, Math.sin(t * Math.PI) ** 0.8);
      const w = hw * lerp(0.65, 1, Math.sin(t * Math.PI));
      rings.push(roundedRect(w, 0.0024, 0.0014, 3, 0, 1).map(([y, zz]) => [lerp(x0, x1, t), y, z + zz]));
    }
    b.add(loft(rings, { capStart: true, capEnd: true }), OUT_RUBBER, 0.8);
  };
  bow(mid - 0.115, mid + 0.115, 0.017, 0.031, 0.0052);
  bow(mid - 0.2, mid - 0.045, 0.011, 0.0195, 0.0044);
  bow(mid + 0.045, mid + 0.2, 0.011, 0.0195, 0.0044);
  // Arm: stout at the pivot, thin and slightly offset at the blade.
  const arm: Ring[] = [];
  for (let i = 0; i <= 14; i++) {
    const t = i / 14;
    const x = lerp(-0.01, mid + 0.012, t);
    const y = lerp(-0.026, 0.0, smooth(0.0, 0.95, t));
    const w = t < 0.32 ? lerp(0.0105, 0.0085, t / 0.32) : lerp(0.0062, 0.0036, (t - 0.32) / 0.68);
    const z = -lerp(0.02, 0.036, smooth(0, 0.6, t));
    arm.push(roundedRect(w, t < 0.32 ? 0.0065 : 0.003, 0.0026, 3, 0, 1).map(([yy, zz]) => [x, y + yy, z + zz]));
  }
  b.add(loft(arm, { capStart: true, capEnd: true }), OUT_RUBBER, 0.7);
  b.add(pad(0.011, 0.0065, 0.002, 0.012, 0.002), OUT_RUBBER, 0.7, new Matrix4().makeTranslation(mid, 0, -0.026));
  b.add(turned([[0.014, -0.034], [0.014, -0.022], [0.011, -0.012], [0.004, -0.01]], 16), OUT_RUBBER, 0.8, new Matrix4().makeTranslation(-0.004, -0.026, 0));
  return b.build('wiper');
}

// ---------------------------------------------------------------------------
// The hanging thing: a crane folded from an old road map, on a thread with one
// wooden bead. Local origin at the knot, hanging along -Y.
// ---------------------------------------------------------------------------

export function buildCrane(threadLength: number): BufferGeometry {
  const b = new PartBuilder();
  const y0 = -threadLength;
  const k = 0.0108; // one model unit
  const V = (x: number, y: number, z: number): Vec3 => [x * k, y0 + (y - 1.35) * k, z * k];
  const tris: [Vec3, Vec3, Vec3][] = [];
  const top = V(0, 1.35, 0), keel = V(0, -1.15, 0);
  const nb = V(-1.25, 0.1, 0), tb = V(1.25, 0.1, 0);
  const neck = V(-3.3, 3.3, 0), beak = V(-4.35, 2.55, 0), tail = V(3.9, 3.35, 0);
  for (const s of [-1, 1]) {
    const f = V(-1.05, 0.55, s * 0.32), r = V(1.05, 0.55, s * 0.32), side = V(0, 0.15, s * 0.62);
    // Body: a hump on top, a keel below.
    tris.push([top, f, side], [top, side, r], [keel, nb, side], [keel, side, tb], [nb, f, side], [tb, side, r], [top, f, nb], [top, r, tb]);
    // Neck and tail are folded double: narrow wedges.
    tris.push([nb, neck, V(-0.45, 0.95, s * 0.3)], [nb, neck, V(-1.15, -0.55, s * 0.14)], [neck, beak, V(-3.02, 2.72, s * 0.17)], [neck, V(-3.0, 2.7, s * 0.17), V(-0.45, 0.95, s * 0.3)]);
    tris.push([tb, tail, V(0.45, 0.95, s * 0.28)], [tb, tail, V(1.15, -0.55, s * 0.14)]);
    // Wings, creased along the middle and curling at the tip.
    const m1 = V(-0.05, 1.15, s * 2.3), tip = V(-0.55, 1.75, s * 4.9), lead = V(-1.55, 0.8, s * 2.1), trail = V(1.35, 0.5, s * 2.1);
    tris.push([f, side, m1], [f, m1, lead], [side, r, trail], [side, trail, m1], [lead, m1, tip], [m1, trail, tip]);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(tris.flat(2)), 3));
  g.setIndex(tris.flatMap((_, i) => [i * 3, i * 3 + 1, i * 3 + 2]));
  b.add(g, { color: [0.36, 0.32, 0.25], rough: 0.85, grain: 0.35, spec: 0.5 }, 0.05);
  b.add(tube([[0, 0, 0], [0, y0 * 0.5, 0.0003], [0, y0, 0]], 0.0006, 5), { color: [0.12, 0.03, 0.025], rough: 0.9 }, 1.5);
  b.add(turned([[0.0014, -0.006], [0.0048, -0.0038], [0.006, 0], [0.0048, 0.0038], [0.0014, 0.006]], 18), { color: [0.17, 0.075, 0.03], rough: 0.4 }, 1.2,
    new Matrix4().makeTranslation(0, y0 + 0.012, 0).multiply(new Matrix4().makeRotationX(Math.PI / 2)));
  // Loop over the mirror stalk.
  b.add(tube([[0, 0, 0], [0.004, 0.012, -0.004], [0.007, 0.026, -0.01]], 0.0006, 5), { color: [0.12, 0.03, 0.025], rough: 0.9 }, 1.5);
  b.add(tube([[0, 0, 0], [-0.004, 0.012, -0.004], [-0.007, 0.026, -0.01]], 0.0006, 5), { color: [0.12, 0.03, 0.025], rough: 0.9 }, 1.5);
  return b.build('paper-crane');
}

// ---------------------------------------------------------------------------
// Lit surfaces. Attributes: position, normal, uv (atlas), glow (index into the gains array)
// ---------------------------------------------------------------------------

function litOutline(outline: readonly P2[], hw: number, hh: number, z: number, rect: Rect, glow: number, m: Matrix4): BufferGeometry {
  const g = loft([outline.map(([x, y]): Vec3 => [x, y, z])], {});
  const n = outline.length;
  const pos = new Float32Array((n + 1) * 3), uv = new Float32Array((n + 1) * 2), nor = new Float32Array((n + 1) * 3), gl = new Float32Array((n + 1) * 1).fill(glow);
  const o = apply(m, [0, 0, 0]), nz = apply(m, [0, 0, 1]);
  const put = (i: number, x: number, y: number): void => {
    pos.set(apply(m, [x, y, z]), i * 3);
    nor.set([nz[0] - o[0], nz[1] - o[1], nz[2] - o[2]], i * 3);
    uv.set([(rect.x + ((x + hw) / (2 * hw)) * rect.w) / ATLAS.width, 1 - (rect.y + ((hh - y) / (2 * hh)) * rect.h) / ATLAS.height], i * 2);
  };
  put(0, 0, 0);
  outline.forEach(([x, y], i) => put(i + 1, x, y));
  const idx: number[] = [];
  for (let i = 0; i < n; i++) idx.push(0, i + 1, ((i + 1) % n) + 1);
  g.setAttribute('position', new BufferAttribute(pos, 3));
  g.setAttribute('normal', new BufferAttribute(nor, 3));
  g.setAttribute('uv', new BufferAttribute(uv, 2));
  g.setAttribute('glow', new BufferAttribute(gl, 1));
  g.setIndex(idx);
  return g;
}

export const CLUSTER_FRAME = facing(CLUSTER.centre, 0, CLUSTER.tilt);
export const STACK_FRAME = facing(STACK.centre, STACK.yaw, STACK.tilt);

const rectOutline = (hw: number, hh: number): P2[] => [[hw, hh], [-hw, hh], [-hw, -hh], [hw, -hh]];

export function buildInstruments(): BufferGeometry {
  const parts: BufferGeometry[] = [];
  const { halfWidth: hw, halfHeight: hh } = CLUSTER;
  parts.push(litOutline(roundedRect(hw, hh, 0.017, 6), hw, hh, 0, clusterRect, GLOW.dials, CLUSTER_FRAME));
  dialLampRects.forEach((l, i) => {
    const m = CLUSTER_FRAME.clone().multiply(new Matrix4().makeTranslation(l.at[0], l.at[1], 0.0006));
    parts.push(litOutline(rectOutline(l.half, l.half), l.half, l.half, 0, l.rect, GLOW.firstLamp + i, m));
  });
  parts.push(litOutline(roundedRect(STACK.halfWidth, STACK.halfHeight, 0.008, 4), STACK.halfWidth, STACK.halfHeight, 0.005, consoleRect, GLOW.console, STACK_FRAME));
  const d = displayRect;
  parts.push(litOutline(rectOutline(d.half[0], d.half[1]), d.half[0], d.half[1], 0, d.rect, GLOW.display, STACK_FRAME.clone().multiply(new Matrix4().makeTranslation(d.at[0], d.at[1], 0.0058))));
  const n = tapeRect;
  parts.push(litOutline(rectOutline(n.half[0], n.half[1]), n.half[0], n.half[1], 0, n.rect, GLOW.tape, STACK_FRAME.clone().multiply(new Matrix4().makeTranslation(n.at[0], n.at[1], 0.0063))));
  const g = mergeGeometries(parts, false);
  g.name = 'instruments';
  return g;
}

/** Needle in the dial plane pointing up (+Y), origin at its axle. */
export function buildNeedle(length: number, tailLength: number, width: number, hub: number): BufferGeometry {
  const pos: number[] = [], nor: number[] = [], uv: number[] = [], glow: number[] = [], idx: number[] = [];
  const v = (x: number, y: number, z: number, nx: number, ny: number, nz: number, u: P2): number => {
    pos.push(x, y, z);
    nor.push(nx, ny, nz);
    uv.push(u[0], u[1]);
    glow.push(GLOW.needle);
    return pos.length / 3 - 1;
  };
  // Blade: two facets meeting on a ridge, the tail unlit.
  const N = ATLAS.needleUV, B = ATLAS.blackUV;
  const blade = (y0: number, y1: number, w0: number, w1: number, u: P2): void => {
    const z = 0.0052;
    for (const s of [-1, 1]) {
      const a = v(0, y0, z + 0.0006, s * 0.3, 0, 0.95, u), b = v(s * w0, y0, z, s * 0.3, 0, 0.95, u);
      const c = v(0, y1, z + 0.0004, s * 0.3, 0, 0.95, u), d = v(s * w1, y1, z, s * 0.3, 0, 0.95, u);
      if (s > 0) idx.push(a, b, d, a, d, c);
      else idx.push(a, d, b, a, c, d);
    }
  };
  blade(hub * 0.8, length, width, width * 0.42, N);
  blade(-tailLength, -hub * 0.6, width * 1.5, width * 1.3, B);
  // Hub cap.
  const sides = 28;
  const ring = (r: number, z: number, nzv: number): number => {
    const s = pos.length / 3;
    for (let j = 0; j < sides; j++) {
      const a = (j / sides) * Math.PI * 2;
      const q = Math.sqrt(1 - nzv * nzv);
      v(r * Math.cos(a), r * Math.sin(a), z, q * Math.cos(a), q * Math.sin(a), nzv, B);
    }
    return s;
  };
  const r0 = ring(hub, 0.0005, 0.05), r1 = ring(hub, 0.0065, 0.35), r2 = ring(hub * 0.82, 0.0078, 0.9);
  const c = v(0, 0, 0.0081, 0, 0, 1, B);
  for (let j = 0; j < sides; j++) {
    const k = (j + 1) % sides;
    idx.push(r0 + j, r0 + k, r1 + k, r0 + j, r1 + k, r1 + j, r1 + j, r1 + k, r2 + k, r1 + j, r2 + k, r2 + j, r2 + j, r2 + k, c);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nor), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
  g.setAttribute('glow', new BufferAttribute(new Float32Array(glow), 1));
  g.setIndex(idx);
  g.name = 'needle';
  return g;
}

export { DIAL };

// ---------------------------------------------------------------------------
// Mirror glass: one mesh for all three. uv 0..1 per mirror; `which` 0 inside, 1 door.
// ---------------------------------------------------------------------------

export function buildMirrorGlass(): BufferGeometry {
  const one = (hw: number, hh: number, r: number, crown: number, m: Matrix4, which: number): BufferGeometry => {
    const outline = roundedRect(hw, hh, r, 6, crown, 6);
    const g = litOutline(outline, hw, hh, 0.0008, { x: 0, y: 0, w: ATLAS.width, h: ATLAS.height }, which, m);
    g.setAttribute('which', g.getAttribute('glow'));
    g.deleteAttribute('glow');
    return g;
  };
  const g = mergeGeometries([
    one(INNER_MIRROR.halfWidth, INNER_MIRROR.halfHeight, 0.017, 0.003, INNER_MIRROR_FRAME, 0),
    one(DOOR_MIRROR.halfWidth, DOOR_MIRROR.halfHeight, 0.026, 0.002, DOOR_MIRROR_FRAME, 1),
    one(DOOR_MIRROR.halfWidth, DOOR_MIRROR.halfHeight, 0.026, 0.002, RIGHT_MIRROR_FRAME, 1),
  ], false);
  g.name = 'mirror-glass';
  return g;
}

// ---------------------------------------------------------------------------
// Glass
// ---------------------------------------------------------------------------

function grid(nu: number, nv: number, at: (u: number, v: number) => Vec3, name: string): BufferGeometry {
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
    pos.push(...at(i / nu, j / nv));
    uv.push(i / nu, j / nv);
  }
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const a = j * (nu + 1) + i;
    idx.push(a, a + 1, a + nu + 2, a, a + nu + 2, a + nu + 1);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  g.name = name;
  return g;
}

/** uv: u 0 left .. 1 right, v 0 bottom .. 1 top, as the driver sees it. Faces the cabin. */
export const buildWindscreen = (): BufferGeometry => grid(32, 16, (u, v) => windscreenPoint(u * 2 - 1, v, [0, 0, 0]), 'windscreen');

/** uv: u 0 front .. 1 rear, v 0 bottom .. 1 top. side -1 left, +1 right. Front door only. */
export const buildSideGlass = (side: -1 | 1): BufferGeometry =>
  grid(12, 10, (u, v) => {
    const y = lerp(SIDE.y0, SIDE.y1, v);
    return [side * sideX(y), y, lerp(lerp(SIDE.front[0], SIDE.front[1], v), lerp(SIDE.bPillar[0], SIDE.bPillar[1], v), u)];
  }, side < 0 ? 'side-glass-left' : 'side-glass-right');

export { roundedPolygon };
