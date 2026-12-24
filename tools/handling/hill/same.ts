/**
 * Is the Arcade car the one it was wherever the brake is up or the road does not fall? Drives both side by side with the
 * same wild hands, on every map and on the level test tracks, and compares everything inside them after every step, up
 * to the first press of the brake on a road that falls. Says as well how much braking uphill and on the level that was.
 *   node --import tsx tools/handling/hill/same.ts <folder with the other copy's src>
 */
import type { Track, VehicleSim } from '../../../src/core/types.ts';
import { createCityTrack } from '../../../src/track-city/index.ts';
import { createYardTrack } from '../../../src/track-yard/index.ts';
import { random } from '../../../tests/sim/measure.ts';
import { keys } from '../../../tests/sim/probe.ts';
import { circuit, newSample, straight } from '../../../tests/sim/tracks.ts';
import { carOf, mountain, now, type Make } from './road.ts';

const old = await carOf(process.argv[2]);

/** The first number or flag inside the two that is not the same; fields only one of them has are left out. */
function unlike(a: unknown, b: unknown, name: string, seen: Set<unknown>): string {
  if (typeof a === 'number' || typeof a === 'boolean') return Object.is(a, b) ? '' : `${name} was ${a}, is ${b}`;
  if (a === null || typeof a !== 'object' || b === null || typeof b !== 'object' || seen.has(a)) return '';
  seen.add(a);
  if (name.endsWith('.track') || name.endsWith('.p')) return '';
  for (const k of Object.keys(a)) {
    if (!(k in b)) continue;
    const wrong = unlike((a as never)[k], (b as never)[k], `${name}.${k}`, seen);
    if (wrong) return wrong;
  }
  return '';
}

const ground = newSample();
/** Metres the road falls per metre along the car's way. */
function fall(track: Track, sim: VehicleSim): number {
  const { position: x, velocity: v, s } = sim.state;
  const n = track.sampleSurface(x[0], x[2], ground, s).normal;
  return (n[0] * v[0] + n[2] * v[2]) / (n[1] * Math.max(1, Math.hypot(v[0], v[2])));
}

let bad = 0;
let drives = 0;
/** Seconds compared: all of them, braking uphill, braking on the level, on a descent with the brake up; and with a slide in them. */
const time = { all: 0, up: 0, level: 0, coasting: 0, slide: 0 };
function compare(name: string, track: Track, s: number, seconds: number, seed: number, stick: boolean, brakes: boolean): void {
  const r = random(seed * 7919 + (stick ? 1 : 0));
  const make = (m: Make) => {
    const sim = m(track, { assists: { drive: 'arcade' } });
    sim.reset({ s, d: 0, speed: 8 + 24 * random(seed)() });
    return sim;
  };
  const [a, b] = [make(old), make(now)];
  const c = keys();
  c.analog = stick;
  drives++;
  let foot = 0;
  for (let i = 0; i < seconds * 120; i++) {
    if (i % 24 === 0) {
      const back = Math.abs(a.state.d) > 1.5 ? -Math.sign(a.state.d) * Math.sign(a.state.speed || 1) : 0;
      c.steer = r() < 0.6 ? back : r() < 0.4 ? 0 : r() < 0.5 ? 1 : -1;
      if (stick) c.steer *= r();
      c.throttle = r() < 0.7 ? (stick ? r() : 1) : 0;
      c.brake = brakes && r() < 0.35 ? (stick ? r() : 1) : 0;
      c.handbrake = r() < 0.08 ? 1 : 0;
    }
    // The key comes up slowly: the brake is on for a while after it.
    foot = c.brake > 0 ? 0.3 : foot - 1 / 120;
    const falls = fall(track, a);
    if (foot > 0 && falls > 0.004) return;
    a.step(c);
    b.step(c);
    time.all += 1 / 120;
    if (foot > 0) time[falls < -0.004 ? 'up' : 'level'] += 1 / 120;
    else if (falls > 0.02) time.coasting += 1 / 120;
    if ((b as unknown as { sliding: number }).sliding > 0) time.slide += 1 / 120;
    const wrong = unlike(a, b, 'sim', new Set());
    if (wrong) {
      bad++;
      console.log(`DIFFERENT ${name}, seed ${seed}, ${stick ? 'stick' : 'keys'}, step ${i}, road falls by ${falls.toFixed(4)}: ${wrong}`);
      return;
    }
  }
}
for (const stick of [true, false]) {
  for (let i = 0; i < 40; i++) {
    compare('mountain uphill', mountain, 370 + ((i * 37) % 1500), 12, i, stick, true);
    compare('mountain downhill, brake up', mountain, 2030 + ((i * 41) % 1200), 12, i, stick, false);
  }
  for (let i = 0; i < 12; i++) {
    compare('city', createCityTrack(), i * 250, 20, i, stick, true);
    compare('yard', createYardTrack(), i * 240, 20, i, stick, true);
    compare('level straight', straight({ grip: i % 2 ? 0.75 : 1, wall: 60 }), 0, 20, i, stick, true);
    compare('level lap', circuit(), 5, 20, i, stick, true);
    compare('climb', straight({ grip: 0.75, grade: 0.09, wall: 60 }), 0, 20, i, stick, true);
  }
}
const sec = (x: number) => `${x.toFixed(0)} s`;
console.log(`${drives} drives, ${sec(time.all)}: braking uphill ${sec(time.up)}, braking on the level ${sec(time.level)}, going downhill with the brake up ${sec(time.coasting)}, in a slide ${sec(time.slide)}`);
console.log(bad ? `${bad} DIFFERENT` : 'every bit the same');
process.exit(bad ? 1 : 0);
