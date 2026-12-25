/**
 * Where the glass is, in the car's body frame, and how a pixel finds the point
 * of glass it looks through.
 *
 * The windscreen water is drawn in one full-screen pass after everything else,
 * so the glass is not rasterised: each pixel intersects its view ray with three
 * simple surfaces (a gently bent windscreen and two flat side windows).
 *
 * PANE COORDINATES (metres on the glass, used by the water simulation too)
 *   windscreen   a = to the right,   b = up the slope from the bottom edge
 *   side windows a = to the rear from the front edge, b = up from the bottom
 *
 * WATER MAP ATLAS (2048 x 1152, y down): windscreen on top, left and right side
 * windows next to each other below it.
 */
import { Matrix3, Matrix4, Quaternion, Vector2, Vector3, Vector4, type Node } from 'three/webgpu';
import { float, renderGroup, select, uniform, uv, varying, vec2, vec3 } from 'three/tsl';
import { SIDE, WINDSCREEN, windscreenPoint, WIPERS } from '../car/layout';
import type { CameraState, Pose, Vec3 } from '../core/types';

export interface WiperSpec {
  /** Pivot in windscreen coordinates (a, b), metres. Usually just below the glass. */
  pivot: [number, number];
  /** Inner and outer end of the rubber, metres from the pivot. */
  inner: number;
  outer: number;
  /** Angle at env.wiper = 0 and = 1, radians, counter-clockwise from +a as the driver sees it. */
  parkAngle: number;
  endAngle: number;
}

export interface GlassSpec {
  /** Middle of the bottom edge of the windscreen, body frame. */
  origin: [number, number, number];
  /** Slope: angle between the glass and the horizontal, radians. */
  rake: number;
  /** Half width at the bottom and at the top, and length up the slope, metres. */
  halfWidthBottom: number;
  halfWidthTop: number;
  height: number;
  /** How far the glass falls back from its middle: metres of sag = bend * a^2. */
  bend: number;
  wipers: [WiperSpec, WiperSpec];
  side: {
    /** Distance of the lower edge from the car's centre line, and its height, body frame. */
    x: number;
    y: number;
    /** Front edge of the window (z), its length to the rear and its height, metres. */
    frontZ: number;
    length: number;
    height: number;
    /** How far the window leans inwards, radians. */
    lean: number;
  };
}

/**
 * The glass of our car, from the cabin's own layout numbers, so the water, the
 * wiper blades and the pillars agree. The mesh bows; `bend` is fitted to it.
 */
export const DEFAULT_GLASS: GlassSpec = (() => {
  const lo: Vec3 = [0, 0, 0];
  const hi: Vec3 = [0, 0, 0];
  const p: Vec3 = [0, 0, 0];
  windscreenPoint(0, 0, lo);
  windscreenPoint(0, 1, hi);
  const dy = hi[1] - lo[1];
  const dz = hi[2] - lo[2];
  const height = Math.hypot(dy, dz);
  let num = 0;
  let den = 0;
  for (let j = 0; j <= 4; j++) {
    for (let i = 1; i <= 8; i++) {
      windscreenPoint(i / 8, j / 4, p);
      const sag = -((p[1] - lo[1]) * dz - (p[2] - lo[2]) * dy) / height;
      num += sag * p[0] * p[0];
      den += p[0] ** 4;
    }
  }
  const wiper = (w: (typeof WIPERS)[number]): WiperSpec => ({
    pivot: [w.a, w.b],
    inner: w.inner,
    outer: w.outer,
    parkAngle: w.park,
    endAngle: w.end,
  });
  const sideLean = Math.atan2(SIDE.x0 - SIDE.x1, SIDE.y1 - SIDE.y0);
  return {
    origin: lo,
    rake: Math.atan2(dy, dz),
    halfWidthBottom: WINDSCREEN.halfWidthBottom,
    halfWidthTop: WINDSCREEN.halfWidthTop,
    height,
    bend: num / den,
    wipers: [wiper(WIPERS[0]), wiper(WIPERS[1])],
    side: { x: SIDE.x0, y: SIDE.y0, frontZ: SIDE.front[0], length: SIDE.rearEnd[0] - SIDE.front[0], height: (SIDE.y1 - SIDE.y0) / Math.cos(sideLean), lean: sideLean },
  };
})();

export const ATLAS_WIDTH = 2048;
export const ATLAS_HEIGHT = 1152;

/** One pane's place in the atlas: pane metres -> atlas uv is `uv = off + (a, b) * scale`. */
export interface PaneRect {
  /** Pane metres covered: a from a0 to a1, b from b0 to b1. */
  a0: number;
  a1: number;
  b0: number;
  b1: number;
  /** Atlas uv (y down) of a0 and b0, and uv per metre. */
  offU: number;
  offV: number;
  scaleU: number;
  scaleV: number;
}

function pane(a0: number, a1: number, b0: number, b1: number, x: number, y: number, w: number, h: number): PaneRect {
  const scaleU = w / ATLAS_WIDTH / (a1 - a0);
  const scaleV = -h / ATLAS_HEIGHT / (b1 - b0);
  return { a0, a1, b0, b1, offU: x / ATLAS_WIDTH - a0 * scaleU, offV: (y + h) / ATLAS_HEIGHT - b0 * scaleV, scaleU, scaleV };
}

export function paneRects(spec: GlassSpec): [PaneRect, PaneRect, PaneRect] {
  const half = Math.max(spec.halfWidthBottom, spec.halfWidthTop) + 0.03;
  const s = spec.side;
  return [
    pane(-half, half, -0.02, spec.height + 0.02, 0, 0, 2048, 768),
    pane(0, s.length, 0, s.height, 0, 768, 1024, 384),
    pane(0, s.length, 0, s.height, 1024, 768, 1024, 384),
  ];
}

const inverse = new Matrix4();
const cameraMatrix = new Matrix4();
const qa = new Quaternion();
const qb = new Quaternion();
const va = new Vector3();
const one = new Vector3(1, 1, 1);

export class Glass {
  readonly panes: [PaneRect, PaneRect, PaneRect];
  /** Rotation from view space to the body frame, and the eye in the body frame. */
  readonly bodyFromView = uniform(new Matrix3()).setGroup(renderGroup);
  readonly eye = uniform(new Vector3()).setGroup(renderGroup);
  /** Half size of the image plane at distance 1. */
  readonly tanHalf = uniform(new Vector2(1, 1)).setGroup(renderGroup);

  // What is the same for every pixel of a frame, worked out in update().
  /** The eye from the middle of the foot of the windscreen: to the right, up the slope, and its height above the glass. */
  private readonly from = uniform(new Vector3()).setGroup(renderGroup);
  /** The eye from the front lower corner of a side window, mirrored so that both are the right-hand one: x for the right and for the left one, y, z. */
  private readonly beside = uniform(new Vector4()).setGroup(renderGroup);
  /** Its distance to the plane of the right and of the left one. */
  private readonly toSide = uniform(new Vector2()).setGroup(renderGroup);
  /** The axes of the panes seen from the camera: windscreen a and b; side windows a, and b of the right and the left one. */
  private readonly frontAxes = uniform(new Vector4()).setGroup(renderGroup);
  private readonly sideAxisA = uniform(new Vector2()).setGroup(renderGroup);
  private readonly sideAxisB = uniform(new Vector4()).setGroup(renderGroup);

  constructor(readonly spec: GlassSpec) {
    this.panes = paneRects(spec);
  }

  /** Call once per frame. `aspect` = width / height of the image. */
  update(camera: CameraState, pose: Pose, aspect: number): void {
    const c = camera.position;
    const o = camera.orientation;
    const p = pose.position;
    const r = pose.orientation;
    cameraMatrix.compose(va.set(c[0], c[1], c[2]), qa.set(o[0], o[1], o[2], o[3]), one);
    inverse.compose(va.set(p[0], p[1], p[2]), qb.set(r[0], r[1], r[2], r[3]), one).invert().multiply(cameraMatrix);
    this.bodyFromView.value.setFromMatrix4(inverse);
    this.eye.value.setFromMatrixPosition(inverse);
    const t = Math.tan(camera.fovY / 2);
    this.tanHalf.value.set(t * aspect, t);

    const { origin, rake, side } = this.spec;
    const eye = this.eye.value;
    const sin = Math.sin(rake);
    const cos = Math.cos(rake);
    const sl = Math.sin(side.lean);
    const cl = Math.cos(side.lean);
    const y = eye.y - origin[1];
    const z = eye.z - origin[2];
    this.from.value.set(eye.x - origin[0], y * sin + z * cos, y * cos - z * sin);
    const right = eye.x - side.x;
    const left = -eye.x - side.x;
    const up = eye.y - side.y;
    this.beside.value.set(right, left, up, eye.z - side.frontZ);
    this.toSide.value.set(-(right * cl + up * sl), -(left * cl + up * sl));
    // Body axes seen from the camera: transpose of a rotation = its inverse.
    const m = this.bodyFromView.value.elements;
    const across = (a: number, b: number, c: number): number => m[0]! * a + m[1]! * b + m[2]! * c;
    const upwards = (a: number, b: number, c: number): number => m[3]! * a + m[4]! * b + m[5]! * c;
    this.frontAxes.value.set(across(1, 0, 0), upwards(1, 0, 0), across(0, sin, cos), upwards(0, sin, cos));
    this.sideAxisA.value.set(across(0, 0, 1), upwards(0, 0, 1));
    this.sideAxisB.value.set(across(-sl, cl, 0), upwards(-sl, cl, 0), across(sl, cl, 0), upwards(sl, cl, 0));
  }

  /** TSL: the way a pixel at `uv` looks, body frame, one metre deep. */
  private toward(uv: Node<'vec2'>): Node<'vec3'> {
    const ndc = vec2(uv.x.mul(2).sub(1), uv.y.mul(-2).add(1));
    return this.bodyFromView.mul(vec3(ndc.mul(this.tanHalf), -1)) as unknown as Node<'vec3'>;
  }

  /**
   * TSL, for a full-screen pass: `toward()` of its own pixels. It changes evenly across the picture, so it is worked
   * out at the corners of the triangle and the card fills in the rest.
   */
  ownWay(): Node<'vec3'> {
    return varying(this.toward(uv() as unknown as Node<'vec2'>)) as unknown as Node<'vec3'>;
  }

  /**
   * TSL, call inside an Fn. For the pixel at `uv` (0..1, y down):
   *   t        distance to the glass along the view axis, comparable with viewDistance()
   *   hit()    where on the glass that is. Call it only where the pixel does look through the glass: the cabin
   *            hides nearly half of it, and what is not asked for is not worked out.
   *     ab       pane coordinates of the hit, metres
   *     atlas    where that is in the water map
   *     front    1 on the windscreen, 0 on a side window
   *     inside   1 on a pane, 0 beside it
   *     slip     how far the view ray moves along the pane for every metre it has gone beyond it (windscreen)
   *     axisA/B  view-space x, y of the pane's two axes (to turn slopes into image offsets)
   *
   * `way`: ownWay(), if the pixel is the one being drawn.
   */
  ray(uv: Node<'vec2'>, way?: Node<'vec3'>) {
    const s = this.spec;
    const sin = Math.sin(s.rake);
    const cos = Math.cos(s.rake);
    const up = vec3(0, sin, cos);
    const normal = vec3(0, cos, -sin);
    const dir = (way ?? this.toward(uv)).toVar();
    // Windscreen: a plane, then two corrections for its bend.
    const dn = dir.dot(normal).toVar();
    const on = this.from.z;
    const safe = select(dn.greaterThan(1e-4), dn, float(1e-4));
    const t = on.negate().div(safe).toVar();
    for (let i = 0; i < 2; i++) {
      const a = this.from.x.add(dir.x.mul(t));
      t.assign(a.mul(a).mul(-s.bend).sub(on).div(safe));
    }
    const tFront = select(dn.greaterThan(1e-4).and(t.greaterThan(0)), t, float(1e4)).toVar();

    // Side windows: mirror the ray so that both are the right-hand one.
    const right = dir.x.greaterThan(0).toVar();
    const sl = Math.sin(s.side.lean);
    const cl = Math.cos(s.side.lean);
    const dd = vec3(dir.x.abs(), dir.y, dir.z).toVar();
    const denom = dd.x.mul(cl).add(dd.y.mul(sl)).toVar();
    const tSide = select(right, this.toSide.x, this.toSide.y).div(denom.max(1e-4)).toVar();
    const tSideOk = select(denom.greaterThan(1e-4).and(tSide.greaterThan(0)), tSide, float(1e4)).toVar();

    const hit = () => {
      /** Up the slope of the windscreen for every metre of depth. */
      const climb = dir.dot(up).toVar();
      const frontAB = this.from.xy.add(vec2(dir.x, climb).mul(t));
      const od = vec3(select(right, this.beside.x, this.beside.y), this.beside.zw);
      const hs = od.add(dd.mul(tSide));
      const sideAB = vec2(hs.z, hs.x.mul(-sl).add(hs.y.mul(cl)));
      const front = tFront.lessThan(tSideOk).toVar();
      const ab = select(front, frontAB, sideAB).toVar();
      const [p0, p1, p2] = this.panes;
      const off = select(front, vec2(p0.offU, p0.offV), select(right, vec2(p2.offU, p2.offV), vec2(p1.offU, p1.offV)));
      const scale = select(front, vec2(p0.scaleU, p0.scaleV), vec2(p1.scaleU, p1.scaleV));
      const rectMin = select(front, vec2(p0.a0, p0.b0), vec2(p1.a0, p1.b0));
      const rectMax = select(front, vec2(p0.a1, p0.b1), vec2(p1.a1, p1.b1));
      const inside = ab.x.greaterThan(rectMin.x).and(ab.x.lessThan(rectMax.x)).and(ab.y.greaterThan(rectMin.y)).and(ab.y.lessThan(rectMax.y));

      const axisA = select(front, this.frontAxes.xy, this.sideAxisA);
      const axisB = select(front, this.frontAxes.zw, select(right, this.sideAxisB.xy, this.sideAxisB.zw));

      return {
        ab,
        atlas: off.add(ab.mul(scale)).toVar(),
        front: select(front, float(1), float(0)).toVar(),
        slip: vec2(dir.x, climb).div(safe),
        inside: select(inside, float(1), float(0)).toVar(),
        axisA: axisA.toVar(),
        axisB: axisB.toVar(),
      };
    };
    return { t: tFront.min(tSideOk).toVar(), hit };
  }

  /** The two together, for whoever needs all of it at every pixel. */
  hit(uv: Node<'vec2'>, way?: Node<'vec3'>) {
    const { t, hit } = this.ray(uv, way);
    return { t, ...hit() };
  }
}

/** Where a pixel looks through the glass, see Glass.ray(). */
export type GlassHit = ReturnType<ReturnType<Glass['ray']>['hit']>;
