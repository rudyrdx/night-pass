/**
 * Everything that never moves relative to the body: dash, binnacle, pillars,
 * roof, doors, seats, console, mirror housings, bonnet. One geometry.
 */
import { Matrix4, type BufferGeometry } from 'three/webgpu';
import type { Vec3 } from '../core/types';
import {
  add3, facing, frameOnSurface, loft, norm, pad, PartBuilder, ringAt, roundedPolygon, roundedRect, sub, tube, turned,
  type P2, type Ring, type Surf,
} from './geo';
import {
  CLUSTER, DASH_TOP, DOOR_MIRROR, DRIVER_EYE, glassS, glassT, INNER_MIRROR, lerp, LEVER, REAR, SIDE, sideX, smooth, STACK, STACK_ROWS, WHEEL,
  WINDSCREEN, windscreenPoint,
} from './layout';

export const VINYL: Surf = { color: [0.03, 0.029, 0.028], rough: 0.5, grain: 1 };
export const TRIM: Surf = { color: [0.036, 0.033, 0.03], rough: 0.62, grain: 0.7 };
export const DOOR: Surf = { color: [0.04, 0.035, 0.031], rough: 0.58, grain: 0.9 };
export const HEADLINER: Surf = { color: [0.022, 0.02, 0.018], rough: 0.95, grain: 0.5, spec: 0.3 };
export const RUBBER: Surf = { color: [0.012, 0.012, 0.012], rough: 0.55, grain: 0.2 };
export const PLASTIC: Surf = { color: [0.02, 0.02, 0.02], rough: 0.36, grain: 0.35 };
export const FABRIC: Surf = { color: [0.06, 0.052, 0.046], rough: 0.95, grain: 0.8, spec: 0.3 };
export const PAINT: Surf = { color: [0.012, 0.02, 0.022], rough: 0.14, grain: 0, outside: true, spec: 1.3 };
export const OUT_RUBBER: Surf = { color: [0.012, 0.012, 0.012], rough: 0.4, grain: 0.1, outside: true };

const CABIN_CENTRE: Vec3 = [0, 0.42, 0.25];

// ---------------------------------------------------------------------------
// Mirrors: orientation from what the driver must see in them
// ---------------------------------------------------------------------------

/** The camera module holds the head 2 cm above DRIVER_EYE; the mirrors are set for that. */
const CAMERA_EYE: Vec3 = [DRIVER_EYE[0], DRIVER_EYE[1] + 0.02, DRIVER_EYE[2]];

/** Unit normal of a mirror at `centre` that shows the driver the direction `out`. */
export function mirrorNormal(centre: Vec3, out: Vec3): Vec3 {
  return norm(add3(norm(sub(CAMERA_EYE, centre)), norm(out)));
}

/** Local frame of a mirror: +Z is its normal. */
export function mirrorFrame(centre: Vec3, out: Vec3, roll = 0): Matrix4 {
  const n = mirrorNormal(centre, out);
  const yaw = Math.atan2(n[0], n[2]);
  const tilt = Math.asin(n[1]);
  return facing(centre, yaw, tilt, roll);
}

export const INNER_MIRROR_FRAME = mirrorFrame(INNER_MIRROR.centre, [0, -0.012, 1], -0.035);
export const DOOR_MIRROR_FRAME = mirrorFrame(DOOR_MIRROR.centre, [-0.1, -0.03, 1]);
export const RIGHT_MIRROR_CENTRE: Vec3 = [-DOOR_MIRROR.centre[0], DOOR_MIRROR.centre[1], DOOR_MIRROR.centre[2]];
export const RIGHT_MIRROR_FRAME = mirrorFrame(RIGHT_MIRROR_CENTRE, [0.12, -0.03, 1]);

// ---------------------------------------------------------------------------

export function buildShell(): BufferGeometry {
  const b = new PartBuilder();
  dash(b);
  binnacle(b);
  column(b);
  stack(b);
  tunnel(b);
  windowFrames(b);
  roof(b);
  visors(b);
  doors(b);
  seats(b);
  mirrors(b);
  bonnet(b);
  return b.build('cabin-shell');
}

/** z and y offsets of the dash top along the car's width. */
const dashShift = (x: number): { z: number; y: number } => {
  const e = smooth(0.46, 0.74, Math.abs(x));
  return { z: -0.055 * e, y: -0.012 * e + 0.004 * smooth(0.1, 0.4, x) };
};

/** The brow of the dash, towards the driver. The light mask in materials.ts uses the same line. */
const BROW = 0.045;

function dash(b: PartBuilder): void {
  const rings: Ring[] = [];
  // Behind the binnacle and the centre stack the dash is cut away. The cut edges are hidden inside those parts.
  const cuts: { x: number; hw: number; z: number; top?: boolean }[] = [
    { x: CLUSTER.centre[0], hw: 0.18, z: -0.66 },
    { x: STACK.centre[0] - 0.012, hw: 0.108, z: -0.6, top: true },
  ];
  const xs: number[] = [];
  for (let i = 0; i <= 40; i++) xs.push(lerp(-0.735, 0.735, i / 40));
  for (const c of cuts) xs.push(c.x - c.hw - 0.0015, c.x - c.hw, c.x + c.hw, c.x + c.hw + 0.0015);
  xs.sort((p, q) => p - q);
  for (const x of xs) {
    const s = dashShift(x);
    const bow = 0.1 * (x / 0.68) ** 2;
    // Passenger side: a deep shelf under the brow. It closes up behind the binnacle and the centre stack.
    const shelf = 0.075 * smooth(0.2, 0.25, x) * (1 - smooth(0.62, 0.68, x));
    const k = BROW;
    const p: P2[] = [
      [-0.9 + bow, 0.33],
      [-0.835 + bow, 0.43],
      [-0.8 + bow, 0.4475],
      [-0.72 + bow * 0.7, 0.4505],
      [-0.62 + bow * 0.3, 0.4565],
      [-0.52, 0.4605],
      [-0.488 + k, 0.4605],
      [-0.47 + k, 0.4575],
      [-0.458 + k, 0.45],
      [-0.4515 + k, 0.438],
      [-0.45 + k, 0.42],
      [-0.452 + k, 0.395],
      [-0.457 + k, 0.388],
      [-0.466 + k - shelf, 0.383],
      [-0.468 + k - shelf, 0.33],
      [-0.458 + k - shelf * 0.5, 0.318],
      [-0.446 + k, 0.313],
      [-0.436 + k, 0.304],
      [-0.433 + k, 0.29],
      [-0.436 + k, 0.2],
      [-0.45 + k, 0.13],
      [-0.49 + k, 0.08],
      [-0.62, 0.03],
      [-0.85, 0.02],
    ];
    const cut = cuts.find((c) => Math.abs(x - c.x) <= c.hw + 1e-6);
    // Under the centre stack's upper edge the top runs on until it meets it.
    const limit = (y: number): number => (!cut || y < 0.285 ? 1 : cut.top && y > 0.456 ? -0.452 + 0.24 * (x - STACK.centre[0]) : cut.z);
    // The profile is drawn for a top at 0.4605; bring it to the height the framing asks for.
    const low = (y: number): number => y - (0.4605 - DASH_TOP) * smooth(0.2, 0.38, y);
    rings.push(p.map(([z, y]) => [x, low(y) + s.y, Math.min(z + s.z, limit(y))]));
  }
  b.add(loft(rings, { closedRing: false }), VINYL, 0.7);
  // Scuttle: closes the gap between the dash, the glass and the bonnet.
  const sc: Ring[] = [];
  for (let i = 0; i <= 24; i++) {
    const s = lerp(-1.08, 1.08, i / 24);
    const p = windscreenPoint(s, 0, [0, 0, 0]);
    sc.push([
      [p[0], 0.3, p[2] + 0.04],
      [p[0], p[1] - 0.012, p[2] + 0.014],
      [p[0], p[1] + 0.0015, p[2] - 0.002],
      [p[0], p[1] - 0.006, p[2] - 0.02],
      [p[0], p[1] - 0.02, p[2] - 0.075],
      [p[0], p[1] - 0.05, p[2] - 0.13],
      [p[0], 0.3, p[2] - 0.14],
    ]);
  }
  b.add(loft(sc, { closedRing: false }), OUT_RUBBER, 0.6);
  // Side air vents, one near each door: a rounded surround and four slats.
  for (const side of [-1, 1] as const) {
    const m = facing([side * 0.64, 0.366, -0.424], side * -0.12, 0.05);
    vent(b, m, 0.042, 0.022, 4);
  }
  // Grab rail over the passenger shelf.
  const rail: Vec3[] = [];
  for (let i = 0; i <= 16; i++) {
    const t = i / 16;
    const u = Math.min(1, Math.min(t, 1 - t) * 7);
    rail.push([lerp(0.29, 0.59, t), 0.318, -0.425 + 0.028 * Math.sin((u * Math.PI) / 2)]);
  }
  b.add(tube(rail, 0.0085, 10), PLASTIC, 1.2);
}

function vent(b: PartBuilder, m: Matrix4, hw: number, hh: number, slats: number, depth = 0.03): void {
  const r = 0.006;
  const rings: Ring[] = [
    ringAt(roundedRect(hw + 0.007, hh + 0.007, r + 0.004), -Math.min(0.012, depth + 0.004)),
    ringAt(roundedRect(hw + 0.006, hh + 0.006, r + 0.004), 0.002),
    ringAt(roundedRect(hw + 0.003, hh + 0.003, r + 0.002), 0.0045),
    ringAt(roundedRect(hw, hh, r), 0.002),
    ringAt(roundedRect(hw - 0.001, hh - 0.001, r), -depth),
  ];
  b.add(loft(rings, { capEnd: true }), { ...PLASTIC, color: [0.01, 0.01, 0.01], rough: 0.5 }, 0.7, m);
  const reach = Math.min(1, depth / 0.02);
  for (let i = 0; i < slats; i++) {
    const y = lerp(-hh, hh, (i + 0.5) / slats);
    const s = new Matrix4().makeTranslation(0, y, -0.005).multiply(new Matrix4().makeRotationX(0.45));
    b.add(loft([
      ringAt(roundedRect(hw, 0.0022, 0.002, 2, 0, 2), -0.008 * reach),
      ringAt(roundedRect(hw, 0.0022, 0.002, 2, 0, 2), 0.005),
      ringAt(roundedRect(hw, 0.0008, 0.0007, 2, 0, 2), 0.0065),
    ], { capEnd: true }), PLASTIC, 0.7, m.clone().multiply(s));
  }
  // Thumb tab in the middle slat.
  b.add(pad(0.005, 0.0045, 0.002, 0.012, 0.0015), PLASTIC, 0.6, m.clone().multiply(new Matrix4().makeTranslation(0, 0, 0.003)));
}

function binnacle(b: PartBuilder): void {
  // Closed outlines from the dash back to the lip, over the lip, and in to the dial plate.
  const cx = CLUSTER.centre[0];
  const ring = (hw: number, y0: number, y1: number, r: number, z: number, lean: number, crown: number): Ring =>
    roundedRect(hw, (y1 - y0) / 2, r, 6, crown, 8).map(([x, y]) => {
      const yy = (y0 + y1) / 2 + y;
      return [cx + x, yy, z + lean * (yy - y1)];
    });
  const outer: Ring[] = [
    ring(0.235, 0.276, 0.419, 0.05, -0.695, 0, 0.0),
    ring(0.222, 0.276, 0.454, 0.05, -0.6, 0.04, 0.006),
    ring(0.21, 0.278, 0.478, 0.046, -0.505, 0.12, 0.012),
    ring(0.205, 0.28, 0.4865, 0.042, -0.43, 0.2, 0.014),
    ring(0.203, 0.281, 0.4865, 0.041, -0.408, 0.22, 0.014),
    ring(0.2, 0.284, 0.4835, 0.039, -0.3985, 0.22, 0.014),
    ring(0.196, 0.288, 0.4785, 0.036, -0.3955, 0.22, 0.014),
    ring(0.192, 0.292, 0.4735, 0.033, -0.3985, 0.22, 0.013),
    ring(0.19, 0.294, 0.47, 0.031, -0.405, 0.22, 0.012),
  ];
  b.add(loft(outer), VINYL, 0.75);
  // Inside of the hood, dark and matt, down to the plate.
  const plate = facing(CLUSTER.centre, 0, CLUSTER.tilt);
  const inner: Ring[] = [
    ring(0.19, 0.294, 0.47, 0.031, -0.405, 0.22, 0.012),
    ring(0.185, 0.299, 0.455, 0.027, -0.435, 0.26, 0.01),
    roundedRect(CLUSTER.halfWidth + 0.004, CLUSTER.halfHeight + 0.004, 0.02, 6, 0, 8).map(([x, y]) => {
      const v: Vec3 = [x, y, 0.004];
      return apply(plate, v);
    }),
    roundedRect(CLUSTER.halfWidth - 0.002, CLUSTER.halfHeight - 0.002, 0.016, 6, 0, 8).map(([x, y]) => apply(plate, [x, y, 0.002])),
    roundedRect(CLUSTER.halfWidth - 0.003, CLUSTER.halfHeight - 0.003, 0.016, 6, 0, 8).map(([x, y]) => apply(plate, [x, y, -0.004])),
  ];
  b.add(loft(inner), { color: [0.016, 0.0155, 0.015], rough: 0.7, grain: 0.6 }, 0.7);
  // Dial bezels: thin turned rings standing off the plate.
  for (const x of [-0.098, 0.098]) {
    b.add(turnedRing(0.0585, 0.0035, 0.0065), PLASTIC, 0.5, plate.clone().multiply(new Matrix4().makeTranslation(x, 0.008, 0)));
  }
}

function turnedRing(r: number, w: number, h: number): BufferGeometry {
  const prof: P2[] = [[r + w, 0], [r + w, h * 0.7], [r + w * 0.7, h], [r + w * 0.25, h], [r, h * 0.7], [r - 0.001, 0]];
  const sides = 72;
  const rings: Ring[] = prof.map(([rr, z]) => {
    const ring: Ring = [];
    for (let j = 0; j < sides; j++) ring.push([rr * Math.cos((j / sides) * 2 * Math.PI), rr * Math.sin((j / sides) * 2 * Math.PI), z]);
    return ring;
  });
  return loft(rings);
}

export const apply = (m: Matrix4, v: Vec3): Vec3 => {
  const e = m.elements;
  return [
    e[0]! * v[0] + e[4]! * v[1] + e[8]! * v[2] + e[12]!,
    e[1]! * v[0] + e[5]! * v[1] + e[9]! * v[2] + e[13]!,
    e[2]! * v[0] + e[6]! * v[1] + e[10]! * v[2] + e[14]!,
  ];
};

function column(b: PartBuilder): void {
  const m = facing(WHEEL.centre, 0, WHEEL.tilt);
  const shroud: Ring[] = [
    ringAt(roundedRect(0.05, 0.048, 0.022, 5, 0.006), -0.24, 0, -0.008),
    ringAt(roundedRect(0.052, 0.05, 0.022, 5, 0.006), -0.12, 0, -0.008),
    ringAt(roundedRect(0.048, 0.045, 0.02, 5, 0.005), -0.062, 0, -0.006),
    ringAt(roundedRect(0.042, 0.039, 0.018, 5, 0.004), -0.055, 0, -0.006),
  ];
  b.add(loft(shroud, { capEnd: true }), PLASTIC, 0.6, m);
  // Stalks: indicators on the left, wipers on the right. Flattened paddles, tips swept towards the driver.
  for (const side of [-1, 1] as const) {
    const path: Vec3[] = [];
    for (let i = 0; i <= 12; i++) {
      const t = i / 12;
      path.push([side * (0.035 + 0.125 * t), 0.012 + 0.03 * t * t, -0.082 + 0.03 * t * t]);
    }
    b.add(tube(path, (t) => (t < 0.06 ? 0.007 : t > 0.97 ? 0.005 : lerp(0.0048, 0.0085, smooth(0.35, 0.75, t))), 10, 0.62), PLASTIC, 1.2, m);
  }
  // Ignition lock.
  b.add(turned([[0.014, -0.03], [0.014, 0.004], [0.012, 0.006], [0.006, 0.006]], 18), PLASTIC, 0.6, m.clone().multiply(facing([0.052, -0.028, -0.09], 1.2, 0)));
}

/** Centre stack: cassette deck on top, where it can be seen while driving, then the switch row and the heater slides. */
function stack(b: PartBuilder): void {
  const m = facing(STACK.centre, STACK.yaw, STACK.tilt);
  const { halfWidth: hw, halfHeight: hh } = STACK;
  const o = (inset: number, z: number): Ring => ringAt(roundedRect(hw + 0.014 - inset, hh + 0.012 - inset, 0.016 - inset * 0.5, 5, 0, 6), z);
  b.add(loft([o(-0.012, -0.16), o(-0.004, -0.04), o(0, -0.004), o(0.0015, 0.0025), o(0.005, 0.0045), o(0.01, 0.0035)], { capEnd: true }), VINYL, 0.6, m);
  // Raised surrounds around the switch row, the radio and the heater panel.
  const surround = (cx: number, cy: number, w: number, h: number, r: number): void => {
    const rr = (i: number, z: number): Ring => ringAt(roundedRect(w - i, h - i, Math.max(0.0008, r - i), 3, 0, 2), z, cx, cy);
    b.add(loft([rr(-0.0035, 0.002), rr(-0.003, 0.0072), rr(-0.0015, 0.0085), rr(0, 0.0072), rr(0.0004, 0.002)]), PLASTIC, 0.6, m);
  };
  surround(0, STACK_ROWS.deck, 0.112, 0.0285, 0.004);
  surround(0, STACK_ROWS.switches, 0.112, 0.0145, 0.004);
  surround(0, -0.051, 0.112, 0.043, 0.006);
  // Dividers between the switches.
  for (let i = 1; i < 6; i++) {
    b.add(pad(0.0008, 0.0145, 0.0004, 0.004, 0.0004), PLASTIC, 0.6, m.clone().multiply(new Matrix4().makeTranslation(lerp(-0.112, 0.112, i / 6), STACK_ROWS.switches, 0.0078)));
  }
  // Radio knobs and heater slider tabs.
  for (const x of [-0.097, 0.097]) {
    b.add(turned([[0.0105, 0], [0.0105, 0.012], [0.0098, 0.014], [0.0085, 0.0146], [0.004, 0.0142]], 26), PLASTIC, 0.5, m.clone().multiply(new Matrix4().makeTranslation(x, STACK_ROWS.deck, 0.004)));
  }
  const tabs: [number, number][] = [[-0.028, -0.029], [0.044, -0.051], [0.012, -0.073]];
  for (const [x, y] of tabs) b.add(pad(0.0045, 0.0062, 0.0015, 0.01, 0.0014), PLASTIC, 0.6, m.clone().multiply(new Matrix4().makeTranslation(x, y, 0.0135)));
}

function tunnel(b: PartBuilder): void {
  const rings: Ring[] = [];
  const zs = [-0.56, -0.42, -0.355, -0.27, -0.2, -0.05, 0.1, 0.2, 0.26, 0.42, 0.6];
  const top = [0.13, 0.12, 0.085, 0.03, 0.012, 0.004, 0.004, 0.02, 0.07, 0.085, 0.08];
  zs.forEach((z, i) => {
    const y = top[i]!;
    const w = z < -0.34 ? 0.115 : 0.095;
    rings.push([
      [0.03 - w - 0.02, -0.34, z],
      [0.03 - w - 0.004, y - 0.03, z],
      [0.03 - w, y - 0.012, z],
      [0.03 - w + 0.012, y, z],
      [0.03, y + 0.002, z],
      [0.03 + w - 0.012, y, z],
      [0.03 + w, y - 0.012, z],
      [0.03 + w + 0.004, y - 0.03, z],
      [0.03 + w + 0.02, -0.34, z],
    ]);
  });
  b.add(loft(rings, { closedRing: false }), VINYL, 0.6);
  // Handbrake.
  const path: Vec3[] = [[0.075, 0.03, 0.16], [0.075, 0.05, 0.08], [0.075, 0.075, -0.02], [0.075, 0.085, -0.06]];
  b.add(tube(path, (t) => (t < 0.45 ? 0.008 : 0.013), 12), PLASTIC, 1.1);
  // Floor and bulkhead, so that no road shows through.
  b.add(loft([
    [[-0.8, 0.3, -0.98], [-0.8, -0.2, -0.95], [-0.8, -0.33, -0.7], [-0.8, -0.34, 1.6]],
    [[0.8, 0.3, -0.98], [0.8, -0.2, -0.95], [0.8, -0.33, -0.7], [0.8, -0.34, 1.6]],
  ], { closedRing: false }), { color: [0.01, 0.01, 0.01], rough: 1, grain: 0.5, spec: 0.1 }, 0.5);
}

// ---------------------------------------------------------------------------
// Glass surrounds
// ---------------------------------------------------------------------------

function windowFrames(b: PartBuilder): void {
  // Windscreen: outline in glass metres, corners rounded as the rubber seal makes them.
  const W = WINDSCREEN;
  const outline = roundedPolygon(
    [[-W.halfWidthBottom, 0], [W.halfWidthBottom, 0], [W.halfWidthTop, W.height], [-W.halfWidthTop, W.height]],
    [0.05, 0.05, 0.075, 0.075], 8, 0.06,
  );
  const onGlass = (p: P2): Vec3 => windscreenPoint(glassS(p[0], p[1]), glassT(p[1]), [0, 0, 0]);
  b.add(frameOnSurface(outline, onGlass, CABIN_CENTRE, (_ox, oy) => {
    const up = Math.max(0, oy), down = Math.max(0, -oy);
    const w = 0.04 + 0.03 * up - 0.024 * down;
    return [
      [-0.012, -0.002], [-0.012, 0.0035], [-0.009, 0.005], [-0.004, 0.0055], [-0.001, 0.004],
      [0.0, 0.013], [0.004, 0.019], [0.012, 0.0235], [w * 0.5, 0.027], [w * 0.8, 0.026], [w, 0.018], [w + 0.012, -0.004], [w + 0.014, -0.03],
    ];
  }), TRIM, 0.8);

  for (const side of [-1, 1] as const) {
    const S = SIDE;
    const surf = (p: P2): Vec3 => [side * sideX(p[1]), p[1], p[0]];
    const front = roundedPolygon(
      [[S.front[0], S.y0], [S.bPillar[0], S.y0], [S.bPillar[1], S.y1], [S.front[1], S.y1]],
      [0.02, 0.03, 0.045, 0.09], 8, 0.07,
    );
    const rear = roundedPolygon(
      [[S.rearFront[0], S.y0], [S.rearEnd[0], S.y0 + 0.01], [S.rearEnd[1], S.y1 - 0.01], [S.rearFront[1], S.y1]],
      [0.03, 0.06, 0.12, 0.045], 8, 0.07,
    );
    const prof = (_ox: number, oy: number): P2[] => {
      const w = 0.034 + 0.028 * Math.max(0, oy);
      return [[-0.007, -0.004], [-0.007, 0.004], [-0.003, 0.0065], [0.0, 0.006], [0.0015, 0.014], [0.006, 0.02], [0.016, 0.0235], [w * 0.75, 0.024], [w, 0.016], [w + 0.006, -0.004], [w + 0.01, -0.03]];
    };
    b.add(frameOnSurface(front, surf, CABIN_CENTRE, prof), TRIM, 0.8);
    b.add(frameOnSurface(rear, surf, CABIN_CENTRE, prof), TRIM, 0.8);
    // Sail panel in the front corner of the door glass, where the door mirror is mounted.
    const sail: Ring[] = [];
    for (const d of [-0.006, 0.006, 0.011]) {
      const k = d > 0.008 ? 0.008 : 0;
      const tri: P2[] = roundedPolygon([[-0.7 + k, 0.415 + k], [-0.45 - k, 0.415 + k], [-0.45 - k, 0.444], [-0.505, 0.512 - k * 2], [-0.645 + k, 0.462]], [0.004, 0.012, 0.02, 0.012, 0.004], 4, 0.08);
      sail.push(tri.map(([z, y]) => [side * (sideX(y) - d), y, z]));
    }
    b.add(loft(sail, { capEnd: true, capStart: true }), PLASTIC, 0.6);
    // Outer skin: what closes the pillars from the outside.
    const post = (z0: number, z1: number, z2: number, z3: number): void => {
      const rings: Ring[] = [];
      for (let i = 0; i <= 8; i++) {
        const y = lerp(0.36, 0.9, i / 8);
        const x = side * (sideX(y) + 0.012);
        const t = (y - S.y0) / (S.y1 - S.y0);
        rings.push([[x, y, lerp(z0, z1, t)], [x, y, lerp(z2, z3, t)]]);
      }
      b.add(loft(rings, { closedRing: false }), PAINT, 0.6);
    };
    post(S.bPillar[0] - 0.01, S.bPillar[1] - 0.01, S.rearFront[0] + 0.01, S.rearFront[1] + 0.01);
    post(S.rearEnd[0] - 0.03, S.rearEnd[1] - 0.03, REAR.z0 + 0.06, REAR.z1 + 0.02);
    post(-0.72, -0.27, S.front[0] + 0.012, S.front[1] + 0.02);
  }

  // Rear window.
  const R = REAR;
  const rearH = Math.hypot(R.y1 - R.y0, R.z1 - R.z0);
  const rearSurf = (p: P2): Vec3 => {
    const t = p[1] / rearH;
    const s = p[0] / R.halfWidthBottom;
    return [p[0], lerp(R.y0, R.y1, t), lerp(R.z0, R.z1, t) - 0.07 * s * s];
  };
  const rearOutline = roundedPolygon(
    [[-R.halfWidthBottom, 0], [R.halfWidthBottom, 0], [R.halfWidthTop, rearH], [-R.halfWidthTop, rearH]],
    [0.06, 0.06, 0.09, 0.09], 8, 0.07,
  );
  b.add(frameOnSurface(rearOutline, rearSurf, CABIN_CENTRE, () => [
    [-0.01, -0.003], [-0.01, 0.005], [-0.003, 0.0065], [0.0, 0.012], [0.008, 0.02], [0.05, 0.022], [0.1, 0.01], [0.13, -0.03],
  ]), TRIM, 0.8);
}

function roof(b: PartBuilder): void {
  const rings: Ring[] = [];
  for (let i = 0; i <= 16; i++) {
    const t = i / 16;
    const z = lerp(-0.27, 1.12, t);
    const y = 0.877 + 0.016 * Math.sin(Math.min(1, t * 1.6) * Math.PI * 0.5) - 0.032 * smooth(0.65, 1, t);
    const ring: Ring = [];
    for (let j = 0; j <= 20; j++) {
      const s = lerp(-1, 1, j / 20);
      ring.push([s * 0.635, y - 0.052 * Math.abs(s) ** 3, z + (i === 0 ? 0.05 * s * s : 0)]);
    }
    rings.push(ring);
  }
  b.add(loft(rings, { closedRing: false }), HEADLINER, 0.9);
  // Outer roof skin just above, so that the frames never show sky at a corner.
  const skin: Ring[] = [];
  for (let i = 0; i <= 8; i++) {
    const z = lerp(-0.33, 1.08, i / 8);
    const ring: Ring = [];
    for (let j = 0; j <= 12; j++) {
      const s = lerp(-1, 1, j / 12);
      ring.push([s * 0.66, 0.922 - 0.06 * Math.abs(s) ** 3 - 0.03 * smooth(0.85, 1, i / 8) - (i === 0 ? 0.03 : 0), z + (i === 0 ? 0.05 * s * s : 0)]);
    }
    skin.push(ring);
  }
  b.add(loft(skin, { closedRing: false }), PAINT, 0.9);
  // Courtesy lamp between the visors.
  b.add(pad(0.045, 0.028, 0.008, 0.02, 0.004), PLASTIC, 0.6, new Matrix4().makeTranslation(0.012, 0.868, -0.12).multiply(new Matrix4().makeRotationX(Math.PI / 2)));
  // Grab handles over the doors.
  for (const x of [-0.565, 0.565]) {
    if (x < 0) continue; // none on the driver's side
    const path: Vec3[] = [];
    for (let i = 0; i <= 12; i++) {
      const t = i / 12;
      const u = Math.min(1, Math.min(t, 1 - t) * 6);
      path.push([x - 0.02 * Math.sin((u * Math.PI) / 2), 0.852 - 0.022 * Math.sin((u * Math.PI) / 2), lerp(0.02, 0.22, t)]);
    }
    b.add(tube(path, 0.0075, 8), PLASTIC, 1.2);
  }
}

function visors(b: PartBuilder): void {
  const visor = (cx: number, droop: number, roll: number): void => {
    // Folded up against the roof: hinge at the front, free edge towards the driver.
    const m = new Matrix4().makeTranslation(cx, 0.859, -0.2)
      .multiply(new Matrix4().makeRotationZ(roll))
      .multiply(new Matrix4().makeRotationX(Math.PI / 2 - droop));
    const rr = (i: number): P2[] => roundedRect(0.19 - i, 0.068 - i, 0.022 - i * 0.6, 6, 0, 5);
    // Local +Y runs back along the roof, local +Z points down.
    b.add(loft([
      ringAt(rr(0.006), -0.008, 0, 0.068), ringAt(rr(0.0012), -0.005, 0, 0.068), ringAt(rr(0), 0, 0, 0.068),
      ringAt(rr(0.0012), 0.005, 0, 0.068), ringAt(rr(0.006), 0.008, 0, 0.068), ringAt(rr(0.03), 0.0095, 0, 0.068),
    ], { capStart: true, capEnd: true }), { ...TRIM, color: [0.025, 0.023, 0.021], rough: 0.8 }, 0.9, m);
    // Hinge rod and its clip.
    b.add(tube([[-0.2, 0.004, 0], [0.2, 0.004, 0]], 0.0042, 8), PLASTIC, 1.2, m);
    b.add(pad(0.011, 0.009, 0.003, 0.02, 0.002), PLASTIC, 0.6, m.clone().multiply(new Matrix4().makeTranslation(0.197, 0.004, 0.006)));
  };
  visor(-0.31, 0.1, 0.02);
  // The passenger's one has sagged on its hinge over the years.
  visor(0.33, 0.2, -0.03);
}

function doors(b: PartBuilder): void {
  for (const side of [-1, 1] as const) {
    const rings: Ring[] = [];
    const n = 30;
    for (let i = 0; i <= n; i++) {
      const z = lerp(-0.86, 1.25, i / n);
      // Armrest and door pull swell out in the middle of each door.
      const arm = smooth(-0.36, -0.24, z) * (1 - smooth(0.2, 0.3, z));
      const y = 0.421 + 0.01 * smooth(-0.2, 1.1, z);
      const p: P2[] = [
        [0.77, y - 0.05], [0.735, y - 0.004], [0.722, y + 0.0045], [0.705, y + 0.007], [0.688, y + 0.003], [0.679, y - 0.007],
        [0.675, y - 0.024], [0.678, y - 0.07], [0.683, y - 0.12], [0.682 - 0.012 * arm, 0.268], [0.672 - 0.045 * arm, 0.245],
        [0.668 - 0.057 * arm, 0.225], [0.67 - 0.052 * arm, 0.2], [0.676 - 0.015 * arm, 0.18], [0.682, 0.15], [0.68, 0.0], [0.7, -0.35],
      ];
      rings.push(p.map(([x, yy]) => [side * x, yy, z]));
    }
    b.add(loft(rings, { closedRing: false }), DOOR, 0.75);
    // Door catch and window winder.
    b.add(pad(0.032, 0.013, 0.004, 0.01, 0.002), PLASTIC, 0.6, facing([side * 0.676, 0.345, -0.27], -side * Math.PI / 2, 0));
    const w = facing([side * 0.676, 0.13, -0.18], -side * Math.PI / 2, 0);
    b.add(tube([[0, 0, 0.0], [0, 0, 0.022], [0.03, 0.02, 0.026], [0.07, 0.045, 0.026]], 0.006, 8), PLASTIC, 1.2, w);
    b.add(turned([[0.009, 0], [0.011, 0.02], [0.009, 0.028], [0.004, 0.03]], 16), PLASTIC, 0.7, w.clone().multiply(new Matrix4().makeTranslation(0.07, 0.045, 0.024)));
  }
}

function seats(b: PartBuilder): void {
  const back = (cx: number, z: number, hw: number, y0: number, y1: number, lean: number): void => {
    const rings: Ring[] = [];
    const m = 14;
    for (let i = 0; i <= m; i++) {
      const t = i / m;
      const w = hw * (1 - 0.18 * smooth(0.55, 1, t)) * (1 - 0.35 * smooth(0.93, 1.0, t));
      const th = 0.062 * (1 - 0.5 * smooth(0.85, 1, t));
      const y = lerp(y0, y1, t);
      const zc = z + lean * (y - y0) + 0.02 * Math.sin(t * Math.PI);
      rings.push(roundedRect(w, th, th * 0.85, 5, 0, 5).map(([x, zz]) => [cx + x, y, zc + zz + (zz < 0 ? 0.022 * (1 - (x / w) ** 2) - 0.012 : 0)]));
    }
    b.add(loft(rings, { capStart: true, capEnd: true }), FABRIC, 1.0);
  };
  const headrest = (cx: number, z: number, y: number): void => {
    b.add(loft([-0.062, -0.05, 0, 0.05, 0.062].map((d, i): Ring => {
      const k = i === 0 || i === 4 ? 0.035 : 0;
      return roundedRect(0.118 - k, 0.045 - k * 0.6, 0.02, 5, 0, 3).map(([x, zz]) => [cx + x, y + d, z + zz + d * 0.2]);
    }), { capStart: true, capEnd: true }), FABRIC, 1.0);
    for (const s of [-0.05, 0.05]) b.add(tube([[cx + s, y - 0.12, z - 0.01], [cx + s, y - 0.04, z]], 0.0055, 8), PLASTIC, 1.2);
  };
  const cushion = (cx: number, z0: number, z1: number, hw: number, y: number): void => {
    b.add(loft([0, 0.06, 0.5, 0.94, 1].map((t): Ring => {
      const k = t === 0 || t === 1 ? 0.03 : 0;
      return roundedRect(hw - k, 0.075 - k, 0.045, 5, 0, 5).map(([x, yy]) => [cx + x, y + yy - (yy > 0 ? 0.02 * (1 - (x / hw) ** 2) : 0) - 0.03 * t, lerp(z0, z1, t)]);
    }), { capStart: true, capEnd: true }), FABRIC, 1.0);
  };
  // Passenger seat complete; the driver's one only as the cushion you would see looking down.
  back(0.36, 0.3, 0.235, 0.02, 0.57, 0.32);
  headrest(0.36, 0.52, 0.655);
  cushion(0.36, -0.2, 0.32, 0.235, -0.02);
  cushion(-0.36, -0.12, 0.42, 0.235, -0.04);
  // Rear bench and the shelf behind it.
  back(-0.33, 1.02, 0.32, 0.02, 0.44, 0.28);
  back(0.33, 1.02, 0.32, 0.02, 0.44, 0.28);
  b.add(loft([-0.72, 0.72].map((x): Ring => [[x, 0.1, 1.2], [x, 0.44, 1.13], [x, 0.455, 1.15], [x, 0.458, 1.5], [x, 0.3, 1.55]]), { closedRing: false }), FABRIC, 0.6);
}

function mirrors(b: PartBuilder): void {
  // Rear-view mirror: dished back, thin bezel, ball joint and stalk to the roof.
  const { halfWidth: hw, halfHeight: hh } = INNER_MIRROR;
  const rr = (i: number): P2[] => roundedRect(hw - i, hh - i, 0.017 - i * 0.5, 6, 0.003, 6);
  b.add(loft([
    ringAt(rr(0.028), -0.03), ringAt(rr(0.012), -0.026), ringAt(rr(0.002), -0.012), ringAt(rr(-0.0045), -0.003), ringAt(rr(-0.005), 0.0015),
    ringAt(rr(-0.0035), 0.0035), ringAt(rr(-0.001), 0.003), ringAt(rr(0), 0.0005),
  ], { capStart: true }), PLASTIC, 0.8, INNER_MIRROR_FRAME);
  const c = INNER_MIRROR.centre;
  b.add(tube([[c[0], c[1] + 0.008, c[2] - 0.022], [c[0], c[1] + 0.03, c[2] - 0.026], [c[0], c[1] + 0.062, c[2] + 0.012], [c[0], c[1] + 0.082, c[2] + 0.06]], (t) => lerp(0.0075, 0.0125, t), 12), PLASTIC, 1.2);
  // Night-dip tab under it.
  b.add(pad(0.011, 0.006, 0.003, 0.009, 0.0015), PLASTIC, 0.7, INNER_MIRROR_FRAME.clone().multiply(new Matrix4().makeTranslation(0, -hh - 0.008, -0.004)));

  const door = (centre: Vec3, frame: Matrix4, side: -1 | 1): void => {
    const { halfWidth: w, halfHeight: h } = DOOR_MIRROR;
    const o = (i: number): P2[] => roundedRect(w - i, h - i, Math.max(0.006, 0.026 - i * 0.5), 6, 0.002, 6);
    b.add(loft([
      ringAt(o(0.045), -0.082), ringAt(o(0.03), -0.076), ringAt(o(0.012), -0.055), ringAt(o(0.001), -0.026), ringAt(o(-0.008), 0.001),
      ringAt(o(-0.0085), 0.006), ringAt(o(-0.0065), 0.0085), ringAt(o(-0.003), 0.0075), ringAt(o(0), 0.001),
    ], { capStart: true }), { ...PLASTIC, outside: true }, 0.8, frame);
    // Foot, down to the sail panel.
    const p0: Vec3 = [centre[0] - side * 0.045, centre[1] - 0.032, centre[2] - 0.085];
    const p1: Vec3 = [side * 0.7, 0.453, -0.54];
    b.add(loft([0, 0.4, 0.8, 1].map((t): Ring => {
      const q: Vec3 = [lerp(p0[0], p1[0], t), lerp(p0[1], p1[1], t), lerp(p0[2], p1[2], t)];
      const k = lerp(0.8, 1.25, t);
      return roundedRect(0.026 * k, 0.015 * k, 0.009 * k, 4, 0, 2).map(([z, y]) => [q[0], q[1] + y, q[2] + z]);
    }), { capStart: true, capEnd: true }), { ...PLASTIC, outside: true }, 0.8);
  };
  door(DOOR_MIRROR.centre, DOOR_MIRROR_FRAME, -1);
  door(RIGHT_MIRROR_CENTRE, RIGHT_MIRROR_FRAME, 1);
}

/** Slope of the lowest line of sight over the bonnet: 14 degrees. */
const SIGHT = 0.2493;

function bonnet(b: PartBuilder): void {
  const rings: Ring[] = [];
  const n = 34;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const z = lerp(-0.86, -2.06, t);
    const ring: Ring = [];
    const m = 56;
    for (let j = 0; j <= m; j++) {
      const s = lerp(-1, 1, j / m);
      const x = s * lerp(0.79, 0.735, smooth(0.5, 1, t));
      const a = Math.abs(x);
      // A wedge that keeps just under the line of sight set out at DRIVER_EYE.
      const past = z + 1.45;
      let y = DRIVER_EYE[1] - (DRIVER_EYE[2] - z) * SIGHT - 0.006 - (past > 0 ? 0.16 : 0.075) * past * past;
      // Crown, wing line and a shallow raised centre panel that narrows towards the nose.
      y -= 0.03 * s * s + 0.05 * smooth(0.86, 1, Math.abs(s));
      const edge = lerp(0.4, 0.3, t);
      y += 0.0105 * (1 - smooth(edge, edge + 0.035, a)) * (1 - 0.6 * smooth(0.85, 1, t));
      // Shut line between bonnet and wing.
      y -= 0.004 * Math.exp(-(((a - lerp(0.66, 0.62, t)) / 0.006) ** 2));
      ring.push([x, y, z]);
    }
    rings.push(ring);
  }
  b.add(loft(rings, { closedRing: false }), PAINT, 1.0);
  // Nose, falling away in front of the lamps.
  b.add(loft([-0.735, 0.735].map((x): Ring => [[x, 0.06, -2.06], [x, 0.03, -2.09], [x, -0.1, -2.1]]), { closedRing: false }), PAINT, 1.0);
  // Washer jets.
  for (const x of [-0.24, 0.24]) b.add(pad(0.011, 0.007, 0.003, 0.008, 0.002), OUT_RUBBER, 0.7, new Matrix4().makeTranslation(x, 0.389, -0.985).multiply(new Matrix4().makeRotationX(-Math.PI / 2)));
}

export { LEVER };
