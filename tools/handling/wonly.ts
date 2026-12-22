// Hold the throttle key and nothing else from the grid on the real circuit. Owner: handling director (T4).
import { createVehicleSim } from '../../src/sim/index.ts';
import { createTrack } from '../../src/track/index.ts';
import type { Assists, TrackFrame } from '../../src/core/types';
import { DEG, DT, KMH, bodySlip, controls, groundSpeed, heading, wrap, yawRateRight } from './util';
const track = createTrack();
const fr = { s: 0, position: [0, 0, 0], tangent: [0, 0, 0], right: [0, 0, 0], up: [0, 0, 0] } as unknown as TrackFrame;
const args = process.argv.slice(2);
const assists: Partial<Assists> = {};
const car: Record<string, number> = {};
let seconds = 30, every = 1, d0 = 0, s0 = track.gridS;
for (const a of args) {
  const m = /^(\w+)=(-?[\d.]+|true|false)$/.exec(a); if (!m) continue;
  if (m[1] === 'tc') assists.tractionControl = m[2] === 'true';
  else if (m[1] === 'help') assists.steeringHelp = Number(m[2]);
  else if (m[1] === 'seconds') seconds = Number(m[2]);
  else if (m[1] === 'every') every = Number(m[2]);
  else if (m[1] === 'd') d0 = Number(m[2]);
  else if (m[1] === 's') s0 = Number(m[2]);
  else car[m[1]] = Number(m[2]);
}
const sim = createVehicleSim(track, { assists, car: car as never });
sim.reset({ s: s0, d: d0 });
console.log(`grid s ${s0} d ${d0}; assists ${JSON.stringify(sim.getAssists())}; overrides ${JSON.stringify(car)}`);
const c = controls(); c.throttle = 1;
const st = sim.state; let maxV = 0, hits = 0; const ev: any[] = [];
for (let i = 0; i < Math.round(seconds / DT); i++) {
  sim.step(c); ev.length = 0; sim.drainEvents(ev); for (const e of ev) if (e.type === 'impact') hits++;
  maxV = Math.max(maxV, groundSpeed(st));
  if ((i + 1) % Math.round(every / DT) === 0) {
    track.frameAt(st.s, fr); const he = wrap(heading(st) - Math.atan2(-fr.tangent[0], -fr.tangent[2])) / DEG;
    console.log(`t ${st.time.toFixed(1).padStart(4)} s ${st.s.toFixed(0).padStart(4)} d ${st.d.toFixed(2).padStart(5)} v ${(groundSpeed(st) / KMH).toFixed(0).padStart(3)} km/h  nose ${he.toFixed(1).padStart(6)} deg off  slip ${(bodySlip(st) / DEG).toFixed(1).padStart(5)}  yaw ${(yawRateRight(st) / DEG).toFixed(1).padStart(6)}  wheel ${(st.wheels[0].steerAngle / DEG).toFixed(1).padStart(5)} (in ${st.steerInput.toFixed(2)})  g${st.gear} ${st.engine.rpm.toFixed(0).padStart(4)} rpm thr ${st.engine.throttle.toFixed(2)} tc ${st.tcActive ? 1 : 0}  rear slide ${Math.max(st.wheels[2].slide, st.wheels[3].slide).toFixed(2)} sr ${st.wheels[2].slipRatio.toFixed(2)}/${st.wheels[3].slipRatio.toFixed(2)}  wet ${st.wheels.map((w) => w.wetness.toFixed(1)).join('/')}  scrape ${st.scrape.toFixed(2)} hits ${hits}`);
  }
}
console.log(`top speed ${(maxV / KMH).toFixed(0)} km/h, end s ${st.s.toFixed(0)} d ${st.d.toFixed(2)} v ${(groundSpeed(st) / KMH).toFixed(0)} km/h, impacts ${hits}`);
