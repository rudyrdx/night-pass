/** Controllers the browser does not know, wheels, several at once, and the guided set-up. All of them made up. */
import { beforeEach, describe, expect, it } from 'vitest';
import type { Controls } from '../../src/core/types';
import { PAD_BUTTON, SETUP_STEPS, createInput, type Input, type InputEvent, type PadEvent, type PadLevels } from '../../src/input';
import { FakeWindow, setButton, type FakePad } from './fakes';

/** How Chrome on Windows reports an untouched d-pad, and one that is pressed. */
const HAT = { none: 1.2857142857, up: -1, right: -0.4285714, downRight: -0.1428571, down: 0.1428571, left: 0.7142857 };
const LAYOUTS = 'night-pass.pad-layouts';

const PLAIN = { id: 'USB Gamepad (Vendor: 0079 Product: 0006)', axes: [0.004, 0.004, 0.004, 0, 0, 0.004, 0, 0, 0, HAT.none], buttons: 12 };
const G29 = { id: 'G29 Driving Force Racing Wheel (Vendor: 046d Product: c24f)', axes: [0.01, 1, 1, 0, 0, 1, 0, 0, 0, HAT.none], buttons: 25 };
/** No name we know, pedals on one axis: forward for the throttle. */
const OLD_WHEEL = { id: 'Racing Wheel (Vendor: 1234 Product: 0001)', axes: [0, 0], buttons: 6 };

let win: FakeWindow;
let input: Input;
let told: PadEvent[];

function start(storage?: FakeWindow['localStorage']): void {
  win = new FakeWindow();
  if (storage) win.localStorage = storage;
  input = createInput(win.asWindow());
  told = [];
  input.onPadChange((event) => told.push(event));
}
beforeEach(() => start());

/** Plug it in; the browser shows it once `pressed` goes down. */
function plug(kind: { id: string; axes: number[]; buttons: number; mapping?: string }, slot = 1, pressed = -1): FakePad {
  const pad: FakePad = {
    id: kind.id,
    index: slot,
    connected: true,
    mapping: kind.mapping ?? '',
    axes: [...kind.axes],
    buttons: Array.from({ length: kind.buttons }, (_, i) => ({ pressed: i === pressed, value: i === pressed ? 1 : 0 })),
  };
  win.pads[slot] = pad;
  win.dispatchEvent(new Event('gamepadconnected'));
  if (pressed >= 0) setButton(pad, pressed, 0);
  sample();
  return pad;
}

const sample = (): Controls => ({ ...input.sample() });
const drain = (): string[] => {
  const out: InputEvent[] = [];
  input.drainEvents(out);
  return out.map((event) => event.type);
};
/** Let time go by, frame by frame. */
function wait(ms: number, each?: (t: number) => void): Controls {
  for (let t = 0; t < ms; t += 16) {
    win.document.timeline.currentTime += 16;
    each?.(t);
    sample();
    drain();
  }
  return sample();
}
/** Move an axis there like a hand would, and stay. */
function move(pad: FakePad, axis: number, to: number, stay = 700): Controls {
  const from = pad.axes[axis]!;
  wait(160, (t) => (pad.axes[axis] = from + ((to - from) * (t + 16)) / 160));
  pad.axes[axis] = to;
  return wait(stay);
}
/** Press a button and hold it, then let go. */
function tap(pad: FakePad, button: number, ms = 100): void {
  setButton(pad, button, 1);
  wait(ms);
  setButton(pad, button, 0);
  wait(100);
}
const prompt = () => input.getPadSetup()?.prompt;

describe('a pad the browser does not know', () => {
  it('drives at once on a guess, and says that it is one', () => {
    const pad = plug(PLAIN, 1, 0);
    expect(input.getPad()).toMatchObject({ kind: 'pad', layout: 'guessed', offerSetup: true, active: true });
    expect(move(pad, 0, 1)).toMatchObject({ steer: 1, analog: true });
    move(pad, 0, 0.004);
    setButton(pad, 7, 1);
    setButton(pad, 5, 1);
    expect(sample()).toMatchObject({ throttle: 1, brake: 0, shiftUp: true });
    setButton(pad, 7, 0);
    setButton(pad, 6, 1);
    setButton(pad, 2, 1); // The lower one of the four on this make.
    expect(sample()).toMatchObject({ throttle: 0, brake: 1, handbrake: 1 });
    setButton(pad, 9, 1);
    expect(drain()).toEqual(['pause']);
  });

  it('has a d-pad on one axis', () => {
    const pad = plug(PLAIN, 1, 0);
    const held = (value: number): string => {
      pad.axes[9] = value;
      drain();
      return (['up', 'down', 'left', 'right'] as const).filter((side) => input.isPadButtonDown(PAD_BUTTON[side])).join();
    };
    expect([HAT.none, HAT.up, HAT.right, HAT.downRight, HAT.down, HAT.left, 3.2857, 0].map(held)).toEqual(
      ['', 'up', 'right', 'down,right', 'down', 'left', '', ''],
    );
  });

  it.each([
    // [what, axes at rest, buttons, throttle pressed, brake pressed]
    ['triggers that rest at an end (PlayStation)', [0, 0, 0, -1, -1, 0, 0, 0, 0, HAT.none], 14, [4, 1], [3, 1]],
    ['triggers behind the sticks (Linux)', [0, 0, -1, 0, 0, -1, 0, 0], 11, [5, 1], [2, 1]],
    ['both triggers on one axis (Xbox, old interface)', [0, 0, 0, 0, 0, 0, 0, 0, 0, HAT.none], 10, [2, -1], [2, 1]],
  ] as const)('%s', (_name, axes, buttons, throttle, brake) => {
    const pad = plug({ id: 'Something', axes: [...axes], buttons }, 1, 0);
    expect(wait(200)).toMatchObject({ throttle: 0, brake: 0, analog: false });
    const [throttleAxis, forward] = throttle;
    const rest = axes[throttleAxis]!;
    expect(move(pad, throttleAxis, forward)).toMatchObject({ throttle: 1, brake: 0, analog: true });
    move(pad, throttleAxis, rest);
    expect(move(pad, brake[0], brake[1])).toMatchObject({ throttle: 0, brake: 1 });
  });

  it('does not take what it reports first for a movement', () => {
    // Everything reads 0 until the device has something to say.
    const pad = plug({ id: 'Something', axes: Array(10).fill(0), buttons: 14 }, 1, 0);
    pad.axes = [0.004, 0.004, 0, -1, -1, 0, 0, 0, 0, HAT.none];
    expect(wait(500)).toMatchObject({ throttle: 0, brake: 0, analog: false });
    expect(move(pad, 4, 1)).toMatchObject({ throttle: 1, analog: true });
  });

  it('lying about untouched changes nothing for somebody at the keyboard', () => {
    plug(PLAIN);
    expect(input.getPad()).toMatchObject({ active: false });
    expect(input.activeDevice).toBe('keyboard');
    win.down('KeyW');
    expect(wait(500)).toMatchObject({ throttle: 1, analog: false });
  });

  it('hears every button for "press any button", also those without a place', () => {
    const pad = plug({ ...PLAIN, buttons: 24 }, 1, 0);
    const heard: number[] = [];
    input.onPadButton((button) => void heard.push(button));
    tap(pad, 20);
    expect(heard).toHaveLength(1);
    expect(drain()).toEqual([]);
  });
});

describe('a wheel', () => {
  it('steers evenly, and its pedals work away from the end where they lie', () => {
    const pad = plug(G29, 1, 0);
    expect(input.getPad()).toMatchObject({ kind: 'wheel', layout: 'guessed' });
    expect(wait(300)).toMatchObject({ steer: 0, throttle: 0, brake: 0 });
    expect(move(pad, 2, -1)).toMatchObject({ throttle: 1, brake: 0, analog: true });
    expect(move(pad, 2, 0).throttle).toBeCloseTo(0.5, 1);
    move(pad, 2, 1);
    expect(move(pad, 5, -1)).toMatchObject({ throttle: 0, brake: 1 });
    move(pad, 5, 1);
    expect(move(pad, 1, -1)).toMatchObject({ throttle: 0, brake: 0 }); // The clutch.

    input.setPadSettings({ wheelDeadZone: 0, wheelRange: 1 });
    for (const turn of [-1, -0.5, 0.1, 0.25, 1]) expect(move(pad, 0, turn).steer).toBeCloseTo(turn, 6);
  });

  it('has a dead zone and a range of its own', () => {
    const pad = plug(G29, 1, 0);
    move(pad, 0, 1);
    input.setPadSettings({ wheelDeadZone: 0.1, wheelRange: 0.5, steeringDeadZone: 0.4, steeringCurve: 1 });
    expect(move(pad, 0, 0.5).steer).toBe(1);
    expect(move(pad, 0, 0.3).steer).toBeCloseTo(0.5);
    expect(move(pad, 0, 0.1).steer).toBeCloseTo(0);
  });

  it('does not move the cursor of a menu when it is turned; its d-pad does', () => {
    const pad = plug(G29, 1, 0);
    const levels: PadLevels = { steer: { raw: 0, out: 0 }, throttle: { raw: 0, out: 0 }, brake: { raw: 0, out: 0 }, stickX: 0, stickY: 0 };
    move(pad, 0, -1);
    input.readPadLevels(levels);
    expect(levels).toMatchObject({ steer: { raw: -1, out: -1 }, stickX: 0, stickY: 0 });
    pad.axes[9] = HAT.down;
    drain();
    expect(input.isPadButtonDown(PAD_BUTTON.down)).toBe(true);
  });

  it('may have both pedals on one axis', () => {
    const pad = plug(OLD_WHEEL, 1, 0);
    expect(move(pad, 1, -1)).toMatchObject({ throttle: 1, brake: 0 });
    expect(move(pad, 1, 0.5)).toMatchObject({ throttle: 0, analog: true });
    expect(sample().brake).toBeCloseTo(0.5, 1);
    expect(move(pad, 1, 0)).toMatchObject({ throttle: 0, brake: 0 });
  });

  it('can be told from a pad by the player, and that is remembered', () => {
    const pad = plug(PLAIN, 1, 0);
    input.setPadKind('wheel');
    expect(input.getPad()).toMatchObject({ kind: 'wheel' });
    expect(told.at(-1)!.type).toBe('layout');
    input.setPadSettings({ wheelDeadZone: 0, wheelRange: 1 });
    expect(move(pad, 0, 0.3).steer).toBeCloseTo(0.3);
    const { localStorage } = win;
    start(localStorage);
    plug(PLAIN, 1, 0);
    expect(input.getPad()).toMatchObject({ kind: 'wheel' });
  });
});

describe('a noisy axis', () => {
  // The same "random" numbers every time.
  const noise = (seed: number) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;

  it.each([
    ['unknown', PLAIN, 0.7],
    ['known', { ...PLAIN, id: 'Pad (STANDARD GAMEPAD)', mapping: 'standard', axes: [0, 0, 0, 0], buttons: 17 }, 0.7],
    ['wheel', G29, 0.5],
  ] as const)('of a device (%s) does not take the car from the keyboard, but a real movement does', (_name, kind, size) => {
    const pad = plug({ ...kind, axes: [...kind.axes] });
    const next = noise(7);
    win.down('KeyW');
    sample();
    for (let i = 0; i < 1500; i++) {
      win.document.timeline.currentTime += 16;
      pad.axes[0] = (next() * 2 - 1) * size;
      expect(sample(), String(i)).toMatchObject({ analog: false, throttle: 1, steer: 0 });
    }
    expect(told.filter((e) => e.type === 'active')).toEqual([]);
    pad.axes[0] = 0;
    wait(1500);
    expect(move(pad, 0, 1)).toMatchObject({ analog: true, steer: 1 });
  });

  it('is not what the set-up learns', () => {
    const pad = plug(G29, 1, 0);
    const next = noise(3);
    const shake = () => (pad.axes[6] = next() * 2 - 1);
    wait(500, shake);
    input.startPadSetup();
    wait(3000, shake);
    expect(prompt()).toBe('Steer fully left');
  });
});

describe('two devices', () => {
  it('the one being used wins, whichever the browser knows', () => {
    const standard = plug({ id: 'Xbox 360 Controller (XInput STANDARD GAMEPAD)', mapping: 'standard', axes: [0, 0, 0, 0], buttons: 17 }, 0, 0);
    const wheel = plug(G29, 1);
    expect(input.getPad()!.name).toBe('Xbox 360 Controller');
    standard.axes[0] = 1;
    expect(sample().steer).toBe(1);
    standard.axes[0] = 0;
    wait(100);

    move(wheel, 0, -0.8);
    expect(input.getPad()).toMatchObject({ name: expect.stringContaining('G29'), active: true });
    expect(sample()).toMatchObject({ steer: -1, analog: true });
    // Nobody lost a controller, so there is no reason to pause.
    expect(told.map((e) => e.type)).not.toContain('disconnected');

    // Put down where it is, the wheel does not ask for attention again.
    tap(standard, PAD_BUTTON.x);
    expect(input.getPad()!.name).toBe('Xbox 360 Controller');
    wait(1000);
    expect(input.getPad()!.name).toBe('Xbox 360 Controller');
    move(wheel, 0, 0);
    expect(input.getPad()!.name).toBe('Xbox 360 Controller');
    move(wheel, 0, 0.8);
    expect(input.getPad()!.name).toContain('G29');
  });

  it('the press that hands over does nothing else', () => {
    plug(PLAIN, 0, 0);
    const other = plug({ ...PLAIN, id: 'Other' }, 1);
    setButton(other, 9, 1);
    expect(drain()).toEqual([]);
    expect(input.getPad()!.name).toBe('Other');
    setButton(other, 9, 0);
    drain();
    setButton(other, 9, 1);
    expect(drain()).toEqual(['pause']);
  });

  it('one controller that a helper shows twice does not lose its presses', () => {
    const twin = { mapping: 'standard', axes: [0, 0, 0, 0], buttons: 17 };
    for (const lag of [0, 16]) {
      start();
      const first = plug({ ...twin, id: 'Wireless Controller' }, 0, 0);
      const second = plug({ ...twin, id: 'Xbox 360 Controller' }, 1);
      wait(500);
      told.length = 0;
      let pauses = 0;
      for (let i = 0; i < 6; i++) {
        // The copy that comes first is the one in use, or becomes it with the first press.
        for (const value of [1, 0]) {
          setButton(second, PAD_BUTTON.start, value);
          if (lag) {
            win.document.timeline.currentTime += lag;
            pauses += drain().length;
          }
          setButton(first, PAD_BUTTON.start, value);
          win.document.timeline.currentTime += 16;
          pauses += drain().length;
          wait(150);
        }
      }
      expect(pauses, `lag ${lag}`).toBeGreaterThanOrEqual(5);
      expect(told.length, `lag ${lag}`).toBeLessThanOrEqual(1);
      for (const pad of [first, second]) pad.axes[0] = 1;
      expect(wait(400)).toMatchObject({ steer: 1, analog: true });
      expect(told.length).toBeLessThanOrEqual(1);
    }
  });

  it('unplugging the one in use says so, and the other one is there', () => {
    plug(PLAIN, 0, 0);
    plug({ ...PLAIN, id: 'Other' }, 1);
    told.length = 0;
    win.pads[0] = null;
    sample();
    expect(told.map((e) => [e.type, e.pad.name, e.pad.active])).toEqual([
      ['disconnected', 'USB Gamepad', true],
      ['connected', 'Other', false],
    ]);
  });

  it('are both in the readout, with what the browser says about them', () => {
    expect(input.describePads()).toBe('No controller seen yet.');
    plug(G29, 0);
    plug({ id: 'Pad', mapping: 'standard', axes: [0, 0, 0, 0], buttons: 17 }, 2);
    const text = input.describePads();
    expect(text).toContain(`1. ${G29.id} | mapping: none | 10 axes, 25 buttons | guessed, wheel`);
    expect(text).toContain('axes now: 0.01 1 1 0 0 1 0 0 0 1.29');
    expect(text).toContain('3. Pad | mapping: standard | 4 axes, 17 buttons | standard, pad');
    win.navigator.getGamepads = () => {
      throw new Error('SecurityError');
    };
    expect(input.describePads()).toContain('may not use controllers');
  });
});

describe('the set-up', () => {
  /** A wheel like none we know: steering on axis 3, inverted; throttle on 5, brake on 0, both at rest at +1. */
  const ODD = { id: 'Odd (Vendor: 9999 Product: 0001)', axes: [1, 0, 0, 0.05, 0, 1, 0, 0, 0, HAT.none], buttons: 20 };

  function answerAll(pad: FakePad): void {
    input.startPadSetup();
    wait(100);
    move(pad, 3, 1);
    move(pad, 3, -1);
    move(pad, 3, 0);
    move(pad, 5, -0.9);
    move(pad, 5, 1);
    move(pad, 0, -1);
    move(pad, 0, 1);
    tap(pad, 11);
    tap(pad, 15);
    tap(pad, 14);
    pad.axes[9] = HAT.up;
    wait(300);
    pad.axes[9] = HAT.none;
    wait(300);
  }
  function checkOdd(pad: FakePad): void {
    input.setPadSettings({ wheelDeadZone: 0, wheelRange: 1 });
    expect(move(pad, 3, 1)).toMatchObject({ steer: -1, throttle: 0, brake: 0 });
    expect(move(pad, 3, 0).steer).toBeCloseTo(0);
    expect(move(pad, 5, -1)).toMatchObject({ throttle: 1, brake: 0 });
    move(pad, 5, 1);
    expect(move(pad, 0, 0).brake).toBeCloseTo(0.5, 1);
    move(pad, 0, 1);
    setButton(pad, 11, 1);
    setButton(pad, 15, 1);
    expect(sample()).toMatchObject({ handbrake: 1, shiftUp: true, shiftDown: false });
    setButton(pad, 14, 1);
    expect(sample()).toMatchObject({ shiftDown: true });
    pad.axes[9] = HAT.up;
    expect(drain()).toEqual(['pause']);
    for (const button of [11, 14, 15]) setButton(pad, button, 0);
    pad.axes[9] = HAT.none;
    sample();
  }

  it('asks for one thing at a time, in order, and drives nothing meanwhile', () => {
    const pad = plug(ODD, 1, 0);
    input.setPadKind('wheel');
    input.startPadSetup();
    const asked: string[] = [];
    const note = () => {
      const now = prompt();
      if (now && now !== asked.at(-1)) asked.push(now);
    };
    const drive = [
      () => move(pad, 3, 1), () => move(pad, 3, -1), () => move(pad, 3, 0),
      () => move(pad, 5, -1), () => move(pad, 5, 1), () => move(pad, 0, -1), () => move(pad, 0, 1),
    ];
    note();
    for (const act of drive) {
      expect(act()).toMatchObject({ steer: 0, throttle: 0, brake: 0 });
      note();
    }
    expect(asked).toEqual([
      'Steer fully left', 'Steer fully right', 'Press the throttle all the way', 'Now let go',
      'Press the brake all the way', 'Now let go', 'Handbrake',
    ]);
    expect(input.getPadSetup()).toMatchObject({
      step: 5,
      steps: SETUP_STEPS.length,
      learned: [{ label: 'Steering', source: 'Axis 4' }, { label: 'Throttle', source: 'Axis 6' }, { label: 'Brake', source: 'Axis 1' }],
    });
    expect(input.getPad()).toMatchObject({ layout: 'guessed' });
  });

  it('learns inverted steering, pedals that rest at an end, buttons and a d-pad, and keeps them by device', () => {
    let pad = plug(ODD, 1, 0);
    input.setPadKind('wheel');
    answerAll(pad);
    expect(input.getPadSetup()).toBeNull();
    expect(input.getPad()).toMatchObject({ layout: 'player', offerSetup: false });
    checkOdd(pad);

    const { localStorage } = win;
    start(localStorage);
    plug(PLAIN, 0, 0);
    expect(input.getPad()).toMatchObject({ layout: 'guessed', offerSetup: true });
    pad = plug(ODD, 1, 0);
    expect(input.getPad()).toMatchObject({ name: 'Odd', layout: 'player', kind: 'wheel' });
    checkOdd(pad);
    input.forgetPadSetup();
    expect(input.getPad()).toMatchObject({ layout: 'guessed', offerSetup: false });
  });

  it('learns pedals that share an axis, and pedals that are buttons', () => {
    const pad = plug(OLD_WHEEL, 1, 0);
    input.startPadSetup();
    wait(50);
    move(pad, 0, -1);
    move(pad, 0, 1);
    move(pad, 0, 0);
    move(pad, 1, 1); // The other way round than we would have guessed.
    move(pad, 1, 0);
    expect(prompt()).toBe('Press the brake all the way');
    // The same way again is the throttle, not the brake.
    move(pad, 1, 1);
    expect(input.getPadSetup()).toMatchObject({ step: 4, note: 'Already used: Throttle' });
    move(pad, 1, -1);
    move(pad, 1, 0);
    expect(prompt()).toBe('Handbrake');
    for (let i = 0; i < 4; i++) input.skipPadSetupStep();
    expect(input.getPadSetup()).toBeNull();
    expect(move(pad, 1, 1)).toMatchObject({ throttle: 1, brake: 0 });
    expect(move(pad, 1, -1)).toMatchObject({ throttle: 0, brake: 1 });
    move(pad, 1, 0);

    input.startPadSetup();
    input.skipPadSetupStep(); // Both sides of the steering.
    wait(50);
    tap(pad, 4, 500);
    tap(pad, 5, 500);
    for (let i = 0; i < 4; i++) input.skipPadSetupStep();
    setButton(pad, 4, 1);
    expect(wait(200)).toMatchObject({ throttle: 1, brake: 0 });
    setButton(pad, 4, 0);
    setButton(pad, 5, 1);
    expect(sample()).toMatchObject({ throttle: 0, brake: 1 });
  });

  it('takes the axis of a trigger that also presses a button', () => {
    const pad = plug({ id: 'Something', axes: [0, 0, 0, -1, -1, 0, 0, 0, 0, HAT.none], buttons: 14 }, 1, 0);
    input.startPadSetup();
    input.skipPadSetupStep();
    wait(50);
    setButton(pad, 7, 1);
    move(pad, 4, 1);
    setButton(pad, 7, 0);
    move(pad, 4, -1);
    expect(input.getPadSetup()!.learned).toEqual([{ label: 'Throttle', source: 'Axis 5' }]);
  });

  it('sees where a pedal lies even if the device had not reported it before', () => {
    const pad = plug({ id: 'Something', axes: [0, 0, 0, 0, 0, 0], buttons: 14 }, 1, 0);
    input.startPadSetup();
    input.skipPadSetupStep();
    wait(50);
    pad.axes[2] = 1;
    wait(16);
    move(pad, 2, -1);
    move(pad, 2, 1);
    expect(prompt()).toBe('Press the brake all the way');
    for (let i = 0; i < 5; i++) input.skipPadSetupStep();
    expect(wait(200).throttle).toBe(0);
    expect(move(pad, 2, 0).throttle).toBeCloseTo(0.5, 1);
    expect(move(pad, 2, -1).throttle).toBe(1);
  });

  it('refuses a button that already has a use, and waits for another', () => {
    const pad = plug(PLAIN, 1, 0);
    input.startPadSetup();
    for (let i = 0; i < 3; i++) input.skipPadSetupStep();
    wait(50);
    tap(pad, 4);
    expect(prompt()).toBe('Shift up');
    tap(pad, 4);
    expect(input.getPadSetup()).toMatchObject({ prompt: 'Shift up', note: 'Already used: Handbrake' });
    tap(pad, 5);
    expect(prompt()).toBe('Shift down');
  });

  it('cancelled half-way leaves the old layout as it was, also after a reload', () => {
    let pad = plug(ODD, 1, 0);
    input.setPadKind('wheel');
    answerAll(pad);
    const before = win.localStorage.getItem(LAYOUTS);

    input.startPadSetup();
    wait(50);
    move(pad, 1, 1);
    move(pad, 1, -1);
    move(pad, 1, 0);
    tap(pad, 2, 500);
    expect(input.getPadSetup()!.learned).toHaveLength(2);
    input.cancelPadSetup();
    expect(input.getPadSetup()).toBeNull();
    expect(win.localStorage.getItem(LAYOUTS)).toBe(before);
    checkOdd(pad);
    const { localStorage } = win;
    start(localStorage);
    pad = plug(ODD, 1, 0);
    checkOdd(pad);
  });

  it('ends without a trace when the device goes', () => {
    const pad = plug(PLAIN, 1, 0);
    input.startPadSetup();
    wait(50);
    move(pad, 0, -1);
    win.disconnectPad();
    expect(input.getPadSetup()).toBeNull();
    expect(win.localStorage.getItem(LAYOUTS)).toBeNull();
  });

  it('skipping everything keeps the guess, and it is not offered again', () => {
    const pad = plug(PLAIN, 1, 0);
    input.startPadSetup();
    while (input.getPadSetup()) input.skipPadSetupStep();
    expect(input.getPad()).toMatchObject({ layout: 'guessed', offerSetup: false });
    expect(move(pad, 0, 1).steer).toBe(1);
    const { localStorage } = win;
    start(localStorage);
    plug(PLAIN, 1, 0);
    expect(input.getPad()).toMatchObject({ offerSetup: false });
  });

  it('works for a pad the browser knows, too', () => {
    const pad = plug({ id: 'Pad', mapping: 'standard', axes: [0, 0, 0, 0], buttons: 17 }, 1, 0);
    expect(input.getPad()).toMatchObject({ offerSetup: false });
    input.startPadSetup();
    for (let i = 0; i < 3; i++) input.skipPadSetupStep();
    wait(50);
    tap(pad, PAD_BUTTON.b);
    while (input.getPadSetup()) input.skipPadSetupStep();
    setButton(pad, PAD_BUTTON.b, 1);
    expect(wait(50).handbrake).toBe(1);
    expect(input.padRows().find((r) => r.action === 'handbrake')!.keys).toEqual(['B']);
    // What B did before is on A now.
    expect(input.padRows().find((r) => r.action === 'toggleHighBeam')!.keys).toEqual(['A']);
  });

  it.each(['{', '[]', 'null', '{"X":5}', '{"X":{"answers":{"steer":{"axis":0,"left":1,"centre":1,"right":1},"buttons":{"7":{"axis":-1},"99":{"button":1},"6":{"axis":1,"rest":0,"full":0}}}}}',
    '{"X":{"answers":7,"kind":"boat"}}'])('damaged storage %s falls back to the guess', (text) => {
    const { localStorage } = win;
    localStorage.setItem(LAYOUTS, text);
    start(localStorage);
    const pad = plug({ ...PLAIN, id: 'X' }, 1, 0);
    expect(input.getPad()).toMatchObject({ kind: 'pad', layout: 'guessed' });
    expect(move(pad, 0, 1).steer).toBe(1);
  });
});
