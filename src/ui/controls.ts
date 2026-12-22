/** Key and button lists, made from the input module's tables and labels so that they cannot disagree with it. */
import {
  ACTION_LABELS,
  BOUND_ACTIONS,
  HELD_ACTIONS,
  keyLabel,
  type Bindings,
  type BoundAction,
  type ControlRow,
} from '../input';
import { chars } from './dom';
import { WATCH_BUTTON, menuButtons, type UiPad } from './pad';

/** What to press, and what it does. */
export interface Control {
  keys: string;
  action: string;
}

type Layout = { get(code: string): string | undefined };
let layout: Layout | undefined;
/** The letters printed on this keyboard, where the browser can tell. */
export const layoutReady: Promise<void> = (async () => {
  try {
    const { keyboard } = navigator as { keyboard?: { getLayoutMap?(): Promise<Layout> } };
    layout = await keyboard?.getLayoutMap?.();
  } catch {
    // Not allowed or not known: US letters.
  }
})();

export const bound = (table: Bindings, code: string, ...actions: readonly BoundAction[]): boolean =>
  actions.some((a) => table[a].includes(code));

/** Every action that has a key: its keys and its name, in the input module's order. */
export function allControls(table: Bindings): Control[] {
  return BOUND_ACTIONS.filter((a) => table[a].length > 0).map((a) => ({
    keys: table[a].map((code) => keyLabel(code, layout)).join(' / '),
    action: ACTION_LABELS[a],
  }));
}

/** The keys that move the car, and the one that leads to the rest. Main key only. */
export function drivingControls(table: Bindings): Control[] {
  return [...HELD_ACTIONS, 'pause' as const]
    .filter((a) => table[a].length > 0)
    .map((a) => ({ keys: keyLabel(table[a][0]!, layout), action: ACTION_LABELS[a] }));
}

/** The same two lists for the controller. */
export function padControls(rows: readonly ControlRow[], only: 'all' | 'driving'): Control[] {
  const basic = [...HELD_ACTIONS, 'steer', 'pause'];
  return rows
    .filter((r) => r.keys.length > 0 && (only === 'all' || basic.includes(r.action)))
    .map((r) => ({ keys: only === 'all' ? r.keys.join(' / ') : r.keys[0]!, action: r.label }));
}

/** The list as camera text, in two columns. */
export function controlLines(list: readonly Control[]): HTMLElement[] {
  const width = Math.max(0, ...list.map((c) => c.keys.length)) + 2;
  return list.map((c) => chars(c.keys.padEnd(width), [c.action, 'dim']));
}

/** What the interface tells the player to press: the buttons or the keys, whichever they are using. */
export interface Hints {
  /** The controller is the device in use. */
  readonly pad: boolean;
  driving(): Control[];
  all(device?: 'pad' | 'keys'): Control[];
  /** The key or button that leaves a panel. */
  back(): string;
  /** The controller's button that shows the demo instead of starting. Empty when it has none. */
  watch(): string;
}

export function createHints(bindings: () => Bindings, pad: UiPad | null, inUse: () => boolean): Hints {
  const buttons = (only: 'all' | 'driving') => padControls(pad!.padRows(), only);
  return {
    get pad() { return inUse(); },
    driving: () => (inUse() ? buttons('driving') : drivingControls(bindings())),
    all: (device = inUse() ? 'pad' : 'keys') => (device === 'pad' && pad ? buttons('all') : allControls(bindings())),
    back() {
      return (inUse() && pad?.padButtonName(menuButtons(pad.getPad()?.style).back)) || 'Esc';
    },
    watch: () => pad?.padButtonName(WATCH_BUTTON) ?? '',
  };
}
