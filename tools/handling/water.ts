// Standing water on the whole pad: what does the sim do with it at speed? Owner: handling director (T4).
import { createVehicleSim } from '../../src/sim/index.ts';
import { createPad } from './pad';
import { DT, G, KMH, bodySlip, controls, groundSpeed } from './util';
function make(grip: number, wetness: number) { const s = createVehicleSim(createPad({ grip, wetness })); return s; }
for (const [name, grip, wet] of [['damp road (grip 0.72, wetness 0.4)', 0.72, 0.4], ['standing water (grip 0.45, wetness 1.0)', 0.45, 1.0]] as const) {
  const out: string[] = [];
  for (const kmh of [60, 100, 140]) {
    // coast for 3 s: drag
    let sim = make(grip, wet); sim.reset({ s: 0, d: 0, speed: kmh * KMH }); const c = controls();
    for (let i = 0; i < Math.round(1 / DT); i++) { c.throttle = sim.state.speed < kmh * KMH ? 1 : 0; sim.step(c); }
    c.throttle = 0; const v0 = sim.state.speed; for (let i = 0; i < Math.round(3 / DT); i++) sim.step(c);
    const coast = (v0 - sim.state.speed) / 3 / G;
    // brake for 1.5 s: grip lengthways
    sim = make(grip, wet); sim.reset({ s: 0, d: 0, speed: kmh * KMH }); c.brake = 1; for (let i = 0; i < Math.round(0.3 / DT); i++) sim.step(c);
    const v1 = sim.state.speed; for (let i = 0; i < Math.round(1.2 / DT); i++) sim.step(c); const brake = (v1 - sim.state.speed) / 1.2 / G; c.brake = 0;
    // steer key held 1.5 s, throttle closed: grip sideways
    sim = make(grip, wet); sim.reset({ s: 0, d: 0, speed: kmh * KMH }); c.steer = 1; let lat = 0, n = 0, beta = 0;
    for (let i = 0; i < Math.round(1.5 / DT); i++) { sim.step(c); if (i > 90) { lat += sim.state.localAcceleration[0] / G; n++; } beta = Math.max(beta, Math.abs(bodySlip(sim.state)) * 57.3); }
    c.steer = 0;
    out.push(`${kmh} km/h: coasting loses ${coast.toFixed(3)} g, braking ${brake.toFixed(2)} g, cornering ${(lat / n).toFixed(2)} g (slip ${beta.toFixed(0)} deg)`);
  }
  console.log(name); for (const o of out) console.log('   ' + o);
}
