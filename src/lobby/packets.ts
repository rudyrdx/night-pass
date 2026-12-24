import type { Controls, VehicleState } from '../core/types';
import { isVehicleCheckpoint, VEHICLE_CHECKPOINT_LENGTH, type VehicleCheckpoint } from '../sim/checkpoint';
import type { RemotePose } from './interpolation';

export const PROTOCOL = 2;
export const BATCH = 12; // Four new commands and up to two previous bundles.
export type Command = Controls & { reset: boolean };
export interface Correction {
  tick: number;
  ack: number;
  generation: number;
  car: VehicleCheckpoint;
}

const INPUT = 1;
const POSE = 2;
const STATE = 3;
const HANDOFF = 4;
const RECEIPT = 5;
const STRIDE = 33;
const STATE_BYTES = 20 + 8 * VEHICLE_CHECKPOINT_LENGTH;

// All multibyte fields are little endian. The connection and direction determine the seat.
// No peer-supplied object keys or indices are ever used to select a car.
function packet(size: number, kind: number, epoch: number, id: number) {
  const data = new DataView(new ArrayBuffer(size));
  data.setUint16(0, PROTOCOL, true);
  data.setUint8(2, kind);
  data.setUint32(4, epoch, true);
  data.setUint32(8, id, true);
  return data;
}

function read(bytes: ArrayBuffer, kind: number, epoch: number) {
  if (bytes.byteLength < 12) return null;
  const data = new DataView(bytes);
  return data.getUint16(0, true) === PROTOCOL && data.getUint8(2) === kind &&
    data.getUint8(3) === 0 && data.getUint32(4, true) === epoch ? data : null;
}

export function inputs(epoch: number, newest: number, pending: readonly Command[]) {
  const count = Math.min(BATCH, pending.length);
  const data = packet(12 + STRIDE * count, INPUT, epoch, newest);
  for (let i = 0; i < count; i++) {
    const cmd = pending[pending.length - count + i];
    const at = 12 + STRIDE * i;
    data.setFloat64(at, cmd.steer, true);
    data.setFloat64(at + 8, cmd.throttle, true);
    data.setFloat64(at + 16, cmd.brake, true);
    data.setFloat64(at + 24, cmd.handbrake, true);
    data.setUint8(at + 32, +cmd.shiftUp | (+cmd.shiftDown << 1) | (+cmd.analog << 2) | (+cmd.reset << 3));
  }
  return data.buffer;
}

export function readInputs(bytes: ArrayBuffer, epoch: number) {
  const data = read(bytes, INPUT, epoch);
  const count = (bytes.byteLength - 12) / STRIDE;
  if (!data || !Number.isInteger(count) || count < 1 || count > BATCH) return null;
  const first = data.getUint32(8, true) - count + 1;
  if (first < 1) return null;
  const commands: Command[] = [];
  for (let i = 0; i < count; i++) {
    const at = 12 + STRIDE * i;
    const steer = data.getFloat64(at, true), throttle = data.getFloat64(at + 8, true);
    const brake = data.getFloat64(at + 16, true), handbrake = data.getFloat64(at + 24, true);
    const f = data.getUint8(at + 32);
    if (!(Math.abs(steer) <= 1 && throttle >= 0 && throttle <= 1 && brake >= 0 && brake <= 1 &&
        handbrake >= 0 && handbrake <= 1 && f < 16)) return null;
    commands.push({ steer, throttle, brake, handbrake, shiftUp: !!(f & 1), shiftDown: !!(f & 2),
      analog: !!(f & 4), reset: !!(f & 8) });
  }
  return { first, commands };
}

export function pose(epoch: number, tick: number, generation: number, car: VehicleState) {
  const data = packet(64, POSE, epoch, tick);
  data.setUint32(12, generation, true);
  const values = [...car.position, ...car.orientation, ...car.velocity,
    (car.wheels[0].steerAngle + car.wheels[1].steerAngle) / 2, car.brake];
  values.forEach((v, i) => data.setFloat32(16 + 4 * i, v, true));
  return data.buffer;
}

export function readPose(bytes: ArrayBuffer, epoch: number): RemotePose | null {
  const data = read(bytes, POSE, epoch);
  if (!data || bytes.byteLength !== 64) return null;
  const v = (n: number) => data.getFloat32(16 + n * 4, true);
  const norm = Math.hypot(v(3), v(4), v(5), v(6));
  if (!(Math.abs(norm - 1) < 0.001 && Math.hypot(v(0), v(1), v(2)) < 100_000 &&
      Math.hypot(v(7), v(8), v(9)) < 500 && Math.abs(v(10)) < Math.PI && v(11) >= 0 && v(11) <= 1)) return null;
  return {
    tick: data.getUint32(8, true), generation: data.getUint32(12, true),
    position: [v(0), v(1), v(2)], orientation: [v(3) / norm, v(4) / norm, v(5) / norm, v(6) / norm],
    velocity: [v(7), v(8), v(9)], steerAngle: v(10), brake: v(11),
  };
}

export function correction(epoch: number, state: Correction) {
  const data = packet(STATE_BYTES, STATE, epoch, state.tick);
  data.setUint32(12, state.ack, true);
  data.setUint32(16, state.generation, true);
  state.car.forEach((value, i) => data.setFloat64(20 + i * 8, value, true));
  return data.buffer;
}

export function readCorrection(bytes: ArrayBuffer, epoch: number): Correction | null {
  const data = read(bytes, STATE, epoch);
  if (!data || bytes.byteLength !== STATE_BYTES) return null;
  const tick = data.getUint32(8, true), ack = data.getUint32(12, true);
  const generation = data.getUint32(16, true);
  // An owner who makes up for a stall drives more commands than ticks. Drive checks both against what it knows.
  if (generation > ack) return null;
  const car = Array.from({ length: VEHICLE_CHECKPOINT_LENGTH }, (_, i) => data.getFloat64(20 + i * 8, true));
  return isVehicleCheckpoint(car) ? { tick, ack, generation, car } : null;
}

// Ordered after the final correction. A receipt only has meaning for that epoch and exact tick.
export function transfer(epoch: number, tick: number, receipt: boolean) {
  return packet(12, receipt ? RECEIPT : HANDOFF, epoch, tick).buffer;
}

export function readTransfer(bytes: ArrayBuffer, epoch: number, receipt: boolean) {
  return bytes.byteLength === 12 ? read(bytes, receipt ? RECEIPT : HANDOFF, epoch)?.getUint32(8, true) : undefined;
}
