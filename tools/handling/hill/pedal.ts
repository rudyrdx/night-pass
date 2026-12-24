/**
 * How hard the Arcade car slows on a 9 % descent for every press of the brake, against the car as it was there and
 * on a level road. It has to rise without a step and start from the car as it was with the pedal up.
 *   node --import tsx tools/handling/hill/pedal.ts <folder with the other copy's src>
 */
import { keys, run } from '../../../tests/sim/probe.ts';
import { straight } from '../../../tests/sim/tracks.ts';
import { carOf, now, speedOf, type Make } from './road.ts';

const old = await carOf(process.argv[2]);
const slows = (make: Make, grade: number, pedal: number, kmh: number, grip: number): number => {
  const sim = make(straight({ grade, grip, roughness: 0 }), { assists: { drive: 'arcade' } });
  sim.reset({ s: 0, d: 0, speed: kmh / 3.6 });
  const c = keys();
  c.analog = true;
  c.brake = pedal;
  run(sim, 0.3, c);
  const v = speedOf(sim);
  run(sim, 0.7, c);
  return (v - speedOf(sim)) / 0.7 / 9.81;
};
for (const [kmh, grip] of [[100, 0.75], [60, 0.75], [100, 1]] as const) {
  console.log(`\n${kmh} km/h, grip ${grip}: slowing in g\npedal   level    downhill was   is     more than was   step from the last press: level / is`);
  let last = [0, 0];
  for (let i = 0; i <= 20; i++) {
    const p = i / 20;
    const [flat, was, is] = [slows(old, 0, p, kmh, grip), slows(old, -0.09, p, kmh, grip), slows(now, -0.09, p, kmh, grip)];
    console.log(`${p.toFixed(2)}    ${flat.toFixed(3)}      ${was.toFixed(3)}      ${is.toFixed(3)}      ${(is - was).toFixed(4)}          ${i ? `${(flat - last[0]!).toFixed(3)} / ${(is - last[1]!).toFixed(3)}` : ''}`);
    last = [flat, is];
  }
}
