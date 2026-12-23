/** The drift score: what pays, what is lost, and what real drives come to. */
import { describe, expect, it, vi } from 'vitest';
import { SIM_DT, type Controls, type Track, type VehicleSim, type VehicleState } from '../../src/core/types';
import { Autopilot } from '../../src/game/autopilot';
import { AIDS } from '../../src/game/car';
import { demoCar } from '../../src/game/demo-driver';
import { LAP as CITY } from '../../src/game/demo-laps/city';
import { LAP as MOUNTAIN } from '../../src/game/demo-laps/mountain';
import { recordingOf } from '../../src/game/demo-laps/pack';
import { DriftScore, Progress, SCORE, payPerMetre } from '../../src/game/drift';
import { ControlPlayer, newControls } from '../../src/game/recording';
import { LapTimer } from '../../src/game/timing';
import { createVehicleSim } from '../../src/sim';
import { createTrack } from '../../src/track';
import { createCityTrack } from '../../src/track-city';
import { makeSim, makeTrack } from './setup';

vi.setConfig({ testTimeout: 120_000 });

const DEG = Math.PI / 180;
const seconds = (n: number) => Math.round(n / SIM_DT);

/** A car made of numbers. `run` drives it for some seconds at an angle in degrees, + = tail out to the left, and a speed in km/h. */
function puppet() {
  const car = structuredClone(makeSim(makeTrack()).state) as VehicleState;
  const score = new DriftScore();
  const slides: { points: number; kept: boolean }[] = [];
  type At = number | ((t: number) => number);
  const at = (v: At, t: number) => (typeof v === 'number' ? v : v(t));
  return {
    score,
    status: score.status,
    slides,
    run(time: number, angle: At, kmh: At, { wall = false, pays = true } = {}) {
      for (let i = 0; i < seconds(time); i++) {
        const v = at(kmh, i * SIM_DT) / 3.6;
        const b = at(angle, i * SIM_DT) * DEG;
        car.localVelocity = [-Math.sin(b) * v, 0, -Math.cos(b) * v];
        if (score.step(car, pays ? v * SIM_DT : 0, wall, SIM_DT)) slides.push({ ...score.status.last! });
      }
      return slides.splice(0);
    },
  };
}
const STRAIGHT = SCORE.linkTime + 1;

describe('what a slide pays', () => {
  it('is by the metre, more for more angle and more speed, and ends where a spin begins to be near', () => {
    expect(payPerMetre(40 * DEG, 60 / 3.6)).toBeCloseTo(SCORE.perMetre, 9);
    const row = (kmh: number) => [15, 25, 35, 45, 55].map((a) => payPerMetre(a * DEG, kmh / 3.6));
    for (const kmh of [30, 60, 90]) expect(row(kmh)).toEqual([...row(kmh)].sort((a, b) => a - b));
    expect(row(90)[2]).toBeGreaterThan(row(60)[2]!);
    expect(row(60)[2]).toBeGreaterThan(row(30)[2]!);
    expect(payPerMetre(80 * DEG, 20)).toBe(payPerMetre(55 * DEG, 20));
    expect([payPerMetre(9 * DEG, 20), payPerMetre(40 * DEG, 3)]).toEqual([0, 0]);
  });

  it('shows angle, points and side while it goes on, and banks them when the car is straight again', () => {
    const { run, status } = puppet();
    run(3, 35, 60);
    expect(status).toMatchObject({ active: true, chain: 1, lap: 0, last: null });
    expect(status.angle).toBeCloseTo(35, 9);
    const { points } = status;
    expect(points).toBeCloseTo(50 * payPerMetre(35 * DEG, 60 / 3.6), -1);
    // A good slide is hundreds.
    expect(points).toBeGreaterThan(250);
    expect(points).toBeLessThan(900);
    expect(run(1, 0, 60)).toEqual([{ points, kept: true }]);
    expect(status).toMatchObject({ active: false, angle: 0, points: 0, lap: points, last: { points, kept: true } });
    run(1, -35, 60);
    expect(status.angle).toBeCloseTo(-35, 9);
  });

  it('is nothing for a twitch, tidy cornering, crawling, going backwards or a stretch already driven', () => {
    const { run, status } = puppet();
    // Three little wags of 15 degrees at 100 km/h.
    expect(run(4, (t) => (t < 1.5 ? 15 * Math.sin((2 * Math.PI * t) / 1) : 0), 100)).toEqual([]);
    expect(run(5, 9.5, 80)).toEqual([]);
    expect(run(5, 45, 15)).toEqual([]);
    expect(run(1, 0, 60)).toEqual([]);
    expect(run(5, 180, 40)).toEqual([]);
    expect(run(1, 0, 60)).toEqual([]);
    expect(run(5, 40, 60, { pays: false })).toEqual([]);
    expect(run(1, 0, 60)).toEqual([]);
    expect(status).toMatchObject({ lap: 0, points: 0, chain: 1, last: null });
  });
});

describe('the chain', () => {
  it('goes up when the slide changes direction and when the next one follows soon', () => {
    const { run, status } = puppet();
    run(2, 35, 60);
    expect(status.chain).toBe(1);
    run(2, -35, 60);
    expect(status.chain).toBe(2);
    run(1, 0, 60);
    // Still up, for a moment: the next slide can be linked.
    expect(status).toMatchObject({ active: false, chain: 2 });
    run(2, 35, 60);
    expect(status.chain).toBe(3);
    const [third] = run(1, 0, 60);
    const plain = puppet();
    plain.run(2, 35, 60);
    expect(third!.points / plain.status.points).toBeCloseTo(3, 0);
    run(STRAIGHT, 0, 60);
    expect(status.chain).toBe(1);
    run(2, 35, 60);
    expect(status.chain).toBe(1);
  });

  it('has a top, is not raised by wagging the tail, and survives a short swing the other way', () => {
    const { run, status } = puppet();
    for (let i = 0; i < 9; i++) run(1.5, i % 2 ? 35 : -35, 60);
    expect(status.chain).toBe(SCORE.mostChain);
    run(STRAIGHT + 1, 0, 60);
    run(1.5, 35, 60);
    run(3, (t) => 14 * Math.sign(Math.sin(2 * Math.PI * t)), 60);
    expect(status.chain).toBe(1);
    run(0.6, 0, 60);
    run(0.3, -14, 60);
    run(1.5, 35, 60);
    expect(status.chain).toBe(2);
  });
});

describe('a slide is lost', () => {
  it('at the touch of a wall, with the chain, and nothing counts until the car has come straight', () => {
    const { run, status } = puppet();
    run(1.5, -35, 60);
    run(1.5, 35, 60);
    const { points } = status;
    expect(run(SIM_DT, 35, 60, { wall: true })).toEqual([{ points, kept: false }]);
    expect(status).toMatchObject({ active: false, points: 0, chain: 1, lap: 0, last: { points, kept: false } });
    expect(run(3, 35, 60)).toEqual([]);
    expect(status).toMatchObject({ active: false, points: 0 });
    run(1, 0, 60);
    run(2, 35, 60);
    expect(status).toMatchObject({ active: true, chain: 1 });
  });

  it('and scraping along a wall brings nothing, however sideways and however often it lets go for a moment', () => {
    const { run, status } = puppet();
    for (let i = 0; i < 60; i++) {
      run(0.5, 30, 90, { wall: true });
      run(0.3, i % 2 ? 30 : 0, 90);
    }
    expect(status).toMatchObject({ lap: 0, last: null });
  });

  it('in a spin, and coming round again is not another slide', () => {
    const { run, status } = puppet();
    const slides = run(5, (t) => Math.min(360, t * 90), (t) => 70 - 8 * t);
    expect(slides).toHaveLength(1);
    expect(slides[0]).toMatchObject({ kept: false });
    expect(slides[0]!.points).toBeGreaterThan(0);
    expect(status).toMatchObject({ lap: 0, active: false, chain: 1 });
    // Backwards out of a spin and round with the nose: nothing either.
    expect(run(3, (t) => Math.max(0, 180 - t * 90), 30)).toEqual([]);
  });

  it('when the car stops sideways instead of coming straight', () => {
    const { run, status } = puppet();
    expect(run(4, 60, (t) => Math.max(0, 60 - 20 * t))).toMatchObject([{ kept: false }]);
    expect(status.lap).toBe(0);
  });

  it('but not when the car is put somewhere else: then it is only cut off', () => {
    const { run, status, score } = puppet();
    run(2, 0, 60);
    run(2, 35, 60);
    run(1, 0, 60);
    const { lap } = status;
    expect(lap).toBeGreaterThan(0);
    run(2, 35, 60);
    score.placed();
    expect(status).toMatchObject({ active: false, points: 0, chain: 1, angle: 0, lap, last: null });
    expect(run(1, 0, 60)).toEqual([]);
    score.reset();
    expect(status.lap).toBe(0);
  });
});

it('counts every metre of the course once', () => {
  const progress = new Progress();
  progress.start(-50);
  expect(progress.reach(-49, 1)).toBe(1);
  // Round and round between 0 and 8 m, ten times.
  let paid = 0;
  for (let i = 0; i < 1000; i++) paid += progress.reach(-49 + 4 - 4 * Math.cos((i / 100) * 2 * Math.PI), 0.25);
  expect(paid).toBeCloseTo(8, 6);
  // The course's own measure jumps where it is cut short: that was not driven.
  expect(progress.reach(100, 0.3)).toBe(0.6);
  expect(progress.reach(100.2, 0.3)).toBeCloseTo(0.2, 9);
});

// --- Real drives, in the Realistic car: the score only watches ------------------------

/** Drives from the given start and adds up like the game does. */
function drive(track: Track, sim: VehicleSim, start: { s: number; d: number; speed?: number }, steps: number, control: (c: Controls, i: number) => void) {
  const score = new DriftScore();
  const progress = new Progress();
  const laps: number[] = [];
  const timer = new LapTimer(track, {
    onStart: () => (progress.start(0), score.newLap()),
    onFinish: () => laps.push(score.status.lap),
  });
  const slides: { points: number; kept: boolean }[] = [];
  const events: { type: string }[] = [];
  const c = newControls();
  let hits = 0;
  sim.reset(start);
  timer.place(start.s);
  progress.start(timer.distance);
  for (let i = 0; i < steps; i++) {
    control(c, i);
    sim.step(c);
    sim.drainEvents((events.splice(0), events as never));
    const hit = events.some((e) => e.type === 'impact');
    if (hit) hits++;
    const { state } = sim;
    timer.step(state.s, SIM_DT);
    const way = Math.hypot(state.velocity[0], state.velocity[2]) * SIM_DT;
    if (score.step(state, progress.reach(timer.distance, way), hit || state.scrape > 0, SIM_DT)) slides.push({ ...score.status.last! });
  }
  return { laps, slides, hits };
}

describe.each([
  ['mountain', createTrack, MOUNTAIN],
  ['city', createCityTrack, CITY],
] as const)('real drives on the %s', (_name, newTrack, lap) => {
  const track = newTrack();
  const roll = { s: track.startS - 60, d: 0, speed: 22 };

  it('a lap of long slides is thousands, a good slide hundreds, and all of it is kept', () => {
    const sim = createVehicleSim(track, { car: demoCar(lap.power) });
    const recording = recordingOf(lap);
    sim.setAssists(recording.assists);
    const player = new ControlPlayer(recording);
    const { laps, slides } = drive(track, sim, recording.start, recording.steps, (c) => void player.next(c));
    expect(laps).toHaveLength(1);
    expect(laps[0]).toBeGreaterThan(5000);
    expect(laps[0]).toBeLessThan(20000);
    expect(slides.length).toBeGreaterThanOrEqual(10);
    expect(slides.every((s) => s.kept && s.points >= 100 && s.points < 5000)).toBe(true);
    const middle = slides.map((s) => s.points).sort((a, b) => a - b)[Math.floor(slides.length / 2)]!;
    expect(middle).toBeGreaterThan(200);
    expect(middle).toBeLessThan(1000);
  });

  it('a clean lap without slides is nothing', () => {
    const sim = createVehicleSim(track);
    const pilot = new Autopilot(track, sim.info);
    const { laps, slides } = drive(track, sim, roll, seconds(200), (c) => void pilot.drive(sim.state, SIM_DT, false, c));
    expect([laps, slides]).toEqual([[0], []]);
  });

  it('throwing the car about, into walls and round, brings nothing', () => {
    const sim = createVehicleSim(track, { assists: AIDS.off, power: 250 });
    const pilot = new Autopilot(track, sim.info);
    const { slides, hits } = drive(track, sim, roll, seconds(120), (c, i) => {
      pilot.drive(sim.state, SIM_DT, false, c);
      const t = (i * SIM_DT) % 4;
      if (t < 0.5) c.handbrake = 1;
      if (t < 1.4) c.throttle = t < 0.5 ? 0 : 1;
    });
    expect(hits).toBeGreaterThan(5);
    expect(slides.length).toBeGreaterThan(0);
    expect(slides.filter((s) => s.kept)).toEqual([]);
  });
});
