// Hold the throttle and nothing else from the grid of the real circuit.
//   pnpm exec tsx tools/sim/hold-w.ts [d] [seconds]
import { createVehicleSim } from '../../src/sim/index.ts';
import { createTrack } from '../../src/track/index.ts';
import { keys, run, slideAngle, yawRate } from '../../tests/sim/probe.ts';
const track = createTrack();
const f = { s: 0, position: [0, 0, 0], tangent: [0, 0, 0], right: [0, 0, 0], up: [0, 0, 0], halfWidth: 0, leftLimit: 0, rightLimit: 0, leftBarrier: 'none', rightBarrier: 'none', curvature: 0, grade: 0, bank: 0 } as any;
let line = '';
for (let s = track.gridS; s < track.gridS + 520; s += 40) { track.frameAt(s, f); line += `${s.toFixed(0)}: k ${f.curvature.toFixed(4)} bank ${(f.bank * 57.3).toFixed(1)} grade ${(f.grade * 100).toFixed(1)}% limits ${f.leftLimit.toFixed(1)}/${f.rightLimit.toFixed(1)}\n`; }
console.log(line);
const sim = createVehicleSim(track);
sim.reset({ s: track.gridS, d: Number(process.argv[2] ?? 0) });
console.log('assists', JSON.stringify(sim.getAssists()));
const st = sim.state;
const c = keys();
c.throttle = 1;
let n = 0;
run(sim, Number(process.argv[3] ?? 24), c, () => {
  if (n++ % 90 === 0) {
    track.frameAt(st.s, f);
    const h = Math.atan2(-st.velocity[0], -st.velocity[2]);
    console.log(`t ${st.time.toFixed(1)} s ${st.s.toFixed(0)} d ${st.d.toFixed(2)} ${(st.speed * 3.6).toFixed(0)} km/h g${st.gear} beta ${(slideAngle(sim) * 57.3).toFixed(1)} yaw ${(yawRate(sim) * 57.3).toFixed(1)} wheel ${((st.steeringWheelAngle / 16) * 57.3).toFixed(1)} thr ${st.engine.throttle.toFixed(2)} tc ${st.tcActive ? 1 : 0} slip ${st.wheels[2].slipRatio.toFixed(3)}/${st.wheels[3].slipRatio.toFixed(3)} wet ${st.wheels.map((w) => w.wetness.toFixed(1)).join('/')} scrape ${st.scrape.toFixed(2)}`);
    void h;
  }
});
