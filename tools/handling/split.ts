import { createVehicleSim } from '../../src/sim/index.ts';
import { createPad } from './pad';
import { DEG, DT, KMH, bodySlip, controls, heading, wrap } from './util';
// Left wheels cross standing water (grip 0.45) for `len` metres while the right side stays on damp asphalt (0.72).
function run(label: string, kmh: number, len: number, act: 'brake' | 'throttle' | 'coast', steerAfter: boolean, gear2 = false) {
  const z0 = -60;
  const pad = createPad({ grip: 0.72, gripAt: (x, z) => (x < 0 && z < z0 && z > z0 - len ? 0.45 : 0.72) });
  const sim = createVehicleSim(pad);
  sim.reset({ s: 0, d: 0, speed: kmh * KMH });
  const c = controls();
  let betaMax = 0, yawMax = 0, spun = false, xEnd = 0;
  const h0 = heading(sim.state);
  for (let i = 0; i < Math.round(8 / DT); i++) {
    const st = sim.state;
    const inZone = st.position[2] < z0 + 5;
    c.throttle = act === 'throttle' ? 1 : !inZone && st.speed < kmh * KMH ? 1 : 0;
    c.brake = act === 'brake' && inZone ? 1 : 0;
    // optional: the simplest human correction, a tap against the heading error
    const he = wrap(heading(st) - h0); // + = pointing left
    c.steer = steerAfter && Math.abs(he) > 2 * DEG ? (he > 0 ? 1 : -1) : 0;
    sim.step(c);
    betaMax = Math.max(betaMax, Math.abs(bodySlip(sim.state)) / DEG);
    yawMax = Math.max(yawMax, Math.abs(wrap(heading(sim.state) - h0)) / DEG);
    if (Math.abs(bodySlip(sim.state)) > 45 * DEG && sim.state.speed > 3) spun = true;
    xEnd = sim.state.position[0];
    if (act === 'brake' && sim.state.speed < 1) break;
  }
  console.log(`${label.padEnd(74)} heading swings ${yawMax.toFixed(1).padStart(5)} deg, body slip max ${betaMax.toFixed(1).padStart(5)} deg, ends ${xEnd.toFixed(1).padStart(6)} m sideways${spun ? '  SPUN' : ''}`);
}
run('brake from 100 km/h, left side in water for 30 m, no steering', 100, 30, 'brake', false);
run('brake from 100 km/h, left side in water for 30 m, tap against the swing', 100, 30, 'brake', true);
run('brake from 100 km/h, left side in water all the way, no steering', 100, 400, 'brake', false);
run('brake from 100 km/h, left side in water all the way, tap against the swing', 100, 400, 'brake', true);
run('flat out from 60 km/h, left side in water for 30 m, no steering', 60, 30, 'throttle', false);
run('flat out from 60 km/h, left side in water for 30 m, tap against the swing', 60, 30, 'throttle', true);
run('coast at 100 km/h, left side in water for 30 m, no steering', 100, 30, 'coast', false);
