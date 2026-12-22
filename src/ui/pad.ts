/**
 * The controller, as the interface sees it: a remote for the menus. Settings,
 * names, buttons, values and storage belong to the input module.
 */
import { HELD_ACTIONS, PAD_BUTTON, type Input, type PadBindings, type PadLevels, type PadStatus } from '../input';

/** The part of the input module that deals with controllers. */
export type UiPad = Pick<
  Input,
  | 'getPad'
  | 'onPadChange'
  | 'onPadButton'
  | 'getPadSettings'
  | 'setPadSettings'
  | 'resetPadSettings'
  | 'getPadBindings'
  | 'readPadLevels'
  | 'rumble'
>;

/** The same object, if it knows about controllers at all. */
export function padOf(input: object | undefined): UiPad | null {
  return input && 'getPad' in input && 'readPadLevels' in input ? (input as UiPad) : null;
}

// --- Buttons ------------------------------------------------------------------

/** Nintendo pads confirm with the right-hand button, all others with the lower one. */
export function menuButtons(style: PadStatus['style'] | undefined): { accept: number; back: number } {
  return style === 'nintendo'
    ? { accept: PAD_BUTTON.b, back: PAD_BUTTON.a }
    : { accept: PAD_BUTTON.a, back: PAD_BUTTON.b };
}

/** Whether the button drives the car for as long as it is held. */
export const drives = (bindings: PadBindings, button: number): boolean =>
  HELD_ACTIONS.some((a) => a !== 'steerLeft' && a !== 'steerRight' && bindings[a].includes(button));

/** Whether the button is one of the two pedals. */
export const isPedal = (bindings: PadBindings, button: number): boolean =>
  bindings.throttle.includes(button) || bindings.brake.includes(button);

// --- Directions ------------------------------------------------------------------

export type Direction = 'up' | 'down' | 'left' | 'right';

export const newLevels = (): PadLevels => ({
  steer: { raw: 0, out: 0 },
  throttle: { raw: 0, out: 0 },
  brake: { raw: 0, out: 0 },
  stickX: 0,
  stickY: 0,
});

const PUSHED = 0.6;
/** Where the stick points. Leaning is not enough: rolling it round while trying the steering must not move the cursor. */
export function stickDirection({ stickX: x, stickY: y }: Pick<PadLevels, 'stickX' | 'stickY'>): Direction | null {
  if (Math.abs(y) >= PUSHED && Math.abs(y) > 2 * Math.abs(x)) return y < 0 ? 'up' : 'down';
  if (Math.abs(x) >= PUSHED && Math.abs(x) > 2 * Math.abs(y)) return x < 0 ? 'left' : 'right';
  return null;
}

const DPAD = [
  [PAD_BUTTON.up, 'up'],
  [PAD_BUTTON.down, 'down'],
  [PAD_BUTTON.left, 'left'],
  [PAD_BUTTON.right, 'right'],
] as const;
/** The side of the d-pad that is held. Asked of the browser, because the input module tells presses but not releases. */
export function dpadDirection(gamepads: readonly (Gamepad | null)[] = navigator.getGamepads()): Direction | null {
  const gamepad = gamepads.find((g) => g?.connected && g.mapping === 'standard');
  return DPAD.find(([button]) => gamepad?.buttons[button]?.pressed)?.[1] ?? null;
}

/** Milliseconds before a held direction repeats, and between repeats. */
const FIRST = 400;
const NEXT = 80;

/**
 * Turns "is held" into single steps: one at once, then a steady run. Whatever
 * is held when the panel opens does nothing until it has been let go.
 */
export function createRepeat(): (held: Direction | null, now: number) => Direction | null {
  let last: Direction | null | undefined;
  let due = 0;
  return (held, now) => {
    if (last === undefined && held) return null;
    if (held !== last) {
      last = held;
      due = now + FIRST;
      return held;
    }
    if (!held || now < due) return null;
    due = now + NEXT;
    return held;
  };
}
