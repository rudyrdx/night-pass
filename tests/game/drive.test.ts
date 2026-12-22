/** Whole laps of whatever track and car exist, driven by the autopilot. */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { SIM_DT, type Controls, type Track } from '../../src/core/types';
import type { ControlRecording, Game, GameEvent } from '../../src/game';
import { Autopilot } from '../../src/game/autopilot';
import { newTrackFrame } from '../../src/game/maths';
import { createVehicleSim } from '../../src/sim';
import {
  keyMash,
  makeGame,
  makeSim,
  makeTrack,
  memoryStore,
  released,
  source,
  type Script,
} from './setup';

// Minutes of driving per test, on a machine that may be busy.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const LIMIT = 600 / SIM_DT;

/** Hands the autopilot's controls in through the input, so that the laps count as the player's. */
function humanGame(deps: Parameters<typeof makeGame>[1] = {}) {
  const track = deps.track ?? makeTrack();
  const sim = deps.sim ?? makeSim(track);
  const pilot = new Autopilot(track, sim.info);
  const script: Script = (_, out) => void pilot.drive(sim.state, SIM_DT, false, out);
  const game = makeGame(script, { ...deps, track, sim });
  const events: GameEvent[] = [];
  game.onEvent((e) => {
    events.push(e);
    if (e.type === 'cut') pilot.reset();
  });
  return { game, events };
}

/** How far the ghost is in front of the car, metres. */
function ghostAhead(game: Game): number {
  const f = game.track.frameAt(game.sim.state.s, newTrackFrame());
  const { position } = game.ghost.pose;
  return position.reduce((sum, v, i) => sum + (v - game.frame.pose.position[i]!) * f.tangent[i]!, 0);
}

function untilLaps(game: Game, laps: number): void {
  let done = 0;
  const off = game.onEvent((e) => void (e.type === 'lapEnd' && done++));
  for (let i = 0; i < LIMIT * laps && done < laps; i += 12) game.stepSim(12);
  off();
  expect(done).toBe(laps);
}

describe(`autopilot on the ${source.track} track in the ${source.sim} car`, () => {
  it('drives a standing and a flying lap without touching a wall', () => {
    const game = makeGame();
    game.setAutopilot(true);
    untilLaps(game, 2);
    const { impacts, respawns, maxScrape, lastLap, best } = game.stats();
    expect({ impacts, respawns, maxScrape }).toEqual({ impacts: 0, respawns: 0, maxScrape: 0 });
    expect(lastLap).toMatchObject({ driver: 'autopilot', number: 2, valid: true, isBest: false });
    // The autopilot never sets the player's best.
    expect(best.lap).toBeNull();
  });
});

describe('best lap, ghost and replay', () => {
  const store = memoryStore();
  let game: Game;
  let events: GameEvent[];
  let recording: ControlRecording;

  beforeAll(() => {
    ({ game, events } = humanGame({ storage: store }));
    game.start();
    untilLaps(game, 2);
    recording = game.getReplay('best')!;
  });

  it('saves the best lap with sectors that add up', () => {
    const { best, lastLap } = game;
    expect(lastLap).toMatchObject({ driver: 'player', valid: true, isBest: true, rating: 'best' });
    expect(best.clip).toBe(1);
    expect(best.lap).toBe(lastLap!.time);
    expect(best.lapSectors!.reduce((a, b) => a + b)).toBeCloseTo(best.lap!, 6);
    expect(best.sectors.every((t, i) => t! <= best.lapSectors![i]!)).toBe(true);
    expect(events.filter((e) => e.type === 'split')).toHaveLength(2 * (best.sectors.length - 1));
  });

  it('replays the recorded lap bit for bit, through JSON', () => {
    expect(recording.lap!.time).toBe(game.best.lap);
    const other = makeGame();
    let ended: GameEvent | undefined;
    other.onEvent((e) => void (e.type === 'replayEnd' && (ended = e)));
    other.playReplay(JSON.stringify(recording));
    let hash = '';
    other.stepSim(recording.steps - 1);
    expect(ended).toBeUndefined();
    other.stepSim(1);
    ({ hash } = other.stats());
    expect(ended).toEqual({ type: 'replayEnd', exact: true });
    expect(hash).toBe(recording.endHash);
    expect(other.lastLap!.time).toBe(recording.lap!.time);
    expect(other.lastLap!.driver).toBe('replay');
    expect(other.best.lap).toBeNull();
    // The player has the wheel again.
    expect(other.driver).toBe('player');
  });

  it('notices a replay that is not exact', () => {
    const wrong = structuredClone(recording);
    wrong.runs[Math.floor(wrong.runs.length / 2)]![1] += 0.02;
    const other = makeGame();
    other.playReplay(wrong);
    other.stepSim(recording.steps);
    expect(other.stats().replayExact).toBe(false);
  });

  it('refuses a recording from another version', () => {
    expect(() => makeGame().playReplay({ ...recording, key: 'other' })).toThrow(/another version/);
  });

  it('loads the best lap in the next session', () => {
    const next = makeGame(undefined, { storage: store });
    expect(next.best).toEqual(game.best);
    expect(next.getReplay('best')).toEqual(recording);
    expect(next.bestPath!.count).toBe(game.bestPath!.count);
    expect([...next.bestPath!.data.slice(0, 50)]).toEqual([...game.bestPath!.data.slice(0, 50)]);
    // Storage has room for about 5 million characters.
    expect([...store.data.values()][0]!.length).toBeLessThan(2_500_000);
  });

  it('drops a best lap from another version of the track', () => {
    const track = makeTrack();
    const sectorS = track.sectorS.map((s) => s + 5);
    const moved = makeGame(undefined, { storage: store, track: { ...track, sectorS } });
    expect(moved.best).toEqual({ lap: null, sectors: [null, null, null], lapSectors: null, clip: null });
    expect([moved.bestPath, moved.getReplay('best'), moved.lap.delta]).toEqual([null, null, null]);
  });

  it('drops a best lap from a road that was wet in other places', () => {
    const track = makeTrack();
    const drier: Track = {
      ...track,
      sampleSurface(x, z, out, hintS) {
        track.sampleSurface(x, z, out, hintS);
        // Away from the grid, where the car's own test drive would not notice.
        if (out.s > 1300 && out.s < 1500) out.grip *= 0.9;
        return out;
      },
    };
    expect(makeGame(undefined, { storage: store, track: drier }).best.lap).toBeNull();
  });

  it.runIf(source.sim === 'real')('drops a best lap from a car that steered differently on a stick', () => {
    const track = makeTrack();
    const sim = createVehicleSim(track, { car: { stickLag: 0.1 } });
    expect(makeGame(undefined, { storage: store, track, sim }).best.lap).toBeNull();
  });

  it('shows the ghost where the best lap was at this time', () => {
    const { data, count, hz, duration } = game.bestPath!;
    // The step that crosses the line may add one sample just beyond it.
    expect([1, 2]).toContain(count - Math.floor(duration * hz));
    expect(data[7]).toBeCloseTo(0, 1);

    const { game: again } = humanGame({ storage: store });
    again.start();
    again.stepFrames(1);
    expect(again.ghost.visible).toBe(false);
    while (again.lap.time < 20) again.stepFrames(1);
    expect(again.ghost.visible).toBe(true);
    const i = Math.round((again.lap.time - SIM_DT / 2) * hz) * 10;
    const gap = Math.hypot(
      again.ghost.pose.position[0] - data[i]!,
      again.ghost.pose.position[2] - data[i + 2]!,
    );
    expect(gap).toBeLessThan(1);
    // The clock of a standing start loses to a flying lap, so the ghost is ahead.
    expect(again.lap.delta).toBeGreaterThan(0);
    again.setSettings({ ghost: false });
    again.stepFrames(1);
    expect(again.ghost.visible).toBe(false);
  });

  it('keeps the ghost up to the line and beyond, and swaps it on a new best lap', () => {
    const { game: again, events: seen } = humanGame({ storage: store });
    again.start();
    const last: { visible: boolean; delta: number | null; ahead: number }[] = [];
    let previous: number[] | null = null;
    let biggest = 0;
    again.onFrame((frame) => {
      const { ghost } = frame;
      if (again.lap.phase !== 'running' || again.lap.number !== 1) return;
      last.push({ visible: ghost!.visible, delta: again.lap.delta, ahead: ghostAhead(again) });
      const now = [...ghost!.pose.position];
      if (previous) biggest = Math.max(biggest, Math.hypot(...now.map((v, i) => v - previous![i]!)));
      previous = now;
    });
    // The standing start loses a few seconds, so the ghost is over the line first.
    while (again.lap.number === 1) again.stepFrames(1);
    expect(last.every((f) => f.visible)).toBe(true);
    expect(last.at(-1)!.delta).toBeGreaterThan(0.2);
    expect(last.at(-1)!.ahead).toBeGreaterThan(5);
    expect(biggest).toBeLessThan(1.5);
    expect(seen.find((e) => e.type === 'lapEnd')).toMatchObject({ result: { isBest: false } });

    // With no best lap yet, the lap just driven becomes the ghost, but not at once.
    const { game: fresh } = humanGame();
    fresh.start();
    while (fresh.lap.number === 1) fresh.stepSim(1);
    expect(fresh.lastLap!.rating).toBe('best');
    let shownAt: number | null = null;
    fresh.onFrame((frame) => {
      if (frame.ghost!.visible && shownAt === null) shownAt = fresh.lap.delta;
    });
    fresh.stepFrames(600);
    // The flying lap stays ahead of the standing one, so there is nothing to follow.
    expect(fresh.lap.delta).toBeLessThan(0);
    expect(shownAt).toBeNull();
  });

  it('calls a lap close when it misses the best by less than half a second', () => {
    const rate = (change: number) => {
      const saved = memoryStore();
      const [name, text] = [...store.data.entries()][0]!;
      const data = JSON.parse(text);
      data.lap.time += change;
      saved.setItem(name, JSON.stringify(data));
      const { game: again } = humanGame({ storage: saved });
      again.start();
      untilLaps(again, 2);
      return again.lastLap!.rating;
    };
    expect([rate(-0.3), rate(-0.8), rate(+1)]).toEqual(['close', 'other', 'best']);
  });

  it('reports how hard the best lap braked, so that the tail-lights can show it', () => {
    const { game: again } = humanGame({ storage: store });
    const { data, count } = again.bestPath!;
    const recorded = Array.from({ length: count }, (_, i) => data[i * 10 + 8]!);
    const hardest = Math.max(...recorded);
    expect(hardest).toBeGreaterThan(0.2);
    let shown = 0;
    let braking = 0;
    let frames = 0;
    again.onFrame(({ ghost }) => {
      if (!ghost!.visible) return;
      frames++;
      shown = Math.max(shown, ghost!.brake);
      if (ghost!.brake > 0.05) braking++;
    });
    again.start();
    again.restart();
    while (again.lap.number === 1) again.stepFrames(1);
    expect(shown).toBeGreaterThan(0.9 * hardest);
    const share = recorded.filter((b) => b > 0.05).length / count;
    expect(braking / frames).toBeCloseTo(share, 1);
  });

  it('goes back to the split at the speed of the best lap, and the lap does not count', () => {
    const { game: again, events: seen } = humanGame({ storage: store });
    again.start();
    while (again.lap.sector < 1) again.stepSim(1);
    again.stepSim(600);
    const { clip } = again.lap;
    again.handleAction('respawn');
    const first = again.best.lapSectors![0]!;
    expect(again.lap).toMatchObject({ sector: 1, valid: false, clip: clip + 1 });
    expect(again.lap.time).toBeCloseTo(first, 6);
    expect(again.lap.delta).toBeCloseTo(0, 1);
    expect(again.sim.state.speed).toBeGreaterThan(5);
    expect(seen.map((e) => e.type)).toContain('lapInvalid');

    untilLaps(again, 1);
    expect(again.lastLap).toMatchObject({ valid: false, isBest: false });
    expect(again.best.lap).toBe(game.best.lap);
    // The next lap counts again.
    expect(again.lap.valid).toBe(true);

    // A run with a respawn in it still replays exactly.
    const run = again.getReplay('current')!;
    expect(run.ops).toHaveLength(1);
    const other = makeGame();
    other.playReplay(run);
    other.stepSim(run.steps);
    expect(other.stats().replayExact).toBe(true);
    expect(other.lastLap!.time).toBe(again.lastLap!.time);
  });
});

describe('driving around', () => {
  it('replays clumsy keyboard driving and changes of assists exactly', () => {
    const game = makeGame(keyMash);
    game.start();
    game.stepSim(1500);
    game.setAssists({ abs: false });
    game.stepSim(1500);
    game.setAssists({ abs: true, steeringHelp: 0.2 });
    game.stepSim(3000);
    const run = JSON.parse(JSON.stringify(game.getReplay('current'))) as ControlRecording;
    const other = makeGame();
    const own = other.sim.getAssists();
    other.playReplay(run);
    other.stepSim(run.steps);
    expect(other.stats().replayExact).toBe(true);
    expect(other.sim.getAssists()).toEqual(own);
  });

  it('opens with the engine off, then starts it, and a held key carries through', () => {
    const game = makeGame((_, c) => (c.throttle = 1));
    const seen: string[] = [];
    game.onEvent((e) => void (e.type === 'ignition' && seen.push(e.state)));
    let wiped = 0;
    game.onFrame((frame) => {
      wiped = Math.max(wiped, frame.env.wiper);
      expect(frame.env.rain).toBeGreaterThan(0);
    });
    game.stepFrames(120);
    expect(game.ignition).toMatchObject({ state: 'standby', time: expect.closeTo(2, 2) });
    game.start();
    game.stepFrames(40);
    expect(game.ignition.state).toBe('cranking');
    expect(game.sim.state.speed).toBeLessThan(0.05);
    expect(wiped).toBe(0);
    game.stepFrames(3);
    expect(game.ignition.state).toBe('running');
    expect(wiped).toBeGreaterThan(0);
    game.stepFrames(120);
    expect(game.sim.state.speed).toBeGreaterThan(2);
    game.restart();
    expect(game.ignition.state).toBe('running');
    expect(seen).toEqual(['cranking', 'running']);
  });

  it('starts from the grid once, and rolling after that', () => {
    const game = makeGame();
    game.stepFrames(30);
    expect(game.phase).toBe('title');
    expect(game.race.phase).toBe('ready');
    expect(Math.abs(game.sim.state.speed)).toBeLessThan(0.05);
    game.start();
    expect(game.sim.state.s).toBeCloseTo(game.track.gridS, 0);
    expect(game.lap.clip).toBe(1);
    game.stepSim(60);
    const { s } = game.sim.state;
    game.start();
    expect(game.sim.state.s).toBe(s);

    const from = performance.now();
    game.restart();
    expect(performance.now() - from).toBeLessThan(300);
    expect(game.lap).toMatchObject({ phase: 'waiting', clip: 2, number: 1, valid: true });
    expect(game.sim.state.speed * 3.6).toBeCloseTo(80, 0);
    expect(game.lap.distance).toBeLessThan(-10);
    let started = false;
    game.onEvent((e) => void (e.type === 'lapStart' && (started = true)));
    game.stepSim(120 * 8);
    expect(started).toBe(true);
  });

  it('carries out the keys the input module reports and passes on the rest', () => {
    const pressed: string[] = [];
    const passed: string[] = [];
    const idle: Controls = makeGame().frame.controls;
    const game = makeGame(undefined, {
      input: {
        sample: () => idle,
        dispose() {},
        drainEvents: (out) => void out.push(...pressed.splice(0).map((type) => ({ type }))),
      },
    });
    game.onEvent((e) => void (e.type === 'action' && passed.push(e.action)));
    game.start();
    pressed.push('restartLap', 'toggleMusic', 'toggleGhost', 'pause');
    game.tick(0);
    expect(game.paused).toBe(true);
    expect(game.lap.clip).toBe(2);
    expect(passed).toEqual(['toggleMusic', 'toggleGhost']);
    pressed.push('pause');
    game.tick(16);
    expect(game.paused).toBe(false);
  });

  it('passes the horn on, and changes the camera, without touching the drive', () => {
    const run = (busy: boolean, storage = memoryStore()) => {
      const mounts: string[] = [];
      const pressed: { type: string }[] = [];
      const track = makeTrack();
      const sim = makeSim(track);
      let step = 0;
      const game = makeGame(undefined, {
        track,
        sim,
        storage,
        input: {
          sample() {
            const c = released();
            keyMash(step++, c);
            return c;
          },
          drainEvents: (out) => void out.push(...pressed.splice(0)),
          held: (name) => busy && name === 'horn',
          dispose() {},
        },
        camera: {
          update: (_v, _p, _c, _dt, out) => out,
          look() {},
          setMount: (name) => void mounts.push(name),
        },
      });
      game.start();
      for (let i = 0; i < 300; i++) {
        if (busy && i % 70 === 60) pressed.push({ type: 'camera' });
        game.stepFrames(1);
        expect(game.frame.horn).toBe(busy);
      }
      return { mounts, game, storage };
    };
    const quiet = run(false);
    const busy = run(true);
    expect(quiet.mounts).toEqual(['head']);
    expect(busy.mounts).toEqual(['head', 'dash', 'bumper', 'head', 'dash']);
    expect(busy.game.stats().hash).toBe(quiet.game.stats().hash);
    expect(busy.game.getReplay('current')).toEqual(quiet.game.getReplay('current'));
    expect(busy.game.lap).toEqual(quiet.game.lap);
    // The next visit starts with the last choice.
    expect(run(false, busy.storage).mounts).toEqual(['dash']);
    expect(() => quiet.game.setCamera('roof' as never)).toThrow(/roof/);
  });

  it('takes the grid, the line, the splits and the respawn points from the track', () => {
    const real = makeTrack();
    const at = (share: number) => real.length * share;
    const track = {
      ...real,
      gridS: at(0.55),
      startS: at(0.6),
      finishS: at(0.6),
      sectorS: [at(0.1), at(0.8)],
    };
    const game = makeGame(undefined, { track });
    const { state } = game.sim;
    game.start();
    expect(state.s).toBeCloseTo(track.gridS, 0);
    game.restart();
    // Before the line, by no more than the 120 m of the design.
    expect(track.startS - state.s).toBeGreaterThan(4);
    expect(track.startS - state.s).toBeLessThan(121);
    // In the first sector a respawn goes back to the start line, at the speed the car had there.
    game.jumpTo(track.startS - 3, 20);
    game.stepSim(60);
    expect(game.lap).toMatchObject({ phase: 'running', sector: 0 });
    game.respawn();
    expect(state.s).toBeCloseTo(track.startS, 0);
    expect(state.speed).toBeCloseTo(20, 0);
  });

  it('jumps to a place on the lap and waits for the line', () => {
    const game = makeGame();
    game.jumpTo(game.track.length * 0.5, 10);
    expect(game.sim.state.s).toBeCloseTo(game.track.length * 0.5, 0);
    expect(game.sim.state.speed).toBeCloseTo(10, 0);
    expect(game.lap.phase).toBe('waiting');
  });
});
