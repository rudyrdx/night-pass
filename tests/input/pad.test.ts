import { beforeEach, describe, expect, it } from 'vitest';
import type { Controls } from '../../src/core/types';
import {
  DEFAULT_BINDINGS,
  DEFAULT_PAD_BINDINGS,
  DEFAULT_PAD_SETTINGS,
  PAD_ACTIONS,
  PAD_BUTTON,
  PAD_SETTINGS,
  createInput,
  keyRows,
  padButtonLabel,
  padRows,
  type Input,
  type InputEvent,
  type PadEvent,
  type PadLevels,
  type PadSettings,
} from '../../src/input';
import { FakeWindow, setButton, type Effect, type FakePad } from './fakes';

const STORAGE_KEY = 'night-pass.pad';
/** Everything between the device and the controls switched off. */
const RAW: Partial<PadSettings> = {
  steeringDeadZone: 0,
  steeringCurve: 0,
  steeringSaturation: 1,
  throttleDeadZone: 0,
  brakeDeadZone: 0,
};

let win: FakeWindow;
let input: Input;
let pad: FakePad;
let padEvents: PadEvent[];

beforeEach(() => {
  win = new FakeWindow();
  start();
  pad = win.connectPad();
});

function start(): void {
  input = createInput(win.asWindow());
  padEvents = [];
  input.onPadChange((event) => padEvents.push(event));
}

/** Load the page again: same storage, nothing else kept. */
function reload(): void {
  const { localStorage } = win;
  input.dispose();
  win = new FakeWindow();
  win.localStorage = localStorage;
  start();
  pad = win.connectPad();
}

const sample = (): Controls => ({ ...input.sample() });
const drain = (): string[] => {
  const out: InputEvent[] = [];
  input.drainEvents(out);
  return out.map((event) => event.type);
};
/** Steering for a stick position. */
const steerAt = (stick: number, axis = 0): number => {
  pad.axes[axis] = stick;
  return sample().steer;
};
/** Put the pad in charge without touching a stick or a pedal for good. */
const takeOver = (): void => {
  pad.axes[0] = 1;
  sample();
  pad.axes[0] = 0;
  sample();
};
const press = (button: number, value = 1): void => setButton(pad, button, value);

describe('steering settings', () => {
  beforeEach(() => input.setPadSettings(RAW));

  it.each([0, 0.05, 0.1, 0.25, 0.4])('a dead zone of %f does nothing inside and starts without a jump', (deadZone) => {
    input.setPadSettings({ steeringDeadZone: deadZone });
    steerAt(1);
    for (const side of [-1, 1]) {
      expect(Math.abs(steerAt(side * deadZone))).toBe(0);
      expect(Math.abs(steerAt(side * deadZone * 0.99))).toBe(0);
      const justOutside = steerAt(side * (deadZone + 0.001)) * side;
      expect(justOutside).toBeGreaterThan(0);
      expect(justOutside).toBeLessThan(0.002);
      expect(steerAt(side)).toBe(side);
    }
  });

  it('the curve makes small movements finer and leaves both ends alone', () => {
    const at = (curve: number): number => {
      input.setPadSettings({ steeringCurve: curve });
      return steerAt(0.4);
    };
    steerAt(1);
    expect(at(0)).toBeCloseTo(0.4);
    expect(at(0.5)).toBeCloseTo(0.4 * 0.5 + 0.4 ** 3 * 0.5);
    expect(at(1)).toBeCloseTo(0.4 ** 3);
    for (const curve of [0, 0.1, 0.35, 0.7, 1]) {
      input.setPadSettings({ steeringCurve: curve });
      expect([steerAt(-1), Math.abs(steerAt(0)), steerAt(1)], String(curve)).toEqual([-1, 0, 1]);
    }
  });

  it('every combination rises all the way, is the same on both sides and reaches exactly 1', () => {
    steerAt(1);
    for (const steeringDeadZone of [0, 0.1, 0.4]) {
      for (const steeringCurve of [0, 0.3, 0.7, 1]) {
        for (const steeringSaturation of [0.5, 0.8, 0.95, 1]) {
          input.setPadSettings({ steeringDeadZone, steeringCurve, steeringSaturation });
          let last = -1;
          for (let i = -200; i <= 200; i++) {
            const steer = steerAt(i / 200);
            expect(steer).toBeGreaterThanOrEqual(last);
            expect(steerAt(-i / 200)).toBeCloseTo(-steer, 12);
            last = steer;
          }
          expect([steerAt(-1), steerAt(1)]).toEqual([-1, 1]);
        }
      }
    }
  });

  it('saturation gives full lock before the end of the stick', () => {
    input.setPadSettings({ steeringSaturation: 0.8 });
    expect(steerAt(0.8)).toBe(1);
    expect(steerAt(-0.9)).toBe(-1);
    expect(steerAt(0.4)).toBeCloseTo(0.5);
    input.setPadSettings({ steeringSaturation: 1 });
    expect(steerAt(0.8)).toBeCloseTo(0.8);
  });

  it('the other stick steers when asked to', () => {
    input.setPadSettings({ steeringStick: 'right' });
    expect(steerAt(1, 0)).toBe(0);
    expect(steerAt(0.5, 2)).toBeCloseTo(0.5);
    input.setPadSettings({ steeringStick: 'left' });
    expect(steerAt(1, 0)).toBe(1);
  });

  it('by default the grip limit at 100 km/h, 10 to 15%% of full lock, is a comfortable way out', () => {
    input.resetPadSettings();
    steerAt(1);
    expect(steerAt(0.35)).toBeLessThan(0.12);
    expect(steerAt(0.42)).toBeLessThan(0.16);
    expect(steerAt(0.95)).toBe(1);
  });
});

describe('pedal settings', () => {
  it.each([
    ['throttle', 'throttleDeadZone', PAD_BUTTON.rt],
    ['brake', 'brakeDeadZone', PAD_BUTTON.lt],
  ] as const)('%s has its own dead zone, without a jump, up to exactly 1', (pedal, setting, button) => {
    input.setPadSettings({ ...RAW, [setting]: 0.2 });
    const at = (value: number): number => {
      press(button, value);
      return sample()[pedal];
    };
    expect(at(1)).toBe(1);
    expect(at(0.2)).toBe(0);
    expect(at(0.201)).toBeGreaterThan(0);
    expect(at(0.201)).toBeLessThan(0.002);
    expect(at(0.6)).toBeCloseTo(0.5);
    input.setPadSettings({ [setting]: 0 });
    expect(at(0.6)).toBeCloseTo(0.6);
    expect(sample()[pedal === 'brake' ? 'throttle' : 'brake']).toBe(0);
  });
});

describe('settings', () => {
  it('describe themselves, and the defaults are among what they allow', () => {
    expect(PAD_SETTINGS.map((info) => info.key).sort()).toEqual(Object.keys(DEFAULT_PAD_SETTINGS).sort());
    for (const info of PAD_SETTINGS) {
      expect(info.label, info.key).toBeTruthy();
      expect(info.help, info.key).toBeTruthy();
      expect(DEFAULT_PAD_SETTINGS[info.key]).toBe(info.default);
      if (info.kind === 'choice') {
        expect(info.options.map((option) => option.value)).toContain(info.default);
      } else {
        expect(info.default).toBeGreaterThanOrEqual(info.min);
        expect(info.default).toBeLessThanOrEqual(info.max);
        const steps = (info.default - info.min) / info.step;
        expect(steps, info.key).toBeCloseTo(Math.round(steps), 9);
      }
    }
    expect(input.getPadSettings()).toEqual(DEFAULT_PAD_SETTINGS);
  });

  it('are brought into range, and nonsense changes nothing', () => {
    for (const info of PAD_SETTINGS) {
      if (info.kind === 'choice') continue;
      input.setPadSettings({ [info.key]: 99 });
      expect(input.getPadSettings()[info.key]).toBe(info.max);
      input.setPadSettings({ [info.key]: -Infinity });
      expect(input.getPadSettings()[info.key]).toBe(info.min);
    }
    const before = input.getPadSettings();
    for (const value of [NaN, '0.2', null, undefined, {}]) {
      input.setPadSettings({ steeringDeadZone: value, steeringStick: value, unknown: 1 } as never);
    }
    expect(input.getPadSettings()).toEqual(before);
  });

  it('survive a reload, one by one, and so does putting them back', () => {
    input.setPadSettings({ steeringCurve: 0.25, steeringStick: 'right' });
    input.setPadSettings({ vibration: 0.5 });
    reload();
    const changed = { ...DEFAULT_PAD_SETTINGS, steeringCurve: 0.25, steeringStick: 'right', vibration: 0.5 };
    expect(input.getPadSettings()).toEqual(changed);
    expect(steerAt(1, 2)).toBe(1);
    // Only the choices are written down, so a later version can improve the other defaults.
    expect(JSON.parse(win.localStorage.getItem(STORAGE_KEY)!).settings).toEqual({
      steeringCurve: 0.25,
      steeringStick: 'right',
      vibration: 0.5,
    });
    input.resetPadSettings();
    expect(input.getPadSettings()).toEqual(DEFAULT_PAD_SETTINGS);
    reload();
    expect(input.getPadSettings()).toEqual(DEFAULT_PAD_SETTINGS);
  });

  it.each(['', '{', 'null', '7', '"x"', '[]', '{"settings":null,"buttons":null}', '{"settings":5,"buttons":"ab"}',
    '{"settings":{"steeringDeadZone":"big","vibration":null},"buttons":{"pause":["x"],"horn":7}}',
    '{"buttons":{"pause":[0]}}'])('damaged storage %j gives the defaults', (text) => {
    win.localStorage.setItem(STORAGE_KEY, text);
    reload();
    expect(input.getPadSettings()).toEqual(DEFAULT_PAD_SETTINGS);
    expect(input.getPadBindings()).toEqual(DEFAULT_PAD_BINDINGS);
    expect(steerAt(1)).toBe(1);
  });

  it('out-of-range stored numbers are brought into range', () => {
    win.localStorage.setItem(STORAGE_KEY, '{"settings":{"steeringDeadZone":5,"steeringSaturation":-1}}');
    reload();
    expect(input.getPadSettings()).toMatchObject({ steeringDeadZone: 0.4, steeringSaturation: 0.5 });
    expect(steerAt(1)).toBe(1);
  });

  it('work for the session where the browser keeps nothing', () => {
    input.dispose();
    win = new FakeWindow();
    Object.defineProperty(win, 'localStorage', {
      get() {
        throw new Error('SecurityError');
      },
    });
    start();
    pad = win.connectPad();
    input.setPadSettings({ ...RAW });
    expect(steerAt(0.5)).toBeCloseTo(0.5);
  });
});

describe('buttons', () => {
  const HELD = ['throttle', 'brake', 'handbrake', 'horn'];

  it('cover every action the keyboard has, except that a stick steers', () => {
    const keyboard = Object.keys(DEFAULT_BINDINGS).filter((action) => !action.startsWith('steer'));
    expect([...PAD_ACTIONS].sort()).toEqual(keyboard.sort());
    for (const action of PAD_ACTIONS) expect(DEFAULT_PAD_BINDINGS[action].length, action).toBeGreaterThan(0);
    const all = Object.values(DEFAULT_PAD_BINDINGS).flat();
    expect(new Set(all).size).toBe(all.length);
  });

  it.each(PAD_ACTIONS.filter((action) => !HELD.includes(action)))('%s happens once per press', (action) => {
    const [button] = DEFAULT_PAD_BINDINGS[action];
    let shifts = 0;
    const seen: string[] = [];
    const run = (): void => {
      for (let i = 0; i < 10; i++) {
        const controls = sample();
        if (controls.shiftUp) seen.push('shiftUp');
        if (controls.shiftDown) seen.push('shiftDown');
        shifts++;
        seen.push(...drain());
      }
    };
    press(button!);
    run();
    expect(seen).toEqual([action]);
    press(button!, 0);
    run();
    expect(seen).toEqual([action]);
    press(button!);
    run();
    expect(seen).toEqual([action, action]);
    expect(shifts).toBe(30);
  });

  it('work while nothing is sampled, as on the start screen and during a pause', () => {
    press(PAD_BUTTON.start);
    expect(drain()).toEqual(['pause']);
    expect(drain()).toEqual([]);
    press(PAD_BUTTON.start, 0);
    drain();
    press(PAD_BUTTON.start);
    press(PAD_BUTTON.rb);
    expect(drain()).toEqual(['pause']);
    // As for the keys: a gear asked for during the pause is not meant for the car.
    input.clearPending();
    expect(sample().shiftUp).toBe(false);
  });

  it('the handbrake and the horn last as long as the button', () => {
    press(PAD_BUTTON.a);
    press(PAD_BUTTON.leftStick);
    expect(sample().handbrake).toBe(1);
    expect(input.held('horn')).toBe(true);
    sample();
    expect(sample().handbrake).toBe(1);
    expect(input.held('horn')).toBe(true);
    press(PAD_BUTTON.a, 0);
    press(PAD_BUTTON.leftStick, 0);
    expect(sample().handbrake).toBe(0);
    expect(input.held('horn')).toBe(false);
    expect(drain()).toEqual([]);
  });

  it.each([
    ['the window loses focus', () => win.blur()],
    ['the pad vanishes', () => win.disconnectPad()],
    ['the input is disposed', () => input.dispose()],
  ])('the horn stops when %s', (_name, leave) => {
    press(PAD_BUTTON.leftStick);
    sample();
    expect(input.held('horn')).toBe(true);
    leave();
    expect(input.held('horn')).toBe(false);
  });

  it('the horn key and the horn button do not cut each other off', () => {
    press(PAD_BUTTON.leftStick);
    sample();
    win.tap('KeyB');
    expect(input.held('horn')).toBe(true);
    win.down('KeyB');
    press(PAD_BUTTON.leftStick, 0);
    sample();
    expect(input.held('horn')).toBe(true);
  });

  it('can be remapped, also a pedal to a button and a press to a trigger, and that survives a reload', () => {
    const table = {
      ...DEFAULT_PAD_BINDINGS,
      throttle: [PAD_BUTTON.a, PAD_BUTTON.rightStick],
      handbrake: [PAD_BUTTON.b],
      toggleHighBeam: [],
      shiftUp: [PAD_BUTTON.rt],
      camera: [PAD_BUTTON.rb],
    };
    input.setPadBindings(table);
    for (const again of [false, true]) {
      if (again) reload();
      expect(input.getPadBindings()).toEqual(table);
      press(PAD_BUTTON.a);
      expect(sample()).toMatchObject({ throttle: 1, handbrake: 0 });
      press(PAD_BUTTON.rt);
      expect(sample()).toMatchObject({ throttle: 1, shiftUp: true });
      press(PAD_BUTTON.rb);
      press(PAD_BUTTON.b);
      expect(sample()).toMatchObject({ handbrake: 1, shiftUp: false });
      expect(drain()).toEqual(['camera']);
    }
  });

  it('refuses a table that cannot work and keeps the old one', () => {
    for (const [button, message] of [[PAD_BUTTON.a, /handbrake/], [PAD_BUTTON.guide, /system/], [18, /18/], [-1, /-1/], [1.5, /1.5/]] as const) {
      expect(() => input.setPadBindings({ ...DEFAULT_PAD_BINDINGS, pause: [button] }), String(button)).toThrow(message);
    }
    expect(input.getPadBindings()).toEqual(DEFAULT_PAD_BINDINGS);
    expect(win.localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('a button held while the table changes does nothing until it is pressed again', () => {
    press(PAD_BUTTON.b);
    sample();
    drain();
    input.setPadBindings({ ...DEFAULT_PAD_BINDINGS, toggleHighBeam: [], handbrake: [PAD_BUTTON.b] });
    expect(sample().handbrake).toBe(0);
    press(PAD_BUTTON.b, 0);
    sample();
    press(PAD_BUTTON.b);
    expect(sample().handbrake).toBe(1);
  });

  it('can be heard one by one, and used up by the listener until they are let go', () => {
    const heard: number[] = [];
    let keep = true;
    const stop = input.onPadButton((button) => {
      heard.push(button);
      return keep;
    });
    for (const button of [PAD_BUTTON.a, PAD_BUTTON.rt, PAD_BUTTON.start, PAD_BUTTON.leftStick, PAD_BUTTON.rightStick]) press(button);
    for (let i = 0; i < 3; i++) expect(sample()).toMatchObject({ handbrake: 0, throttle: 0 });
    expect(drain()).toEqual([]);
    expect(input.held('horn')).toBe(false);
    expect(heard).toEqual([0, 7, 9, 10, 11]);

    keep = false;
    press(PAD_BUTTON.a, 0);
    press(PAD_BUTTON.start, 0);
    sample();
    press(PAD_BUTTON.a);
    press(PAD_BUTTON.start);
    expect(sample().handbrake).toBe(1);
    expect(drain()).toEqual(['pause']);
    expect(heard).toHaveLength(7);
    stop();
    press(PAD_BUTTON.x);
    expect(drain()).toEqual(['camera']);
    expect(heard).toHaveLength(7);
  });

  it('a listener can bind the button it has just heard', () => {
    input.onPadButton((button) => {
      input.setPadBindings({ ...DEFAULT_PAD_BINDINGS, toggleGhost: [button] });
    });
    press(PAD_BUTTON.rightStick);
    expect(drain()).toEqual([]);
    expect(input.getPadBindings().toggleGhost).toEqual([PAD_BUTTON.rightStick]);
  });
});

describe('live values for the settings screen', () => {
  const blank = (): PadLevels => ({
    steer: { raw: 0, out: 0 }, throttle: { raw: 0, out: 0 }, brake: { raw: 0, out: 0 }, stickX: 0, stickY: 0,
  });

  it('show what the pad reports and what the car would get, without sampling', () => {
    const levels = blank();
    pad.axes = [0.5, -1, 0.95, 0];
    press(PAD_BUTTON.rt, 0.5);
    press(PAD_BUTTON.lt, 0.02);
    drain();
    expect(input.readPadLevels(levels)).toBe(true);
    const driven = sample();
    expect(levels).toEqual({
      steer: { raw: 0.5, out: driven.steer },
      throttle: { raw: 0.5, out: driven.throttle },
      brake: { raw: 0.02, out: 0 },
      stickX: 0.5,
      stickY: -1,
    });
    // A setting shows at once; the menu stick stays the left one.
    input.setPadSettings({ steeringCurve: 0 });
    input.readPadLevels(levels);
    expect(levels.steer.out).toBeGreaterThan(driven.steer);
    input.setPadSettings({ steeringStick: 'right' });
    drain();
    input.readPadLevels(levels);
    expect(levels).toMatchObject({ steer: { raw: 0.95, out: 1 }, stickX: 0.5 });
  });

  it('are not there without a pad that can be read', () => {
    const levels = blank();
    win.blur();
    expect(input.readPadLevels(levels)).toBe(false);
    win.focus();
    expect(input.readPadLevels(levels)).toBe(true);
    win.disconnectPad();
    expect(input.readPadLevels(levels)).toBe(false);
    win.connectPad('');
    expect(input.readPadLevels(levels)).toBe(false);
    expect(levels).toEqual(blank());
  });
});

describe('names on the start screen', () => {
  const rows = (): string[] => input.controlRows().map((row) => `${row.label}: ${row.keys.join(' / ')}`);

  it('are the buttons, in the order of the key list, with one line for steering', () => {
    expect(rows()).toEqual([
      'Throttle: RT',
      'Brake: LT',
      'Steer: Left stick',
      'Handbrake: A',
      'Shift up: RB',
      'Shift down: LB',
      'Horn: Left stick press',
      'Pause: Start',
      'Restart lap: Back',
      'Back to the last split: Y',
      'Next camera: X',
      'Ghost on/off: D-pad down',
      'High beam: B',
      'Music on/off: D-pad left',
      'Next track: D-pad right',
      'Overlay on/off: D-pad up',
    ]);
    expect(padRows().filter((row) => row.group === 'driving').map((row) => row.action)).toEqual([
      'throttle', 'brake', 'steer', 'handbrake', 'shiftUp', 'shiftDown',
    ]);
  });

  it('follow the player from one device to the other', () => {
    const keys = keyRows();
    win.disconnectPad();
    expect(input.controlRows()).toEqual(keys);
    pad = win.connectPad();
    expect(input.controlRows()).toEqual(padRows());
    win.tap('KeyW');
    sample();
    expect(input.controlRows()).toEqual(keys);
    // Not driving: nothing changes hands.
    press(PAD_BUTTON.x);
    sample();
    expect(input.controlRows()).toEqual(keys);
    press(PAD_BUTTON.rt);
    sample();
    expect(input.controlRows()).toEqual(padRows());
    win.tap('KeyM');
    sample();
    expect(input.controlRows()).toEqual(padRows());
  });

  it('follow the table, the stick and the maker of the controller', () => {
    input.setPadBindings({ ...DEFAULT_PAD_BINDINGS, toggleHighBeam: [], horn: [PAD_BUTTON.b, PAD_BUTTON.leftStick] });
    input.setPadSettings({ steeringStick: 'right' });
    win.disconnectPad();
    win.connectPad('standard', (p) => (p.id = 'Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 0ce6)'));
    expect(rows()).toEqual(expect.arrayContaining(['Steer: Right stick', 'Horn: Circle / L3', 'High beam: ', 'Pause: Options']));
    expect(padButtonLabel(PAD_BUTTON.a, 'nintendo')).toBe('B');
    expect(padButtonLabel(PAD_BUTTON.touchpad)).toBe('Touchpad');
    expect(padButtonLabel(40)).toBe('Button 40');
  });
});

describe('status', () => {
  it('names the controller', () => {
    expect(input.getPad()).toEqual({ name: 'Xbox 360 Controller', style: 'xbox', usable: true, active: true, vibration: false });
    for (const [id, name, style] of [
      ['Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 09cc)', 'Wireless Controller', 'playstation'],
      ['Pro Controller (STANDARD GAMEPAD Vendor: 057e Product: 2009)', 'Pro Controller', 'nintendo'],
      ['054c-0ce6-DualSense Wireless Controller', 'DualSense Wireless Controller', 'playstation'],
      ['Joystick (USB)', 'Joystick (USB)', 'xbox'],
      ['', 'Controller', 'xbox'],
    ] as const) {
      win.disconnectPad();
      win.connectPad('standard', (p) => (p.id = id));
      expect(input.getPad(), id).toMatchObject({ name, style });
    }
  });

  it('tells when one comes, goes, is taken up and is put down', () => {
    const told = (): string[] => padEvents.splice(0).map(({ type, pad: status }) => `${type} ${status.active}`);
    expect(told()).toEqual(['connected true']);
    sample();
    win.tap('KeyW');
    sample();
    sample();
    expect(told()).toEqual(['inactive false']);
    pad.axes[0] = 1;
    sample();
    sample();
    expect(told()).toEqual(['active true']);
    // Vanishing under the player's hands is a reason to pause.
    win.disconnectPad();
    expect(told()).toEqual(['disconnected true']);
    expect(input.getPad()).toBeNull();
    sample();
    expect(told()).toEqual([]);
  });

  it('notices a pad that goes without an event, or is swapped for another', () => {
    padEvents.length = 0;
    win.pads[1] = { ...pad, id: 'Other' };
    sample();
    expect(padEvents.map((e) => [e.type, e.pad.name])).toEqual([['disconnected', 'Xbox 360 Controller'], ['connected', 'Other']]);
    win.pads[1] = null;
    sample();
    expect(padEvents.at(-1)).toMatchObject({ type: 'disconnected', pad: { name: 'Other' } });
  });

  it('a pad found at the start is known at once', () => {
    input.dispose();
    start();
    expect(input.getPad()).toMatchObject({ name: 'Xbox 360 Controller', active: true });
  });

  it('a pad that shows up while keys are held does not count as taken up', () => {
    win.disconnectPad();
    win.down('KeyW');
    sample();
    win.connectPad();
    expect(input.getPad()).toMatchObject({ active: false });
    expect(sample()).toMatchObject({ analog: false, throttle: 1 });
  });

  it('is also given in the words of core/types.ts', () => {
    expect(input.activeDevice).toBe('gamepad');
    win.tap('KeyA');
    sample();
    expect(input.activeDevice).toBe('keyboard');
    takeOver();
    expect(input.activeDevice).toBe('gamepad');
    win.disconnectPad();
    expect(input.activeDevice).toBe('keyboard');
  });

  it('stays with the pad through a loss of focus', () => {
    takeOver();
    win.blur();
    sample();
    expect(input.getPad()).toMatchObject({ active: true });
  });

  it('the press that makes the browser show the pad does nothing else', () => {
    win.disconnectPad();
    const heard: number[] = [];
    input.onPadButton((button) => void heard.push(button));
    pad = win.connectPad('standard', (p) => setButton(p, PAD_BUTTON.back, 1));
    sample();
    expect(drain()).toEqual([]);
    expect(heard).toEqual([]);
    press(PAD_BUTTON.back, 0);
    sample();
    press(PAD_BUTTON.back);
    expect(drain()).toEqual(['restartLap']);
  });

  it('stops telling when asked to', () => {
    const heard: PadEvent[] = [];
    const stop = input.onPadChange((event) => heard.push(event));
    stop();
    win.disconnectPad();
    expect(heard).toEqual([]);
  });
});

describe('vibration', () => {
  let effects: Effect[];
  const now = (): number => win.document.timeline.currentTime;
  const wait = (ms: number): void => void (win.document.timeline.currentTime += ms);
  const connect = (actuator: object): void => {
    win.disconnectPad();
    pad = win.connectPad('standard', (p) => (p.vibrationActuator = actuator));
  };
  const actuator = (supported?: string[]) => ({
    ...(supported && { effects: supported }),
    playEffect(type: string, params: object) {
      effects.push({ type, at: now(), ...params });
      return Promise.resolve('complete');
    },
    reset() {
      effects.push({ type: 'reset', at: now() });
      return Promise.resolve('complete');
    },
  });

  beforeEach(() => {
    effects = [];
    connect(actuator(['dual-rumble']));
  });

  it('reaches the controller at once, scaled by the setting', () => {
    expect(input.getPad()).toMatchObject({ vibration: true });
    input.rumble({ low: 0.8, high: 0.4, ms: 200 });
    expect(effects).toEqual([
      { type: 'dual-rumble', at: now(), startDelay: 0, duration: 200, strongMagnitude: 0.8, weakMagnitude: 0.4 },
    ]);
    wait(300);
    input.setPadSettings({ vibration: 0.5 });
    input.rumble({ low: 0.8, high: 0.4, ms: 200 });
    expect(effects[1]).toMatchObject({ strongMagnitude: 0.4, weakMagnitude: 0.2 });
  });

  it('switched off sends nothing, and stops what is running', () => {
    input.rumble({ low: 1, high: 1, ms: 1000 });
    input.setPadSettings({ vibration: 0 });
    expect(effects.at(-1)!.type).toBe('reset');
    const before = effects.length;
    for (let i = 0; i < 50; i++, wait(14)) input.rumble({ low: 1, high: 1, ms: 80 });
    expect(effects).toHaveLength(before);
  });

  it('may be asked for every frame: at most 20 messages a second, without gaps', () => {
    const from = now();
    for (let i = 0; i < 720; i++, wait(1000 / 72)) {
      input.rumble({ low: 0.1 + 0.05 * Math.sin(i), high: 0.2 + 0.1 * Math.sin(i * 1.7), ms: 80 });
      sample();
      sample();
    }
    const seconds = (now() - from) / 1000;
    expect(effects.length).toBeLessThanOrEqual(20 * seconds);
    expect(effects.length).toBeGreaterThan(10 * seconds);
    for (let i = 1; i < effects.length; i++) {
      expect(effects[i]!.at).toBeLessThanOrEqual(effects[i - 1]!.at + effects[i - 1]!.duration!);
    }
  });

  it('a steady request is not repeated more often than it takes to keep it going', () => {
    for (let i = 0; i < 72; i++, wait(1000 / 72)) input.rumble({ low: 0.2, high: 0.1, ms: 200 });
    expect(effects.length).toBeLessThanOrEqual(8);
    for (let i = 1; i < effects.length; i++) {
      expect(effects[i]!.at).toBeLessThanOrEqual(effects[i - 1]!.at + effects[i - 1]!.duration!);
    }
  });

  it('a short burst on top of a long one leaves the long one running', () => {
    input.rumble({ low: 0.3, high: 0, ms: 1000 });
    wait(100);
    input.rumble({ low: 1, high: 0, ms: 100 });
    expect(effects.at(-1)).toMatchObject({ strongMagnitude: 1 });
    wait(100);
    drain();
    expect(effects.at(-1)).toMatchObject({ strongMagnitude: 0.3, duration: 800 });
  });

  it('an impact is felt in the same frame, and road noise does not cut it off', () => {
    input.rumble({ low: 0, high: 0.1, ms: 80 });
    wait(14);
    input.rumble({ low: 1, high: 0.6, ms: 200 });
    expect(effects.at(-1)).toMatchObject({ at: now(), strongMagnitude: 1, weakMagnitude: 0.6, duration: 200 });
    const hit = now();
    for (; now() < hit + 190; wait(14)) input.rumble({ low: 0, high: 0.1, ms: 80 });
    for (const effect of effects.slice(1)) expect(effect).toMatchObject({ strongMagnitude: 1, weakMagnitude: 0.6 });
    wait(60);
    input.rumble({ low: 0, high: 0.1, ms: 80 });
    expect(effects.at(-1)).toMatchObject({ strongMagnitude: 0, weakMagnitude: 0.1 });
  });

  it('a request that comes too soon is sent a moment later, without being asked for again', () => {
    input.rumble({ low: 0.3, high: 0, ms: 60 });
    wait(10);
    input.rumble({ low: 0.4, high: 0, ms: 300 });
    expect(effects).toHaveLength(1);
    wait(42);
    drain();
    expect(effects).toHaveLength(2);
    expect(effects[1]).toMatchObject({ strongMagnitude: 0.4, duration: 258 });
    // And it is sent once, not again and again while it lasts.
    for (let i = 0; i < 10; i++, wait(14)) drain();
    expect(effects).toHaveLength(2);
  });

  it('uses the motors in the triggers only where there are any', () => {
    input.rumble({ low: 0, high: 0, leftTrigger: 1, ms: 100 });
    expect(effects.every((e) => e.type === 'dual-rumble' && !('leftTrigger' in e))).toBe(true);
    effects = [];
    connect(actuator(['dual-rumble', 'trigger-rumble']));
    input.setPadSettings({ vibration: 0.5 });
    input.rumble({ low: 0.2, high: 0, leftTrigger: 1, ms: 100 });
    expect(effects.at(-1)).toMatchObject({ type: 'trigger-rumble', strongMagnitude: 0.1, leftTrigger: 0.5, rightTrigger: 0 });
    wait(200);
    input.rumble({ low: 0.2, high: 0, ms: 100 });
    expect(effects.at(-1)!.type).toBe('dual-rumble');
  });

  it('never sends the browser a value it would refuse', () => {
    for (const bad of [NaN, Infinity, -1, 7, undefined, null, 'x']) {
      input.rumble({ low: bad, high: bad, leftTrigger: bad, ms: bad } as never);
      input.rumble({ low: bad, high: 0.5, ms: 1e9 } as never);
      wait(10000);
    }
    expect(effects.length).toBeGreaterThan(0);
    for (const { strongMagnitude, weakMagnitude, duration } of effects.filter((e) => e.type !== 'reset')) {
      for (const value of [strongMagnitude!, weakMagnitude!]) {
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(1);
      }
      expect(duration).toBeGreaterThan(0);
      expect(duration).toBeLessThanOrEqual(5000);
    }
  });

  it('is only for the player who holds the pad', () => {
    win.tap('KeyW');
    sample();
    input.rumble({ low: 1, high: 1, ms: 100 });
    expect(effects).toEqual([]);
    pad.axes[0] = 1;
    sample();
    input.rumble({ low: 1, high: 1, ms: 5000 });
    expect(effects).toHaveLength(1);
    win.blur();
    expect(effects.at(-1)!.type).toBe('reset');
    input.rumble({ low: 1, high: 1, ms: 100 });
    expect(effects).toHaveLength(2);
  });

  it.each([
    ['no actuator', undefined],
    ['null', null],
    ['an actuator without playEffect', {}],
    ['one that supports no effect', { effects: [], playEffect: () => { throw new Error('called'); } }],
    ['one that throws', { playEffect: () => { throw new Error('no'); } }],
    ['one that refuses', { playEffect: () => Promise.reject(new Error('no')), reset: () => Promise.reject(new Error('no')) }],
    ['one that returns nothing', { playEffect: () => undefined }],
  ])('is silently skipped with %s', async (_name, broken) => {
    connect(broken as object);
    for (let i = 0; i < 20; i++, wait(14)) {
      input.rumble({ low: 1, high: 1, ms: 80 });
      sample();
    }
    win.blur();
    await Promise.resolve();
    win.focus();
    expect(steerAt(1)).toBe(1);
  });

  it('works when the motors are only reported after the pad has connected', () => {
    connect(undefined as never);
    expect(input.getPad()).toMatchObject({ vibration: false });
    pad.vibrationActuator = actuator(['dual-rumble']);
    sample();
    expect(input.getPad()).toMatchObject({ vibration: true });
    input.rumble({ low: 1, high: 0, ms: 80 });
    expect(effects.at(-1)).toMatchObject({ strongMagnitude: 1 });
  });

  it('is silently skipped without any pad', () => {
    win.disconnectPad();
    input.rumble({ low: 1, high: 1, ms: 80 });
    input.dispose();
    input.rumble({ low: 1, high: 1, ms: 80 });
    expect(effects).toEqual([]);
  });
});

describe('a pad that reports odd values', () => {
  const fine = (controls: Controls): void => {
    for (const [name, min] of [['steer', -1], ['throttle', 0], ['brake', 0], ['handbrake', 0]] as const) {
      expect(Number.isFinite(controls[name]), name).toBe(true);
      expect(controls[name]).toBeGreaterThanOrEqual(min);
      expect(controls[name]).toBeLessThanOrEqual(1);
    }
  };

  it.each([NaN, Infinity, -Infinity, 1e9, -3, undefined, null, '1'])('%s on every axis and button', (odd) => {
    takeOver();
    pad.axes = pad.axes.map(() => odd as number);
    pad.buttons = pad.buttons.map(() => ({ pressed: odd as unknown as boolean, value: odd as number }));
    for (const settings of [DEFAULT_PAD_SETTINGS, RAW]) {
      input.setPadSettings(settings);
      for (let i = 0; i < 3; i++) fine(sample());
    }
    pad.axes = [1, 0, 0, 0];
    expect(sample().steer).toBe(1);
  });

  it('missing axes and buttons count as untouched', () => {
    takeOver();
    pad.axes = [];
    pad.buttons = [];
    expect(sample()).toMatchObject({ steer: 0, throttle: 0, brake: 0, handbrake: 0 });
    pad.axes = [1];
    input.setPadSettings({ steeringStick: 'right' });
    expect(sample().steer).toBe(0);
  });

  it('a layout the browser does not know is reported but never drives', () => {
    win.disconnectPad();
    pad = win.connectPad('', (p) => {
      p.axes = [1, NaN, 1];
      p.buttons = p.buttons.map(() => ({ pressed: true, value: 1 }));
    });
    expect(input.getPad()).toMatchObject({ usable: false, active: false });
    for (let i = 0; i < 3; i++) expect(sample()).toMatchObject({ steer: 0, throttle: 0, analog: false });
    expect(drain()).toEqual([]);
    expect(input.controlRows()).toEqual(keyRows());
    win.down('KeyW');
    expect(sample().throttle).toBe(1);
  });

  it('one that can drive is preferred to one that cannot', () => {
    win.pads[0] = { ...pad, index: 0, id: 'Odd', mapping: '' };
    expect(steerAt(1)).toBe(1);
    expect(input.getPad()).toMatchObject({ usable: true });
  });
});
