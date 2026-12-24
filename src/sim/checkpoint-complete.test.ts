/**
 * A checkpoint must hold everything the next step reads. Forgetting a field is silent: the restored car drifts away
 * from the original, later and a little. So this walks the live car, private fields too. Every number, flag and word in
 * it must be in the checkpoint or on the list below, with the reason why it may stay behind.
 */
import { expect, it } from 'vitest';
import { keys } from '../../tests/sim/probe.ts';
import { straight } from '../../tests/sim/tracks.ts';
import type { VehicleSim } from '../core/types.ts';
import { captureVehicle, restoreVehicle } from './checkpoint.ts';
import { createVehicleSim } from './index.ts';

/** The same on both machines from the constructor on. The power table follows from `drive.power`. */
const FIXED = /^(track|p|info|curve[FRL]|drive\.(p|standard|wot)|driver\.p|w\.\d\.(index|front|p[xyz]|spring|arb|bump|rebound|preload|trackWidth|rollCentre|anti|mu))(\.|$)/;
/** Worked out again from the rest when a checkpoint is restored. The second test compares it, too. */
const DERIVED = /^([rub][xyz]$|state\.)/;
/** Used within a step only: 0 at every boundary, in the car that is copied and in the one that is overwritten. */
const IDLE = /^(evCount|hitSpeed|w\.\d\.stopHit)$/;
/** Written in every step before anything reads it. The second test fills all of it with rubbish. */
const REWRITTEN: readonly [fields: RegExp, by: string][] = [
  [/^(sliding|told\.\w+)$/, 'steerSlide, from this step\'s speeds and grip'],
  [/^hill$/, 'step, from this step\'s brake pedal and the slope under the car'],
  [/^slide\.thumb\.\w+$/, 'Slide.step, a copy of the stick'],
  [/^driver\.(counter|guard|trim|spinning)$/, 'DriverShaper.steer, and step just before it'],
  [/^drive\.(shiftStarted|shiftEventFrom|shiftEventTo)$/, 'Drivetrain.control and begin; read in the same step only'],
  [/^drive\.crankAccel$/, 'Drivetrain.substep, before the body feels it'],
  [/^pivot$/, 'pivotOffWall'],
  [/^w\.\d\.(float|drag|vx|link|w[xyz])$/, 'substep, wheel by wheel, before suspension and brakes'],
  [/^w\.\d\.sample\.(height|normal\.\d|rollingResistance|d|onRoad)$/, 'the track, looked up from where the wheel is'],
  [/^body\.(height|normal\.\d|kind|wetness|grip|rollingResistance|roughness)$/, 'the track, in locate'],
  [/^frame\.(?!tangent\.[02]$).+$/, 'prepareWalls; only x and z of the tangent are read before that'],
  [/^(cs\.\d+|aim\.\d|corner(Sample|Frame)\..+)$/, 'walls, corner by corner'],
  [/^hit([XYZ]|N[xz]|Kind)$/, 'walls, together with hitSpeed; nobody looks while that is 0'],
  [/^ev(Kind)?\.\d+$/, 'event; evCount says how many of them count'],
];

interface Leaf {
  name: string;
  get(): unknown;
  set(value: unknown): void;
}

function leaves(root: object): Leaf[] {
  const out: Leaf[] = [];
  const seen = new Set<object>();
  const walk = (o: object, path: string) => {
    if (seen.has(o)) return;
    seen.add(o);
    for (const key of Object.keys(o)) {
      const name = path + key;
      if (FIXED.test(name)) continue;
      const value = Reflect.get(o, key) as unknown;
      if (value !== null && typeof value === 'object') walk(value, name + '.');
      else out.push({ name, get: () => Reflect.get(o, key), set: (v) => void Reflect.set(o, key, v) });
    }
  };
  walk(root, '');
  return out;
}

const rewritten = ({ name }: Leaf) => REWRITTEN.some(([fields]) => fields.test(name));

/** Another value of the same kind. A capture that does not notice it does not hold the field. */
function other(v: unknown): unknown {
  if (typeof v === 'number') return Number.isInteger(v) ? v + 1 : v * 0.999;
  if (typeof v === 'boolean') return !v;
  return v === 'none' ? 'rock' : v === 'asphalt' ? 'dirt' : v === 'arcade' ? 'realistic' : 'arcade';
}

function travels(car: VehicleSim, leaf: Leaf, plain: string): boolean {
  const was = leaf.get();
  leaf.set(other(was));
  try {
    return JSON.stringify(captureVehicle(car)) !== plain;
  } catch {
    return true; // Noticed, and outside its limits.
  } finally {
    leaf.set(was);
  }
}

const pad = () => straight({ grip: 0.75, wall: 30, roughness: 0.4 });

it('has a place for every field of the car', () => {
  const car = createVehicleSim(pad(), { assists: { drive: 'arcade' } });
  const plain = JSON.stringify(captureVehicle(car));
  const all = leaves(car);
  const forgotten = all.filter((l) => !DERIVED.test(l.name) && !IDLE.test(l.name) && !rewritten(l) && !travels(car, l, plain));
  // A new field belongs in checkpoint.ts, with a new VEHICLE_CHECKPOINT_VERSION. Or, if no step ever reads
  // the value the last one left, in the list above with its reason.
  expect(forgotten.map((l) => l.name)).toEqual([]);
  // A reason without a field is left over from an older car.
  expect(REWRITTEN.filter(([fields]) => !all.some((l) => fields.test(l.name)))).toEqual([]);
});

it.each([
  ['arcade', { drive: 'arcade' }],
  ['realistic', { drive: 'realistic' }],
  ['all the old aids', { drive: 'realistic', driftAssist: true, stability: true, autoShift: false }],
] as const)('reads nothing that a checkpoint leaves out: %s', (_, assists) => {
  const track = pad();
  const car = createVehicleSim(track, { assists });
  const copy = createVehicleSim(track, { assists: { drive: 'arcade' } });
  const original = leaves(car).filter((l) => !rewritten(l));
  const restored = leaves(copy).filter((l) => !rewritten(l));
  const idle = original.filter((l) => IDLE.test(l.name));
  const rubbish = leaves(copy).filter(rewritten);
  expect(restored.map((l) => l.name)).toEqual(original.map((l) => l.name));
  const different = () => original.filter((l, i) => !Object.is(l.get(), restored[i]!.get())).map((l) => l.name);
  car.reset({ s: 0, d: 0, speed: 22 });
  const c = keys();
  for (let n = 0; n < 2400; n++) {
    const t = n % 480;
    const side = n % 960 < 480 ? 1 : -1;
    // First a thumb that swings from slide to slide, then slides both ways on keys, on a stick again at the end.
    // With the handbrake, the brake, shifts and the wall.
    c.analog = n < 960 || n >= 1920;
    if (n < 960) c.steer = side * (t < 40 ? 1 : Math.floor((t - 40) / 100) % 2 ? 0.6 : -0.6);
    else c.steer = side * (t < 70 ? 1 : t < 130 ? -1 : t < 260 ? 0.7 : 0);
    c.throttle = n < 960 || t < 300 || t > 420 ? 1 : 0;
    c.brake = n >= 960 && t > 330 && t < 420 ? 0.9 : 0;
    c.handbrake = t > 10 && t < 40 ? 1 : 0;
    c.shiftUp = t === 200;
    c.shiftDown = t === 310;
    if (n % 60 === 17 || n % 60 === 41) {
      for (const l of rubbish) {
        const v = l.get();
        l.set(typeof v === 'number' ? NaN : typeof v === 'boolean' ? !v : 'rubbish');
      }
      restoreVehicle(copy, [...captureVehicle(car)]);
      expect(different()).toEqual([]);
    }
    car.step(c);
    car.drainEvents([]);
    expect(idle.every((l) => l.get() === 0)).toBe(true);
    if (n < 17) continue;
    copy.step(c);
    copy.drainEvents([]);
    // Every field, some of the time: the last look is just before the next restore wipes a difference out.
    if (n % 6 === 4) expect(different()).toEqual([]);
  }
});
