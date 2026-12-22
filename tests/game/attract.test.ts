/** The demo: the car drives itself until somebody takes the wheel. */
import { describe, expect, it, vi } from 'vitest';
import { createDemo, type Game, type GameDeps } from '../../src/game';
import type { ControlRecording } from '../../src/game/api';
import { makeGame, type Script } from './setup';

const FRAME = 1 / 60;
const seconds = (game: Game, s: number) => game.stepFrames(Math.round(s / FRAME), FRAME);

/** What the car did for a while, from the rolling start. */
function drive(script: Script | 'autopilot', s: number): ControlRecording {
  const game = makeGame(script === 'autopilot' ? undefined : script);
  game.start();
  seconds(game, 1);
  game.restart();
  if (script === 'autopilot') game.setAutopilot(true);
  seconds(game, s);
  return game.getReplay('current')!;
}
const demoOf = (game: Game, lap: ControlRecording | null) => createDemo(game, 'mountain', async () => lap);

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

  it('ends when the player restarts the lap', async () => {
    const game = makeGame();
    const demo = demoOf(game, null);
    await demo.start();
    seconds(game, 3);
    game.handleAction('restartLap');
    expect([demo.on, game.driver]).toEqual([false, 'player']);
  });

  it('plays the recorded lap again and again', async () => {
    const lap = drive('autopilot', 4);
    const game = makeGame();
    const demo = demoOf(game, lap);
    const ends: boolean[] = [];
    game.onEvent((e) => e.type === 'replayEnd' && ends.push(e.exact));
    await demo.start();
    expect(game.driver).toBe('replay');
    seconds(game, 9);
    expect(ends).toEqual([true, true]);
    expect([demo.on, game.driver]).toEqual([true, 'replay']);
    demo.stop();
    seconds(game, 9);
    expect([game.driver, ends.length]).toEqual(['player', 2]);
  });

  it('falls back to the autopilot for a lap of another car', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const game = makeGame();
    const demo = demoOf(game, { ...drive('autopilot', 1), key: 'other' });
    await demo.start();
    expect([demo.on, game.driver]).toEqual([true, 'autopilot']);
    info.mockRestore();
  });

  it('falls back to the autopilot when the replay loses its way', async () => {
    const lap = drive((_, c) => void (c.throttle = 1), 60); // Straight on, into whatever comes.
    const game = makeGame();
    const demo = demoOf(game, lap);
    await demo.start();
    for (let i = 0; i < 60 && game.driver === 'replay'; i++) {
      seconds(game, 1);
      await Promise.resolve();
    }
    expect([demo.on, game.driver]).toEqual([true, 'autopilot']);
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
