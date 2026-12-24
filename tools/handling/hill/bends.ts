/**
 * Braking downhill into the three bends at the foot of the steepest descents: does the car stay in hand? The same hands
 * drive the car as it was and as it is, on stick and keys, half and full brake, at speeds that fit and that do not.
 *   node --import tsx tools/handling/hill/bends.ts <folder with the other copy's src>
 */
import { keys, run } from '../../../tests/sim/probe.ts';
import { newTrackFrame } from '../../../src/game/maths.ts';
import type { Vec3 } from '../../../src/core/types.ts';
import { carOf, mountain, now, speedOf, type Make } from './road.ts';

const old = await carOf(process.argv[2]);
const f = newTrackFrame();
const at: Vec3 = [0, 0, 0];

/** Where each bend begins to turn, and the speed it takes with these tyres, km/h. */
const BENDS = [2540, 2910, 3240].map((apex) => {
  const k = (s: number) => Math.abs(mountain.frameAt(s, f).curvature);
  let s = apex;
  while (k(s) > 0.15 * k(apex)) s -= 1;
  return { apex, radius: 1 / k(apex), from: s, fits: 3.6 * Math.sqrt((0.95 * 0.75 * 9.81) / k(apex)) };
});

type Hands = 'follows' | 'throws';
interface Drive {
  slide: number;
  asked: number;
  wide: number;
  out: number;
  locked: number;
  speed: number;
  hits: number;
  path: [number, number][];
}

/** Brakes from `ahead` metres before the bend until well into it. `follows`: steers along the middle; `throws`: turns in hard and holds it. */
function drive(make: Make, bend: (typeof BENDS)[number], entry: number, pedal: number, stick: boolean, hands: Hands, ahead: number): Drive {
  const sim = make(mountain, { assists: { drive: 'arcade' } });
  sim.reset({ s: bend.from - ahead - 10, d: 0, speed: entry / 3.6 });
  const c = keys();
  c.analog = stick;
  const o: Drive = { slide: 0, asked: 0, wide: 0, out: 0, locked: 0, speed: 0, hits: 0, path: [] };
  const inside = sim as unknown as { slide: { mix: number } };
  const turn = Math.sign(mountain.frameAt(bend.apex, f).curvature);
  run(sim, 4, c, () => {
    const st = sim.state;
    const v = speedOf(sim);
    c.brake = st.s > bend.from - ahead ? pedal : 0;
    if (hands === 'throws') c.steer = st.s > bend.from + 3 ? turn * (stick ? 0.8 : 1) : 0;
    else {
      const look = 4 + 0.35 * v;
      mountain.toWorld(st.s + look, 0, at);
      const way = Math.atan2(at[0] - st.position[0], -(at[2] - st.position[2]));
      const going = Math.atan2(st.velocity[0], -st.velocity[2]);
      const miss = Math.atan2(Math.sin(way - going), Math.cos(way - going));
      const want = (2 * miss * v * v) / look / (1.05 * 0.75 * 9.81);
      c.steer = stick ? Math.max(-1, Math.min(1, want)) : Math.abs(want) > 0.45 ? Math.sign(want) : 0;
    }
    // What the tail does, not the nose: at a crawl on full lock the nose points 20 degrees off the way without any slide.
    o.slide = Math.max(o.slide, (Math.min(Math.abs(st.wheels[2].slipAngle), Math.abs(st.wheels[3].slipAngle)) * 180) / Math.PI);
    o.asked = Math.max(o.asked, inside.slide.mix);
    o.wide = Math.max(o.wide, Math.abs(st.d));
    if (v > 5 && st.wheels.some((w) => w.angularVelocity * 0.295 < 0.15 * v)) o.locked += 1000 / 120;
    if (st.scrape > 0 && !o.hits) o.hits = v * 3.6;
    o.path.push([st.position[0], st.position[2]]);
    return v < 4 || o.hits > 0;
  });
  o.speed = speedOf(sim) * 3.6;
  return o;
}

let worse = 0;
let better = 0;
let n = 0;
for (const b of BENDS) {
  console.log(`\nbend at ${b.apex}, radius ${b.radius.toFixed(0)} m, takes about ${b.fits.toFixed(0)} km/h, turns from ${b.from}`);
  console.log('hands            entry km/h, brake from      tail slides, deg   slide state     widest, m       wheel stopped, ms   touches wall at km/h');
  for (const hands of ['follows', 'throws'] as const) for (const stick of [true, false]) for (const pedal of [1, 0.5]) for (const [over, ahead] of [[1.25, 8], [1.6, 25], [2, 25]] as const) {
    if (!stick && pedal < 1) continue;
    const entry = b.fits * over;
    const a = drive(old, b, entry, pedal, stick, hands, ahead);
    const z = drive(now, b, entry, pedal, stick, hands, ahead);
    n++;
    const bad = z.slide > a.slide + 1 || z.asked > a.asked + 0.05 || z.wide > a.wide + 0.3 || z.locked > a.locked + 30 || (z.hits > 0 && a.hits === 0);
    if (bad) worse++;
    if (z.wide < a.wide - 0.3 || (a.hits > 0 && z.hits === 0)) better++;
    const two = (x: number, y: number, d = 1) => `${x.toFixed(d).padStart(5)} / ${y.toFixed(d).padStart(5)}`;
    console.log(
      `${hands} ${stick ? 'stick' : 'keys '} ${pedal.toFixed(1)}   ${entry.toFixed(0).padStart(3)}, ${ahead} m before       ${two(a.slide, z.slide)}     ${two(a.asked, z.asked, 2)}   ${two(a.wide, z.wide)}    ${two(a.locked, z.locked, 0)}       ${two(a.hits, z.hits, 0)}   ${bad ? 'WORSE' : ''}`,
    );
  }
}
console.log(`\n${n} drives: ${worse} worse than before, ${better} closer to the line or clear of the wall where it was not`);
