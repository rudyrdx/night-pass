/** Drive mode and gear mode as the game handles them: when they change, whose bests are whose, who may drive which car. */
import { describe, expect, it, vi } from 'vitest';
import { SIM_DT, type FrameContext, type Track } from '../../src/core/types';
import type { Game, GameDeps, GameEvent, LapResult } from '../../src/game';
import { STANDARD_AIDS } from '../../src/game/car';
import { DEMO_ASSISTS } from '../../src/game/demo-driver';
import { TARGETS, TARGETS_BY_TRACK } from '../../src/game/targets';
import { createYardTrack } from '../../src/track-yard';
import OLD from './fixtures/saved-before-drive-modes.json';
import { makeGame, makeSim, makeTrack, memoryStore, puppetSim, source, type Puppet } from './setup';

// Some laps, on a machine that may be busy.
vi.setConfig({ testTimeout: 60_000 });

const track = makeTrack();
const seconds = (n: number) => Math.round(n / SIM_DT);

/** As a new player finds it: nothing chosen. */
const fresh = (deps: Partial<GameDeps> = {}) => makeGame(undefined, { track, settings: { assists: undefined }, ...deps });

function railGame(deps: Partial<GameDeps> = {}, on: Track = track) {
  const car = puppetSim(on);
  const game = fresh({ track: on, sim: car, ...deps });
  const events: GameEvent[] = [];
  game.onEvent((e) => events.push(e));
  return { game, car, events };
}
/** Once round at `go` m/s, sideways by 35 degrees on `sideways` metres of it. */
function lap(game: Game, car: Puppet, go: number, sideways = 0): LapResult {
  let result: LapResult | undefined;
  const off = game.onEvent((e) => void (e.type === 'lapEnd' && (result = e.result)));
  car.go = go;
  while (game.lap.phase !== 'running') game.stepSim(1);
  while (!result) {
    car.angle = game.lap.distance > 200 && game.lap.distance < 200 + sideways ? 35 : 0;
    game.stepSim(1);
  }
  off();
  return result;
}

describe('a new game', () => {
  it('is Arcade with the automatic gearbox', () => {
    const game = fresh();
    expect(game.settings.assists).toMatchObject({ drive: 'arcade', autoShift: true });
    game.start();
    expect([game.lap.drive, game.sim.getAssists().drive, game.sim.getAssists().autoShift]).toEqual(['arcade', 'arcade', true]);
  });

  it('tells the frame and the camera which car it is', () => {
    const seen: unknown[] = [];
    const camera: GameDeps['camera'] = { update: (_v, _p, _c, _dt, out, drive) => (seen.push(drive), out), look() {} };
    const game = fresh({ camera });
    let frame: FrameContext | undefined;
    game.onFrame((f) => void (frame = f));
    game.start();
    game.stepFrames(1);
    expect(frame!.drive).toBe('arcade');
    game.setAssists({ drive: 'realistic' });
    game.stepFrames(1);
    expect(frame!.drive).toBe('realistic');
    expect(seen).toEqual(['arcade', 'realistic']);
  });

  it('puts the standard aids back with Realistic: today\'s car, whatever was switched before', () => {
    const game = fresh();
    game.setAssists({ abs: false, tractionControl: false, steeringHelp: 0, driftAssist: true });
    game.setAssists({ drive: 'realistic' });
    expect(game.sim.getAssists()).toMatchObject({ abs: true, tractionControl: true, steeringHelp: 0.6, driftAssist: false, drive: 'realistic' });
    expect(STANDARD_AIDS).toEqual({ abs: true, tractionControl: true, steeringHelp: 0.6, driftAssist: false });
  });
});

describe('a change of drive mode', () => {
  it('is made at once in a standing car', () => {
    const { game, car } = railGame();
    game.start();
    car.go = 0;
    game.stepSim(seconds(2));
    game.setAssists({ drive: 'realistic' });
    expect([game.lap.drive, game.sim.getAssists().drive]).toEqual(['realistic', 'realistic']);
  });

  it('waits for the next restart in a moving one, while the gear mode changes at once', () => {
    const { game, car } = railGame();
    game.start();
    car.go = 30;
    game.stepSim(seconds(3));
    game.setAssists({ drive: 'realistic' });
    game.setAssists({ autoShift: false });
    expect(game.settings.assists).toMatchObject({ drive: 'realistic', autoShift: false });
    expect(game.lap.drive).toBe('arcade');
    expect(game.sim.getAssists()).toMatchObject({ drive: 'arcade', autoShift: false });
    game.stepSim(seconds(3));
    game.respawn();
    expect(game.sim.getAssists().drive).toBe('arcade');
    game.restart();
    expect(game.lap.drive).toBe('realistic');
    expect(game.sim.getAssists()).toMatchObject({ drive: 'realistic', autoShift: false });
  });

  it('spoils the lap it falls into, but not when it was only looked at', () => {
    const { game, car, events } = railGame();
    game.start();
    game.restart();
    car.go = 40;
    game.stepSim(seconds(6));
    expect(game.lap.phase).toBe('running');
    car.go = 0;
    game.stepSim(1);
    game.setAssists({ drive: 'realistic' });
    game.setAssists({ drive: 'arcade' });
    game.stepSim(seconds(1));
    expect(game.lap.valid).toBe(true);
    game.setAssists({ drive: 'realistic' });
    const mixed = lap(game, car, 40);
    expect(events.filter((e) => e.type === 'lapInvalid')).toEqual([{ type: 'lapInvalid', reason: 'drive' }]);
    expect(mixed).toMatchObject({ drive: 'realistic', valid: false, isBest: false });
    expect(game.best).toEqual({ lap: null, sectors: [null, null, null], lapSectors: null, clip: null });
    // The next one is driven in one car from line to line.
    expect(lap(game, car, 40)).toMatchObject({ drive: 'realistic', valid: true, isBest: true });
  });
});

describe('bests', () => {
  it('are kept apart by drive mode, with ghost, sectors and drift, also in the browser', () => {
    const storage = memoryStore();
    const { game, car } = railGame({ storage });
    game.start();
    game.restart();
    const arcade = lap(game, car, 50, 100);
    expect(arcade).toMatchObject({ drive: 'arcade', isBest: true, drift: { isBest: true } });
    expect(arcade.drift!.points).toBeGreaterThan(500);
    const ghost = game.bestPath;
    expect(game.getReplay('best')).toBeNull();

    game.setAssists({ drive: 'realistic' });
    game.restart();
    expect([game.best.lap, game.bestPath, game.lap.delta, game.drift.best]).toEqual([null, null, null, null]);
    const slower = lap(game, car, 40, 100);
    expect(slower).toMatchObject({ drive: 'realistic', isBest: true, deltaToBest: null, drift: null });
    expect(game.best.sectors[0]).toBeCloseTo(slower.sectors[0]!, 9);
    expect(game.getReplay('best')).not.toBeNull();

    game.setAssists({ drive: 'arcade' });
    game.restart();
    expect([game.best.lap, game.standardBest.lap, game.drift.best]).toEqual([arcade.time, slower.time, arcade.drift!.points]);
    expect(game.bestPath).toBe(ghost);
    expect([...storage.data.keys()].filter((k) => k.includes('best')).sort()).toEqual([
      `night-pass.best.${track.id}`,
      `night-pass.best.${track.id}.arcade`,
    ]);

    const { game: later } = railGame({ storage });
    later.start();
    expect([later.best.lap, later.standardBest.lap, later.drift.best]).toEqual([arcade.time, slower.time, arcade.drift!.points]);
    later.clearBest();
    expect([later.best.lap, later.drift.best, later.standardBest.lap]).toEqual([null, null, slower.time]);
  });

  it('of an engine with other power are apart in Arcade too', () => {
    const storage = memoryStore();
    const car = Object.assign(puppetSim(track), { setPower() {} });
    const game = fresh({ sim: car, storage, settings: { assists: undefined, enginePower: 300 } });
    game.start();
    game.restart();
    const { drift } = lap(game, car, 50, 100);
    expect([...storage.data.keys()].filter((k) => k.includes('best'))).toEqual([`night-pass.best.${track.id}.arcade.300hp`]);
    game.setSettings({ enginePower: 130 });
    game.restart();
    expect([game.best.lap, game.drift.best]).toEqual([null, null]);
    game.setSettings({ enginePower: 300 });
    game.restart();
    expect(game.drift.best).toBe(drift!.points);
  });

  it('have medals to be held against only in Realistic', () => {
    const { game } = railGame();
    expect(game.targets).toEqual([]);
    game.setAssists({ drive: 'realistic' });
    expect(game.targets).toBe(TARGETS);
  });

  it('of drift belong to laps that count, stand on their own, and go when the rules of the score change', () => {
    const storage = memoryStore();
    const { game, car } = railGame({ storage });
    game.start();
    game.restart();
    const first = lap(game, car, 50, 60);
    // Slower and further sideways: not the best lap, but the best drift.
    const second = lap(game, car, 45, 150);
    expect(second).toMatchObject({ isBest: false, drift: { isBest: true } });
    const best = second.drift!.points;
    expect([game.drift.best, game.best.lap, game.drift.lap]).toEqual([best, first.time, 0]);
    // More still, but put back on the way.
    game.stepSim(seconds(2));
    game.respawn();
    const third = lap(game, car, 50, 300);
    expect(third.drift!.points).toBeGreaterThan(best);
    expect(third.drift!.isBest).toBe(false);
    expect(game.drift.best).toBe(best);

    const name = `night-pass.best.${track.id}.arcade`;
    const saved = JSON.parse(storage.data.get(name)!);
    expect(saved.drift.points).toBe(best);
    storage.data.set(name, JSON.stringify({ ...saved, drift: { ...saved.drift, rules: 'other' } }));
    const { game: later } = railGame({ storage });
    later.start();
    expect([later.drift.best, later.best.lap]).toEqual([null, first.time]);
  });
});

describe('the drift score in a game', () => {
  it('tells of every slide, banks it, and loses it at a wall', () => {
    const { game, car, events } = railGame();
    const told = () => events.filter((e) => e.type === 'drift');
    game.start();
    game.restart();
    car.go = 20;
    while (game.lap.phase !== 'running') game.stepSim(1);
    car.angle = -35;
    game.stepSim(seconds(2));
    expect(game.drift).toMatchObject({ active: true, chain: 1, lap: 0 });
    expect(game.drift.angle).toBeCloseTo(-35, 6);
    const { points } = game.drift;
    car.angle = 0;
    game.stepSim(seconds(1));
    expect(told()).toEqual([{ type: 'drift', kept: true, points }]);
    expect(game.drift.lap).toBe(points);
    car.angle = 35;
    game.stepSim(seconds(2));
    expect(game.drift.chain).toBe(2);
    car.wall = true;
    game.stepSim(1);
    expect(told()[1]).toMatchObject({ kept: false });
    expect(game.drift).toMatchObject({ active: false, chain: 1, lap: points, last: { kept: false } });
    game.restart();
    expect(game.drift).toEqual({ active: false, angle: 0, points: 0, chain: 1, lap: 0, best: null, last: null });
  });

  it('stays at nothing in Realistic', () => {
    const { game, car, events } = railGame();
    game.setAssists({ drive: 'realistic' });
    game.start();
    game.restart();
    expect(lap(game, car, 50, 200).drift).toBeNull();
    expect(events.some((e) => e.type === 'drift')).toBe(false);
    expect(game.drift).toEqual({ active: false, angle: 0, points: 0, chain: 1, lap: 0, best: null, last: null });
  });

  it('works in the practice yard, where it adds up from one return to the next and has no best', () => {
    const { game, car, events } = railGame({}, createYardTrack());
    game.start();
    car.go = 18;
    game.stepSim(seconds(2));
    car.angle = 40;
    game.stepSim(seconds(3));
    car.angle = 0;
    game.stepSim(seconds(1));
    const [drift, slide] = [events.find((e) => e.type === 'drift'), events.find((e) => e.type === 'practice')];
    expect(drift).toMatchObject({ kept: true });
    expect(slide).toMatchObject({ event: { type: 'slide', result: { spun: false } } });
    expect(game.drift).toMatchObject({ lap: game.drift.last!.points, best: null });
    game.restart();
    expect(game.drift).toMatchObject({ lap: 0, last: null });
  });
});

describe('who drives which car', () => {
  const chosen = { drive: 'arcade', autoShift: false } as const;

  it('the autopilot has the Realistic one with the automatic, and hands the player\'s back', () => {
    const game = fresh();
    game.setAssists(chosen);
    game.start();
    game.setAutopilot(true);
    expect(game.sim.getAssists()).toMatchObject({ ...STANDARD_AIDS, drive: 'realistic', autoShift: true });
    expect([game.lap.drive, game.settings.assists.drive, game.settings.assists.autoShift]).toEqual(['realistic', 'arcade', false]);
    game.stepSim(seconds(20));
    // To the bit what it does for a player who had chosen that car.
    const plain = makeGame(undefined, { track });
    plain.start();
    plain.setAutopilot(true);
    plain.stepSim(seconds(20));
    expect(game.stats().hash).toBe(plain.stats().hash);
    // A choice made meanwhile waits, and a restart leaves the autopilot its car.
    game.setAssists({ autoShift: true });
    game.restart();
    game.stepSim(seconds(1));
    expect(game.sim.getAssists()).toMatchObject({ drive: 'realistic', autoShift: true });
    game.setAssists({ autoShift: false });
    expect(game.sim.getAssists().autoShift).toBe(true);
    game.setAutopilot(false);
    expect([game.driver, game.lap.drive]).toEqual(['player', 'arcade']);
    expect(game.sim.getAssists()).toMatchObject(chosen);
  });

  it('a replay has the one it was recorded in, old ones the Realistic', () => {
    const game = makeGame((i, c) => void ((c.throttle = 1), (c.steer = i % 200 < 30 ? 1 : 0)), { track });
    game.start();
    game.stepSim(seconds(8));
    const old = game.getReplay('current')!;
    delete old.assists.drive;
    old.ops = [];
    const other = fresh();
    other.setAssists(chosen);
    other.playReplay(JSON.stringify(old));
    expect(other.lap.drive).toBe('realistic');
    other.stepSim(old.steps);
    expect(other.stats().replayExact).toBe(true);
    expect(other.sim.getAssists()).toMatchObject(chosen);
    expect(other.lap.drive).toBe('arcade');
  });

  it('a recording from Arcade plays in Arcade, and only while that handling is the same', () => {
    const drive = (i: number, c: { throttle: number; steer: number }) => void ((c.throttle = 1), (c.steer = i % 200 < 30 ? 1 : 0));
    const game = makeGame(drive, { track, settings: { assists: undefined } });
    game.start();
    game.stepSim(seconds(8));
    const recording = game.getReplay('current')!;
    expect(recording.key).not.toBe(makeGame(drive, { track }).getReplay('current')!.key);
    const other = makeGame(undefined, { track });
    other.playReplay(recording);
    expect(other.lap.drive).toBe('arcade');
    other.stepSim(recording.steps);
    expect(other.stats().replayExact).toBe(true);
    expect(other.lap.drive).toBe('realistic');
    expect(() => other.playReplay({ ...recording, key: `${recording.key}x` })).toThrow(/another version/);
  });

  it('a recorded lap is shown as Realistic', () => {
    const game = fresh();
    game.setAssists(chosen);
    const shown = structuredClone(makeSim(track).state);
    game.playStates({ duration: 10, lineAt: 1, sample: (_t, out) => void Object.assign(out, structuredClone(shown)), controls() {}, events() {} });
    game.stepFrames(3);
    expect([game.frame.drive, game.lap.drive]).toEqual(['realistic', 'realistic']);
    game.restart();
    game.stepFrames(1);
    expect(game.frame.drive).toBe('arcade');
    expect(game.sim.getAssists()).toMatchObject(chosen);
    expect(DEMO_ASSISTS.drive).toBeUndefined();
  });
});

/**
 * What the browser of somebody holds who played before there were drive modes: written by the code of that time, then
 * the paths cut to 2 s and the replays left out. When the road or the Realistic car changes on purpose, old bests are
 * meant to go: then put the new key from targets.ts into the fixture.
 */
describe.runIf(source.track === 'real' && source.sim === 'real')('bests saved before there were drive modes', () => {
  const storage = memoryStore();
  for (const [name, value] of Object.entries(OLD)) storage.data.set(name, JSON.stringify(value));
  const old = OLD['night-pass.best.night-pass'];
  const strong = OLD['night-pass.best.night-pass.200hp'];

  it('are still there in Realistic, for every engine', () => {
    expect(old.key).toBe(TARGETS_BY_TRACK['night-pass']!.key);
    const game = fresh({ storage });
    game.start();
    expect([game.lap.drive, game.best.lap, game.standardBest.lap]).toEqual(['arcade', null, old.lap.time]);
    game.setAssists({ drive: 'realistic' });
    expect(game.best).toEqual({ lap: old.lap.time, sectors: old.sectors, lapSectors: old.lap.sectors, clip: old.lap.clip });
    expect(game.bestPath!.count).toBe(60);
    game.setSettings({ enginePower: 200 });
    game.restart();
    expect(game.best.lap).toBe(strong.lap.time);
  });

  it('are not touched by a lap in Arcade', () => {
    const before = new Map(storage.data);
    const { game, car } = railGame({ storage });
    // The rail car drives like no other, so it has a key of its own: only what is written matters here.
    game.start();
    game.restart();
    expect(lap(game, car, 60).isBest).toBe(true);
    for (const [name, text] of before) expect(storage.data.get(name)).toBe(text);
    expect(storage.data.size).toBe(before.size + 1);
  });

  it('so are the bend times of the practice yard', () => {
    const yard = createYardTrack();
    const game = makeGame(undefined, { track: yard, storage });
    game.start();
    expect(game.practice!.bends[0]).toMatchObject({ id: 'hairpin', best: 8.25 });
    game.setAssists({ drive: 'arcade' });
    expect(game.practice!.bends[0]!.best).toBeNull();
  });
});
