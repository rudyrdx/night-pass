/** From the shift key or button to the gear in the car: the bindings, holding, pauses, and the demo. */
import { describe, expect, it } from 'vitest';
import {
  BOUND_ACTIONS,
  DEFAULT_BINDINGS,
  DEFAULT_PAD_BINDINGS,
  PAD_ACTIONS,
  PAD_BUTTON,
  SETUP_STEPS,
  createInput,
  keyRows,
  padRows,
} from '../../src/input';
import { makeGame } from '../game/setup';
import { FakeWindow, setButton } from './fakes';

/** A game with the real car and the real input module, driving in Manual on the run-up to the line. */
function driving() {
  const win = new FakeWindow();
  const pad = win.connectPad();
  const input = createInput(win.asWindow());
  const game = makeGame(undefined, { input });
  game.setAssists({ autoShift: false });
  game.start();
  // Rendered frames, with the browser's clock going along.
  const frames = (n: number): void => {
    for (let i = 0; i < n; i++) {
      win.document.timeline.currentTime += 1000 / 60;
      game.stepFrames(1);
    }
  };
  frames(180);
  game.restart();
  frames(5);
  return { win, pad, input, game, frames, gear: () => game.sim.state.gear };
}

describe('the default keys and buttons for the gears', () => {
  it('are two pairs of keys, one for each hand, and the shoulder buttons', () => {
    expect([DEFAULT_BINDINGS.shiftDown, DEFAULT_BINDINGS.shiftUp]).toEqual([['KeyQ', 'Comma'], ['KeyE', 'Period']]);
    expect([DEFAULT_PAD_BINDINGS.shiftDown, DEFAULT_PAD_BINDINGS.shiftUp]).toEqual([[PAD_BUTTON.lb], [PAD_BUTTON.rb]]);
  });

  it('do nothing else', () => {
    const keys = BOUND_ACTIONS.flatMap((action) => DEFAULT_BINDINGS[action]);
    const buttons = PAD_ACTIONS.flatMap((action) => DEFAULT_PAD_BINDINGS[action]);
    expect(new Set(keys).size).toBe(keys.length);
    expect(new Set(buttons).size).toBe(buttons.length);
  });

  it('are in the lists the interface shows, and in the set-up of a controller', () => {
    const shown = (rows: ReturnType<typeof keyRows>) => rows.filter((r) => r.action === 'shiftUp' || r.action === 'shiftDown');
    expect(shown(keyRows())).toEqual([
      { action: 'shiftUp', label: 'Shift up', keys: ['E', '.'], group: 'driving' },
      { action: 'shiftDown', label: 'Shift down', keys: ['Q', ','], group: 'driving' },
    ]);
    expect(shown(padRows()).map((r) => r.keys)).toEqual([['RB'], ['LB']]);
    expect(SETUP_STEPS.map((step) => step.id)).toEqual(expect.arrayContaining(['shiftUp', 'shiftDown']));
  });
});

describe('in the game', () => {
  it('a key or button held down changes one gear', () => {
    const { win, pad, frames, gear } = driving();
    const from = gear();
    win.down('KeyE');
    for (let i = 0; i < 60; i++) {
      win.down('KeyE', { repeat: true });
      frames(1);
    }
    expect(gear()).toBe(from + 1);
    win.up('KeyE');
    setButton(pad, PAD_BUTTON.lb, 1);
    frames(60);
    expect(gear()).toBe(from);
    setButton(pad, PAD_BUTTON.lb, 0);
    frames(5);
    setButton(pad, PAD_BUTTON.rb, 1);
    frames(60);
    expect(gear()).toBe(from + 1);
  });

  it.each([200, 5000])('a shift during a pause of %i ms is dropped, also when the key is still down afterwards', (pause) => {
    const { win, pad, game, frames, gear } = driving();
    const from = gear();
    game.pause();
    win.tap('KeyE');
    win.down('KeyE');
    setButton(pad, PAD_BUTTON.rb, 1);
    for (let i = 0; i < 5; i++) {
      win.document.timeline.currentTime += pause / 5;
      game.tick(win.document.timeline.currentTime);
    }
    game.resume();
    frames(60);
    expect(gear()).toBe(from);
    win.up('KeyE');
    win.down('KeyE');
    frames(60);
    expect(gear()).toBe(from + 1);
  });

  it('a shift while the car drives itself does not reach the car the player takes over', () => {
    const { win, pad, input, game, frames, gear } = driving();
    game.setAutopilot(true);
    for (let i = 0; i < 4; i++) {
      win.tap('KeyE');
      setButton(pad, PAD_BUTTON.rb, i % 2 ? 0 : 1);
      input.drainEvents([]);
      frames(30);
    }
    game.setAutopilot(false);
    game.restart();
    const from = gear();
    frames(60);
    expect(gear()).toBe(from);
  });
});
