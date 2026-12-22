import { beforeEach, describe, expect, it } from 'vitest';
import { SIM_DT, type Controls, type InputAction } from '../../src/core/types';
import {
  ACTION_LABELS,
  DEFAULT_BINDINGS,
  BOUND_ACTIONS,
  createInput,
  keyLabel,
  keyRows,
  type EventAction,
  type Input,
  type InputEvent,
} from '../../src/input';
import { FakeWindow, setButton } from './fakes';

const IDLE: Controls = {
  steer: 0,
  throttle: 0,
  brake: 0,
  handbrake: 0,
  shiftUp: false,
  shiftDown: false,
  analog: false,
};

let win: FakeWindow;
let input: Input;

beforeEach(() => {
  win = new FakeWindow();
  input = createInput(win.asWindow());
});

/** A copy, because sample() always returns the same object. */
const sample = (): Controls => ({ ...input.sample() });
const drain = (): EventAction[] => {
  const out: InputEvent[] = [];
  input.drainEvents(out);
  return out.map((event) => event.type);
};

describe('driving keys', () => {
  it.each([
    ['KeyW', { throttle: 1 }],
    ['ArrowUp', { throttle: 1 }],
    ['KeyS', { brake: 1 }],
    ['ArrowDown', { brake: 1 }],
    ['KeyA', { steer: -1 }],
    ['ArrowLeft', { steer: -1 }],
    ['KeyD', { steer: 1 }],
    ['ArrowRight', { steer: 1 }],
    ['Space', { handbrake: 1 }],
  ])('%s while held gives %o', (code, expected) => {
    expect(sample()).toEqual(IDLE);
    win.down(code);
    expect(sample()).toEqual({ ...IDLE, ...expected });
    expect(sample()).toEqual({ ...IDLE, ...expected });
    win.up(code);
    expect(sample()).toEqual(IDLE);
  });

  it('returns the same object every time', () => {
    const first = input.sample();
    win.down('KeyW');
    expect(input.sample()).toBe(first);
  });

  it.each([
    ['KeyA', 'KeyD'],
    ['ArrowLeft', 'ArrowRight'],
    ['KeyA', 'ArrowRight'],
  ])('with %s and %s both held the last one pressed wins, and letting go falls back', (left, right) => {
    win.down(left);
    win.down(right);
    expect(sample().steer).toBe(1);
    win.up(right);
    expect(sample().steer).toBe(-1);
    win.down(right);
    expect(sample().steer).toBe(1);
    win.up(left);
    expect(sample().steer).toBe(1);
    win.down(left);
    expect(sample().steer).toBe(-1);
    win.up(left);
    win.up(right);
    expect(sample().steer).toBe(0);
  });

  it('is not confused by repeats of the older steering key', () => {
    win.down('KeyA');
    win.down('KeyD');
    win.down('KeyA', { repeat: true });
    expect(sample().steer).toBe(1);
  });

  it('keeps an action on until the last of its keys is released', () => {
    win.down('KeyW');
    win.down('ArrowUp');
    win.up('KeyW');
    expect(sample().throttle).toBe(1);
    win.up('ArrowUp');
    expect(sample().throttle).toBe(0);
  });

  it('counts a tap that falls between two samples for exactly one sample', () => {
    win.tap('KeyA');
    expect(sample().steer).toBe(-1);
    expect(sample().steer).toBe(0);
  });
});

describe('gear keys', () => {
  it.each([
    ['KeyE', 'shiftUp'],
    ['Period', 'shiftUp'],
    ['KeyQ', 'shiftDown'],
    ['Comma', 'shiftDown'],
  ] as const)('%s gives one %s edge, however long it is held', (code, edge) => {
    win.down(code);
    expect(sample()).toEqual({ ...IDLE, [edge]: true });
    expect(sample()).toEqual(IDLE);
    win.up(code);
    expect(sample()).toEqual(IDLE);
  });

  it('does not lose a tap shorter than one sample', () => {
    win.tap('KeyE');
    expect(sample().shiftUp).toBe(true);
    expect(sample().shiftUp).toBe(false);
  });

  it('gives two quick taps one sample each', () => {
    win.tap('KeyE');
    win.tap('KeyE');
    expect([sample(), sample(), sample()].map((c) => c.shiftUp)).toEqual([true, true, false]);
  });

  it('ignores key repeat', () => {
    win.down('KeyE');
    sample();
    for (let i = 0; i < 5; i++) win.down('KeyE', { repeat: true });
    expect(sample().shiftUp).toBe(false);
  });

  it('counts a new press even if the browser never reported the release', () => {
    win.down('KeyE');
    sample();
    win.down('KeyE');
    expect(sample().shiftUp).toBe(true);
  });
});

describe('events', () => {
  it.each([
    ['Escape', 'pause'],
    ['KeyP', 'pause'],
    ['Backspace', 'restartLap'],
    ['Enter', 'respawn'],
    ['KeyC', 'camera'],
    ['KeyG', 'toggleGhost'],
    ['KeyL', 'toggleHighBeam'],
    ['KeyM', 'toggleMusic'],
    ['KeyN', 'nextTrack'],
    ['KeyH', 'toggleOverlay'],
  ] as const)('%s raises %s once and leaves the controls alone', (code, type) => {
    win.down(code);
    win.down(code, { repeat: true });
    win.up(code);
    expect(sample()).toEqual(IDLE);
    expect(drain()).toEqual([type]);
    expect(drain()).toEqual([]);
  });

  it('keeps their order and appends to the list it is given', () => {
    win.tap('KeyM');
    win.tap('KeyN');
    win.tap('KeyN');
    const out: InputEvent[] = [{ type: 'pause' }];
    input.drainEvents(out);
    expect(out.map((e) => e.type)).toEqual(['pause', 'toggleMusic', 'nextTrack', 'nextTrack']);
  });

  it('go to an onAction listener instead, under the names of core/types.ts', () => {
    const heard: InputAction[] = [];
    const stop = input.onAction((action) => heard.push(action));
    for (const code of ['Escape', 'Backspace', 'KeyL', 'KeyM', 'KeyN', 'Enter', 'KeyG', 'KeyC', 'KeyH']) win.tap(code);
    expect(heard).toEqual(['pause', 'restart', 'highBeam', 'musicToggle', 'musicNext', 'respawn', 'ghostToggle']);
    // Nothing twice, nothing lost: these have no name there.
    expect(drain()).toEqual(['camera', 'toggleOverlay']);

    stop();
    win.tap('Backspace');
    expect(heard).toHaveLength(7);
    expect(drain()).toEqual(['restartLap']);
  });

  it('clearPending drops what was pressed during a pause but not what is held', () => {
    win.down('KeyW');
    win.tap('KeyD');
    win.tap('KeyE');
    win.tap('Backspace');
    input.clearPending();
    expect(sample()).toEqual({ ...IDLE, throttle: 1 });
    expect(drain()).toEqual([]);
  });
});

describe('horn', () => {
  const horn = (): boolean => input.held('horn');

  it('sounds from press to release, with or without a sample in between', () => {
    expect(horn()).toBe(false);
    expect(win.down('KeyB')).toBe(true);
    expect(horn()).toBe(true);
    sample();
    win.down('KeyB', { repeat: true });
    expect(horn()).toBe(true);
    win.up('KeyB');
    expect(horn()).toBe(false);
    win.down('KeyB');
    expect(horn()).toBe(true);
    win.up('KeyB', { ctrlKey: true });
    expect(horn()).toBe(false);
  });

  it.each([
    ['the window loses focus', () => win.blur()],
    ['the page is hidden', () => win.setHidden(true)],
  ])('stops at once when %s, until it is pressed again', (_name, leave) => {
    win.down('KeyB');
    sample();
    leave();
    expect(horn()).toBe(false);
    win.focus();
    win.down('KeyB', { repeat: true });
    expect(horn()).toBe(false);
    win.up('KeyB');
    win.down('KeyB');
    expect(horn()).toBe(true);
  });

  it('is neither a driving control nor an event', () => {
    win.down('KeyB');
    expect(sample()).toEqual(IDLE);
    win.up('KeyB');
    expect(sample()).toEqual(IDLE);
    expect(drain()).toEqual([]);
  });

  it('does not disturb steering, pedals or shifting, nor they it', () => {
    win.down('KeyA');
    win.down('KeyD');
    win.down('KeyW');
    win.down('KeyB');
    win.tap('KeyE');
    expect(sample()).toEqual({ ...IDLE, steer: 1, throttle: 1, shiftUp: true });
    win.up('KeyD');
    win.tap('KeyQ');
    expect(sample()).toEqual({ ...IDLE, steer: -1, throttle: 1, shiftDown: true });
    expect(horn()).toBe(true);
    win.up('KeyB');
    expect(sample()).toEqual({ ...IDLE, steer: -1, throttle: 1 });
  });

  it('keeps sounding through clearPending while the key is held', () => {
    win.down('KeyB');
    input.clearPending();
    expect(horn()).toBe(true);
    win.up('KeyB');
    expect(horn()).toBe(false);
  });

  it('leaves a gamepad in charge', () => {
    const pad = win.connectPad();
    pad.axes[0] = 1;
    sample();
    win.down('KeyB');
    expect(sample()).toEqual({ ...IDLE, steer: 1, analog: true });
    // An idle pad stays in charge too: only a driving key takes it back.
    pad.axes[0] = 0;
    expect(sample()).toEqual({ ...IDLE, analog: true });
    expect(horn()).toBe(true);
  });

  it('can be moved to another key, which lets go of the old one', () => {
    win.down('KeyB');
    input.setBindings({ ...DEFAULT_BINDINGS, horn: ['KeyV'] });
    expect(horn()).toBe(false);
    expect(win.down('KeyB')).toBe(false);
    expect(horn()).toBe(false);
    win.down('KeyV');
    expect(horn()).toBe(true);
  });

  it('is the only name held() knows, and is off after dispose', () => {
    win.down('KeyW');
    win.down('KeyB');
    sample();
    expect(input.held('throttle')).toBe(false);
    input.dispose();
    expect(horn()).toBe(false);
  });
});

describe('the browser', () => {
  it('does not act on any key the game uses, including repeats', () => {
    for (const code of Object.values(DEFAULT_BINDINGS).flat()) {
      expect(win.down(code), code).toBe(true);
      expect(win.down(code, { repeat: true }), `${code} repeat`).toBe(true);
    }
  });

  it('keeps every key the game does not use', () => {
    for (const code of ['F5', 'F11', 'F12', 'Tab', 'KeyR', 'KeyT', 'KeyV', 'ControlRight', 'ShiftRight']) expect(win.down(code), code).toBe(false);
  });

  it.each([{ ctrlKey: true }, { altKey: true }, { metaKey: true }])(
    'keeps shortcuts with %o, and they do nothing in the game',
    (modifier) => {
      for (const code of ['KeyW', 'KeyD', 'KeyE', 'KeyP', 'ArrowLeft', 'Space', 'Backspace']) {
        expect(win.down(code, modifier), code).toBe(false);
        win.up(code, modifier);
      }
      expect(sample()).toEqual(IDLE);
      expect(drain()).toEqual([]);
    },
  );

  it('never sees a shortcut made of game keys alone: no default is a modifier', () => {
    expect(DEFAULT_BINDINGS).toMatchObject({ horn: ['KeyB'], camera: ['KeyC'] });
    // Held modifier + W, D or S would close the page, bookmark it or save it.
    for (const code of Object.values(DEFAULT_BINDINGS).flat()) {
      expect(code).not.toMatch(/^(Control|Shift|Alt|Meta|OS|Fn|CapsLock)/);
    }
  });

  it('releases a key that is let go while a modifier is held', () => {
    win.down('KeyW');
    sample();
    win.up('KeyW', { ctrlKey: true });
    expect(sample().throttle).toBe(0);
  });

  it('leaves keys to a text field, and to a button only the ones that press it', () => {
    const field = { tagName: 'INPUT', type: 'text' };
    expect(win.down('KeyW', { target: field })).toBe(false);
    expect(sample()).toEqual(IDLE);

    const button = { tagName: 'BUTTON' };
    expect(win.down('Space', { target: button })).toBe(false);
    expect(win.down('KeyW', { target: button })).toBe(true);
    expect(sample()).toEqual({ ...IDLE, throttle: 1 });

    const slider = { tagName: 'INPUT', type: 'range' };
    expect(win.down('ArrowLeft', { target: slider })).toBe(false);
    expect(sample().steer).toBe(0);
  });

  it('skips a key the interface has already handled', () => {
    win = new FakeWindow();
    win.addEventListener('keydown', (event) => event.preventDefault());
    input = createInput(win.asWindow());
    win.tap('Escape');
    expect(drain()).toEqual([]);
  });
});

describe('losing focus', () => {
  it.each([
    ['the window loses focus', () => win.blur()],
    ['the page is hidden', () => win.setHidden(true)],
  ])('releases every key when %s', (_name, leave) => {
    for (const code of ['KeyW', 'KeyS', 'KeyA', 'Space', 'KeyE']) win.down(code);
    leave();
    expect(sample()).toEqual(IDLE);
    // Still physically held: the operating system goes on repeating it.
    win.focus();
    win.down('KeyW', { repeat: true });
    expect(sample()).toEqual(IDLE);
    win.up('KeyW');
    win.down('KeyW');
    expect(sample().throttle).toBe(1);
  });
});

describe('gamepad', () => {
  it('is not asked for until one shows up', () => {
    const before = win.gamepadReads;
    for (let i = 0; i < 100; i++) sample();
    expect(win.gamepadReads).toBe(before);
  });

  it('steers with the left stick outside a small dead zone', () => {
    input.setPadSettings({ steeringCurve: 0, steeringSaturation: 1 });
    const pad = win.connectPad();
    pad.axes[0] = 0.09;
    expect(sample()).toEqual(IDLE);
    pad.axes[0] = -1;
    expect(sample()).toEqual({ ...IDLE, steer: -1, analog: true });
    pad.axes[0] = 0.55;
    expect(sample().steer).toBeCloseTo(0.5);
    pad.axes[0] = 0.09;
    expect(sample()).toEqual({ ...IDLE, analog: true });
  });

  it('reads the triggers, the handbrake and one edge per button press', () => {
    const pad = win.connectPad();
    setButton(pad, 7, 1);
    setButton(pad, 6, 0.515);
    setButton(pad, 0, 1);
    setButton(pad, 5, 1);
    setButton(pad, 9, 1);
    const first = sample();
    expect(first).toMatchObject({ throttle: 1, handbrake: 1, shiftUp: true, analog: true });
    expect(first.brake).toBeCloseTo(0.5);
    expect(sample().shiftUp).toBe(false);
    setButton(pad, 5, 0);
    setButton(pad, 4, 1);
    setButton(pad, 3, 1);
    expect(sample()).toMatchObject({ shiftUp: false, shiftDown: true });
    expect(drain()).toEqual(['pause', 'respawn']);
  });

  it('hands over to the keyboard on a driving key, and back when it is used again', () => {
    input.setPadSettings({ steeringCurve: 0, steeringSaturation: 1 });
    const pad = win.connectPad();
    pad.axes[0] = 0.6;
    expect(sample().analog).toBe(true);

    win.down('KeyA');
    expect(sample()).toEqual({ ...IDLE, steer: -1 });
    // The stick has not moved since: the keyboard keeps control.
    win.up('KeyA');
    expect(sample()).toEqual(IDLE);

    pad.axes[0] = 0;
    expect(sample()).toEqual(IDLE);
    pad.axes[0] = 0.6;
    expect(sample()).toMatchObject({ analog: true });
    expect(sample().steer).toBeGreaterThan(0.5);
  });

  it('gives a held key back its effect once the pad is let go', () => {
    const pad = win.connectPad();
    win.down('KeyW');
    pad.axes[0] = 0.5;
    // Somebody is driving with the keys: a stray value must not take the car away from them.
    expect(sample()).toMatchObject({ analog: false, throttle: 1 });
    win.document.timeline.currentTime += 110;
    expect(sample()).toMatchObject({ analog: true, throttle: 0 });
    pad.axes[0] = 0;
    expect(sample()).toEqual({ ...IDLE, throttle: 1 });
  });

  it('keeps steering when a key that does not drive is pressed', () => {
    const pad = win.connectPad();
    pad.axes[0] = 1;
    sample();
    win.tap('KeyM');
    win.tap('KeyE');
    expect(sample()).toEqual({ ...IDLE, steer: 1, shiftUp: true, analog: true });
  });

  it('can vanish and come back while in use', () => {
    const pad = win.connectPad();
    pad.axes[0] = 1;
    expect(sample().steer).toBe(1);
    win.disconnectPad();
    expect(sample()).toEqual(IDLE);
    win.down('KeyD');
    expect(sample()).toEqual({ ...IDLE, steer: 1 });
    win.up('KeyD');
    win.connectPad().axes[0] = -1;
    expect(sample()).toEqual({ ...IDLE, steer: -1, analog: true });
  });

  it('is found when it was there first', () => {
    input.dispose();
    win.connectPad().axes[0] = 1;
    input = createInput(win.asWindow());
    expect(sample().analog).toBe(true);
  });

  it('is found without the announcement of the browser, within a second', () => {
    input.dispose();
    win = new FakeWindow();
    input = createInput(win.asWindow());
    const other = new FakeWindow();
    win.pads[2] = other.connectPad();
    sample();
    expect(input.getPad()).toBeNull();
    win.document.timeline.currentTime += 1000;
    sample();
    expect(input.getPad()).not.toBeNull();
  });

  it('does nothing while the window is not focused', () => {
    const pad = win.connectPad();
    pad.axes[0] = 1;
    sample();
    win.blur();
    setButton(pad, 5, 1);
    expect(sample()).toEqual(IDLE);
    win.focus();
    expect(sample()).toEqual({ ...IDLE, steer: 1, analog: true });
    setButton(pad, 5, 0);
    sample();
    setButton(pad, 5, 1);
    expect(sample().shiftUp).toBe(true);
  });

  it('survives a browser that refuses gamepads', () => {
    win.navigator.getGamepads = () => {
      throw new Error('SecurityError');
    };
    input.dispose();
    input = createInput(win.asWindow());
    win.down('KeyW');
    expect(sample().throttle).toBe(1);
  });
});

describe('bindings', () => {
  it('can be read, and every action has a key and a name', () => {
    expect(input.getBindings()).toEqual(DEFAULT_BINDINGS);
    for (const action of BOUND_ACTIONS) {
      expect(input.getBindings()[action].length, action).toBeGreaterThan(0);
      expect(ACTION_LABELS[action], action).toBeTruthy();
    }
  });

  it('can be replaced: new keys work, old ones go back to the browser, held ones are released', () => {
    win.down('KeyW');
    input.setBindings({ ...DEFAULT_BINDINGS, throttle: ['KeyI'], shiftDown: ['KeyJ'] });
    expect(sample()).toEqual(IDLE);
    expect(win.down('KeyW')).toBe(false);
    expect(sample()).toEqual(IDLE);
    expect(win.down('KeyI')).toBe(true);
    win.tap('KeyJ');
    expect(sample()).toEqual({ ...IDLE, throttle: 1, shiftDown: true });
    expect(input.getBindings().throttle).toEqual(['KeyI']);
  });

  it('refuses a table that cannot work and keeps the old one', () => {
    expect(() => input.setBindings({ ...DEFAULT_BINDINGS, pause: ['KeyW'] })).toThrow(/KeyW/);
    for (const code of ['AltLeft', 'ControlRight', 'MetaLeft']) {
      expect(() => input.setBindings({ ...DEFAULT_BINDINGS, pause: [code] }), code).toThrow(code);
    }
    expect(input.getBindings()).toEqual(DEFAULT_BINDINGS);
    win.down('KeyW');
    expect(sample().throttle).toBe(1);
  });

  it('prints keys as they are labelled', () => {
    expect(['KeyW', 'ArrowUp', 'Comma', 'Escape', 'Space', 'Digit1'].map((c) => keyLabel(c))).toEqual(
      ['W', 'Up', ',', 'Esc', 'Space', '1'],
    );
    const french = new Map([['KeyW', 'z'], ['Comma', ';']]);
    expect(['KeyW', 'Comma', 'ArrowUp'].map((c) => keyLabel(c, french))).toEqual(['Z', ';', 'Up']);
  });

  it('come as rows the start screen can draw', () => {
    const rows = keyRows();
    expect(rows.map((row) => row.action)).toEqual([...BOUND_ACTIONS]);
    expect(rows[0]).toEqual({ action: 'throttle', label: 'Throttle', keys: ['W', 'Up'], group: 'driving' });
    expect(rows.find((row) => row.action === 'shiftUp')).toMatchObject({ keys: ['E', '.'], group: 'driving' });
    expect(rows.find((row) => row.action === 'horn')).toEqual({ action: 'horn', label: 'Horn', keys: ['B'], group: 'other' });
    expect(rows.find((row) => row.action === 'camera')).toEqual({ action: 'camera', label: 'Next camera', keys: ['C'], group: 'other' });
    expect(rows.find((row) => row.action === 'restartLap')).toMatchObject({ keys: ['Backspace'], group: 'other' });
    expect(keyRows({ ...DEFAULT_BINDINGS, throttle: ['KeyI'] })[0]!.keys).toEqual(['I']);
  });
});

it('stops listening after dispose', () => {
  win.down('KeyW');
  input.dispose();
  expect(win.down('KeyS')).toBe(false);
  win.connectPad().axes[0] = 1;
  expect(sample()).toEqual(IDLE);
});
