/**
 * Which key does what. Keys are physical positions (`KeyboardEvent.code`), so
 * `KeyW` is the key above `S` on every layout, whatever letter is printed on it.
 */

/** Driving: true for as long as the key is held. The horn is held too, but drives nothing; see `Input.held`. */
export const HELD_ACTIONS = ['throttle', 'brake', 'steerLeft', 'steerRight', 'handbrake'] as const;
/** One `Controls` edge per press. */
export const SHIFT_ACTIONS = ['shiftUp', 'shiftDown'] as const;
/** One `InputEvent` per press. */
export const EVENT_ACTIONS = [
  'pause',
  'restartLap',
  'respawn',
  'camera',
  'toggleGhost',
  'toggleHighBeam',
  'toggleMusic',
  'nextTrack',
  'toggleOverlay',
] as const;

export type HeldAction = (typeof HELD_ACTIONS)[number];
export type ShiftAction = (typeof SHIFT_ACTIONS)[number];
export type EventAction = (typeof EVENT_ACTIONS)[number];
/** Everything a key can be bound to. */
export type BoundAction = HeldAction | ShiftAction | 'horn' | EventAction;

/** Every action, in the order the start screen should list them. */
export const BOUND_ACTIONS: readonly BoundAction[] = [
  ...HELD_ACTIONS,
  ...SHIFT_ACTIONS,
  'horn',
  ...EVENT_ACTIONS,
];

/** The keys of each action, main key first. An empty list leaves the action without a key. */
export type Bindings = Readonly<Record<BoundAction, readonly string[]>>;

/**
 * No default is a modifier key. Right Ctrl held for a downshift would turn the
 * throttle into Ctrl+W, which closes the page and cannot be prevented.
 */
export const DEFAULT_BINDINGS: Bindings = {
  throttle: ['KeyW', 'ArrowUp'],
  brake: ['KeyS', 'ArrowDown'],
  steerLeft: ['KeyA', 'ArrowLeft'],
  steerRight: ['KeyD', 'ArrowRight'],
  handbrake: ['Space'],
  shiftUp: ['KeyE', 'Period'],
  shiftDown: ['KeyQ', 'Comma'],
  horn: ['KeyB'],
  // Two keys, because Chrome keeps Escape for itself while in full screen.
  pause: ['Escape', 'KeyP'],
  restartLap: ['Backspace'],
  respawn: ['Enter'],
  camera: ['KeyC'],
  toggleGhost: ['KeyG'],
  toggleHighBeam: ['KeyL'],
  toggleMusic: ['KeyM'],
  nextTrack: ['KeyN'],
  toggleOverlay: ['KeyH'],
};

export const ACTION_LABELS: Readonly<Record<BoundAction, string>> = {
  throttle: 'Throttle',
  brake: 'Brake',
  steerLeft: 'Steer left',
  steerRight: 'Steer right',
  handbrake: 'Handbrake',
  shiftUp: 'Shift up',
  shiftDown: 'Shift down',
  horn: 'Horn',
  pause: 'Pause',
  restartLap: 'Restart lap',
  respawn: 'Back to the last split',
  camera: 'Next camera',
  toggleGhost: 'Ghost on/off',
  toggleHighBeam: 'High beam',
  toggleMusic: 'Music on/off',
  nextTrack: 'Next track',
  toggleOverlay: 'Overlay on/off',
};

const KEY_LABELS: Readonly<Record<string, string>> = {
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  ShiftLeft: 'Left Shift',
  ShiftRight: 'Right Shift',
  Escape: 'Esc',
  Comma: ',',
  Period: '.',
  Slash: '/',
};

/**
 * What to print for a key. Without `layout` letters are those of a US keyboard;
 * pass the result of `navigator.keyboard.getLayoutMap()` to get the letters
 * that are on the player's own keys.
 */
export function keyLabel(code: string, layout?: { get(code: string): string | undefined }): string {
  return (
    layout?.get(code)?.toUpperCase() ?? KEY_LABELS[code] ?? code.replace(/^(Key|Digit)(?=.$)/, '')
  );
}

/** One line of the key list, or of the button list, on the start screen. */
export interface ControlRow {
  /** 'steer' is the one line a controller has for its stick. */
  action: BoundAction | 'steer';
  /** What it does, in words. */
  label: string;
  /** What is printed on its keys or buttons, main one first. */
  keys: string[];
  group: 'driving' | 'other';
}
export type KeyRow = ControlRow;

export function rowGroup(action: BoundAction): ControlRow['group'] {
  return ([...HELD_ACTIONS, ...SHIFT_ACTIONS] as BoundAction[]).includes(action) ? 'driving' : 'other';
}

/** The key list, ready to draw. `layout` as for `keyLabel`. */
export function keyRows(
  bindings: Bindings = DEFAULT_BINDINGS,
  layout?: Parameters<typeof keyLabel>[1],
): KeyRow[] {
  return BOUND_ACTIONS.map((action) => ({
    action,
    label: ACTION_LABELS[action],
    keys: bindings[action].map((code) => keyLabel(code, layout)),
    group: rowGroup(action),
  }));
}

/** A frozen copy of `bindings`. Throws if the table could not work. */
export function checkedBindings(bindings: Bindings): Bindings {
  const owner = new Map<string, BoundAction>();
  const copy = {} as Record<BoundAction, readonly string[]>;
  for (const action of BOUND_ACTIONS) {
    for (const code of bindings[action]) {
      const other = owner.get(code);
      if (other) throw new Error(`Key ${code} is bound to both ${other} and ${action}`);
      if (/^(Control|Alt|Meta)/.test(code)) {
        throw new Error(`Key ${code} belongs to the browser and cannot be bound to ${action}`);
      }
      owner.set(code, action);
    }
    copy[action] = Object.freeze([...bindings[action]]);
  }
  return Object.freeze(copy);
}
