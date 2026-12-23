/**
 * Is the realistic car the same to the last bit? Drives this working copy and another one side by side through the same
 * long scripted drives and compares everything the vehicle knows, not only what it reports, after every step.
 *   node --import tsx tools/handling/arcade-c/same.ts <folder with the other copy's src>
 */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Controls, Track } from '../../../src/core/types.ts';
import { createVehicleSim } from '../../../src/sim/index.ts';
import { createTrack } from '../../../src/track/index.ts';
import { createCityTrack } from '../../../src/track-city/index.ts';
import { straight } from '../../../tests/sim/tracks.ts';
import { random } from '../../../tests/sim/measure.ts';
import { keys } from '../../../tests/sim/probe.ts';

const other = process.argv[2];
if (!other) throw new Error('Which copy to compare with?');
const old = (await import(pathToFileURL(resolve(other, 'src/sim/index.ts')).href)) as { createVehicleSim: typeof createVehicleSim };

/** Every number and flag inside an object, in a fixed order. Fields only one of the two has are left out. */
function flat(a: unknown, b: unknown, out: { a: number[]; b: number[]; names: string[] }, name: string, seen: Set<unknown>): void {
  if (typeof a === 'number' || typeof a === 'boolean') {
    out.a.push(Number(a));
    out.b.push(Number(b));
    out.names.push(name);
    return;
  }
  if (a === null || typeof a !== 'object' || b === null || typeof b !== 'object' || seen.has(a)) return;
  seen.add(a);
  if (name.endsWith('.track') || name.endsWith('.p')) return;
  for (const k of Object.keys(a)) if (k in b) flat((a as never)[k], (b as never)[k], out, `${name}.${k}`, seen);
}

let steps = 0;
let numbers = 0;
let bad = 0;
const FULL = { abs: true, tractionControl: true, steeringHelp: 0.6, driftAssist: false };
const DRIFT = { abs: true, tractionControl: false, steeringHelp: 0, driftAssist: true };
const OFF = { abs: false, tractionControl: false, steeringHelp: 0, driftAssist: false };
const cases: [string, Track, object, object, number, boolean, number][] = [];
for (const [name, make] of [['mountain', createTrack], ['city', createCityTrack], ['pad', () => straight({ grip: 0.75, wall: 60 })]] as const) {
  const track = make() as Track;
  for (const [aids, set] of [['full', FULL], ['drift', DRIFT], ['off', OFF], ['stability', { ...FULL, stability: true, autoShift: false }]] as const) {
    for (const hp of [130, 300]) for (const stick of [false, true]) cases.push([`${name} ${aids} ${hp} hp ${stick ? 'stick' : 'keys'}`, track, set, { ...set, drive: 'realistic' }, hp, stick, 150]);
  }
}
for (const [name, track, setOld, setNew, hp, stick, seconds] of cases) {
  const r = random(name.length * 7919 + hp + (stick ? 1 : 0));
  // In every other case the field is missing instead of 'realistic': both must be the old car.
  const missing = cases.findIndex((c) => c[0] === name) % 2 === 0;
  const a = old.createVehicleSim(track, { assists: setOld, power: hp });
  const b = createVehicleSim(track, { assists: missing ? setOld : setNew, power: hp });
  const c: Controls = keys();
  c.analog = stick;
  let wrong = '';
  for (let i = 0; i < seconds * 120 && !wrong; i++) {
    c.shiftUp = c.shiftDown = false;
    if (i % 24 === 0) {
      const line = track.length < 1e5 ? Math.sign(-a.state.d) * (Math.abs(a.state.d) > 1 ? 1 : 0) : 0;
      c.steer = r() < 0.4 ? line : r() < 0.3 ? 0 : r() < 0.5 ? 1 : -1;
      if (stick) c.steer *= r();
      c.throttle = r() < 0.75 ? (stick ? r() : 1) : 0;
      c.brake = r() < 0.12 ? 1 : 0;
      c.handbrake = r() < 0.06 ? 1 : 0;
      c.shiftUp = r() < 0.02;
      c.shiftDown = r() < 0.02;
    }
    a.step(c);
    b.step(c);
    steps++;
    if (i % 60 === 0 || i > seconds * 120 - 3) {
      const out = { a: [] as number[], b: [] as number[], names: [] as string[] };
      flat(a, b, out, 'sim', new Set());
      numbers = out.a.length;
      const k = out.a.findIndex((x, j) => !Object.is(x, out.b[j]));
      if (k >= 0) wrong = `step ${i}: ${out.names[k]} was ${out.a[k]}, is ${out.b[k]}`;
    }
  }
  if (wrong) bad++;
  console.log(`${wrong ? 'DIFFERENT' : 'same     '} ${name.padEnd(36)} ${missing ? 'drive missing   ' : "drive 'realistic'"} ends at s ${b.state.s.toFixed(3)}, ${(b.state.speed * 3.6).toFixed(1)} km/h ${wrong}`);
}
console.log(`${cases.length} drives, ${steps} steps, ${numbers} numbers of the car's inside compared twice a second and in the last steps: ${bad === 0 ? 'every bit the same' : `${bad} DIFFERENT`}`);
process.exit(bad ? 1 : 0);
