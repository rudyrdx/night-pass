/**
 * The course as seen from the car. The driver's head and the rain on the road look along the course: so many metres
 * on from the car's `s`, on the road. Round a circle in the open there is no such road, so these two are given one
 * that goes with the car: straight on from it, or, inside a marked lane, along the lane, where the driver looks into
 * the bend as on the real maps.
 *
 * Nothing here moves the car or is seen by the simulation.
 */
import type { FrameContext, SurfaceSample, Track, TrackFrame, Vec3, VehicleState } from '../core/types';
import type { Bend, LaneFrame, LanePoint } from './bend';
import { LANE_HALF } from './plan';

export interface Surroundings {
  /** For the camera, which asks for the course ahead of `VehicleState.s`. */
  readonly camera: Track;
  /** For the weather, together with frame(): its `s` is the distance driven. */
  readonly weather: Track;
  /** The same frame, with a car whose `s` grows as it drives. Call once per frame; the object is reused. */
  frame(frame: FrameContext): FrameContext;
}

/** Splashes and spray are looked for this far to each side of the car's way, metres. */
const RAIN_HALF = 6.5;

type Here = Pick<VehicleState, 'position' | 'orientation' | 'velocity' | 's' | 'speed'>;

export function createSurroundings(track: Track, bends: readonly Bend[], vehicle: Here): Surroundings {
  const ground: SurfaceSample = {
    height: 0, normal: [0, 1, 0], kind: 'asphalt', wetness: 0, grip: 1, rollingResistance: 0, roughness: 0, s: 0, d: 0, onRoad: true,
  };
  const lane: LaneFrame = { x: 0, z: 0, tx: 0, tz: 0, curvature: 0 };
  const point: LanePoint = { u: 0, d: 0 };

  /** A level stretch of road through (x, z) along (tx, tz). */
  function fill(out: TrackFrame, s: number, x: number, z: number, tx: number, tz: number, half: number, curvature: number): TrackFrame {
    track.sampleSurface(x, z, ground);
    out.s = s;
    out.position[0] = x;
    out.position[1] = ground.height;
    out.position[2] = z;
    out.tangent[0] = tx;
    out.tangent[1] = 0;
    out.tangent[2] = tz;
    out.right[0] = -tz;
    out.right[1] = 0;
    out.right[2] = tx;
    out.up[0] = 0;
    out.up[1] = 1;
    out.up[2] = 0;
    out.halfWidth = half;
    out.leftLimit = -half;
    out.rightLimit = half;
    out.leftBarrier = 'none';
    out.rightBarrier = 'none';
    out.curvature = curvature;
    out.grade = 0;
    out.bank = 0;
    return out;
  }

  /** Way the car points, level. */
  const nose: Vec3 = [0, 0, -1];
  function aim(): void {
    const [qx, qy, qz, qw] = vehicle.orientation;
    const x = -2 * (qx * qz + qw * qy);
    const z = -1 + 2 * (qx * qx + qy * qy);
    const l = Math.hypot(x, z) || 1;
    nose[0] = x / l;
    nose[2] = z / l;
  }

  function ahead(metres: number, s: number, half: number, out: TrackFrame, lanes: boolean): TrackFrame {
    const [x, , z] = vehicle.position;
    if (lanes) {
      const v = vehicle.velocity;
      for (const bend of bends) {
        if (!bend.project(x, z, LANE_HALF, point)) continue;
        bend.frameAt(point.u, lane);
        if (v[0] * lane.tx + v[2] * lane.tz <= 0.5) break; // Going the other way, there is no bend ahead.
        bend.frameAt(point.u + metres, lane);
        return fill(out, s, lane.x, lane.z, lane.tx, lane.tz, half, lane.curvature);
      }
    }
    aim();
    return fill(out, s, x + nose[0] * metres, z + nose[2] * metres, nose[0], nose[2], half, 0);
  }

  const { length } = track;
  const camera: Track = {
    ...track,
    frameAt(s, out) {
      const on = s - vehicle.s;
      return ahead(on - Math.round(on / length) * length, s, RAIN_HALF, out, true);
    },
  };

  let driven = 1000;
  const weather: Track = {
    ...track,
    closed: false,
    length: Infinity,
    frameAt: (s, out) => ahead(s - driven, s, RAIN_HALF, out, false),
  };
  // Views of the live objects: whatever is not named here is read from the original.
  let car: VehicleState | null = null;
  let view: FrameContext | null = null;
  let of: FrameContext | null = null;
  return {
    camera,
    weather,
    frame(frame) {
      driven += Math.abs(vehicle.speed) * frame.dt;
      if (frame !== of) {
        of = frame;
        car = Object.create(frame.vehicle) as VehicleState;
        view = Object.create(frame, { vehicle: { value: car } }) as FrameContext;
      }
      car!.s = driven;
      return view!;
    },
  };
}
