import { describe, expect, it, vi } from 'vitest';
import { SIM_DT } from '../../src/core/types';
import { FixedClock } from '../../src/game/loop';
import { keyMash, makeGame } from './setup';

vi.setConfig({ testTimeout: 60_000 });

describe('fixed clock', () => {
  it('runs the same number of steps at any frame rate', () => {
    for (const fps of [24, 30, 60, 72, 75, 90, 120, 144, 165, 240]) {
      const clock = new FixedClock();
      let steps = 0;
      for (let i = 0; i < fps * 10; i++) steps += clock.advance(1 / fps);
      expect(steps, `${fps} fps`).toBeGreaterThanOrEqual(1199);
      expect(steps, `${fps} fps`).toBeLessThanOrEqual(1200);
      expect(clock.dropped).toBe(0);
    }
  });

  it('slows down instead of catching up after a long stall', () => {
    const clock = new FixedClock();
    expect(clock.advance(3)).toBe(12);
    expect(clock.dropped).toBeCloseTo(2.9);
    expect(clock.alpha).toBeLessThan(0.01);
  });
});

describe('game loop', () => {
  it('gives the same simulation whatever the frame rate', () => {
    const hashes = [30, 60, 72, 144, 0].map((fps) => {
      const game = makeGame(keyMash);
      game.start();
      let time = 0;
      let random = 12345;
      while (game.stats().simSteps < 1200) {
        // 0 stands for a rate that changes from frame to frame.
        random = (random * 1103515245 + 12345) & 0x7fffffff;
        time += fps > 0 ? 1000 / fps : 4 + (random % 40);
        game.tick(time);
        if (game.stats().simSteps > 1200 - 12) break;
      }
      game.stepSim(1200 - game.stats().simSteps);
      return game.stats().hash;
    });
    expect(new Set(hashes).size).toBe(1);
  });

  it('draws the car between the last two steps', () => {
    const game = makeGame((_, c) => (c.throttle = 1));
    game.start();
    game.stepSim(600);
    const at: number[] = [];
    game.onFrame((frame) => at.push(Math.hypot(...frame.pose.position.map((v, i) => v - origin[i]!))));
    const origin = [...game.sim.state.position];
    // At 144 Hz some frames have no new step; the drawn car must still move evenly.
    const speed = game.sim.state.speed;
    game.stepFrames(60, 1 / 144);
    const moves = at.slice(3).map((d, i) => d - at.slice(2)[i]!);
    for (const move of moves) expect(move).toBeCloseTo(speed / 144, 1);
  });

  it('stands still while paused and does not jump afterwards', () => {
    const game = makeGame((_, c) => (c.throttle = 1));
    game.start();
    for (let t = 0; t < 1000; t += 16) game.tick(t);
    game.pause();
    const { hash, simSteps } = game.stats();
    for (let t = 1000; t < 5000; t += 16) game.tick(t);
    expect(game.stats()).toMatchObject({ hash, simSteps, paused: true });
    expect(game.race.phase).toBe('paused');
    game.resume();
    game.tick(5000);
    expect(game.stats().simSteps - simSteps).toBeLessThanOrEqual(3);
  });

  it('advances exactly n steps by hand', () => {
    const game = makeGame();
    game.start();
    const { simSteps, frames } = game.stats();
    game.step(7);
    expect(game.stats()).toMatchObject({ simSteps: simSteps + 7, frames: frames + 1 });
    game.stepFrames(3, 1 / 60);
    expect(game.stats().simSteps).toBe(simSteps + 13);
    expect(game.frame.vehicle.time).toBeCloseTo(13 * SIM_DT, 9);
  });

  it('hands over a complete frame, with everything the car did since the last one', () => {
    const game = makeGame(keyMash);
    let shifts = 0;
    let frames = 0;
    game.onFrame((frame, simEvents) => {
      frames++;
      shifts += simEvents.filter((e) => e.type === 'shift').length;
      expect(frame.dt).toBeCloseTo(1 / 60, 9);
      expect(Math.hypot(...frame.camera.position)).toBeGreaterThan(1);
      expect(Math.hypot(...frame.pose.orientation)).toBeCloseTo(1, 9);
      expect(frame.ghost!.visible).toBe(false);
    });
    game.start();
    game.stepFrames(600);
    expect(frames).toBe(600);
    expect(shifts).toBeGreaterThan(0);
    expect(game.frame.env.time).toBeCloseTo(10, 6);
  });
});
