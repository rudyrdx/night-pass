/**
 * Where everything in the cabin is, in the body frame (+X right, +Y up,
 * -Z forward, origin = centre of mass, about 0.50 m above the road).
 *
 * Pure numbers and maths: no three.js here, so the camera module and the
 * weather module can import it without pulling in a renderer.
 */
import type { Vec3 } from '../core/types';

/**
 * The driver's eye, 1.21 m above the road. Put the camera here. Keep its near
 * plane at 0.08 m or less.
 *
 * FRAMING (what the heights below are for), checked with
 * tests/camera/measure-framing.ts at the camera's rest pitch of 6 degrees down:
 * the bonnet's edge lies 14 degrees below the horizon, which leaves the road
 * 22 % of the frame height; the foot of the windscreen lies at 16.5 and the
 * dials at 28, along the lower edge of the picture, with the wheel rim across
 * their lower half. Raising bonnet, cowl or dash by a centimetre costs about
 * 1 % of road.
 */
export const DRIVER_EYE: Vec3 = [-0.36, 0.71, 0.17];
/**
 * Where a dashcam sits: hanging from the windscreen just below the rear-view
 * mirror, a hand's width behind the glass. The mirror and the thing that hangs
 * from it are behind it. It is a little to the right of the middle so that the
 * passenger's wiper blade passes right in front of the lens near the end of
 * each stroke; the parked blades and the scuttle show along the lower edge of
 * a picture that reaches 31 degrees down.
 */
export const DASHCAM_MOUNT: Vec3 = [0.085, 0.7, -0.335];
/** Height of the dash top. */
export const DASH_TOP = 0.4235;

export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const clamp01 = (t: number): number => (t < 0 ? 0 : t > 1 ? 1 : t);
export const smooth = (a: number, b: number, x: number): number => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

// ---------------------------------------------------------------------------
// Windscreen
// ---------------------------------------------------------------------------

/**
 * The windscreen as a flat trapezoid. The real mesh bows forward by a few
 * centimetres in the middle; for a ray test the plane is close enough.
 *
 * Glass coordinates are METRES on the glass seen from the driver's seat:
 * a = to the right of the centreline, b = up the glass from its lower edge.
 *   body = origin + a * right + b * up
 */
export const WINDSCREEN = {
  origin: [0, 0.415, -0.787] as Vec3,
  right: [1, 0, 0] as Vec3,
  up: [0, 0.6175, 0.7865] as Vec3,
  /** Unit normal pointing INTO the cabin (back and down). */
  normal: [0, -0.7865, 0.6175] as Vec3,
  /** Size along `up`, metres. */
  height: 0.704,
  halfWidthBottom: 0.68,
  halfWidthTop: 0.56,
} as const;

/**
 * Point on the curved glass. s = -1 left edge .. +1 right edge, t = 0 bottom .. 1 top.
 * The windscreen mesh's uv is ((s + 1) / 2, t).
 */
export function windscreenPoint(s: number, t: number, out: Vec3): Vec3 {
  out[0] = s * lerp(WINDSCREEN.halfWidthBottom, WINDSCREEN.halfWidthTop, t);
  out[1] = lerp(0.415, 0.85, t) - 0.014 * s * s * t;
  out[2] = lerp(-0.82, -0.25, t) + lerp(0.1, 0.05, t) * s * s;
  return out;
}

/** Glass coordinates in metres (a, b) to mesh parameters (s, t). */
export const glassS = (a: number, b: number): number =>
  a / lerp(WINDSCREEN.halfWidthBottom, WINDSCREEN.halfWidthTop, b / WINDSCREEN.height);
export const glassT = (b: number): number => b / WINDSCREEN.height;

// ---------------------------------------------------------------------------
// Wipers
// ---------------------------------------------------------------------------

export interface WiperSpec {
  /** Pivot in glass coordinates (metres). It sits just below the glass, in the scuttle. */
  a: number;
  b: number;
  /** Inner and outer end of the rubber, metres from the pivot. */
  inner: number;
  outer: number;
  /** Angle from the glass's +a axis, counter-clockwise seen from inside, radians. */
  park: number;
  end: number;
}

/** Tandem pair for a left-hand-drive car: parked pointing right, sweeping up towards the driver's pillar. */
export const WIPERS: readonly [WiperSpec, WiperSpec] = [
  { a: -0.535, b: -0.03, inner: 0.15, outer: 0.635, park: 0.045, end: 1.6 },
  { a: 0.045, b: -0.03, inner: 0.15, outer: 0.62, park: 0.035, end: 1.6 },
];

/** Blade angle for `env.wiper` (0 parked .. 1 end of stroke). Linear: env.wiper already carries the easing. */
export const wiperAngle = (w: WiperSpec, wiper: number): number => w.park + (w.end - w.park) * wiper;

// ---------------------------------------------------------------------------
// Side and rear glass, as used by the light mask and the glass meshes
// ---------------------------------------------------------------------------

export const SIDE = {
  /** Lower and upper edge of the side glass (y), and the half width of the cabin there. */
  y0: 0.43,
  y1: 0.845,
  x0: 0.715,
  x1: 0.605,
  /** Front door glass, z at the bottom and top of its front edge, then its rear edge. */
  front: [-0.675, -0.21] as const,
  bPillar: [0.3, 0.29] as const,
  /** Rear door glass: front edge, rear edge at the bottom and top. */
  rearFront: [0.39, 0.38] as const,
  rearEnd: [0.98, 0.8] as const,
} as const;

/** z on the side glass is free; x follows y. side = -1 left, +1 right. */
export const sideX = (y: number): number => {
  const t = (y - SIDE.y0) / (SIDE.y1 - SIDE.y0);
  return lerp(SIDE.x0, SIDE.x1, t) + 0.018 * t * (1 - t) * 4 * 0.5;
};

export const REAR = {
  y0: 0.47,
  y1: 0.842,
  z0: 1.42,
  z1: 1.0,
  halfWidthBottom: 0.6,
  halfWidthTop: 0.5,
} as const;

// ---------------------------------------------------------------------------
// Fittings
// ---------------------------------------------------------------------------

export const WHEEL = {
  centre: [-0.36, 0.293, -0.18] as Vec3,
  /** Angle between the wheel's face and vertical: the face looks up at the driver. */
  tilt: 0.384,
  radius: 0.19,
} as const;

/** The dial plate: centre, backwards lean, half size. */
export const CLUSTER = {
  centre: [-0.36, 0.376, -0.46] as Vec3,
  tilt: 0.36,
  halfWidth: 0.172,
  halfHeight: 0.078,
} as const;

/** Centre-stack face: turned towards the driver and leaning back. */
export const STACK = {
  centre: [0.045, 0.329, -0.385] as Vec3,
  /** Rotation about +Y; negative looks towards the driver on the left. */
  yaw: -0.24,
  tilt: 0.3,
  halfWidth: 0.118,
  halfHeight: 0.1,
} as const;

/** Rows on the centre stack, metres above its middle. */
export const STACK_ROWS = { deck: 0.0675, switches: 0.0185 } as const;

export const INNER_MIRROR = { centre: [-0.087, 0.797, -0.275] as Vec3, halfWidth: 0.115, halfHeight: 0.031 } as const;
export const DOOR_MIRROR = { centre: [-0.905, 0.5, -0.5] as Vec3, halfWidth: 0.088, halfHeight: 0.056 } as const;
/** Where the thread of the hanging thing is tied. */
export const HANGER = { pivot: [-0.087, 0.776, -0.3] as Vec3, thread: 0.075 } as const;
export const LEVER = { pivot: [0.03, 0.01, -0.09] as Vec3, length: 0.17 } as const;
