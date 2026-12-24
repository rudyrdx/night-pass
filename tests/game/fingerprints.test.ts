/** The fingerprints best times are kept under: which cars and maps they tell apart, and what they must not disturb. */
import { expect, it } from 'vitest';
import type { Track, VehicleSim } from '../../src/core/types';
import { hashState } from '../../src/game/maths';
import { versionKey, versionKeys } from '../../src/game/records';
import { createVehicleSim } from '../../src/sim';
import { createTrack } from '../../src/track';
import { createCityTrack } from '../../src/track-city';
import { createYardTrack } from '../../src/track-yard';
import { keys } from '../sim/probe';
import { straight } from '../sim/tracks';

/**
 * Every player's best times are saved under these. A test that fails here says: they will all be dropped. If that is what
 * the change to the course or the car is meant to do, write down the new ones.
 * `before`: the Arcade key from before the brakes made up for a descent. The yard has none, and keeps it.
 */
const MAPS: [name: string, newTrack: () => Track, realistic: string, before: string, descent: boolean][] = [
  ['mountain', createTrack, '073b611ebfaf561d-a3400c794d668a63', 'bf62e905502fca3a', true],
  ['city', createCityTrack, '8aa2a8068f7b0d0b-417bfc1462c232a4', '7e06602533a9f68a', true],
  ['yard', createYardTrack, 'fa87ca2d821b1fdb-8fd619a7320f03c6', '888937528cbce409', false],
];

it.each(MAPS)('%s: Realistic times stay', (_, newTrack, realistic) => {
  const track = newTrack();
  expect(versionKey(track, createVehicleSim(track))).toBe(realistic);
  expect(versionKeys(track, createVehicleSim(track)).realistic).toBe(realistic);
});

it.each(MAPS)('%s: Arcade times are dropped where the road falls, and only there', (_, newTrack, realistic, before, descent) => {
  const track = newTrack();
  const { arcade } = versionKeys(track, createVehicleSim(track));
  if (descent) expect(arcade).not.toBe(`${realistic}-${before}`);
  else expect(arcade).toBe(`${realistic}-${before}`);
});

it('tells a car whose brakes make up for a descent from one whose brakes do not, on a road that has one', () => {
  const key = (grade: number, car = {}) => {
    const track = straight({ grade, grip: 0.75 });
    return versionKeys(track, createVehicleSim(track, { car }));
  };
  const without = { arcadeHillFrom: 1e9 };
  expect(key(-0.05).arcade).not.toBe(key(-0.05, without).arcade);
  // One that comes in later with the pedal is another car too.
  expect(key(-0.05).arcade).not.toBe(key(-0.05, { arcadeHillPedal: 0.8 }).arcade);
  expect(key(-0.05).realistic).toBe(key(-0.05, without).realistic);
  for (const grade of [0, 0.05, -0.015]) expect(key(grade), `road ${grade}`).toEqual(key(grade, without));
});

it('leaves the car as it promises: its own aids, no events, and after a reset nothing of the drive', () => {
  const own = { abs: false, tractionControl: false, steeringHelp: 0.2, drive: 'arcade' as const };
  const track = createTrack();
  const end = (sim: VehicleSim) => {
    sim.reset({ s: track.gridS, d: 0 });
    const c = keys();
    for (let i = 0; i < 600; i++) {
      c.throttle = i < 400 ? 1 : 0;
      c.steer = i % 150 < 40 ? 1 : 0;
      c.brake = i > 450 ? 1 : 0;
      sim.step(c);
    }
    return hashState(sim.state);
  };
  const probed = createVehicleSim(track, { assists: own });
  const aids = probed.getAssists();
  versionKeys(track, probed);
  expect(probed.getAssists()).toEqual(aids);
  const events: unknown[] = [];
  probed.drainEvents(events as never);
  expect(events).toEqual([]);
  expect(end(probed)).toBe(end(createVehicleSim(track, { assists: own })));
});
