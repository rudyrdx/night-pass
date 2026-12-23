import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SIM_DT, type SimEvent, type Track, type Vec3, type VehicleSim, type VehicleState } from '../../src/core/types';
import type { GameEvent } from '../../src/game';
import { DEMO_ASSISTS, demoCar, findBends } from '../../src/game/demo-driver';
import { loadDemoLap, openDemoLap } from '../../src/game/demo-laps';
import { LAP as CITY } from '../../src/game/demo-laps/city';
import { LAP as MOUNTAIN } from '../../src/game/demo-laps/mountain';
import { packRuns, recordingOf, unpackRuns, type ControlLap } from '../../src/game/demo-laps/pack';
import { ControlPlayer, newControls } from '../../src/game/recording';
import { createVehicleSim } from '../../src/sim';
import { createTrack } from '../../src/track';
import { createCityTrack } from '../../src/track-city';
import { ROUND_FROM } from '../../tools/demo-driver/lap';
import { LapMeter } from '../../tools/demo-driver/meter';
import { JOIN_TIME } from '../../tools/demo-driver/states';
import { makeGame } from './setup';

const HOW_TO = `
The track or the car's physics have changed since the demo laps were recorded. The demo would
show a car on the wrong road, or one that drives like the old car. This is not a bug in the game.
When the change is finished, make the laps again (some minutes; it writes src/game/demo-laps and
public/demo):

    node --import tsx tools/demo-driver/make.ts

then run this test again.
`;

/** What a demo has to show at the least, whatever make.ts comes up with next time: see its table. */
const MAPS: [name: string, lap: ControlLap, newTrack: () => Track, least: { slides: number; big: number; sideways: number }][] = [
  ['mountain', MOUNTAIN, createTrack, { slides: 12, big: 9, sideways: 0.7 }],
  ['city', CITY, createCityTrack, { slides: 11, big: 8, sideways: 0.7 }],
];

const fileOf = (map: string): ArrayBuffer => {
  const bytes = readFileSync(new URL(`../../public/demo/${map}-lap.bin`, import.meta.url));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
};
const demoSim = (track: Track, lap: ControlLap): VehicleSim => createVehicleSim(track, { car: demoCar(lap.power) });
const far = (a: readonly number[], b: readonly number[]): number => Math.hypot(...a.map((v, i) => v - b[i]!));
/** Angle between two orientations, degrees. */
const turned = (a: VehicleState, b: VehicleState): number => {
  const dot = a.orientation.reduce((sum, q, i) => sum + q * b.orientation[i]!, 0);
  return (2 * Math.acos(Math.min(1, Math.abs(dot))) * 180) / Math.PI;
};

// Whole laps, on a machine that may be busy.
vi.setConfig({ testTimeout: 60_000 });
afterEach(() => vi.unstubAllGlobals());

it('stores controls exactly', () => {
  const runs: Parameters<typeof packRuns>[0] = [
    [300, 0, 1, 0, 0, 4],
    [1, -0.50390625, 1, 0, 0, 5],
    [2, -1, 0.25, 0.00390625, 1, 4],
    [70000, 1, 0, 0, 0, 4],
  ];
  expect(unpackRuns(packRuns(runs), 70303)).toEqual(runs);
  expect(() => packRuns([[1, 0.1, 0, 0, 0, 4]])).toThrow();
});

describe.each(MAPS)('demo lap of the %s', (map, lap, newTrack, least) => {
  const track = newTrack();

  it('was made for this track and car', async () => {
    const key = makeGame(undefined, { track, sim: demoSim(track, lap) }).getReplay('current')!.key;
    expect(lap.key, HOW_TO).toBe(key);
    expect((await openDemoLap(fileOf(map), track)).key, HOW_TO).toBe(key);
  });

  it('drives the same again from its controls, to the bit, and it is one valid lap', () => {
    const game = makeGame(undefined, { track, sim: demoSim(track, lap) });
    const events: GameEvent[] = [];
    game.onEvent((e) => events.push(e));
    // Whatever the player drives: the demo has its own car, and the player's comes back afterwards.
    game.setAssists({ drive: 'arcade', autoShift: false });
    game.playReplay(recordingOf(lap));
    expect(game.sim.getAssists()).toMatchObject({ ...DEMO_ASSISTS, drive: 'realistic' });
    game.stepSim(lap.steps);
    expect(game.sim.getAssists()).toMatchObject({ drive: 'arcade', autoShift: false });
    expect(events.find((e) => e.type === 'replayEnd'), HOW_TO).toEqual({ type: 'replayEnd', exact: true });
    const laps = events.flatMap((e) => (e.type === 'lapEnd' ? [e.result] : []));
    expect(laps).toHaveLength(1);
    expect(laps[0]!.time).toBeCloseTo(lap.lap.time, 6);
    expect(laps[0]!.valid).toBe(true);
    expect(game.stats().impacts).toBe(0);
    expect(game.stats().maxScrape).toBe(0);
  });

  it('is sideways through the bends and touches nothing', () => {
    const sim = demoSim(track, lap);
    const recording = recordingOf(lap);
    expect(recording.assists).toEqual(DEMO_ASSISTS);
    sim.setAssists(recording.assists);
    sim.reset(recording.start);
    const meter = new LapMeter(track, sim, findBends(track));
    const player = new ControlPlayer(recording);
    const controls = newControls();
    while (!player.done) {
      sim.step(player.next(controls));
      meter.add(controls);
    }
    expect(meter.clean, HOW_TO).toBe(true);
    expect(meter.gap).toBeGreaterThan(0.25);
    expect(meter.gap).toBeCloseTo(lap.facts.gap, 1);
    expect(meter.slides).toHaveLength(lap.facts.bends);
    expect(meter.slideCount).toBe(lap.facts.slides);
    expect(meter.bigCount).toBe(lap.facts.big);
    expect(meter.sidewaysShare).toBeCloseTo(lap.facts.sideways, 2);
    expect(meter.slideCount).toBeGreaterThanOrEqual(least.slides);
    expect(meter.bigCount).toBeGreaterThanOrEqual(least.big);
    expect(meter.sidewaysShare).toBeGreaterThanOrEqual(least.sideways);
    // Never close to a spin.
    expect(meter.peak).toBeCloseTo(lap.facts.peak, 0);
    expect(meter.peak).toBeLessThan(65);
  });

  it('is stored as what the car did, sample for sample', async () => {
    const stored = await openDemoLap(fileOf(map), track);
    const sim = demoSim(track, lap);
    const recording = recordingOf(lap);
    sim.setAssists(recording.assists);
    sim.reset(recording.start);
    const player = new ControlPlayer(recording);
    const controls = newControls();
    const v = sim.state;
    const past = () => (v.s - track.startS - ROUND_FROM + 1.5 * track.length) % track.length - track.length / 2;
    while (past() < 0) sim.step(player.next(controls));
    sim.drainEvents([]);

    const out = structuredClone(v);
    const pedals = newControls();
    const events: SimEvent[] = [];
    const storedEvents: SimEvent[] = [];
    const worst = { position: 0, turn: 0, velocity: 0, wheel: 0, contact: 0, rest: 0 };
    let same = true;
    const most = (key: keyof typeof worst, x: number) => (worst[key] = Math.max(worst[key], x));
    // At the end it is led to where it began: up to there it is the car itself.
    const steps = Math.floor((stored.duration - JOIN_TIME) / SIM_DT / 2) * 2;
    for (let i = 0; i <= steps; i += 2) {
      stored.sample(i * SIM_DT, out);
      stored.controls(i * SIM_DT, pedals);
      most('position', far(out.position, v.position));
      most('turn', turned(out, v));
      most('velocity', far(out.velocity, v.velocity));
      most('velocity', far(out.localVelocity, v.localVelocity));
      most('rest', far(out.angularVelocity, v.angularVelocity));
      most('rest', far(out.localAcceleration, v.localAcceleration) / 10);
      most('rest', Math.abs(out.engine.rpm - v.engine.rpm) / 1000);
      most('rest', Math.abs(out.engine.torque - v.engine.torque) / 100);
      for (const k of ['s', 'd', 'speed', 'steeringWheelAngle', 'steerInput', 'brake', 'handbrake', 'clutch', 'scrape'] as const) {
        most('rest', Math.abs(out[k] - v[k]));
      }
      for (const k of ['throttle', 'load'] as const) most('rest', Math.abs(out.engine[k] - v.engine[k]));
      for (const k of ['steer', 'throttle', 'brake', 'handbrake'] as const) most('rest', Math.abs(pedals[k] - controls[k]));
      for (const k of ['gear', 'shifting', 'onRoad', 'absActive', 'tcActive', 'scrapeBarrier'] as const) same &&= out[k] === v[k];
      same &&= out.engine.limiter === v.engine.limiter && out.engine.running === v.engine.running;
      v.wheels.forEach((w, n) => {
        const o = out.wheels[n]!;
        most('wheel', far(o.position, w.position));
        most('contact', far(o.contact, w.contact));
        for (const k of ['compression', 'steerAngle', 'slipRatio', 'slipAngle', 'slide', 'roughness', 'wetness'] as const) {
          most('rest', Math.abs(o[k] - w[k]));
        }
        most('rest', Math.abs(o.angularVelocity - w.angularVelocity) / 10);
        most('rest', Math.max(Math.abs(o.load - w.load), Math.abs(o.fx - w.fx), Math.abs(o.fy - w.fy)) / 1000);
        same &&= o.surface === w.surface && o.grounded === w.grounded;
      });
      if (i > 0) stored.events((i - 2) * SIM_DT, i * SIM_DT, storedEvents);
      if (i < steps) for (let k = 0; k < 2; k++) sim.step(player.next(controls));
      if (i < steps) sim.drainEvents(events);
    }
    expect(same, HOW_TO).toBe(true);
    // Metres, degrees, m/s.
    expect(worst.position, HOW_TO).toBeLessThan(1e-4);
    expect(worst.turn).toBeLessThan(0.02);
    expect(worst.velocity).toBeLessThan(0.01);
    // The sim reports its wheels where they were 1/480 s earlier than the body, some millimetres in a
    // slide; the file puts them where they belong.
    expect(worst.wheel).toBeLessThan(0.008);
    expect(worst.contact).toBeLessThan(0.008);
    expect(worst.rest).toBeLessThan(0.02);
    expect(storedEvents).toEqual(events);
    expect(events.some((e) => e.type === 'shift')).toBe(true);
    expect(events.some((e) => e.type === 'impact')).toBe(false);
  });

  it('goes round without a seam', async () => {
    const stored = await openDemoLap(fileOf(map), track);
    const a = structuredClone(createVehicleSim(track).state);
    const b = structuredClone(a);
    const { duration } = stored;
    // The largest change from one 240th of a second to the next, at the seam and in the seconds around it.
    const jump = (t: number) => {
      stored.sample(t - 1 / 240, a);
      stored.sample(t + 1 / 240, b);
      const ahead = a.velocity.map((p) => p / 120) as Vec3;
      return {
        place: far(b.position, a.position.map((p, i) => p + ahead[i]!)),
        turn: turned(a, b),
        speed: far(a.velocity, b.velocity),
        rpm: Math.abs(a.engine.rpm - b.engine.rpm),
        spokes: Math.abs(Math.sin((b.wheels[2].rotation - a.wheels[2].rotation - a.wheels[2].angularVelocity / 120) / 2)),
        gear: Math.abs(a.gear - b.gear),
      };
    };
    const seam = jump(duration);
    expect(seam.place).toBeLessThan(0.005);
    expect(seam.turn).toBeLessThan(0.05);
    expect(seam.speed).toBeLessThan(0.15);
    expect(seam.rpm).toBeLessThan(60);
    expect(seam.spokes).toBeLessThan(0.02);
    expect(seam.gear).toBe(0);
    // Any time is a time on the lap.
    stored.sample(12.345, a);
    stored.sample(12.345 + 3 * duration, b);
    expect(far(a.position, b.position)).toBeLessThan(1e-3);
    expect(b.time).toBeCloseTo(12.345 + 3 * duration, 9);
    expect(stored.lapTime).toBeCloseTo(lap.lap.time, 6);
    expect(Math.abs(duration - stored.lapTime)).toBeLessThan(0.1);
    stored.sample(stored.lineAt, a);
    expect(a.s).toBeCloseTo(track.startS, 1);
    // Events come once a round, also across the seam.
    const once: SimEvent[] = [];
    const twice: SimEvent[] = [];
    stored.events(0, duration, once);
    stored.events(duration / 2, 2.5 * duration, twice);
    expect(twice).toHaveLength(2 * once.length);
  });

  it('is fetched from public/demo, is small, and is refused on another course', async () => {
    const file = fileOf(map);
    expect(file.byteLength).toBeLessThan(2e6);
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(url);
      return new Response(file);
    });
    const stored = await loadDemoLap(track.id, '/night-pass/', track);
    expect(stored.trackId).toBe(track.id);
    await loadDemoLap(map, '/', track);
    expect(asked).toEqual([`/night-pass/demo/${map}-lap.bin`, `/demo/${map}-lap.bin`]);
    const moved: Track = {
      ...track,
      frameAt: (s, out) => {
        track.frameAt(s, out);
        out.position[0] += s > track.length / 2 ? 0.5 : 0;
        return out;
      },
    };
    await expect(loadDemoLap(map, '/', moved)).rejects.toThrow('another version');
  });
});

it('says so when there is no lap', async () => {
  await expect(loadDemoLap('somewhere else', '/')).rejects.toThrow('no demo lap');
  vi.stubGlobal('fetch', async () => new Response('', { status: 404 }));
  await expect(loadDemoLap('city', '/')).rejects.toThrow('404');
  await expect(openDemoLap(new ArrayBuffer(40))).rejects.toThrow('not a demo lap');
});
