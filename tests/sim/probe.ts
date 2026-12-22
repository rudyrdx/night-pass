import { SIM_DT, type Controls, type SimEvent, type VehicleSim } from '../../src/core/types.ts';

export function keys(): Controls {
  return { steer: 0, throttle: 0, brake: 0, handbrake: 0, shiftUp: false, shiftDown: false, analog: false };
}

/** Step for `seconds`; `f` may change the controls and returns true to stop. Returns time used. */
export function run(sim: VehicleSim, seconds: number, c: Controls, f?: (t: number) => boolean | void): number {
  const n = Math.round(seconds / SIM_DT);
  for (let i = 0; i < n; i++) {
    if (f && f(i * SIM_DT)) return i * SIM_DT;
    sim.step(c);
  }
  return n * SIM_DT;
}

/** Heading in radians, + = turned left. */
export function heading(sim: VehicleSim): number {
  const [x, y, z, w] = sim.state.orientation;
  return Math.atan2(2 * (x * z + y * w), 1 - 2 * (x * x + y * y));
}

/** Angle between where the car points and where it goes, radians, + = sliding right. */
export function slideAngle(sim: VehicleSim): number {
  const v = sim.state.localVelocity;
  return Math.hypot(v[0], v[2]) < 2 ? 0 : Math.atan2(v[0], -v[2]);
}

/** Yaw rate, + = turning right. */
export function yawRate(sim: VehicleSim): number {
  return -sim.state.angularVelocity[1];
}

export function finite(sim: VehicleSim): boolean {
  const s = sim.state;
  let sum = s.speed + s.engine.rpm + s.s + s.d + s.steeringWheelAngle;
  for (const v of [s.position, s.orientation, s.velocity, s.angularVelocity, s.localAcceleration]) for (const x of v) sum += x;
  for (const w of s.wheels) sum += w.load + w.fx + w.fy + w.angularVelocity + w.compression + w.slide;
  return Number.isFinite(sum);
}

export function events(sim: VehicleSim): SimEvent[] {
  const out: SimEvent[] = [];
  sim.drainEvents(out);
  return out;
}
