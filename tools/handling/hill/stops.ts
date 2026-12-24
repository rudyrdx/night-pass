/**
 * Arcade braking on every slope of the mountain: the car as it was, as it is, and as it was on the same piece of road
 * laid level, which is what it should be downhill.
 *   node --import tsx tools/handling/hill/stops.ts <folder with the other copy's src>
 */
import { SIM_DT, type Track } from '../../../src/core/types.ts';
import { keys } from '../../../tests/sim/probe.ts';
import { carOf, level, mountain, now, speedOf, stretch, type Make } from './road.ts';

const old = await carOf(process.argv[2]);

/** Metres and mean g from one speed to another, and the most a wheel was behind the road, share of its peak slip. */
function stop(make: Make, track: Track, s: number, from: number, to: number, pedal: number, stick: boolean) {
  const sim = make(track, { assists: { drive: 'arcade' } });
  sim.reset({ s, d: 0, speed: from / 3.6 });
  const c = keys();
  c.analog = stick;
  c.brake = pedal;
  let way = 0;
  let t = 0;
  let slip = 0;
  while (speedOf(sim) * 3.6 > to && t < 12) {
    sim.step(c);
    t += SIM_DT;
    way += speedOf(sim) * SIM_DT;
    for (const w of sim.state.wheels) slip = Math.max(slip, -w.slipRatio);
  }
  return { way, g: (from - to) / 3.6 / t / 9.81, slip };
}

const roads = [-0.098, -0.088, -0.084, -0.051, 0, 0.052, 0.076].map((want) => (want === -0.098 ? stretch(want, 60) : stretch(want)));
for (const [from, to] of [[100, 40], [60, 20], [140, 80], [140, 40]] as const) {
  console.log(`\nfrom ${from} to ${to} km/h, metres (g)      was           is            level, same road   is/level   deepest slip was / is / level`);
  for (const [name, pedal, stick] of [['stick, full', 1, true], ['stick, half', 0.5, true], ['key', 1, false]] as const) {
    for (const r of roads) {
      const a = stop(old, mountain, r.s, from, to, pedal, stick);
      const b = stop(now, mountain, r.s, from, to, pedal, stick);
      const l = stop(old, level, r.s, from, to, pedal, stick);
      const one = (x: typeof a) => `${x.way.toFixed(1).padStart(5)} (${x.g.toFixed(2)})`;
      console.log(
        `  ${name.padEnd(12)} ${(100 * r.grade).toFixed(1).padStart(5)} % at ${String(r.s).padStart(4)}   ${one(a)}  ${one(b)}  ${one(l)}   ${r.grade < 0.02 ? (100 * (b.way / l.way - 1)).toFixed(1).padStart(5) + ' %' : a.way === b.way ? '  as it was' : '  CHANGED'}    ${a.slip.toFixed(3)} / ${b.slip.toFixed(3)} / ${l.slip.toFixed(3)}`,
      );
    }
  }
}
