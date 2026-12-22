import { createVehicleSim } from '../../src/sim/index.ts';
import { straight } from './tracks.ts';
import { heading, keys, run } from './probe.ts';
import { DAMP, DEG } from './measure.ts';

/** One tap of the right key at full throttle: what the wheels and the car do. */
export function tap(kmh: number, ms: number, grip = DAMP) {
  const sim = createVehicleSim(straight({ grip }));
  sim.reset({ s: 0, d: 0, speed: kmh / 3.6 });
  const c = keys();
  c.throttle = 1;
  let wheel = 0;
  let turned = 0;
  let across = 0;
  let yaw = 0;
  run(sim, 2, c, (t) => {
    c.steer = t < ms / 1000 - 1e-6 ? 1 : 0;
    wheel = Math.max(wheel, Math.abs(sim.state.steeringWheelAngle / 16) * DEG);
    turned = Math.max(turned, Math.abs(heading(sim)) * DEG);
    yaw = Math.max(yaw, Math.abs(sim.state.angularVelocity[1]) * DEG);
    if (t <= 1) across = sim.state.position[0];
  });
  return { wheel, turned, yaw, across, left: Math.abs(sim.state.steeringWheelAngle / 16) * DEG };
}
