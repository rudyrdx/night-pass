/**
 * A completed vehicle tick, in binary64 words. Keep the sign of zero on the wire
 * (e.g. Float64Array). Track, physical constants and build must match at room join.
 * No events or previous inputs travel here. Drain events before taking a copy.
 */
import type { Assists, BarrierKind, SurfaceKind, SurfaceSample, VehicleSim } from '../core/types.ts';
import { CAR } from './params.ts';
import { STANDARD_POWER, Vehicle } from './vehicle.ts';

export type VehicleCheckpoint = readonly number[];
export const VEHICLE_CHECKPOINT_VERSION = 2;

type Check = (n: number) => boolean;
const range = (lo: number, hi: number): Check => n => lo <= n && n <= hi;
const symmetric = (limit: number) => range(-limit, limit);
const bit: Check = n => n === 0 || n === 1;
const unit = range(0, 1);
const sign: Check = n => n === -1 || bit(n);
const angle = symmetric(Math.PI);
// 0 is neutral. Shift up before reverse is in leaves the gearbox there.
const gear: Check = n => Number.isInteger(n) && n >= -1 && n <= CAR.gearRatios.length;
const metres = symmetric(100_000);
const velocity = symmetric(500);
const rate = symmetric(5_000);
const force = symmetric(1e6);
const seconds = range(0, 1e7);
const barriers: BarrierKind[] = ['none', 'guardrail', 'rock', 'wall', 'bank'];
const surfaces: SurfaceKind[] = ['asphalt', 'paint', 'kerb', 'concrete', 'gravel', 'dirt', 'grass'];
const modes = [undefined, 'realistic', 'arcade'] as const; // 0 preserves the omitted drive setting.
const index = (options: readonly unknown[]): Check => n => Number.isInteger(n) && n >= 0 && n < options.length;

// The field order below is the wire format. Allocate the offsets once, independent
// of property order on the live objects. Incoming data can never supply a key.
const checks: Check[] = [n => n === VEHICLE_CHECKPOINT_VERSION];
function fields<K extends string>(spec: Record<K, Check>) {
  const keys = Object.keys(spec) as K[];
  const start = checks.length;
  for (const key of keys) checks.push(spec[key]);
  return { start, keys, spec };
}

const body = fields({
  x: metres, y: metres, z: metres, qx: symmetric(1), qy: symmetric(1), qz: symmetric(1), qw: symmetric(1),
  vx: velocity, vy: velocity, vz: velocity, wx: symmetric(12), wy: symmetric(100), wz: symmetric(12),
  time: seconds, tc: unit, trim: unit, stability: unit, reverseHold: unit, absActive: bit, airTime: seconds,
  fall: rate, air0: unit, brakeOut: unit, nearWall: bit, frontTouch: bit, pinned: seconds, sinceTouch: seconds,
  scrape: unit, scrapeNow: unit, hitQuiet: symmetric(1e7),
});
const road = fields({ s: metres, d: metres, onRoad: bit });
const settings = fields({ abs: bit, tractionControl: bit, stability: bit, autoShift: bit, autoClutch: bit, steeringHelp: unit });
const extra = fields({
  mode: index(modes), drift: bit, barrier: index(barriers), running: bit,
  tangentX: symmetric(2), tangentZ: symmetric(2), ax: symmetric(300), ay: symmetric(300), az: symmetric(300),
});
const corners = checks.length;
for (let i = 0; i < 6; i++) checks.push(metres);
const drive = fields({
  omega: range(0, 1e4), torque: force, throttle: unit, load: symmetric(1), limiter: bit,
  // The automatic reads the differential speeds from *before* the previous tick's brakes.
  gear, shifting: bit, clutch: unit, omegaL: rate, omegaR: rate, power: range(80 / STANDARD_POWER, 400 / STANDARD_POWER),
  target: gear, shiftT: range(0, 5), shiftLen: range(0.001, 5), shiftFrom: gear,
  engage: unit, lock: unit, sinceShift: seconds, hold: range(-1, 3), picked: bit,
  stuck: seconds, sinceSlide: seconds, wasMoving: bit, eased: unit, pendingDown: range(-1, 1),
});
const driver = fields({
  angle, throttle: unit, brake: unit, handbrake: unit, limit: range(1e-6, Math.PI),
  held: seconds, lastKey: sign, strayed: metres, offset: metres, straight: bit, flick: bit,
  sinceHandbrake: seconds, gaveWay: unit, catching: bit, travel: angle, swing: rate, sinceCaught: seconds,
});
const slide = fields({
  side: sign, mix: unit, turn: rate, along: rate, across: rate, wheel: angle, spin: rate, angle, latched: bit,
  nose: angle, swing: symmetric(10), key: symmetric(1), edge: range(0, 3), lean: seconds, swapping: bit,
  age: seconds, held: seconds, heldSide: sign, flick: bit, gone: seconds, goneSide: sign, goneHeld: seconds,
  down: seconds, both: seconds, lifted: seconds, pulled: seconds, quiet: seconds, thrown: seconds, spent: bit,
  carried: bit, crossed: bit, flung: bit,
});
const wheels = Array.from({ length: 4 }, () => ({
  tyre: fields({
    // Rotation is accumulated, never wrapped. It is distinct from the unit body quaternion.
    travel: symmetric(0.13), travelRate: rate, hubSpeed: rate, omega: rate, rotation: symmetric(1e10),
    zx: symmetric(10), zy: symmetric(10), steer: angle, absMul: unit, absHit: bit, peak: range(0.001, 10),
    grip: range(0, 1e6), load: range(0, 60000), fx: force, fy: force, slip: range(0, 4),
    slipRatio: symmetric(10), slipTan: symmetric(10), slideSpeed: range(0, 1e4), grounded: bit,
    ox: metres, oy: metres, oz: metres, cx: metres, cy: metres, cz: metres, onStop: bit,
  }),
  // A weighted sum of nine saturated ground samples can round just above one.
  sample: fields({ s: metres, grip: range(0, 10), roughness: unit, wetness: range(0, 1 + 1e-12) }),
  surface: fields({ kind: index(surfaces) }),
}));
export const VEHICLE_CHECKPOINT_LENGTH = checks.length;
const quaternion = body.start + body.keys.indexOf('qx');

/** Structural and numeric safety, not proof that the sender drove this trajectory. */
export function isVehicleCheckpoint(value: unknown): value is VehicleCheckpoint {
  if (!Array.isArray(value) || value.length !== checks.length) return false;
  for (let i = 0; i < checks.length; i++) {
    if (!Number.isFinite(value[i]) || !checks[i]!(value[i])) return false;
  }
  const q = quaternion;
  return Math.abs(Math.hypot(value[q], value[q + 1], value[q + 2], value[q + 3]) - 1) < 1e-10;
}

/** Compare an already validated checkpoint with the seat's agreed rules before applying a correction. */
export function matchesVehicleSettings(value: VehicleCheckpoint, assists: Assists, hp: number): boolean {
  const mode = modes[value[extra.start + extra.keys.indexOf('mode')]!];
  const drift = value[extra.start + extra.keys.indexOf('drift')];
  const power = value[drive.start + drive.keys.indexOf('power')];
  return (mode ?? 'realistic') === (assists.drive ?? 'realistic')
    && drift === Number(assists.driftAssist ?? false)
    && power === hp / STANDARD_POWER
    && settings.keys.every((key, i) => value[settings.start + i] === Number(assists[key]));
}

type Block<K extends string> = ReturnType<typeof fields<K>>;
type Scalar = number | boolean;

// Each owner supplies a typed getter in its own scope, including for its private
// fields. Writes use the same fixed keys, preserving the live object identities.
function transfer(words: number[], restoring: boolean) {
  function visit<K extends string>(block: Block<K>, target: object, read: (key: K) => Scalar) {
    const { start, keys, spec } = block;
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]!;
      if (restoring) {
        const n = words[start + i]!;
        Reflect.set(target, key, spec[key] === bit ? n === 1 : n);
      } else words[start + i] = Number(read(key));
    }
  }
  function component<K extends string>(block: Block<K>) {
    return (target: object, read: (key: K) => Scalar) => visit(block, target, read);
  }
  return {
    restoring,
    body: component(body),
    drive: component(drive),
    driver: component(driver),
    slide: component(slide),
    road: (s: SurfaceSample) => visit(road, s, k => s[k]),
    settings: (a: Assists) => visit(settings, a, k => a[k]),
    extra(data: Record<typeof extra.keys[number], Scalar>) {
      visit(extra, data, k => data[k]);
    },
    modes, barriers,
    corners(values: Float64Array) {
      for (let i = 0; i < values.length; i++) {
        if (restoring) values[i] = words[corners + i]!;
        else words[corners + i] = values[i]!;
      }
    },
    wheel(i: number, tyre: object, read: (key: typeof wheels[number]['tyre']['keys'][number]) => Scalar, s: SurfaceSample) {
      const block = wheels[i]!;
      visit(block.tyre, tyre, read);
      visit(block.sample, s, k => s[k]);
      if (restoring) s.kind = surfaces[words[block.surface.start]!]!;
      else words[block.surface.start] = surfaces.indexOf(s.kind);
    },
  };
}
export type VehicleTransfer = ReturnType<typeof transfer>;

export function captureVehicle(sim: VehicleSim): VehicleCheckpoint {
  if (!(sim instanceof Vehicle)) throw new TypeError('A real vehicle is required');
  const words = [VEHICLE_CHECKPOINT_VERSION];
  sim.checkpoint(transfer(words, false));
  if (!isVehicleCheckpoint(words)) throw new RangeError('Vehicle state outside checkpoint limits');
  return Object.freeze(words);
}

export function restoreVehicle(sim: VehicleSim, value: unknown): void {
  if (!(sim instanceof Vehicle)) throw new TypeError('A real vehicle is required');
  if (!Array.isArray(value) || value.length !== checks.length) throw new TypeError('Invalid vehicle checkpoint');
  const words: number[] = [];
  for (let i = 0; i < checks.length; i++) words.push(value[i]);
  if (!isVehicleCheckpoint(words)) throw new TypeError('Invalid vehicle checkpoint');
  for (const key of ['gear', 'target', 'shiftFrom'] as const) {
    if (words[drive.start + drive.keys.indexOf(key)]! > sim.info.gearRatios.length) throw new RangeError('Incompatible gearbox');
  }
  sim.checkpoint(transfer(words, true));
}
