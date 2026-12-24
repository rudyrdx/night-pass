/**
 * A dab of the brake in a slide round a descending bend: what it costs, against the same dab in the same bend laid
 * level, by the car as it was and as it is.
 *   node --import tsx tools/handling/hill/dab.ts <folder with the other copy's src>
 */
import { keys, run, slideAngle } from '../../../tests/sim/probe.ts';
import { arcs, sloped } from '../../../tests/sim/tracks.ts';
import { carOf, now, speedOf, type Make } from './road.ts';

const old = await carOf(process.argv[2]);
const DOWN = -0.09;

function dab(make: Make, slope: number, kmh: number, pedal: number, foot: number, stick: boolean) {
  const v = kmh / 3.6;
  const bend = arcs([[25, 0], [900, (0.8 * 0.75 * 9.81) / v ** 2]], { grip: 0.75, wall: 60, roughness: 0 });
  const sim = make(slope ? sloped(bend, () => slope, (s) => slope * s) : bend, { assists: { drive: 'arcade' } });
  sim.reset({ s: 5, d: 0, speed: v });
  const c = keys();
  c.analog = stick;
  c.throttle = 1;
  run(sim, 2, c, (t) => {
    c.steer = t < 0.5 ? 1 : 0;
    c.handbrake = t > 0.15 && t < 0.35 ? 1 : 0;
  });
  const before = speedOf(sim);
  const angle = (-slideAngle(sim) * 180) / Math.PI;
  c.throttle = foot;
  c.brake = pedal;
  run(sim, 0.3, c);
  // The key takes a moment to come up again: that belongs to the dab.
  c.brake = 0;
  c.throttle = 1;
  run(sim, 0.1, c);
  return { lost: (before - speedOf(sim)) * 3.6, before: before * 3.6, angle, after: (-slideAngle(sim) * 180) / Math.PI };
}

console.log('km/h lost in 0.3 s        level   down was   down is   is/level    speed level/was/is     angle before and after: level, was, is');
for (const stick of [true, false]) for (const foot of [0, 1]) for (const kmh of [60, 80, 100]) for (const pedal of stick ? [1, 0.5, 0.2, 0] : [1, 0]) {
  const l = dab(old, 0, kmh, pedal, foot, stick);
  const a = dab(old, DOWN, kmh, pedal, foot, stick);
  const b = dab(now, DOWN, kmh, pedal, foot, stick);
  const deg = (x: typeof l) => `${x.angle.toFixed(0)} ${x.after.toFixed(1)}`;
  console.log(
    `${stick ? 'stick' : 'keys '} ${String(kmh).padStart(3)} km/h pedal ${pedal.toFixed(1)} throttle ${foot}  ${l.lost.toFixed(2).padStart(5)}   ${a.lost.toFixed(2).padStart(5)}     ${b.lost.toFixed(2).padStart(5)}    ${pedal ? (100 * (b.lost / l.lost - 1)).toFixed(1).padStart(5) + ' %' : a.lost === b.lost ? 'as it was' : '  CHANGED'}    ${l.before.toFixed(1)} / ${a.before.toFixed(1)} / ${b.before.toFixed(1)}    ${deg(l)}, ${deg(a)}, ${deg(b)}`,
  );
}
