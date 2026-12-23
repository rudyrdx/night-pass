/**
 * The keys of commit d51ebec are the reference: the owner drove that car on a keyboard and called it great. This drives
 * plain key drives (starting with the handbrake, by lifting, by throttle; holding; opening and closing; changing
 * direction; letting go; one drive with everything, on the real maps too) and compares every tenth of a second with a
 * recording made at that commit.
 *   node --import tsx tools/handling/arcade-c/keys-same.ts            compare; ends with an error if anything moved
 *   node --import tsx tools/handling/arcade-c/keys-same.ts record     make the recording again (only at the reference)
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createVehicleSim } from '../../../src/sim/index.ts';
import type { Track } from '../../../src/core/types.ts';
import { createTrack } from '../../../src/track/index.ts';
import { createCityTrack } from '../../../src/track-city/index.ts';
import { straight } from '../../../tests/sim/tracks.ts';
import { keys } from '../../../tests/sim/probe.ts';
import { DT, noseOf, random } from './hands.ts';

const FILE = new URL('./keys-d51ebec.json', import.meta.url);
/** `time:keys`: r right, l left, w throttle, s brake, h handbrake, - nothing. */
const PLANS: Record<string, string> = {
  'start: handbrake tap': '0:w 0.3:rw 0.45:rwh 0.65:rw 0.9:w',
  'start: handbrake 0.35 s, key kept 1.5 s': '0:w 0.3:lwh 0.65:lw 1.8:w',
  'start: lift and turn in': '0:w 0.4:- 0.45:r 1.0:rw 1.4:w',
  'start: throttle out of a bend': '0:r 0.9:rw 2.9:w',
  'hold with taps': '0:w 0.3:rw 0.45:rwh 0.65:rw 0.9:w 1.6:rw 1.75:w 2.2:lw 2.35:w 2.9:rw 3.1:w 3.6:lw 3.7:w',
  'open and close': '0:w 0.3:rw 0.45:rwh 0.65:rw 0.9:w 1.5:rw 2.3:w 3:lw 3.35:w',
  'close to the end': '0:w 0.3:rw 0.45:rwh 0.65:rw 0.9:w 1.5:lw 2.2:w',
  'to the other side': '0:w 0.3:rw 0.45:rwh 0.65:rw 0.9:w 1.5:l 1.75:lw 2.1:w 3:r 3.2:rw 3.5:w',
  'swing let go in the middle': '0:w 0.3:rw 0.45:rwh 0.65:rw 0.9:w 1.5:l 1.8:w',
  'all let go': '0:w 0.3:rw 0.45:rwh 0.65:rw 0.9:w 1.6:-',
  'lift and catch again': '0:w 0.3:rw 0.45:rwh 0.65:rw 0.9:w 1.6:- 1.9:w 2.6:r 3.1:rw 3.4:w',
  'key held for 2.2 s': '0:w 0.3:rw 0.45:rwh 0.65:rw 2.5:w',
  'on the brake in a slide': '0:w 0.3:rw 0.45:rwh 0.65:rw 0.9:w 1.6:s 2:rw 2.4:w',
  'tidy: brake, turn, taps, throttle': '0:s 0.8:rs 1.2:r 1.5:rw 1.7:w 1.9:rw 2.1:w 2.3:rw 2.5:w',
};
const SECONDS = 5;

type Row = [x: number, z: number, nose: number, kmh: number, wheel: number];
function drives(): Record<string, Row[]> {
  const out: Record<string, Row[]> = {};
  const go = (name: string, track: Track, start: { s: number; d: number; speed: number }, seconds: number, at: (t: number, i: number) => string, hp = 130): void => {
    const sim = createVehicleSim(track, { assists: { drive: 'arcade' }, power: hp });
    sim.reset(start);
    const c = keys();
    const rows: Row[] = [];
    for (let i = 0; i < seconds / DT; i++) {
      const k = at(i * DT, i);
      c.steer = k.includes('r') ? 1 : k.includes('l') ? -1 : 0;
      c.throttle = k.includes('w') ? 1 : 0;
      c.brake = k.includes('s') ? 1 : 0;
      c.handbrake = k.includes('h') ? 1 : 0;
      sim.step(c);
      const v = sim.state.velocity;
      if (i % 12 === 11) rows.push([sim.state.position[0], sim.state.position[2], noseOf(sim.state), Math.hypot(v[0], v[2]) * 3.6, (sim.state.steeringWheelAngle * 57.3) / 16].map((x) => Math.round(x * 1e4) / 1e4) as Row);
    }
    out[name] = rows;
  };
  const pad = straight({ grip: 0.75 });
  for (const [name, text] of Object.entries(PLANS)) {
    const plan = text.split(' ').map((p) => p.split(':')).map(([t, k]) => ({ t: Number(t), k: k! }));
    for (const kmh of [45, 65, 95]) go(`${name}, ${kmh} km/h`, pad, { s: 0, d: 0, speed: kmh / 3.6 }, SECONDS, (t) => plan.filter((p) => p.t <= t + 1e-9).at(-1)!.k);
  }
  for (const [name, track] of [['mountain', createTrack()], ['city', createCityTrack()]] as const) {
    for (const hp of [130, 300]) {
      const r = random(name.length * 31 + hp);
      let k = 'w';
      go(`any keys, ${name}, ${hp} hp`, track, { s: 100, d: 0, speed: 18 }, 40, (_t, i) => {
        if (i % 30 === 0) k = `${r() < 0.35 ? 'r' : r() < 0.55 ? 'l' : ''}${r() < 0.8 ? 'w' : ''}${r() < 0.08 ? 's' : ''}${r() < 0.1 ? 'h' : ''}`;
        return k;
      }, hp);
    }
  }
  return out;
}

const now = drives();
if (process.argv.includes('record')) {
  writeFileSync(FILE, JSON.stringify(now).replaceAll('],"', '],\n"'));
  console.log(`recorded ${Object.keys(now).length} drives`);
} else {
  const then = JSON.parse(readFileSync(FILE, 'utf8')) as typeof now;
  let moved = 0;
  for (const [name, rows] of Object.entries(then)) {
    const most = [0, 0, 0, 0];
    let first = -1;
    rows.forEach((a, i) => {
      const b = now[name]![i]!;
      const d = [Math.hypot(a[0] - b[0], a[1] - b[1]), Math.abs(a[2] - b[2]), Math.abs(a[3] - b[3]), Math.abs(a[4] - b[4])];
      d.forEach((x, k) => (most[k] = Math.max(most[k]!, x)));
      if (first < 0 && d.some((x) => x > 0)) first = i;
    });
    if (first < 0) continue;
    moved++;
    console.log(`MOVED  ${name.padEnd(52)} from ${((first + 1) / 10).toFixed(1)} s on: at most ${most[0]!.toFixed(2)} m, slide ${most[1]!.toFixed(1)} deg, ${most[2]!.toFixed(1)} km/h, front wheels ${most[3]!.toFixed(1)} deg`);
  }
  console.log(moved ? `${moved} of ${Object.keys(then).length} drives moved` : `all ${Object.keys(then).length} drives as at d51ebec, to the last digit recorded`);
  process.exit(moved ? 1 : 0);
}
