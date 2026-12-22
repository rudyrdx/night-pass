// The game's autopilot on the real circuit: does it still get round, and how fast?
//   node --import tsx tools/sim/pilot.ts [pace] [laps]
import { createVehicleSim } from '../../src/sim/index.ts';
import { createTrack } from '../../src/track/index.ts';
import { Autopilot } from '../../src/game/autopilot.ts';
import { events, keys, slideAngle } from '../../tests/sim/probe.ts';
const pace = Number(process.argv[2] ?? 0.85);
const laps = Number(process.argv[3] ?? 1);
const track = createTrack();
const sim = createVehicleSim(track);
sim.reset({ s: track.gridS, d: 0 });
const pilot = new Autopilot(track, sim.info, { pace });
const c = keys();
const st = sim.state;
let done = 0;
let hits = 0;
let slide = 0;
let off = 0;
let last = st.s;
let t0 = 0;
for (let i = 0; i < 120 * 300 * laps && done < laps; i++) {
  // 'learn': what the autopilot would do if it read the steering limit as it is now.
  if (process.argv[4] === 'learn' && Math.abs(st.steerInput) > 0.02) {
    (pilot as unknown as { lock: number }).lock = Math.max(0.02, (st.wheels[0].steerAngle + st.wheels[1].steerAngle) / 2 / st.steerInput);
  }
  pilot.drive(st, 1 / 120, false, c);
  sim.step(c);
  for (const e of events(sim)) if (e.type === 'impact') hits++;
  slide = Math.max(slide, Math.abs(slideAngle(sim)) * 57.3);
  const s = Math.round(st.s / 5) % pilot.line.count;
  off = Math.max(off, Math.abs(st.d - pilot.line.offset[s]!));
  if (last > track.length * 0.9 && st.s < track.length * 0.1) {
    done++;
    console.log(`lap ${done}: ${(st.time - t0).toFixed(2)} s`);
    t0 = st.time;
  }
  last = st.s;
  if (pilot.stuck) {
    console.log(`stuck at s ${st.s.toFixed(0)}`);
    break;
  }
}
console.log(`pace ${pace}: hits ${hits}, largest slide ${slide.toFixed(1)} deg, farthest off its line ${off.toFixed(2)} m, time ${st.time.toFixed(1)}`);
