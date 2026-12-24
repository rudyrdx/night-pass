/** The field of view as the game handles it: a matter of the player's picture and of nothing else. */
import { expect, it } from 'vitest';
import { CAMERA } from '../../src/camera';
import { makeGame, makeTrack, source } from './setup';

const track = makeTrack();
const across = (fovY: number): number => (2 * Math.atan((Math.tan(fovY / 2) * 16) / 9) * 180) / Math.PI;
const throttle = (_: number, c: { throttle: number }) => void (c.throttle = 1);

/** Degrees across the picture, without what the speed adds. */
function shown(game: ReturnType<typeof makeGame>): number {
  game.setSettings({ cameraShake: 0 });
  game.stepFrames(1);
  return across(game.frame.camera.fovY);
}

it('starts at the designed one and takes only what there is', () => {
  const game = makeGame(undefined, { track });
  expect(game.settings.fieldOfView).toBe(85);
  const set = (value: unknown) => {
    game.setSettings({ fieldOfView: value as number });
    return game.settings.fieldOfView;
  };
  expect([set(100), set(5000), set(1), set('wide'), set(NaN)]).toEqual([100, 110, 65, 85, 85]);
});

it.runIf(source.camera === 'real')('applies at once, also during a pause, in every view', () => {
  const game = makeGame(throttle, { track });
  game.start();
  game.stepFrames(120);
  expect(shown(game)).toBeCloseTo(85, 9);
  game.setSettings({ fieldOfView: 110 });
  expect(shown(game)).toBeCloseTo(110, 9);
  game.setCamera('bumper');
  expect(shown(game)).toBeCloseTo(110 / 85 * (CAMERA.mounts.bumper.fovX * 180 / Math.PI), 9);
  game.setCamera('head');
  game.pause();
  game.setSettings({ fieldOfView: 65 });
  game.tick(0);
  expect(across(game.frame.camera.fovY)).toBeCloseTo(65, 9);
});

it.runIf(source.camera === 'real')('leaves the autopilot and a replay their designed picture, and comes back with the player', () => {
  const game = makeGame(throttle, { track });
  game.setSettings({ fieldOfView: 110 });
  game.start();
  game.stepFrames(60);
  expect(shown(game)).toBeCloseTo(110, 9);
  const recording = game.getReplay('current')!;
  game.setAutopilot(true);
  expect([shown(game), game.settings.fieldOfView]).toEqual([expect.closeTo(85, 9), 110]);
  game.setSettings({ fieldOfView: 100 });
  expect(shown(game)).toBeCloseTo(85, 9);
  game.setAutopilot(false);
  expect(shown(game)).toBeCloseTo(100, 9);
  game.playReplay(recording);
  expect([game.driver, shown(game)]).toEqual(['replay', expect.closeTo(85, 9)]);
  game.restart();
  expect([game.driver, shown(game)]).toEqual(['player', expect.closeTo(100, 9)]);
});

it('does not touch the car, the clock or the score', () => {
  const drive = (fieldOfView: number) => {
    const game = makeGame((n, c) => void Object.assign(c, { throttle: 1, steer: Math.sin(n / 90) * 0.4 }), { track, settings: { fieldOfView } });
    game.start();
    game.stepFrames(400);
    return [game.stats().hash, game.lap.time, game.lap.distance, game.drift.lap, game.drift.points];
  };
  expect(drive(110)).toEqual(drive(65));
});
