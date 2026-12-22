// Full steer held: how much grip in the first second, does it hunt later, and what is a flick worth?
//   node --import tsx tools/sim/hold.ts "steerPeakFast=0.2" ...
import { createVehicleSim, CAR } from '../../src/sim/index.ts';
import { straight } from '../../tests/sim/tracks.ts';
import { keys, run } from '../../tests/sim/probe.ts';
import { flick } from '../../tests/sim/measure.ts';
const base = { ...CAR };
for (const v of process.argv.slice(2)) {
  Object.assign(CAR, base);
  for (const a of v.split(' ').filter(Boolean)) { const [k, x] = a.split('='); (CAR as unknown as Record<string, number>)[k!] = Number(x); }
  const out: string[] = [];
  for (const kmh of [80, 100, 120, 160]) {
    const sim = createVehicleSim(straight({ grip: 0.78 }));
    sim.reset({ s: 0, d: 0, speed: kmh / 3.6 });
    const c = keys();
    let lo = 9, hi = 0, first = 0;
    run(sim, 5, c, (t) => {
      c.steer = 1;
      c.throttle = Math.min(1, Math.max(0, (kmh / 3.6 - sim.state.speed) * 0.6 + 0.12));
      if (t < 1) first = Math.max(first, sim.state.localAcceleration[0] / 9.81);
      if (t < 1.5) return;
      const g = (sim.state.speed * -sim.state.angularVelocity[1]) / 9.81;
      lo = Math.min(lo, g); hi = Math.max(hi, g);
    });
    out.push(`${kmh}: ${first.toFixed(2)} g, then ${lo.toFixed(2)}-${hi.toFixed(2)}`);
  }
  console.log((v || 'as is').padEnd(32), out.join('  '), ` flick 60/80/90: ${[60, 80, 90].map((s) => (flick(s, 0.78) * 100).toFixed(0)).join('/')} %`);
}
