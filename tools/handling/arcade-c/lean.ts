/** Key and throttle held on the pad: the realistic car, and the arcade one while its tail only leans out. */
import './set.ts';
import { createVehicleSim } from '../../../src/sim/index.ts';
import { straight } from '../../../tests/sim/tracks.ts';
import { keys } from '../../../tests/sim/probe.ts';
import { noseOf } from './hands.ts';
for (const kmh of [35, 45, 60, 80]) for (const drive of ['realistic', 'arcade'] as const) {
  const sim = createVehicleSim(straight({ grip: 0.75 }), { assists: { drive } });
  sim.reset({ s: 0, d: 0, speed: kmh / 3.6 });
  const c = keys();
  c.steer = 1;
  let way = 0;
  let last = 0;
  let row = '';
  for (let i = 0; i < 3.4 * 120; i++) {
    c.throttle = i < 48 ? 0 : 1;
    sim.step(c);
    const v = sim.state.velocity;
    const w = Math.atan2(v[0], -v[2]);
    way += w - last;
    last = w;
    if (i % 60 === 47) row += `  ${(Math.hypot(v[0], v[2]) * 3.6).toFixed(1)} km/h ${(way * 57.3).toFixed(0).padStart(3)} deg (nose ${noseOf(sim.state).toFixed(0)})`;
  }
  console.log(String(kmh).padStart(3), drive.padEnd(9), row);
}
