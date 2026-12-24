/** The demo: the car drives itself until somebody takes the wheel. */
import { describe, expect, it, vi } from 'vitest';
import { SIM_DT, type CameraState, type VehicleState } from '../../src/core/types';
import { createDemo, type Game, type GameDeps } from '../../src/game';
import type { StateRecording } from '../../src/game/api';
import { makeGame, makeSim, makeTrack } from './setup';

const FRAME = 1 / 60;
const seconds = (game: Game, s: number) => game.stepFrames(Math.round(s / FRAME), FRAME);
const demoOf = (game: Game, lap: StateRecording | null) => createDemo(game, 'mountain', async () => lap);

/** Copies every value into the existing objects, as a reader does. */
function write(from: Record<string, any>, to: Record<string, any>): void {
  for (const [k, v] of Object.entries(from)) {
    if (typeof v === 'object' && v !== null) write(v, to[k]);
    else to[k] = v;
  }
}

/** What the autopilot does from shortly before the start line, kept as states. */
function record(length: number): StateRecording & { frames: VehicleState[] } {
  const track = makeTrack();
  const game = makeGame(undefined, { track, sim: makeSim(track) });
  game.setAutopilot(true);
  game.jumpTo(track.startS - 0.3, 25);
  const frames = [structuredClone(game.sim.state)];
  for (let i = 0; i < length / SIM_DT; i++) {
    game.stepSim(1);
    frames.push(structuredClone(game.sim.state));
  }
  const at = (t: number) => frames[Math.round((t % length) / SIM_DT)]!;
  return {
    frames,
    duration: length,
    lineAt: 0.3 / 25,
    sample: (t, out) => write(at(t), out),
    controls: (t, out) => void (out.throttle = at(t).engine.throttle),
    // One gear change in every round, 0.9 s after its beginning.
    events: (from, to, out) => void (Math.floor((to - 0.9) / length) > Math.floor((from - 0.9) / length) && out.push({ type: 'shift', from: 3, to: 4 })),
  };
}

describe('demo', () => {
  it('is driven by the autopilot when there is no recorded lap', async () => {
    const game = makeGame();
    const demo = demoOf(game, null);
    await demo.start();
    seconds(game, 8);
    expect([demo.on, game.driver, game.settings.ghost]).toEqual([true, 'autopilot', false]);
    expect(game.sim.state.speed).toBeGreaterThan(5);
  });

  it('gives the car to the player at the rolling start', async () => {
    const game = makeGame();
    const demo = demoOf(game, null);
    await demo.start();
    seconds(game, 5);
    demo.stop();
    expect([demo.on, game.driver, game.settings.ghost, game.lap.phase]).toEqual([false, 'player', true, 'waiting']);
    expect(game.sim.state.speed).toBeCloseTo(80 / 3.6, 0);
  });

  it('keeps the field of view the picture was designed with, whatever the player has chosen', async () => {
    for (const lap of [null, record(4)]) {
      const set: number[] = [];
      const camera = { update: (_v: unknown, _p: unknown, _c: unknown, _dt: number, out: CameraState) => out, look() {}, setFieldOfView: (v: number) => void set.push(v) };
      const game = makeGame(undefined, { camera, settings: { fieldOfView: 110 } });
      const demo = demoOf(game, lap);
      await demo.start();
      game.setSettings({ fieldOfView: 100 });
      expect([game.driver === 'player', set.at(-1), game.settings.fieldOfView]).toEqual([false, 85, 100]);
      demo.stop();
      expect([game.driver, set.at(-1)]).toEqual(['player', 100]);
    }
  });

  it('ends when the player restarts the lap', async () => {
    const game = makeGame();
    const demo = demoOf(game, null);
    await demo.start();
    seconds(game, 3);
    game.handleAction('restartLap');
    expect([demo.on, game.driver]).toEqual([false, 'player']);
  });

  it('shows the recorded lap without simulating, and starts it again at its end', async () => {
    const lap = record(4);
    const game = makeGame();
    const step = vi.spyOn(game.sim, 'step');
    const demo = demoOf(game, lap);
    const shifts: number[] = [];
    let time = 0;
    game.onFrame((frame, events) => {
      time += frame.dt;
      for (const e of events) if (e.type === 'shift') shifts.push(Math.round(time));
    });
    await demo.start();
    // The lap is 4 s long: it is shown from 2 s before its line.
    expect(game.sim.state).toEqual(lap.frames[Math.round((4 + 0.3 / 25 - 2) / SIM_DT)]);
    seconds(game, 4);
    expect(game.driver).toBe('replay');
    expect(game.sim.state).toEqual(lap.frames[Math.round((4 + 0.3 / 25 - 2) / SIM_DT)]);
    seconds(game, 3);
    expect(shifts).toEqual([3, 7]);
    expect(step).not.toHaveBeenCalled();
  });

  it('hands over a car that drives, from the recorded lap too', async () => {
    const game = makeGame((_, c) => void (c.throttle = 1));
    const demo = demoOf(game, record(4));
    await demo.start();
    seconds(game, 2);
    demo.stop();
    expect([demo.on, game.driver, game.lap.phase]).toEqual([false, 'player', 'waiting']);
    const { speed } = game.sim.state;
    seconds(game, 2);
    expect(game.sim.state.speed).toBeGreaterThan(speed + 2);

    await demo.start(); // And back again.
    seconds(game, 1);
    game.setAutopilot(true); // From where the picture has the car.
    const { s } = game.sim.state;
    seconds(game, 1);
    expect(game.sim.state.s - s).toBeGreaterThan(20);
  });
});

describe('render scale', () => {
  const scales = (settings?: GameDeps['settings']) => {
    const setScale = vi.fn();
    makeGame(undefined, { renderer: { setScale, stats: () => null } as unknown as GameDeps['renderer'], settings });
    return setScale.mock.calls;
  };
  it('is left to the renderer unless one is asked for', () => {
    expect(scales()).toEqual([]);
    expect(scales({ renderScale: 0.5 })).toEqual([[0.5]]);
  });
});
