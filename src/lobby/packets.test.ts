import { describe, expect, it } from 'vitest';
import { straight } from '../../tests/sim/tracks';
import { createVehicleSim } from '../sim';
import { captureVehicle, restoreVehicle, VEHICLE_CHECKPOINT_LENGTH } from '../sim/checkpoint';
import { Commands, neutral, WINDOW } from './commands';
import { BATCH, correction, inputs, pose, readCorrection, readInputs, readPose, type Command } from './packets';

const epoch = 7;
const drive: Command = {
  ...neutral(), steer: 1 / 3, throttle: 0.787654321, brake: 0.125, handbrake: 0.45, analog: true,
};

describe('lobby packets', () => {
  it('keeps the newest bundle in order with exact pedals, steering and one-tick edges', () => {
    const pending = [...Array.from({ length: BATCH }, neutral), { ...drive, shiftUp: true },
      { ...neutral(), shiftDown: true, reset: true, steer: -1, throttle: 1 }];
    const bytes = inputs(epoch, 40, pending);
    expect(bytes.byteLength).toBe(12 + 33 * BATCH);
    expect(bytes.byteLength).toBeLessThanOrEqual(1200);
    expect(readInputs(bytes, epoch)).toStrictEqual({ first: 41 - BATCH, commands: pending.slice(-BATCH) });
    expect(readInputs(bytes, epoch + 1)).toBeNull();
    expect(readInputs(bytes.slice(0, -1), epoch)).toBeNull();
    expect(readInputs(inputs(epoch, 0, []), epoch)).toBeNull();
    expect(readInputs(inputs(epoch, 1, [drive, drive]), epoch)).toBeNull();
    const oversized = new Uint8Array(bytes.byteLength + 33);
    oversized.set(new Uint8Array(bytes));
    expect(readInputs(oversized.buffer, epoch)).toBeNull();
  });

  it('rejects the whole bundle on corrupt headers, reserved flags or invalid controls', () => {
    for (const offset of [0, 2, 3, 44]) {
      const bytes = inputs(epoch, 1, [drive]);
      new DataView(bytes).setUint8(offset, 255);
      expect(readInputs(bytes, epoch)).toBeNull();
    }
    for (const invalid of [{ steer: NaN }, { throttle: Infinity }, { brake: -0.01 }, { handbrake: 1.01 }]) {
      expect(readInputs(inputs(epoch, 2, [drive, { ...drive, ...invalid }]), epoch)).toBeNull();
    }
  });

  it('sends a compact pose and restores a complete simulated car from the reliable correction', () => {
    const track = straight();
    const sim = createVehicleSim(track);
    sim.reset({ s: track.startS, d: 0, speed: 18 });
    sim.step(drive);
    sim.drainEvents([]);
    const bytes = pose(epoch, 10, 1, sim.state);
    expect(bytes.byteLength).toBe(64);
    const remote = readPose(bytes, epoch)!;
    expect(remote).toMatchObject({ tick: 10, generation: 1, position: sim.state.position.map(Math.fround),
      velocity: sim.state.velocity.map(Math.fround), brake: Math.fround(sim.state.brake) });
    expect(Math.hypot(...remote.orientation)).toBeCloseTo(1, 12);
    expect(readPose(bytes, epoch - 1)).toBeNull();
    expect(readPose(bytes.slice(0, -1), epoch)).toBeNull();
    new DataView(bytes).setFloat32(28, NaN, true);
    expect(readPose(bytes, epoch)).toBeNull();

    const state = { tick: 10, ack: 8, generation: 1, car: captureVehicle(sim) };
    const wire = correction(epoch, state);
    expect(wire.byteLength).toBe(20 + 8 * VEHICLE_CHECKPOINT_LENGTH);
    expect(wire.byteLength).toBeLessThanOrEqual(16 * 1024);
    const decoded = readCorrection(wire, epoch)!;
    expect(decoded).toStrictEqual(state);
    const copy = createVehicleSim(track);
    restoreVehicle(copy, decoded.car);
    expect(copy.state).toStrictEqual(sim.state);
    expect(readCorrection(wire, epoch + 1)).toBeNull();
    expect(readCorrection(wire.slice(0, -1), epoch)).toBeNull();
    // More commands than ticks is what an owner sends who makes up for a stall. The limits are in Drive.
    expect(readCorrection(correction(epoch, { ...state, ack: 11 }), epoch)?.ack).toBe(11);
    expect(readCorrection(correction(epoch, { ...state, generation: 9 }), epoch)).toBeNull();
    new DataView(wire).setFloat64(28, Infinity, true);
    expect(readCorrection(wire, epoch)).toBeNull();
  });
});

describe('host command playout', () => {
  it('lets the first fast bundle catch up when one reliable edge arrives ahead', () => {
    const queue = new Commands();
    queue.add(8, [{ ...drive, shiftUp: true }]);
    expect(queue.next()).toBeNull();
    queue.add(1, Array.from({ length: 8 }, neutral));
    for (let i = 0; i < 7; i++) expect(queue.next()).toEqual(neutral());
    expect(queue.next()?.shiftUp).toBe(true);
    expect(queue.gaps).toBe(0);
  });

  it('prefills, accepts reordering and ignores duplicate, late and too-far-ahead IDs', () => {
    const queue = new Commands();
    queue.add(WINDOW + 1, [drive]);
    queue.add(2, Array.from({ length: 6 }, neutral));
    expect(queue.next()).toBeNull();
    queue.add(1, [{ ...drive, shiftUp: true }]);
    queue.add(1, [neutral()]);
    queue.add(8, [drive]);
    expect(queue.next()).toStrictEqual({ ...drive, shiftUp: true });
    queue.add(1, [{ ...drive, reset: true }, drive]);
    for (let i = 2; i <= 7; i++) expect(queue.next()).toStrictEqual(neutral());
    expect(queue.next()).toStrictEqual(drive);
    expect(queue).toMatchObject({ ack: 8, gaps: 0 });
  });

  it('clears edges on the first gap, fades held inputs, stops advancing IDs and resumes on refill', () => {
    const queue = new Commands();
    queue.add(1, [...Array.from({ length: 7 }, neutral), { ...drive, shiftDown: true, reset: true }]);
    for (let i = 0; i < 8; i++) queue.next();
    const gaps = Array.from({ length: 12 }, () => queue.next());
    expect(gaps[0]).toStrictEqual(drive);
    expect(gaps[7]?.throttle).toBe(drive.throttle / 2);
    expect(gaps[11]).toStrictEqual({ ...neutral(), analog: true });
    expect(queue).toMatchObject({ ack: 12, gaps: 4 });
    queue.add(12, [{ ...drive, shiftDown: true }]);
    queue.add(13, Array.from({ length: 8 }, neutral));
    expect(queue.next()).toStrictEqual(neutral());
    expect(queue.ack).toBe(13);
  });

  it('leaves a short queue alone and shortens one that has been too long for a second', () => {
    const queue = new Commands();
    let sent = 0;
    const drive = (ticks: number) => {
      let extra = 0;
      for (let n = 0; n < ticks; n++) {
        if (n % 4 === 0) queue.add(sent + 1, Array.from({ length: 4 }, neutral)), sent += 4;
        expect(queue.next()).toStrictEqual(neutral());
        if (queue.extra()) extra++;
      }
      return extra;
    };
    queue.add(1, Array.from({ length: 4 }, neutral));
    sent = 4;
    expect(drive(480)).toBe(0);
    queue.add(sent + 1, Array.from({ length: 40 }, neutral)); // What came in while this page stood still.
    sent += 40;
    expect(drive(119)).toBe(0);
    expect(Math.abs(drive(240) - 40)).toBeLessThanOrEqual(1);
    expect(queue).toMatchObject({ gaps: 0 });
    expect(sent - queue.ack).toBeLessThanOrEqual(8);
  });

  it('drops a reset that follows another within half a second', () => {
    const queue = new Commands();
    const resets = [];
    for (let id = 1; id <= 240; id++) {
      queue.add(id, [{ ...neutral(), reset: true }]);
      if (queue.next()?.reset) resets.push(queue.ack);
    }
    expect(resets).toEqual([1, 61, 121, 181]);
  });
});
