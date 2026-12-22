/**
 * The controller: what the player can set, which button does what, what is
 * printed on the buttons, and how both choices are kept between visits.
 * Reading the device itself is done in index.ts.
 */

import { ACTION_LABELS, BOUND_ACTIONS, rowGroup, type BoundAction, type ControlRow } from './bindings';

// --- Settings ---------------------------------------------------------------

/** Every number is a fraction from 0 to 1. */
export interface PadSettings {
  steeringStick: 'left' | 'right';
  /** How far the stick moves before the car steers at all. */
  steeringDeadZone: number;
  /** 0: steering follows the stick evenly. 1: very fine around the middle, quick near the edge. */
  steeringCurve: number;
  /** How far the stick has to go for full lock. */
  steeringSaturation: number;
  /** The same two for a steering wheel, which turns the car's wheel evenly, without a curve. */
  wheelDeadZone: number;
  wheelRange: number;
  throttleDeadZone: number;
  brakeDeadZone: number;
  /** 0 switches vibration off. */
  vibration: number;
}

interface SettingText {
  label: string;
  /** One sentence for the player. */
  help: string;
  /** Only of use with this kind of device; without it, with every kind. */
  only?: 'pad' | 'wheel';
}

/** A slider. Its values are fractions: show them as percentages. */
export interface PadLevelInfo extends SettingText {
  kind: 'level';
  key: Exclude<keyof PadSettings, 'steeringStick'>;
  min: number;
  max: number;
  step: number;
  default: number;
}

export interface PadChoiceInfo extends SettingText {
  kind: 'choice';
  key: 'steeringStick';
  options: readonly { value: PadSettings['steeringStick']; label: string }[];
  default: PadSettings['steeringStick'];
}

export type PadSettingInfo = PadLevelInfo | PadChoiceInfo;

/** Everything there is to set, in the order to show it. */
export const PAD_SETTINGS: readonly PadSettingInfo[] = [
  {
    kind: 'choice',
    key: 'steeringStick',
    only: 'pad',
    label: 'Steer with',
    help: 'The stick that turns the wheel.',
    options: [
      { value: 'left', label: 'Left stick' },
      { value: 'right', label: 'Right stick' },
    ],
    default: 'left',
  },
  {
    kind: 'level',
    key: 'steeringCurve',
    only: 'pad',
    label: 'Fine steering',
    help: 'Higher makes small stick movements gentler. Full lock stays the same.',
    min: 0,
    max: 1,
    step: 0.05,
    // The simulation takes the stick as a share of full lock, and at 100 km/h the
    // front tyres are at their limit with 10 to 15% of it. Without a strong curve
    // the whole useful range would lie in the first few millimetres of travel.
    default: 0.7,
  },
  {
    kind: 'level',
    key: 'steeringDeadZone',
    only: 'pad',
    label: 'Steering dead zone',
    help: 'Raise it if the car pulls to one side with the stick let go.',
    min: 0,
    max: 0.4,
    step: 0.01,
    default: 0.1,
  },
  {
    kind: 'level',
    key: 'steeringSaturation',
    only: 'pad',
    label: 'Stick travel for full lock',
    help: 'Lower it if the wheel does not turn all the way.',
    min: 0.5,
    max: 1,
    step: 0.05,
    // Worn sticks, and sticks held a little up or down, do not reach 100% sideways.
    default: 0.95,
  },
  {
    kind: 'level',
    key: 'wheelDeadZone',
    only: 'wheel',
    label: 'Centre dead zone',
    help: 'Raise it if the car wanders with the wheel straight.',
    min: 0,
    max: 0.2,
    step: 0.01,
    default: 0.01,
  },
  {
    kind: 'level',
    key: 'wheelRange',
    only: 'wheel',
    label: 'Wheel turn for full lock',
    help: 'Lower it if you have to turn too far.',
    min: 0.25,
    max: 1,
    step: 0.05,
    // No browser tells how far the wheel turns. With the usual 900 degrees this
    // is 270 to each side, with a small 270-degree wheel it is 80.
    default: 0.6,
  },
  {
    kind: 'level',
    key: 'throttleDeadZone',
    label: 'Throttle dead zone',
    help: 'Raise it if the car creeps with the trigger let go.',
    min: 0,
    max: 0.5,
    step: 0.01,
    default: 0.03,
  },
  {
    kind: 'level',
    key: 'brakeDeadZone',
    label: 'Brake dead zone',
    help: 'Raise it if the brakes drag with the trigger let go.',
    min: 0,
    max: 0.5,
    step: 0.01,
    default: 0.03,
  },
  {
    kind: 'level',
    key: 'vibration',
    label: 'Vibration',
    help: 'How strongly the controller shakes. 0 switches it off.',
    min: 0,
    max: 1,
    step: 0.05,
    default: 1,
  },
];

export const DEFAULT_PAD_SETTINGS: PadSettings = Object.freeze(
  Object.fromEntries(PAD_SETTINGS.map((info) => [info.key, info.default])) as unknown as PadSettings,
);

/** `base` with `change` applied: numbers are brought into range, anything unusable is ignored. */
export function changedPadSettings(
  base: PadSettings,
  change: Partial<Record<keyof PadSettings, unknown>>,
): PadSettings {
  const next: Record<string, unknown> = { ...base };
  for (const info of PAD_SETTINGS) {
    const value = change[info.key];
    if (info.kind === 'choice') {
      if (info.options.some((option) => option.value === value)) next[info.key] = value;
    } else if (typeof value === 'number' && !Number.isNaN(value)) {
      next[info.key] = Math.min(Math.max(value, info.min), info.max);
    }
  }
  return Object.freeze(next as unknown as PadSettings);
}

// --- From raw values to controls ----------------------------------------------

/** Whatever the device reports, a number from `min` to 1. Nonsense counts as untouched. */
export function cleanValue(value: unknown, min: -1 | 0): number {
  return Number.isFinite(value) ? Math.min(Math.max(value as number, min), 1) : 0;
}

/** Zero inside the dead zone, then rising evenly from 0 to 1 (or falling to -1) at `full`. */
export function travelPast(deadZone: number, value: number, full = 1): number {
  const size = (Math.abs(value) - deadZone) / (full - deadZone);
  return size > 0 ? Math.sign(value) * Math.min(size, 1) : 0;
}

/** Always rising; leaves -1, 0 and 1 exactly where they are. */
export function applyCurve(curve: number, travel: number): number {
  return travel + curve * (travel * travel * travel - travel);
}

// --- Buttons --------------------------------------------------------------------

/** Button numbers of the W3C "standard" gamepad mapping, by position (names as on an Xbox pad). */
export const PAD_BUTTON = {
  a: 0,
  b: 1,
  x: 2,
  y: 3,
  lb: 4,
  rb: 5,
  lt: 6,
  rt: 7,
  back: 8,
  start: 9,
  leftStick: 10,
  rightStick: 11,
  up: 12,
  down: 13,
  left: 14,
  right: 15,
  /** Belongs to the system: opens the Game Bar and the like. */
  guide: 16,
  /** PlayStation pads only. */
  touchpad: 17,
} as const;
/** How many buttons are looked at. */
export const PAD_BUTTON_COUNT = 18;

/** Everything a button can be bound to: all the keyboard has except steering, which is always a stick. */
export type PadAction = Exclude<BoundAction, 'steerLeft' | 'steerRight'>;
export const PAD_ACTIONS: readonly PadAction[] = BOUND_ACTIONS.filter(
  (action): action is PadAction => action !== 'steerLeft' && action !== 'steerRight',
);

/** The buttons of each action, main button first. An empty list leaves the action without a button. */
export type PadBindings = Readonly<Record<PadAction, readonly number[]>>;

/** The right stick press is free. */
export const DEFAULT_PAD_BINDINGS: PadBindings = {
  throttle: [PAD_BUTTON.rt],
  brake: [PAD_BUTTON.lt],
  handbrake: [PAD_BUTTON.a],
  shiftUp: [PAD_BUTTON.rb],
  shiftDown: [PAD_BUTTON.lb],
  horn: [PAD_BUTTON.leftStick],
  pause: [PAD_BUTTON.start],
  // Out of the way: pressed by accident it costs the lap.
  restartLap: [PAD_BUTTON.back],
  respawn: [PAD_BUTTON.y],
  camera: [PAD_BUTTON.x],
  toggleGhost: [PAD_BUTTON.down],
  toggleHighBeam: [PAD_BUTTON.b],
  toggleMusic: [PAD_BUTTON.left],
  nextTrack: [PAD_BUTTON.right],
  toggleOverlay: [PAD_BUTTON.up],
};

/** A frozen copy of `bindings`. Throws if the table could not work. */
export function checkedPadBindings(bindings: PadBindings): PadBindings {
  const owner = new Map<number, PadAction>();
  const copy = {} as Record<PadAction, readonly number[]>;
  for (const action of PAD_ACTIONS) {
    for (const button of bindings[action]) {
      if (!Number.isInteger(button) || button < 0 || button >= PAD_BUTTON_COUNT) {
        throw new Error(`There is no button ${button} to bind to ${action}`);
      }
      if (button === PAD_BUTTON.guide) {
        throw new Error(`Button ${button} belongs to the system and cannot be bound to ${action}`);
      }
      const other = owner.get(button);
      if (other) throw new Error(`Button ${button} is bound to both ${other} and ${action}`);
      owner.set(button, action);
    }
    copy[action] = Object.freeze([...bindings[action]]);
  }
  return Object.freeze(copy);
}

// --- Names ------------------------------------------------------------------------

/** Whose symbols are printed on the buttons. */
export type PadStyle = 'xbox' | 'playstation' | 'nintendo';

const BUTTON_LABELS: Readonly<Record<PadStyle, readonly string[]>> = {
  xbox: ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'Back', 'Start', 'Left stick press', 'Right stick press'],
  playstation: ['Cross', 'Circle', 'Square', 'Triangle', 'L1', 'R1', 'L2', 'R2', 'Share', 'Options', 'L3', 'R3'],
  // Same places, other letters: button 0 is the lower one of the four on every pad.
  nintendo: ['B', 'A', 'Y', 'X', 'L', 'R', 'ZL', 'ZR', '-', '+', 'Left stick press', 'Right stick press'],
};
const SHARED_LABELS = ['D-pad up', 'D-pad down', 'D-pad left', 'D-pad right', 'Guide', 'Touchpad'];

export function padButtonLabel(button: number, style: PadStyle = 'xbox'): string {
  const own = BUTTON_LABELS[style];
  return own[button] ?? SHARED_LABELS[button - own.length] ?? `Button ${button}`;
}

/** Browsers put the maker's USB number into the id: 054c is Sony, 057e is Nintendo. */
export function padStyle(id: string): PadStyle {
  if (/\b054c\b/i.test(id)) return 'playstation';
  return /\b057e\b/i.test(id) ? 'nintendo' : 'xbox';
}

/** The id without its technical parts: "Xbox 360 Controller (XInput STANDARD GAMEPAD)" is "Xbox 360 Controller". */
export function padName(id: string): string {
  const name = id.replace(/^[0-9a-f]{4}-[0-9a-f]{4}-/i, '').replace(/\s*\([^()]*(Vendor|GAMEPAD)[^()]*\)\s*$/i, '');
  return name.trim() || 'Controller';
}

/** The button list, ready to draw, in the order of the key list. One line for steering. */
export function padRows(
  bindings: PadBindings = DEFAULT_PAD_BINDINGS,
  stick: PadSettings['steeringStick'] = 'left',
  style: PadStyle = 'xbox',
  /** For a device whose buttons are called something else. An empty name leaves the button out. */
  name: (button: number) => string = (button) => padButtonLabel(button, style),
  steer = stick === 'left' ? 'Left stick' : 'Right stick',
): ControlRow[] {
  const rows = PAD_ACTIONS.map((action): ControlRow => ({
    action,
    label: ACTION_LABELS[action],
    keys: bindings[action].map(name).filter((text) => text !== ''),
    group: rowGroup(action),
  }));
  rows.splice(PAD_ACTIONS.indexOf('brake') + 1, 0, { action: 'steer', label: 'Steer', keys: [steer], group: 'driving' });
  return rows;
}

// --- Kept between visits --------------------------------------------------------------

const STORAGE_KEY = 'night-pass.pad';

export interface PadChoices {
  settings: PadSettings;
  bindings: PadBindings;
}

export function loadPadChoices(target: Window): PadChoices {
  let saved: { settings?: object; buttons?: object } = {};
  try {
    saved = JSON.parse(target.localStorage.getItem(STORAGE_KEY) ?? '{}') ?? {};
  } catch {
    // Blocked or unreadable: start from the defaults.
  }
  let bindings = DEFAULT_PAD_BINDINGS;
  try {
    bindings = checkedPadBindings({ ...DEFAULT_PAD_BINDINGS, ...saved.buttons });
  } catch {
    // Damaged, or from a version with other actions.
  }
  return { settings: changedPadSettings(DEFAULT_PAD_SETTINGS, saved.settings ?? {}), bindings };
}

/** Only what differs from the defaults is stored, so that better defaults still reach the player. */
export function savePadChoices(target: Window, { settings, bindings }: PadChoices): void {
  const changed = PAD_SETTINGS.filter((info) => settings[info.key] !== info.default);
  const moved = PAD_ACTIONS.some((a) => String(bindings[a]) !== String(DEFAULT_PAD_BINDINGS[a]));
  try {
    target.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        settings: Object.fromEntries(changed.map((info) => [info.key, settings[info.key]])),
        buttons: moved ? bindings : undefined,
      }),
    );
  } catch {
    // Full or blocked: the choice still holds for this session.
  }
}
