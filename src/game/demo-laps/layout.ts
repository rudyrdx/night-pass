/**
 * One moment of a recorded demo lap as a row of numbers, and the file that holds them.
 *
 * File: "NPDL", then two little-endian 32-bit numbers, the version and the length of the header,
 * then the header (JSON, `Header` below), then the rows, column after column: each value as a whole
 * number of the column's unit, less the one before it, zigzag, lowest bytes of the whole column
 * first; all of it deflated (raw).
 */
import type { Controls, SimEvent, SurfaceKind, Track, Vec3, VehicleState } from '../../core/types';
import { newTrackFrame } from '../maths';

export const MAGIC = 0x4c44504e;
export const FILE_VERSION = 1;

/** Columns that change smoothly come first, wheels after the body; the last ones switch. */
const BODY = 29;
const PER_WHEEL = 17;
export const SMOOTH = BODY + 4 * PER_WHEEL;
export const COLUMNS = SMOOTH + 6;
export const POSITION = 0;
export const ORIENTATION = 3;
export const S = 25;
/** Rotation of the first wheel; the others follow at `PER_WHEEL`. */
export const ROTATION = BODY + 6;
export const rotationOf = (wheel: number): number => ROTATION + wheel * PER_WHEEL;
/** These need more than 16 bits. */
export const WIDE: ReadonlySet<number> = new Set([0, 1, 2, S, ...[0, 1, 2, 3].map(rotationOf)]);

/** Never change the order: files refer to it by number. */
const SURFACES: readonly SurfaceKind[] = ['asphalt', 'paint', 'kerb', 'concrete', 'gravel', 'dirt', 'grass'];

export interface Header {
  trackId: string;
  /** Length of the course and points along its middle: x, y, z, half width. To tell whether it is still the same. */
  length: number;
  shape: number[];
  /** Version of the course and of the car it was driven with, in the engine that recorded it. */
  key: string;
  /** Rows a second, how many, and seconds from the first to the last, which is the first of the next round. */
  hz: number;
  rows: number;
  duration: number;
  /** When the car crosses the start line, seconds from the first row, and the lap time. */
  lineAt: number;
  lapTime: number;
  /** Wheel centres at full droop, in the body's axes. */
  hubs: Vec3[];
  /** Per column: value of 0 and size of 1. */
  zero: number[];
  unit: number[];
  events: [time: number, event: SimEvent][];
}

const bit = (on: boolean, n: number): number => (on ? 1 << n : 0);

export function writeRow(v: VehicleState, c: Controls, out: Float64Array): void {
  let n = 0;
  for (const p of v.position) out[n++] = p;
  for (const p of v.orientation) out[n++] = p;
  for (const p of v.velocity) out[n++] = p;
  for (const p of v.angularVelocity) out[n++] = p;
  for (const p of v.localAcceleration) out[n++] = p;
  const e = v.engine;
  for (const p of [e.rpm, e.throttle, e.load, e.torque, v.clutch, v.steeringWheelAngle, v.steerInput]) out[n++] = p;
  for (const p of [v.brake, v.handbrake, v.s, v.d, c.steer, c.throttle]) out[n++] = p;
  for (const w of v.wheels) {
    for (let i = 0; i < 3; i++) out[n++] = w.contact[i]! - w.position[i]!;
    for (const p of [w.compression, w.compressionRate, w.angularVelocity, w.rotation, w.steerAngle, w.slipRatio]) out[n++] = p;
    for (const p of [w.slipAngle, w.load, w.fx, w.fy, w.slide, w.slideSpeed, w.roughness, w.wetness]) out[n++] = p;
  }
  out[n++] = v.gear;
  let flags =
    bit(e.limiter, 0) | bit(e.running, 1) | bit(v.shifting, 2) | bit(v.absActive, 3) | bit(v.tcActive, 4) | bit(v.onRoad, 5);
  v.wheels.forEach((w, i) => (flags |= bit(w.grounded, 6 + i)));
  out[n++] = flags;
  for (const w of v.wheels) {
    const kind = SURFACES.indexOf(w.surface);
    if (kind < 0) throw new Error(`Surface ${w.surface} is missing from the list in demo-laps/layout.ts`);
    out[n++] = kind;
  }
}

/** Everything but `time`. `row` holds one moment; the orientation need not have length 1. */
export function readRow(row: Float64Array, hubs: readonly Vec3[], length: number, out: VehicleState): void {
  const p = out.position;
  p[0] = row[0]!;
  p[1] = row[1]!;
  p[2] = row[2]!;
  const size = 1 / Math.sqrt(row[3]! ** 2 + row[4]! ** 2 + row[5]! ** 2 + row[6]! ** 2);
  const q = out.orientation;
  const x = (q[0] = row[3]! * size);
  const y = (q[1] = row[4]! * size);
  const z = (q[2] = row[5]! * size);
  const w = (q[3] = row[6]! * size);
  // The body's axes in the world: right, up, back.
  const rx = 1 - 2 * (y * y + z * z);
  const ry = 2 * (x * y + z * w);
  const rz = 2 * (x * z - y * w);
  const ux = 2 * (x * y - z * w);
  const uy = 1 - 2 * (x * x + z * z);
  const uz = 2 * (y * z + x * w);
  const bx = 2 * (x * z + y * w);
  const by = 2 * (y * z - x * w);
  const bz = 1 - 2 * (x * x + y * y);
  const vx = (out.velocity[0] = row[7]!);
  const vy = (out.velocity[1] = row[8]!);
  const vz = (out.velocity[2] = row[9]!);
  out.localVelocity[0] = vx * rx + vy * ry + vz * rz;
  out.localVelocity[1] = vx * ux + vy * uy + vz * uz;
  out.localVelocity[2] = vx * bx + vy * by + vz * bz;
  out.speed = -out.localVelocity[2];
  for (let i = 0; i < 3; i++) {
    out.angularVelocity[i] = row[10 + i]!;
    out.localAcceleration[i] = row[13 + i]!;
  }
  const flags = row[SMOOTH + 1]!;
  const e = out.engine;
  e.rpm = row[16]!;
  e.throttle = row[17]!;
  e.load = row[18]!;
  e.torque = row[19]!;
  e.limiter = (flags & 1) !== 0;
  e.running = (flags & 2) !== 0;
  out.gear = row[SMOOTH]!;
  out.shifting = (flags & 4) !== 0;
  out.clutch = row[20]!;
  out.steeringWheelAngle = row[21]!;
  out.steerInput = row[22]!;
  out.brake = row[23]!;
  out.handbrake = row[24]!;
  out.absActive = (flags & 8) !== 0;
  out.tcActive = (flags & 16) !== 0;
  out.s = row[S]! % length;
  out.d = row[26]!;
  out.onRoad = (flags & 32) !== 0;
  out.scrape = 0;
  out.scrapeBarrier = 'none';
  for (let i = 0; i < 4; i++) {
    const o = out.wheels[i]!;
    const n = BODY + i * PER_WHEEL;
    const hub = hubs[i]!;
    const up = hub[1] + row[n + 3]!;
    o.position[0] = p[0] + rx * hub[0] + ux * up + bx * hub[2];
    o.position[1] = p[1] + ry * hub[0] + uy * up + by * hub[2];
    o.position[2] = p[2] + rz * hub[0] + uz * up + bz * hub[2];
    o.contact[0] = o.position[0] + row[n]!;
    o.contact[1] = o.position[1] + row[n + 1]!;
    o.contact[2] = o.position[2] + row[n + 2]!;
    o.compression = row[n + 3]!;
    o.compressionRate = row[n + 4]!;
    o.angularVelocity = row[n + 5]!;
    o.rotation = row[n + 6]!;
    o.steerAngle = row[n + 7]!;
    o.slipRatio = row[n + 8]!;
    o.slipAngle = row[n + 9]!;
    o.load = row[n + 10]!;
    o.fx = row[n + 11]!;
    o.fy = row[n + 12]!;
    o.slide = row[n + 13]!;
    o.slideSpeed = row[n + 14]!;
    o.roughness = row[n + 15]!;
    o.wetness = row[n + 16]!;
    o.grounded = (flags & (1 << (6 + i))) !== 0;
    o.surface = SURFACES[row[SMOOTH + 2 + i]!]!;
  }
}

export function readControls(row: Float64Array, out: Controls): void {
  out.steer = row[27]!;
  out.throttle = row[28]!;
  out.brake = row[23]!;
  out.handbrake = row[24]!;
  out.shiftUp = out.shiftDown = false;
  out.analog = true;
}

const POINTS = 48;

/** The course in a few numbers: x, y, z and half width at evenly spaced points. */
export function shapeOf(track: Track): number[] {
  const f = newTrackFrame();
  const out: number[] = [];
  for (let i = 0; i < POINTS; i++) {
    track.frameAt((i / POINTS) * track.length, f);
    for (const v of [...f.position, f.halfWidth]) out.push(Math.round(v * 1000) / 1000);
  }
  return out;
}

/**
 * Whether a lap recorded on the course described by the header still lies on this one. Compared to
 * the centimetre: the last digits differ from one browser to the next.
 */
export function sameCourse(header: Header, track: Track): boolean {
  if (header.trackId !== track.id || Math.abs(header.length - track.length) > 0.01) return false;
  const now = shapeOf(track);
  return now.length === header.shape.length && now.every((v, i) => Math.abs(v - header.shape[i]!) < 0.01);
}
