/**
 * Prints the car's numbers against their targets.
 *   pnpm exec tsx tools/sim/bench.ts            everything
 *   pnpm exec tsx tools/sim/bench.ts corners    also search corner techniques (slow)
 */
import { createVehicleSim } from '../../src/sim/index.ts';
import { circuit, straight } from '../../tests/sim/tracks.ts';
import { finite, keys, run } from '../../tests/sim/probe.ts';
import * as m from '../../tests/sim/measure.ts';
import { compareEntries } from '../../tests/sim/driver.ts';

let failed = 0;
function row(name: string, got: number, unit: string, lo: number, hi: number, digits = 2): void {
  const ok = got >= lo && got <= hi;
  if (!ok) failed++;
  const range = lo === -Infinity ? `under ${hi}` : hi === Infinity ? `over ${lo}` : `${lo} to ${hi}`;
  console.log(`${ok ? '  ok  ' : ' MISS '} ${name.padEnd(46)} ${got.toFixed(digits).padStart(9)} ${unit.padEnd(6)} ${range}`);
}

console.log('result check                                                got        target');
for (const [name, t] of [['flat', {}], ['10 % hill', { grade: 0.1 }], ['damp cross slope', { cross: 0.06, grade: -0.08, grip: 0.75 }]] as const) {
  const r = m.parked(t);
  row(`parked 5 s, ${name}: drift`, r.drift * 1000, 'mm', -Infinity, 2);
}
row('idle ripple', m.parked().rpm, 'rpm', -Infinity, 15, 1);
row('0-100 km/h dry', m.sprint(1, 100).time, 's', 9, 10.5);
row('0-100 km/h damp (0.78)', m.sprint(m.DAMP, 100).time, 's', 8.8, 10.5);
row('0-400 m dry', m.sprint(1, 100).quarter, 's', 16.2, 17.2);
row('0-160 by hand minus automatic', m.sprint(1, 160, 6400).time - m.sprint(1, 160).time, 's', -0.15, 0.15);
row('top speed', m.topSpeed(), 'km/h', 185, 205, 1);
const dry = m.stop(1);
row('100-0 km/h dry, ABS', dry.distance, 'm', 38, 44, 1);
row('  sideways', dry.drift, 'm', -Infinity, 0.3);
row('100-0 km/h damp, ABS', m.stop(m.DAMP).distance, 'm', 50, 57, 1);
row('100-0 km/h dry, no ABS', m.stop(1, { abs: false }).distance, 'm', 44, 60, 1);
const a = m.cornering(1);
const b = m.cornering(0.75);
row('steady cornering, dry', a.g, 'g', 0.86, 0.95, 3);
row('  share of that at grip 0.75', b.g / a.g, '', 0.7, 0.8, 3);
row('  front minus rear slip at the limit, dry', a.front - a.rear, 'deg', 0.8, 4);
row('  same at grip 0.75', b.front - b.rear, 'deg', 0.8, 4);
row('  roll', a.rollPerG, 'deg/g', 3.5, 5);
row('pitch under braking', m.pitchPerG(), 'deg/g', 1.5, 2.3);
row('power slide 2nd gear, grip 0.75, TC off', m.powerSlide(45, 0.75, false).slide, 'deg', 10, 60, 1);
row('  TC on', m.powerSlide(45, 0.75, true).slide, 'deg', -Infinity, 7, 1);
for (const v of [100, 150]) {
  for (const g of [1, m.DAMP]) {
    for (const t of ['hold', 'full', 'off'] as const) {
      const r = m.keyStep(v, g, t);
      row(`key 1 s at ${v}, grip ${g}, throttle ${t}: slide`, r.slide, 'deg', -Infinity, 15, 1);
      row('  straight after', r.straight, 's', -Infinity, 2.5);
    }
  }
}
for (const g of [1, m.DAMP]) {
  const l = m.laneChange(90, g);
  row(`lane change at 90 km/h, grip ${g}: settled after`, l.settle, 's', -Infinity, 3);
}
const lift = m.liftOff(97, m.DAMP, 3);
row('lift in 3rd at 97 km/h: yaw rate rise', lift.yawRise * 100, '%', 8, 25, 1);
row('  largest slide', lift.worst, 'deg', -Infinity, 12, 1);
row('flick at 90 km/h: more peak yaw rate', m.flick(90, m.DAMP) * 100, '%', 12, 80, 1);
const h = m.handbrakeTurn(50, m.DAMP);
row('handbrake 0.6 s at 50 km/h: turned in 1.2 s', h.turned, 'deg', 70, 180, 0);
row('  drive back after', h.drive, 's', -Infinity, 0.5);
for (const [v, d] of [[120, 30], [180, 90], [100, 10]] as const) {
  const r = m.wallHit(v, d);
  row(`wall at ${v} km/h and ${d} deg: past the wall`, r.over * 1000, 'mm', -Infinity, 20);
  row('  drives away', r.moved, 'm', 1, Infinity, 1);
}
{
  const sim = createVehicleSim(circuit(0.78));
  const c = keys();
  const mash = m.monkey(99);
  let bad = 0;
  run(sim, 600, c, () => {
    mash(c);
    if (!finite(sim) || Math.abs(sim.state.d) > 5.5) bad++;
  });
  row('10 min of random keys: bad steps', bad, '', -Infinity, 0, 0);
}
{
  let ms = Infinity;
  for (let k = 0; k < 6; k++) {
    const sim = createVehicleSim(straight({ wall: 6 }));
    const c = keys();
    const mash = m.monkey(3);
    const t = performance.now();
    run(sim, 60, c, () => mash(c));
    ms = Math.min(ms, performance.now() - t);
  }
  row('60 simulated seconds take', ms, 'ms', -Infinity, 250, 0);
}
if (process.argv.includes('corners')) {
  for (const r of compareEntries()) {
    row(`${r.name}: rotated entry gains`, r.tidy.result.time - r.rotated.result.time, 's', 0.1, 1);
    console.log(`         plans: ${JSON.stringify(r.tidy.plan)} / ${JSON.stringify(r.rotated.plan)}`);
    const t = (x: number) => (Number.isFinite(x) ? `${x.toFixed(2)} s` : 'off the road');
    console.log(`         only the braking moved: tidy plan braking later ${t(r.later.result.time)}; rotated plan braking earlier ${t(r.earlier.result.time)}`);
    console.log(`         tidy ${r.tidy.result.time.toFixed(2)} s, rotated ${r.rotated.result.time.toFixed(2)} s, with handbrake ${r.pivot.result.time.toFixed(2)} s`);
  }
}
console.log(failed === 0 ? '\nall targets met' : `\n${failed} missed`);
