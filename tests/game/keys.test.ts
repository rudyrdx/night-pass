/** The game together with the real input module, on a window made of events. */
import { expect, it } from 'vitest';
import { createInput } from '../../src/input';
import { FakeWindow } from '../input/fakes';
import { makeGame } from './setup';

function setup() {
  const page = Object.assign(new FakeWindow(), {
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    setTimeout: () => 1,
  });
  const window = page.asWindow();
  const game = makeGame(undefined, { input: createInput(window), window });
  const run = (frames: number) => {
    for (let i = 0; i < frames; i++) {
      page.document.timeline.currentTime += 16;
      game.tick(page.document.timeline.currentTime);
    }
  };
  return { page, game, run };
}

it('drives off with the key that started the game, once the engine has caught', () => {
  const { page, game, run } = setup();
  run(30);
  page.key('keydown', 'KeyW');
  game.start();
  run(20);
  expect(game.ignition.state).toBe('cranking');
  run(200);
  expect(game.sim.state.speed).toBeGreaterThan(3);
});

it('pauses when the page loses focus and goes on where it was', () => {
  const { page, game, run } = setup();
  game.start();
  run(100);
  page.dispatchEvent(new Event('blur'));
  const { hash } = game.stats();
  run(50);
  expect(game.stats()).toMatchObject({ paused: true, hash });
  page.dispatchEvent(new Event('focus'));
  page.key('keydown', 'KeyP');
  run(1);
  expect(game.paused).toBe(false);
});

it('goes on without the page in front while nobody is driving', () => {
  const { page, game, run } = setup();
  game.setAutopilot(true);
  run(100);
  page.dispatchEvent(new Event('blur'));
  expect(game.paused).toBe(false);
});

it('knows the names the input module gives its keys', () => {
  const { page, game, run } = setup();
  game.start();
  run(60);
  page.key('keydown', 'Backspace');
  run(1);
  expect(game.lap.clip).toBe(2);
  page.key('keydown', 'Enter');
  page.key('keydown', 'KeyC');
  page.key('keydown', 'KeyB');
  run(1);
  expect(game.lap.clip).toBe(3);
  expect(game.cameraMount).toBe('dash');
  expect(game.frame.horn).toBe(true);
});
