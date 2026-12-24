import { describe, expect, it } from 'vitest';
import type { Assists, DriveMode } from '../core/types';
import type { Game, Target } from '../game/api';
import {
  ACTION_LABELS,
  BOUND_ACTIONS,
  DEFAULT_BINDINGS,
  DEFAULT_PAD_BINDINGS,
  PAD_BUTTON,
  PAD_SETTINGS,
  SETUP_STEPS,
  createInput,
  keyLabel,
  padButtonLabel,
  padRows,
} from '../input';
import { FakeWindow, setButton } from '../../tests/input/fakes';
import { printable } from './chargen';
import { padRow } from './controller';
import { allControls, createHints, drivingControls, padControls } from './controls';
import { readCredits, webAddress } from './credits';
import { clipName, clock, difference, points, stamp } from './format';
import { gearText, modesText } from './modes';
import { createRepeat, dpadDirection, drives, isPedal, menuButtons, stickDirection } from './pad';
import type { UiGame, UiOptions } from './ports';
import { createSettings, NOTE_LENGTH } from './settings';
import { stepped } from './stops';
import { earned, targetRows } from './targets';

// Fails to compile when the real game no longer fits the interface.
const _fits: (game: Game) => UiGame = (game) => game;
void _fits;

describe('times', () => {
  it('cuts instead of rounding up', () => {
    expect(clock(59.999, 1)).toBe('0:59.9');
    expect(clock(59.999, 2)).toBe('0:59.99');
    expect(clock(125.07, 2)).toBe('2:05.07');
    expect(clock(-1, 1)).toBe('0:00.0');
  });
  it('survives binary fractions', () => {
    expect(clock(1.1 + 2.2, 1)).toBe('0:03.3');
    expect(clock(0.29, 2)).toBe('0:00.29');
  });
  it('signs differences, except nothing at all', () => {
    expect(difference(-0.34, 1)).toBe('-0.3');
    expect(difference(1.25, 2)).toBe('+1.25');
    expect(difference(-0.04, 1)).toBe(' 0.0');
  });
  it('writes points in whole numbers, by thousands', () => {
    expect([0, 0.4, 999.6, 12480, 1234567].map(points)).toEqual(['0', '0', '1,000', '12,480', '1,234,567']);
  });
  it('names clips like a camera', () => {
    expect(clipName(14)).toBe('REC 0014');
    expect(clipName(12345)).toBe('REC 12345');
  });
  it('writes the date like a camera', () => {
    expect(stamp(new Date(2026, 0, 5, 1, 2, 3))).toBe('2026/01/05 01:02:03');
  });
});

describe('camera lettering', () => {
  it('can print every key name and action the input module has', () => {
    for (const a of BOUND_ACTIONS) {
      for (const text of [ACTION_LABELS[a], ...DEFAULT_BINDINGS[a].map((c) => keyLabel(c))]) {
        expect(printable(text), text).toBe(text.toUpperCase());
      }
    }
  });
  it('can print everything there is to say about a controller', () => {
    const texts = PAD_SETTINGS.flatMap((s) => [s.label, s.help, ...(s.kind === 'choice' ? s.options.map((o) => o.label) : [])]);
    for (const style of ['xbox', 'playstation', 'nintendo'] as const) {
      for (const button of Object.values(PAD_BUTTON)) texts.push(padButtonLabel(button, style));
    }
    for (const text of texts) expect(printable(text), text).toBe(text.toUpperCase());
  });
  it('drops accents and blanks what it does not have', () => {
    expect(printable('Été 90 \u2603!')).toBe('ETE 90  !');
  });
});

describe('controls', () => {
  it('lists what is bound and leaves out what is not', () => {
    const table = { ...DEFAULT_BINDINGS, toggleGhost: [], restartLap: ['KeyR', 'Backspace'] };
    const list = allControls(table);
    expect(list).toHaveLength(BOUND_ACTIONS.length - 1);
    expect(list).toContainEqual({ keys: 'R / Backspace', action: ACTION_LABELS.restartLap });
  });
  it('keeps the short list to driving and pause', () => {
    expect(drivingControls(DEFAULT_BINDINGS).map((c) => c.keys)).toEqual(['W', 'S', 'A', 'D', 'Space', 'Esc']);
  });
  it('adds the keys for changing gear to it when the player does that', () => {
    let manual = true;
    const hints = createHints(() => DEFAULT_BINDINGS, null, () => false, {}, () => manual);
    expect(hints.driving().map((c) => c.keys)).toEqual(['W', 'S', 'A', 'D', 'Space', 'E', 'Q', 'Esc']);
    expect(hints.shifts()).toEqual({ up: 'E', down: 'Q' });
    manual = false;
    expect(hints.driving()).toEqual(drivingControls(DEFAULT_BINDINGS));
    expect(hints.all()).toContainEqual({ keys: 'E / .', action: ACTION_LABELS.shiftUp });
    const none = createHints(() => ({ ...DEFAULT_BINDINGS, shiftUp: [], shiftDown: [] }), null, () => false, {}, () => true);
    expect([none.shifts(), none.driving()]).toEqual([{ up: '', down: '' }, drivingControls(DEFAULT_BINDINGS)]);
  });
});

describe('controller', () => {
  const setUp = () => {
    const win = new FakeWindow();
    return { win, gamepad: win.connectPad(), input: createInput(win.asWindow()) };
  };

  it('lists buttons in place of keys, whichever is in use', () => {
    const { input } = setUp();
    let pad = true;
    const hints = createHints(() => DEFAULT_BINDINGS, input, () => pad);
    expect(hints.driving().map((c) => c.keys)).toEqual(['RT', 'LT', 'Left stick', 'A', 'Start']);
    expect(hints.all()).toHaveLength(padRows().length);
    expect(hints.back()).toBe('B');
    expect(hints.shifts()).toEqual({ up: 'RB', down: 'LB' });
    const manual = createHints(() => DEFAULT_BINDINGS, input, () => pad, {}, () => true);
    expect(manual.driving().map((c) => c.keys)).toEqual(['RT', 'LT', 'Left stick', 'A', 'RB', 'LB', 'Start']);
    expect(SETUP_STEPS.map((s) => s.id)).toEqual(expect.arrayContaining(['shiftUp', 'shiftDown']));
    pad = false;
    expect(hints.driving()).toEqual(drivingControls(DEFAULT_BINDINGS));
    expect(hints.all()).toEqual(allControls(DEFAULT_BINDINGS));
    expect(hints.all('pad')).toEqual(padControls(padRows(), 'all'));
    expect(hints.back()).toBe('Esc');
  });
  it('names what an unknown device has, and only that', () => {
    const win = new FakeWindow();
    win.connectPad('', (p) => {
      p.id = 'USB Gamepad (Vendor: 0079 Product: 0006)';
      p.axes = [0, 0, 0, 0, 0, 0, 0, 0, 0, 1.2857];
      p.buttons.length = 12;
    });
    const hints = createHints(() => DEFAULT_BINDINGS, createInput(win.asWindow()), () => true);
    expect(hints.driving().map((c) => c.keys)).toEqual(['Button 8', 'Button 7', 'Left stick', 'Button 3', 'Button 10']);
    expect(hints.all().every((c) => c.keys && printable(c.keys) === c.keys.toUpperCase())).toBe(true);
    expect(hints.back()).toBe('Button 2');
  });
  it('can print every prompt of the set-up', () => {
    for (const { prompt, label } of SETUP_STEPS) {
      for (const text of [prompt, label, `Already used: ${label}`]) expect(printable(text)).toBe(text.toUpperCase());
    }
  });
  it('leaves out what has no button', () => {
    const rows = padRows({ ...DEFAULT_PAD_BINDINGS, horn: [] });
    expect(padControls(rows, 'all').some((c) => c.action === ACTION_LABELS.horn)).toBe(false);
  });
  it('makes a row of every setting, whatever settings there are, and each one takes effect', () => {
    const { input } = setUp();
    for (const info of PAD_SETTINGS) {
      const row = padRow(info, input);
      expect(row.label).toBe(info.label);
      if (row.kind === 'level' && info.kind === 'level') {
        expect(row.get()).toBe(info.default);
        row.set(info.min);
        expect(input.getPadSettings()[info.key]).toBe(info.min);
        expect(row.get()).toBe(info.min);
      } else if (row.kind === 'choice' && info.kind === 'choice') {
        row.set(info.options.at(-1)!.value);
        expect(input.getPadSettings()[info.key]).toBe(info.options.at(-1)!.value);
      } else throw new Error(`${info.key}: ${info.kind} became ${row.kind}`);
    }
  });
  it('steps along a setting and stops at its ends', () => {
    expect(stepped(0.1, 1, 0, 0.4, 0.01)).toBe(0.11);
    expect(stepped(0.103, 1, 0, 0.4, 0.01)).toBe(0.11);
    expect(stepped(0.103, -1, 0, 0.4, 0.01)).toBe(0.1);
    expect(stepped(0.95, 1, 0.5, 1, 0.05)).toBe(1);
    expect(stepped(1, 1, 0.5, 1, 0.05)).toBe(1);
    expect(stepped(0.5, -1, 0.5, 1, 0.05)).toBe(0.5);
  });
  it('follows the stick only where it clearly points', () => {
    expect(stickDirection({ stickX: 0.1, stickY: 1 })).toBe('down');
    expect(stickDirection({ stickX: 0, stickY: -0.7 })).toBe('up');
    expect(stickDirection({ stickX: -0.9, stickY: 0.3 })).toBe('left');
    expect(stickDirection({ stickX: 0, stickY: 0.4 })).toBeNull();
    expect(stickDirection({ stickX: 0.7, stickY: 0.7 })).toBeNull();
  });
  it('sees which side of the d-pad is held', () => {
    const { gamepad, input } = setUp();
    const held = () => {
      input.drainEvents([]);
      return dpadDirection(input);
    };
    expect(held()).toBeNull();
    setButton(gamepad, PAD_BUTTON.left, 1);
    expect(held()).toBe('left');
    setButton(gamepad, PAD_BUTTON.left, 0);
    expect(held()).toBeNull();
  });
  it('repeats while held, but not what was held from the start', () => {
    const repeat = createRepeat();
    expect(repeat('down', 0)).toBeNull();
    expect(repeat('down', 5000)).toBeNull();
    expect(repeat(null, 5010)).toBeNull();
    expect(repeat('down', 5020)).toBe('down');
    expect(repeat('down', 5400)).toBeNull();
    expect(repeat('down', 5421)).toBe('down');
    expect(repeat('down', 5440)).toBeNull();
    expect(repeat('down', 5502)).toBe('down');
    expect(repeat('up', 5503)).toBe('up');
  });
  it('knows the buttons that must reach the car, and those that run a menu', () => {
    expect(drives(DEFAULT_PAD_BINDINGS, PAD_BUTTON.rt)).toBe(true);
    expect(drives(DEFAULT_PAD_BINDINGS, PAD_BUTTON.start)).toBe(false);
    expect(isPedal(DEFAULT_PAD_BINDINGS, PAD_BUTTON.lt)).toBe(true);
    expect(isPedal(DEFAULT_PAD_BINDINGS, PAD_BUTTON.a)).toBe(false);
    // Whatever the pad, the button that confirms is the one its maker uses for it.
    expect(padButtonLabel(menuButtons('nintendo').accept, 'nintendo')).toBe('A');
    expect(padButtonLabel(menuButtons('xbox').accept, 'xbox')).toBe('A');
    expect(padButtonLabel(menuButtons('playstation').back, 'playstation')).toBe('Circle');
  });
});

describe('map', () => {
  const game = { settings: { assists: { steeringHelp: 0.7 } }, setSettings() {}, setAssists() {} } as unknown as UiGame;
  const store = { get: () => undefined, set() {} };
  const list = [{ id: 'mountain', name: 'Mountain pass' }, { id: 'city', name: 'City' }];
  it('is a setting only when there is a choice', () => {
    const ids = (map?: UiOptions['map']) => createSettings(game, store, { map }).map((r) => r.id);
    expect(ids()).not.toContain('map');
    expect(ids({ id: 'mountain', set() {} })).not.toContain('map');
    expect(ids({ id: 'mountain', list: list.slice(0, 1), set() {} })).not.toContain('map');
    expect(ids({ id: 'mountain', list, set() {} }).at(-1)).toBe('map');
  });
  it('passes the choice on once and shows it', () => {
    const chosen: string[] = [];
    const row = createSettings(game, store, { map: { id: 'mountain', list, set: (id) => void chosen.push(id) } }).at(-1)!;
    if (row.kind !== 'choice') throw new Error('not a choice');
    expect(row.get()).toBe('mountain');
    row.set('city');
    expect([row.get(), chosen]).toEqual(['city', ['city']]);
  });
});

describe('tape look', () => {
  const game = { settings: { assists: { steeringHelp: 0.7 } }, setAssists() {} } as unknown as UiGame;
  it('is there only with a picture that has one, comes back, and asks for a new picture', () => {
    const saved = new Map<string, unknown>();
    const store = { get: (k: string) => saved.get(k), set: (k: string, v: unknown) => void saved.set(k, v) };
    let drawn = 0;
    const g = { ...game, setSettings: () => void drawn++ };
    expect(createSettings(g, store).some((r) => r.id === 'tapeLook')).toBe(false);
    let value = 1;
    const look = { get: () => value, set: (v: number) => void (value = v) };
    const row = createSettings(g, store, { look }).find((r) => r.id === 'tapeLook');
    if (row?.kind !== 'level') throw new Error('not a level');
    expect([row.label, row.get(), saved.size]).toEqual(['Tape look', 1, 0]);
    drawn = 0;
    row.set(0.4);
    expect([value, saved.get('tapeLook'), drawn]).toEqual([0.4, 0.4, 1]);
    value = 1; // The next visit starts at the default.
    createSettings(g, store, { look });
    expect(value).toBe(0.4);
  });
});

describe('field of view', () => {
  const setUp = (stored: Record<string, unknown> = {}, cameraMount: UiGame['cameraMount'] = 'head') => {
    const saved = new Map(Object.entries(stored));
    const store = { get: (k: string) => saved.get(k), set: (k: string, v: unknown) => void saved.set(k, v) };
    const settings = { assists: { steeringHelp: 0.7 }, fieldOfView: 85 };
    const game = { settings, cameraMount, setAssists() {}, setSettings: (s: object) => void Object.assign(settings, s) };
    const row = createSettings(game as unknown as UiGame, store).find((r) => r.id === 'fieldOfView');
    if (row?.kind !== 'level') throw new Error('not a level');
    return { saved, settings, game, row };
  };
  it('goes from 65 to 110 degrees in fives, and is remembered', () => {
    const { row, saved, settings } = setUp();
    expect([row.label, row.min, row.max, row.step, row.get(), saved.size]).toEqual(['Field of view', 65, 110, 5, 85, 0]);
    expect([stepped(85, 1, 65, 110, 5), stepped(85, -1, 65, 110, 5), stepped(110, 1, 65, 110, 5)]).toEqual([90, 80, 110]);
    row.set(100);
    expect([settings.fieldOfView, saved.get('fieldOfView')]).toEqual([100, 100]);
    expect(setUp(Object.fromEntries(saved)).settings.fieldOfView).toBe(100);
  });
  it('starts where the picture was designed without a stored one, and takes no nonsense', () => {
    const stored = (value: unknown) => setUp({ fieldOfView: value }).settings.fieldOfView;
    expect([stored(undefined), stored(5000), stored(1), stored('wide'), stored(null), stored(NaN)]).toEqual([85, 110, 65, 85, 85, 85]);
  });
  it('shows the degrees of the view in use', () => {
    const { row, game } = setUp();
    const shown = () => [row.min!, 85, row.max!].map((v) => row.format!(v));
    expect(shown()).toEqual(['65°', '85°', '110°']);
    game.cameraMount = 'dash';
    expect(shown()).toEqual(['61°', '80°', '104°']);
    game.cameraMount = 'bumper';
    expect(shown()).toEqual(['76°', '100°', '129°']);
    expect(printable('129°')).toBe('129°');
  });
});

describe('drive mode and gear mode in words', () => {
  const assists = { abs: true, tractionControl: true, stability: false, autoShift: true, autoClutch: true, steeringHelp: 0.6 };
  it('names both for the start screen', () => {
    expect(modesText({ ...assists, drive: 'arcade' })).toBe('Arcade, automatic gears');
    expect(modesText({ ...assists, autoShift: false })).toBe('Realistic, manual gears');
  });
  it('puts the letter of the mode beside the gear, and lets only the driver\'s own gears stand out', () => {
    expect(gearText(3, 'manual')).toBe('M 3');
    expect(gearText(3, 'automatic')).toEqual(['A 3', 'dim']);
    expect([gearText(-1, 'manual'), gearText(0, 'manual')]).toEqual(['M R', 'M N']);
  });
});

describe('drive mode, gear mode and engine power', () => {
  const setUp = (stored: Record<string, unknown> = {}, shifts = { up: 'E', down: 'Q' }, demo?: { on: boolean }) => {
    const saved = new Map(Object.entries(stored));
    const store = { get: (k: string) => saved.get(k), set: (k: string, v: unknown) => void saved.set(k, v) };
    const assists = { abs: true, tractionControl: true, stability: false, autoShift: true, autoClutch: true, steeringHelp: 0.6 };
    const settings = { assists: assists as Assists, enginePower: 130 };
    const lap = { power: 130, drive: undefined as DriveMode | undefined };
    const game = {
      settings,
      lap,
      setAssists: (a: object) => void Object.assign(settings.assists, a),
      setSettings: (s: object) => void Object.assign(settings, s),
    } as unknown as UiGame;
    const rows = createSettings(game, store, { demo: demo as UiOptions['demo'] }, { shifts: () => shifts });
    lap.drive = settings.assists.drive; // As at the start: the car on the road is the one chosen.
    const choice = (id: string) => {
      const row = rows.find((r) => r.id === id);
      if (row?.kind !== 'choice') throw new Error(`${id} is not a choice`);
      return row;
    };
    return { saved, settings, lap, rows, drive: choice('driveMode'), gears: choice('gearMode'), power: rows.find((r) => r.id === 'enginePower')! };
  };

  it('starts in Arcade with the automatic gearbox, and stores nothing until something is chosen', () => {
    const { drive, gears, settings, saved, rows } = setUp();
    expect([drive.label, drive.options.map((o) => o.label), drive.get()]).toEqual(['Drive mode', ['Arcade', 'Realistic'], 'arcade']);
    expect([gears.label, gears.options.map((o) => o.label), gears.get()]).toEqual(['Gear mode', ['Automatic', 'Manual'], 'automatic']);
    expect(settings.assists).toMatchObject({ drive: 'arcade', autoShift: true });
    expect(saved.size).toBe(0);
    expect(rows.some((r) => /aids/i.test(r.label))).toBe(false);
  });
  it('sets each without touching anything else, and remembers it', () => {
    const { drive, gears, settings, saved } = setUp();
    const { drive: _drive, autoShift: _shift, ...others } = settings.assists;
    drive.set('realistic');
    gears.set('manual');
    expect(settings.assists).toEqual({ ...others, drive: 'realistic', autoShift: false });
    expect(Object.fromEntries(saved)).toEqual({ driveMode: 'realistic', gearMode: 'manual' });
    const next = setUp(Object.fromEntries(saved));
    expect([next.drive.get(), next.gears.get()]).toEqual(['realistic', 'manual']);
    next.drive.set('arcade');
    next.gears.set('automatic');
    expect(next.settings.assists).toMatchObject({ drive: 'arcade', autoShift: true });
  });
  it('drops what was stored under "Driving aids", and takes no nonsense', () => {
    for (const old of [true, false, 'full', 'drift', 'off']) {
      const { drive, gears, settings, saved } = setUp({ drivingAids: old, enginePower: 200 });
      expect([drive.get(), gears.get(), settings.enginePower], String(old)).toEqual(['arcade', 'automatic', 200]);
      expect(settings.assists).toMatchObject({ abs: true, tractionControl: true, steeringHelp: 0.6 });
      expect(JSON.stringify(Object.fromEntries(saved))).toBe('{"enginePower":200}');
    }
    const odd = setUp({ driveMode: 'sideways', gearMode: 3 });
    expect([odd.drive.get(), odd.gears.get()]).toEqual(['arcade', 'automatic']);
  });
  it('says under each row what it means, or that it has to wait', () => {
    const { drive, gears, lap, power, settings } = setUp();
    expect(drive.note!()).toBe('Easy drifts, for points');
    drive.set('realistic');
    expect(drive.note!()).toBe('From the next restart');
    lap.drive = 'realistic';
    expect(drive.note!()).toBe('Closer to a real car');
    expect(gears.note!()).toBe('Changes gear for you');
    gears.set('manual');
    expect(gears.note!()).toBe('Shift up E, down Q');
    expect(power.note!()).toBe('');
    settings.enginePower = 200;
    expect(power.note!()).toBe('From the next restart');
  });
  it('does not talk about a restart while the demo shows a car of its own', () => {
    const demo = { on: true };
    const { drive, power, lap, settings } = setUp({}, undefined, demo);
    lap.drive = 'realistic';
    settings.enginePower = 200;
    expect([drive.note!(), power.note!()]).toEqual(['Easy drifts, for points', '']);
    demo.on = false;
    expect([drive.note!(), power.note!()]).toEqual(['From the next restart', 'From the next restart']);
  });
  it('keeps the notes short enough for the column, whatever the shift buttons are called', () => {
    const note = (up: string, down: string) => {
      const { gears } = setUp({ gearMode: 'manual' }, { up, down });
      return gears.note!();
    };
    expect(note('RB', 'LB')).toBe('Shift up RB, down LB');
    for (const text of [note('Button 6', 'Button 5'), note('', ''), note('', 'Q')]) expect(text).toBe('You change gear yourself');
    const { drive, gears, power, lap, settings } = setUp();
    const notes = [drive.note!(), gears.note!(), note('RB', 'LB'), note('', '')];
    lap.drive = 'realistic';
    notes.push(drive.note!());
    settings.enginePower = 80;
    notes.push(power.note!());
    settings.assists.drive = 'realistic';
    notes.push(drive.note!());
    for (const text of notes) {
      expect(text.length, text).toBeLessThanOrEqual(NOTE_LENGTH);
      expect(printable(text)).toBe(text.toUpperCase());
    }
  });
  it('sets the engine from 80 to 400 hp in tens, and remembers it', () => {
    const { power, saved } = setUp();
    if (power.kind !== 'level') throw new Error('not a level');
    expect([power.min, power.max, power.step, power.get()]).toEqual([80, 400, 10, 130]);
    expect(power.format!(power.get())).toBe('130 hp');
    power.set(250);
    expect([power.get(), saved.get('enginePower')]).toEqual([250, 250]);
    const stored = (value: unknown) => setUp({ enginePower: value }).settings.enginePower;
    expect([stored(320), stored(5000), stored(1), stored('fast'), stored(NaN)]).toEqual([320, 400, 80, 130, 130]);
  });
  it('steps on whole tens', () => {
    expect(stepped(130, 1, 80, 400, 10)).toBe(140);
    expect(stepped(80, -1, 80, 400, 10)).toBe(80);
    expect(stepped(400, 1, 80, 400, 10)).toBe(400);
  });
});

describe('targets', () => {
  const list: Target[] = [
    { name: 'Bronze', time: 240 },
    { name: 'Silver', time: 215 },
    { name: 'Gold', time: 195 },
    { name: 'Last', time: 185 },
  ];
  it('names the best one a lap beats', () => {
    expect(earned(250, list)).toBeNull();
    expect(earned(215, list)?.name).toBe('Bronze');
    expect(earned(180, list)?.name).toBe('Last');
  });
  it('keeps the last one secret until gold is beaten', () => {
    expect(targetRows(null, list).map((r) => r.target?.name)).toEqual(['Bronze', 'Silver', 'Gold', undefined]);
    expect(targetRows(195, list)[3]).toEqual({ target: null, beaten: false });
    expect(targetRows(194.9, list)[3]).toEqual({ target: list[3], beaten: false });
    expect(targetRows(184, list).every((r) => r.beaten)).toBe(true);
  });
});

describe('credits', () => {
  it('reads the textures list', () => {
    const data = { version: 1, textures: { a_01: { maps: {}, source: 'https://x.org/a', authors: ['A', 'B'], licence: 'CC0-1.0' } } };
    expect(readCredits(data)).toEqual([
      { title: 'a_01', author: 'A, B', licence: 'CC0-1.0', licenceUrl: 'https://creativecommons.org/publicdomain/zero/1.0/', url: 'https://x.org/a' },
    ]);
  });
  it('reads the engine bank and does not take its files for credits', () => {
    const data = { sampleRate: 48000, source: [{ title: 'Car', author: 'C', license: 'CC BY 4.0', url: 'https://y.org' }], files: { load: 'load.wav' }, grains: [{ bank: 'load', rpm: 900 }] };
    expect(readCredits(data)).toMatchObject([{ title: 'Car', author: 'C', licence: 'CC BY 4.0', url: 'https://y.org' }]);
  });
  it('says when a recording was edited', () => {
    const one = { title: 'Car', author: 'C', licence: 'CC BY 4.0', source: 'https://y.org' };
    expect(readCredits([{ ...one, changes: 'cut into grains' }])[0]!.edited).toBe(true);
    expect(readCredits([one])[0]!.edited).toBeUndefined();
  });
  it('joins sounds cut from one recording', () => {
    const one = { source: 'https://z.org/1', author: 'D', licence: 'CC0' };
    expect(readCredits([{ id: 'rain_a', ...one }, { id: 'rain_b', ...one }])).toMatchObject([{ title: 'rain_a, rain_b' }]);
    const same = { title: 'Drive (Kramfors, Sverige)', ...one };
    expect(readCredits([same, { ...same, changes: 'cut' }, same])).toMatchObject([{ title: same.title, edited: true }]);
  });
  it('never makes a link out of anything but a web address', () => {
    expect(readCredits([{ id: 'x', source: 'javascript:alert(1)', licenceUrl: 'data:text/html,x' }])[0]).toMatchObject({ url: undefined, licenceUrl: undefined });
  });
  it('offers the source only at a real address', () => {
    expect(webAddress('https://example.org/x')).toBe('https://example.org/x');
    for (const bad of ['', undefined, 'javascript:alert(1)', 'example.org', 'https://a b']) expect(webAddress(bad)).toBeUndefined();
  });
  it('makes nothing of nonsense', () => {
    for (const bad of [null, 3, 'x', {}, { grains: [1, 2] }]) expect(readCredits(bad)).toEqual([]);
  });
});
