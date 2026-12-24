import { expect, it, vi } from 'vitest';
import { straight } from '../../tests/sim/tracks';
import { SIM_HZ } from '../core/types';
import { newPose } from '../game/maths';
import { newControls } from '../game/recording';
import { createVehicleSim, DEFAULT_ASSISTS } from '../sim';
import { captureVehicle, restoreVehicle } from '../sim/checkpoint';
import { neutral, WINDOW } from './commands';
import { Drive, type Link } from './drive';
import { correction, inputs, readCorrection } from './packets';

const track = straight();
const rules = { ...DEFAULT_ASSISTS, autoShift: false };
const throttle = { ...newControls(), throttle: 1 };

function seat(role: 'host' | 'guest', epoch = 1, assists = rules) {
  const drive = new Drive(track, createVehicleSim(track), assists, role);
  drive.membership(epoch, role);
  const fast: ArrayBuffer[] = [], reliable: ArrayBuffer[] = [];
  const collect = (queue: ArrayBuffer[]): Link['sendFast'] => bytes => {
    queue.push(bytes);
    return true;
  };
  drive.connect({ sendFast: collect(fast), sendReliable: collect(reliable) });
  return { drive, fast, reliable };
}

it.each([0, 50, 100, 200])('predicts through reordered, duplicated and lost batches at %i ms RTT', rtt => {
  const host = seat('host'), guest = seat('guest');
  const g = guest.drive;
  expect(g.reliable(host.reliable.shift()!)).toBe(true);
  const reference = createVehicleSim(track, { assists: rules });
  const grid = { s: track.gridS, d: 0.6 };
  reference.reset(grid);
  const history = [captureVehicle(reference)];
  const delay = rtt * SIM_HZ / 2000;
  const upstream = new Map<number, ArrayBuffer>();
  const downstream = new Map<number, ArrayBuffer>();
  let shifts = 0;

  for (let n = 1; n <= 120; n++) {
    const input = { ...throttle, shiftUp: n === 34, steer: n > 80 ? 1 : 0 };
    if (n === 70) reference.reset(grid);
    reference.step(input);
    reference.drainEvents([]);
    history.push(captureVehicle(reference));
    g.step(input, n === 70);
    shifts += g.events.filter(e => e.type === 'shift').length;
    g.events.length = 0;

    // Delay batch 20 past 24. Drop the first transmission of the shift and reset.
    for (const bytes of guest.fast.splice(0)) {
      if (n === 36 || n === 72) continue;
      upstream.set(n + delay + (n === 20 ? 5 : 0), bytes);
      if (n === 40 || n === 76) upstream.set(n + delay + 1, bytes);
    }
    const batch = upstream.get(n);
    if (batch) host.drive.fast(batch, n * 1000 / SIM_HZ);
    host.drive.step(throttle, false);
    for (const bytes of host.reliable.splice(0)) downstream.set(n + delay, bytes);
    const bytes = downstream.get(n);
    if (!bytes) continue;
    const state = readCorrection(bytes, 1)!;
    expect(state.car).toStrictEqual(history[state.ack]);
    expect(g.reliable(bytes)).toBe(true);
    expect(g.events).toEqual([]); // Replaying pending commands must not emit another shift.
    expect(captureVehicle(g.car)).toStrictEqual(history[n]);
    expect(g.stats().pending).toBe(n - state.ack);
    expect(g.reliable(bytes)).toBe(false);
  }
  expect(shifts).toBe(1);
  expect(host.drive.stats().missing).toBe(0);
  expect(g.stats()).toMatchObject({ resets: 1, generation: 1 });
  expect(g.stats().ack).toBeGreaterThan(70);
});

it('holds a blocked guest still without changing inputs queued for replay', () => {
  const host = seat('host'), guest = seat('guest');
  const g = guest.drive;
  expect(g.reliable(host.reliable.shift()!)).toBe(true);
  // Deliver inputs but withhold acknowledgements until the prediction window fills.
  for (let n = 1; n <= WINDOW; n++) {
    g.step({ ...throttle, shiftUp: n === WINDOW }, false);
    for (const bytes of guest.fast.splice(0)) host.drive.fast(bytes, n * 1000 / SIM_HZ);
    host.drive.step(throttle, false);
  }
  expect(g.playable).toBe(false);
  expect(g.car.state.speed).toBeGreaterThan(0);
  expect(g.controls.shiftUp).toBe(true);
  const predicted = captureVehicle(g.car);
  g.step(throttle, false);
  const a = newPose(), b = newPose();
  g.present(0, 1 / 60, a);
  g.present(0.9, 1 / 60, b);
  expect(a.position).toStrictEqual(g.car.state.position);
  expect(b).toStrictEqual(a);
  expect(g.controls).toStrictEqual(newControls());
  expect(g.stats().pending).toBe(WINDOW);
  expect(g.reliable(host.reliable.at(-1)!)).toBe(true);
  expect(g.playable).toBe(true);
  expect(captureVehicle(g.car)).toStrictEqual(predicted);
});

it('accepts a reliable shift and reset once when consecutive fast packets are lost', () => {
  const host = seat('host'), guest = seat('guest');
  expect(guest.drive.reliable(host.reliable.shift()!)).toBe(true);
  for (let n = 1; n <= 72; n++) {
    guest.drive.step({ ...throttle, shiftUp: n === 17 }, n === 45);
    for (const copy of guest.reliable.splice(0)) {
      host.drive.reliable(copy);
      host.drive.reliable(copy);
    }
    for (const bytes of guest.fast.splice(0)) {
      if (![20, 24, 48, 52].includes(n)) host.drive.fast(bytes, n);
    }
    host.drive.step(throttle, false);
    if (n === 40) expect(guest.drive.car.state.shifting).toBe(true);
    for (const message of host.reliable.splice(0)) {
      expect(guest.drive.reliable(message)).toBe(true);
      if (n >= 36 && n < 45) expect(guest.drive.car.state.shifting).toBe(true);
    }
  }
  expect(guest.drive.stats().generation).toBe(1);
  expect(guest.drive.stats().ack).toBeGreaterThan(45);
});

it('corrects a speculative reset when even the reliable copy is too late for host playout', () => {
  const host = seat('host'), guest = seat('guest');
  const g = guest.drive;
  expect(g.reliable(host.reliable.shift()!)).toBe(true);
  const reference = createVehicleSim(track, { assists: rules });
  reference.reset({ s: track.gridS, d: 0.6 });
  for (let n = 1; n <= 24; n++) {
    g.step(throttle, n === 13);
    reference.step(throttle);
    reference.drainEvents([]);
    // With both batches lost, IDs 13–16 resolve from held throttle before batch 24.
    for (const bytes of guest.fast.splice(0)) {
      if (n !== 16 && n !== 20) host.drive.fast(bytes, n * 1000 / SIM_HZ);
    }
    host.drive.step(throttle, false);
    if (n === 12) expect(g.reliable(host.reliable.shift()!)).toBe(true);
  }
  expect(host.drive.stats().missing).toBe(4);
  expect(g.stats().generation).toBe(1);
  expect(g.reliable(host.reliable.shift()!)).toBe(true);
  expect(g.stats().generation).toBe(0);
  expect(captureVehicle(g.car)).toStrictEqual(captureVehicle(reference));
});

it('promotes only the last delivered checkpoint, discarding speculative driving and a reset', () => {
  const host = seat('host'), guest = seat('guest');
  const g = guest.drive;
  expect(g.reliable(host.reliable.shift()!)).toBe(true);
  for (let n = 1; n <= 60; n++) {
    g.step(throttle, n === 56);
    for (const bytes of guest.fast.splice(0)) host.drive.fast(bytes, n * 1000 / SIM_HZ);
    host.drive.step(throttle, false);
  }
  const latest = host.reliable.at(-2)!;
  const confirmed = readCorrection(latest, 1)!;
  expect(confirmed.tick).toBe(48);
  expect(g.reliable(latest)).toBe(true);
  expect(g.reliable(host.reliable[0])).toBe(false);
  expect(g.stats().generation).toBe(1);
  g.disconnect();
  expect(g.playable).toBe(false);
  expect(g.reliable(host.reliable.at(-1)!)).toBe(false);
  g.membership(2, 'host');
  expect(g.stats()).toMatchObject({ tick: confirmed.tick, generation: 0, pending: 0 });
  expect(captureVehicle(g.car)).toStrictEqual(confirmed.car);
  expect(g.car.state.speed).toBeGreaterThan(0);
  expect(g.playable).toBe(true);
  g.step(throttle, false);
  expect(g.stats().tick).toBe(49);
});

it.each([true, false])('keeps the room when the guest shifts up before reverse is in (automatic: %s)', autoShift => {
  const host = seat('host', 1, { ...rules, autoShift }), guest = seat('guest', 1, { ...rules, autoShift });
  const g = guest.drive;
  expect(g.reliable(host.reliable.shift()!)).toBe(true);
  for (let n = 1; n <= 240; n++) {
    g.step({ ...throttle, throttle: n > 150 ? 1 : 0, shiftDown: n === 20, shiftUp: n === 26 || n === 150 }, false);
    for (const bytes of guest.fast.splice(0)) host.drive.fast(bytes, n * 1000 / SIM_HZ);
    host.drive.step(throttle, false);
    for (const bytes of host.reliable.splice(0)) expect(g.reliable(bytes)).toBe(true);
    if (n === 120) expect(g.car.state.gear).toBe(0);
  }
  expect(host.drive.stats().skipped).toBe(0);
  expect(g.stats()).toMatchObject({ generation: 0, correctionMetres: 0 });
  expect(g.car.state.gear).toBe(1);
  expect(g.car.state.speed).toBeGreaterThan(1);
});

it('keeps driving when the guest car cannot be copied, and puts it on the grid after a second of that', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const host = seat('host'), guest = seat('guest');
    const g = guest.drive;
    expect(g.reliable(host.reliable.shift()!)).toBe(true);
    let held = 0;
    const run = (ticks: number) => {
      for (let n = 0; n < ticks; n++) {
        if (!g.playable) held++;
        g.step(throttle, false);
        for (const bytes of guest.fast.splice(0)) host.drive.fast(bytes, 0);
        host.drive.step(throttle, false);
        for (const bytes of host.reliable.splice(0)) expect(g.reliable(bytes)).toBe(true);
      }
    };
    run(120);
    // Any state outside the limits will do. Half a second of it goes by unnoticed.
    const other = host.drive['other']!;
    other.setAssists({ steeringHelp: 2 });
    run(60);
    expect(host.drive.stats().skipped).toBe(5);
    expect(host.drive.finalTick()).toBeUndefined(); // No transfer on a copy that does not exist.
    other.setAssists({ steeringHelp: rules.steeringHelp });
    run(60);
    expect(held).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(g.stats().generation).toBe(0);
    const far = g.car.state.position[2];

    other.setAssists({ steeringHelp: 2 });
    run(240);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(g.stats().generation).toBe(1);
    expect(Math.abs(g.car.state.position[2])).toBeLessThan(Math.abs(far)); // From the grid again.
    expect(g.playable).toBe(true);
    expect(g.car.getAssists()).toStrictEqual({ ...rules });
    expect(host.drive.finalTick()).toBe(host.drive.stats().tick);
    expect(host.drive.car.state.speed).toBeGreaterThan(5);
  } finally {
    warn.mockRestore();
  }
});

it.each(['the owner stands still', 'the line is cut'])('catches up after %s for 60 ticks, without a jump on the guest', cause => {
  const host = seat('host'), guest = seat('guest');
  const g = guest.drive;
  expect(g.reliable(host.reliable.shift()!)).toBe(true);
  const late: ArrayBuffer[] = [];
  let worst = 0;
  const run = (ticks: number, broken = false) => {
    let pending = 0;
    for (let n = 0; n < ticks; n++) {
      g.step({ ...throttle, analog: true, steer: 0.2 }, false);
      const fast = guest.fast.splice(0);
      if (!broken || cause === 'the owner stands still') for (const bytes of fast) host.drive.fast(bytes, 0);
      if (!broken || cause === 'the line is cut') host.drive.step(throttle, false);
      late.push(...host.reliable.splice(0));
      if (!broken) for (const bytes of late.splice(0)) {
        expect(g.reliable(bytes)).toBe(true);
        if (cause === 'the owner stands still') worst = Math.max(worst, g.stats().correctionMetres);
      }
      pending = Math.max(pending, g.stats().pending);
    }
    return pending;
  };
  run(120);
  const before = run(120);
  run(60, true);
  expect(run(60)).toBeGreaterThan(before + 30);
  run(300);
  expect(run(120)).toBeLessThanOrEqual(before + 1);
  expect(worst).toBe(0); // Every command was driven, two in a tick for a while.
});

it('keeps to a few replays when an owner floods it with valid corrections, and ends at the newest', () => {
  const host = seat('host'), guest = seat('guest');
  const g = guest.drive;
  const first = host.reliable.shift()!;
  expect(g.reliable(first)).toBe(true);
  while (g.playable) g.step(throttle, false);
  const steps = vi.spyOn(g.car, 'step');
  const base = readCorrection(first, 1)!;
  for (let tick = 1; tick <= 300; tick++) expect(g.reliable(correction(1, { ...base, tick }))).toBe(true);
  expect(steps.mock.calls.length).toBeLessThanOrEqual(WINDOW);
  expect(g.finalTick()).toBe(300);
  // Four a tick for a second. Twenty replays is what the guest can afford.
  for (let n = 1; n <= SIM_HZ; n++) {
    for (let i = 0; i < 4; i++) g.reliable(correction(1, { ...base, tick: 300 + 4 * n + i }));
    g.step(throttle, false);
  }
  expect(steps.mock.calls.length).toBeLessThanOrEqual(22 * WINDOW);
  // The last one of a burst is not lost. It moves the car as soon as its turn has come.
  const moved = [...base.car];
  moved[1] += 1;
  g.reliable(correction(1, { ...base, tick: 2000, car: moved }));
  for (let n = 0; n < 6; n++) g.step(throttle, false);
  const reference = createVehicleSim(track, { assists: rules });
  restoreVehicle(reference, moved);
  for (let n = 0; n < WINDOW; n++) reference.step(throttle);
  expect(g.car.state.position).toStrictEqual(reference.state.position);
});

it('refuses corrections for commands the guest never sent or cannot have sent so fast', () => {
  const host = seat('host'), guest = seat('guest');
  const first = host.reliable.shift()!;
  expect(guest.drive.reliable(first)).toBe(true);
  for (let n = 0; n < 12; n++) guest.drive.step(throttle, false);
  const base = readCorrection(first, 1)!;
  expect(guest.drive.reliable(correction(1, { ...base, tick: 5, ack: 11 }))).toBe(false);
  expect(guest.drive.reliable(correction(1, { ...base, tick: 5000, ack: 12 + WINDOW + 1 }))).toBe(false);
  expect(guest.drive.reliable(correction(1, { ...base, tick: 5, ack: 10 }))).toBe(true);
});

it('gives a guest one reset in half a second, on both sides alike', () => {
  const host = seat('host'), guest = seat('guest');
  const g = guest.drive;
  expect(g.reliable(host.reliable.shift()!)).toBe(true);
  for (let n = 1; n <= 240; n++) {
    g.step(throttle, n >= 60); // Leaning on the key.
    for (const bytes of guest.fast.splice(0)) host.drive.fast(bytes, 0);
    host.drive.step(throttle, false);
    for (const bytes of host.reliable.splice(0)) {
      expect(g.reliable(bytes)).toBe(true);
      expect(g.stats().correctionMetres).toBe(0);
    }
  }
  expect(g.stats().resets).toBe(4);

  // A changed game sends a reset with every command. Each one costs the owner as much as 180 ticks.
  const other = host.drive['other']!, resets = vi.spyOn(other, 'reset');
  const id = g.stats().pending + g.stats().ack;
  for (let n = 1; n <= 240; n++) {
    host.drive.fast(inputs(1, id + n, [{ ...neutral(), reset: true }]), 0);
    host.drive.step(throttle, false);
  }
  expect(resets.mock.calls.length).toBeGreaterThan(2);
  expect(resets.mock.calls.length).toBeLessThanOrEqual(5);
});

it('does not take over a tick count that is nearly full', () => {
  const host = seat('host'), guest = seat('guest');
  const g = guest.drive;
  const first = host.reliable.shift()!;
  expect(g.reliable(first)).toBe(true);
  expect(g.reliable(correction(1, { ...readCorrection(first, 1)!, tick: 2 ** 32 - 1 }))).toBe(true);
  g.disconnect();
  g.membership(2, 'host');
  const sent: ArrayBuffer[] = [];
  g.connect({ sendFast: () => true, sendReliable: bytes => !!sent.push(bytes) });
  const next = seat('guest', 2);
  for (let n = 0; n < 36; n++) {
    g.step(throttle, false);
    for (const bytes of sent.splice(0)) expect(next.drive.reliable(bytes)).toBe(true);
  }
  expect(next.drive.stats().checkpoint).toBe(g.stats().tick);
});

it('requires a checkpoint for takeover and rejects old epoch traffic on both channels', () => {
  const host = seat('host'), guest = seat('guest');
  expect(() => guest.drive.membership(2, 'host')).toThrow(/confirmed/);
  expect(guest.drive.reliable(host.reliable[0])).toBe(true);
  for (let n = 0; n < 8; n++) {
    host.drive.step(throttle, false);
    guest.drive.step(throttle, false);
  }
  const next = seat('guest', 2);
  expect(next.drive.reliable(host.reliable[0])).toBe(false);
  next.drive.fast(host.fast[0], 0);
  expect(next.drive.opponent(0)).toBeNull();
  const replacement = seat('host', 2);
  for (const bytes of guest.fast) replacement.drive.fast(bytes, 0);
  replacement.drive.step(throttle, false);
  expect(replacement.drive.stats().ack).toBe(0);
});
