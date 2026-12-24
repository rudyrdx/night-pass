// node --import tsx tools/lobby/recovery.mjs
// Same-runtime vehicle recovery through real correction packets. No browser or network.
// Progress and failures go to stderr. A successful run prints one JSON report on stdout.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { SIM_HZ } from '../../src/core/types.ts';
import { AIDS, POWER } from '../../src/game/car.ts';
import { correction, readCorrection } from '../../src/lobby/packets.ts';
import { createVehicleSim } from '../../src/sim/index.ts';
import {
  captureVehicle, matchesVehicleSettings, restoreVehicle, VEHICLE_CHECKPOINT_VERSION,
} from '../../src/sim/checkpoint.ts';
import { createTrack } from '../../src/track/index.ts';
import { createCityTrack } from '../../src/track-city/index.ts';
import { createYardTrack } from '../../src/track-yard/index.ts';
import { keys, slideAngle } from '../../tests/sim/probe.ts';
import { acquire } from '../harness/lib/lock.mjs';

const EPOCH = 3;
const SLIDE_DEGREES = 20;
const courses = [
  { build: createTrack, seed: 7, wetness: 1 },
  { build: createCityTrack, seed: 11, wetness: 0.5 },
  { build: createYardTrack, seed: 23, wetness: 1 },
];

function scenarios(track) {
  return [
    {
      name: 'launch', ticks: 360, pose: { s: track.gridS, d: 0.6 },
      controls: t => ({
        ...keys(), throttle: t < 295 ? 1 : 0, brake: t >= 295 ? 1 : 0,
        steer: t >= 192 && t < 232 ? -1 : 0, shiftUp: t === 164, shiftDown: t === 285,
      }),
    },
    {
      // Same handbrake entry as the City impact regression in checkpoint.test.ts.
      name: 'handbrake', ticks: 360, pose: { s: track.startS - 5, d: 0, speed: 20 },
      controls: t => ({
        ...keys(), throttle: 1, steer: t < 60 ? 1 : 0, handbrake: t >= 18 && t < 42 ? 1 : 0,
      }),
    },
    {
      name: 'analog to keys', ticks: 720, pose: { s: track.startS + 30, d: -0.5, speed: 34 },
      controls(t) {
        const analog = t < 528;
        return {
          analog,
          steer: analog ? 0.97 * Math.sin(t / 43) : (t < 580 ? -1 : t < 663 ? 1 : 0),
          throttle: analog ? 0.55 + 0.45 * Math.cos(t / 51) : 1,
          handbrake: t % 193 >= 34 && t % 193 < 58 ? 1 : 0,
          brake: analog && t % 147 > 96 ? 0.81 : 0,
          shiftUp: t === 48 || t === 408,
          shiftDown: t === 178 || t === 184 || t === 372,
        };
      },
    },
  ];
}

function step(car, controls) {
  car.step(controls);
  const events = [];
  car.drainEvents(events);
  return events;
}

function degrees(car) {
  return Math.abs(slideAngle(car)) * 180 / Math.PI;
}

// On rejection include the live values, without keeping a second copy of the
// wire schema in the harness. Never modify the car to diagnose a bad snapshot.
function capture(car) {
  try {
    return captureVehicle(car);
  } catch (error) {
    const scalars = object => Object.fromEntries(Object.entries(object).filter(([, v]) =>
      typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string'));
    console.error('Rejected vehicle state', {
      body: scalars(car), road: scalars(car.body), assists: car.getAssists(), acceleration: car.state.localAcceleration,
      corners: car.cornerS, tangent: car.frame.tangent, drive: scalars(car.drive),
      driver: scalars(car.driver), slide: scalars(car.slide),
    });
    for (const wheel of car.w) console.error('Wheel', wheel.index, scalars(wheel), scalars(wheel.sample));
    throw error;
  }
}

async function sweep(track, seed, wetness, drive, autoShift, deadline) {
  // Automatic cases use lobby rules. Manual cases also exercise the power
  // extremes and the legacy drift assist on the realistic car.
  const legacy = drive === 'realistic' && !autoShift;
  const hp = autoShift ? POWER.standard : legacy && track.id === 'city' ? POWER.min : POWER.max;
  const assists = { drive, autoShift, ...(legacy ? AIDS.drift : AIDS.full) };
  const report = {
    map: track.id, seed, wetness, drive, autoShift, hp, ticks: 0, checks: 0, restores: 0,
    impacts: 0, shifts: 0, peakDeg: 0, slideRestores: 0, impactRestores: 0, shiftRestores: 0,
  };
  const source = createVehicleSim(track, { assists, power: hp });
  await sleep(15);
  const copy = createVehicleSim(track);
  const rules = source.getAssists();

  function compare(expected) {
    assert.deepStrictEqual(copy.state, source.state);
    const actual = capture(copy);
    const i = expected.findIndex((value, j) => !Object.is(value, actual[j]));
    if (i !== -1) assert.equal(actual[i], expected[i], 'Checkpoint mismatch at word ' + i);
    report.checks++;
  }

  function resume(generation, car) {
    const tick = report.ticks + generation;
    const state = { tick, ack: tick, generation, car };
    const packet = correction(EPOCH, state);
    const decoded = readCorrection(packet, EPOCH);
    assert.deepStrictEqual(decoded, state);
    assert.ok(matchesVehicleSettings(decoded.car, rules, hp));
    report.packetBytes = packet.byteLength;
    // Deliberately diverge before each restore. Otherwise a missing field could
    // retain the correct value by accident. Only the copy takes this extra step.
    step(copy, { ...keys(), steer: -1, brake: 1, handbrake: 1, shiftUp: true });
    restoreVehicle(copy, decoded.car);
    assert.deepStrictEqual(copy.getAssists(), rules);
    compare(car);
    report.restores++;
    if (source.state.shifting) report.shiftRestores++;
    if (degrees(source) > SLIDE_DEGREES) report.slideRestores++;
  }

  for (const [generation, scenario] of scenarios(track).entries()) {
    await sleep(15);
    let t = -1;
    try {
      source.reset(scenario.pose);
      resume(generation, capture(source));
      for (t = 0; t < scenario.ticks; t++) {
        const controls = scenario.controls(t);
        const events = step(source, controls);
        assert.deepStrictEqual(step(copy, controls), events);
        report.ticks++;
        const hit = events.some(e => e.type === 'impact');
        const shift = events.some(e => e.type === 'shift');
        if (hit) report.impacts++;
        if (shift) report.shifts++;
        report.peakDeg = Math.max(report.peakDeg, degrees(source));
        // Include the handbrake entry and vary the offset relative to regular checks.
        const restore = t === 39 || t % 93 === 77 || hit || shift;
        if (restore || t % 4 === 3 || t + 1 === scenario.ticks) {
          const checkpoint = capture(source);
          compare(checkpoint); // Catch divergence before a correction can hide it.
          if (restore) {
            resume(generation, checkpoint);
            if (hit) report.impactRestores++;
          }
        }
        if (report.ticks % 30 === 0) {
          await sleep(15);
          assert.ok(performance.now() < deadline, 'Recovery sweep exceeded 60 seconds');
        }
        assert.ok(report.ticks + report.restores < 1666, 'Recovery sweep exceeded its per-car tick budget');
      }
    } catch (error) {
      console.error('FAIL', { ...report, scenario: scenario.name, pose: scenario.pose, tick: t,
        controls: t < 0 ? null : scenario.controls(t) });
      throw error;
    }
  }
  report.peakDeg = Math.round(report.peakDeg * 10) / 10;
  return report;
}

const release = acquire('lobby vehicle recovery', 120_000);
if (!release) throw new Error('Another Night Pass measurement is running.');
try {
  const deadline = performance.now() + 60_000;
  const reports = [];
  for (const { build, seed, wetness } of courses) {
    const track = build({ seed, wetness });
    for (const drive of ['arcade', 'realistic']) {
      for (const auto of [true, false]) {
        const row = await sweep(track, seed, wetness, drive, auto, deadline);
        reports.push(row);
        console.error('PASS', row.map, drive, auto ? 'automatic' : 'manual', row.restores, 'restores');
      }
    }
  }
  const sum = key => reports.reduce((total, row) => total + row[key], 0);
  assert.equal(reports.length, 12);
  for (const kind of ['slideRestores', 'impactRestores', 'shiftRestores']) assert.ok(sum(kind) > 0, 'No coverage for ' + kind);
  console.log(JSON.stringify({
    status: 'PASS', cases: reports.length, hz: SIM_HZ, version: VEHICLE_CHECKPOINT_VERSION,
    packetBytes: reports[0].packetBytes, sourceTicks: sum('ticks'), copyTicks: sum('ticks') + sum('restores'),
    checks: sum('checks'), restores: sum('restores'), slideThresholdDeg: SLIDE_DEGREES,
    slideRestores: sum('slideRestores'), impactRestores: sum('impactRestores'), shiftRestores: sum('shiftRestores'), reports,
  }));
} finally {
  release();
}
