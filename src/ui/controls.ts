/** Key and button lists, made from the input module's tables and labels so that they cannot disagree with it. */
import {
  ACTION_LABELS,
  BOUND_ACTIONS,
  HELD_ACTIONS,
  keyLabel,
  SHIFT_ACTIONS,
  type Bindings,
  type BoundAction,
  type ControlRow,
  type ShiftAction,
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

/** What a key does on a map where it does something else than usual. Null: nothing, so it is not listed. */
export type Names = Partial<Record<BoundAction, string | null>>;

/** On a practice map there are no laps: the two keys that go back go to a mark of the player's own. */
export const PRACTICE_NAMES: Names = { restartLap: 'Back to the mark', respawn: 'Mark this place', toggleGhost: null };

/** Every action that has a key: its keys and its name, in the input module's order. */
export function allControls(table: Bindings, names: Names = {}): Control[] {
  return BOUND_ACTIONS.filter((a) => table[a].length > 0 && names[a] !== null).map((a) => ({
    keys: table[a].map((code) => keyLabel(code, layout)).join(' / '),
    action: names[a] ?? ACTION_LABELS[a],
  }));
}

/** Keys whose usual meaning has changed are worth learning before the start. */
const renamed = (names: Names): BoundAction[] => (['respawn', 'restartLap'] as const).filter((a) => names[a]);

/** Whoever changes gear needs the keys for it before the start. */
const shifting = (manual: boolean): readonly BoundAction[] => (manual ? SHIFT_ACTIONS : []);

/** The keys that move the car, and the one that leads to the rest. Main key only. */
export function drivingControls(table: Bindings, names: Names = {}, manual = false): Control[] {
  return [...HELD_ACTIONS, ...shifting(manual), ...renamed(names), 'pause' as const]
    .filter((a) => table[a].length > 0)
    .map((a) => ({ keys: keyLabel(table[a][0]!, layout), action: names[a] ?? ACTION_LABELS[a] }));
}

/** The same two lists for the controller. */
export function padControls(rows: readonly ControlRow[], only: 'all' | 'driving', names: Names = {}, manual = false): Control[] {
  const basic = [...HELD_ACTIONS, 'steer', ...shifting(manual), ...renamed(names), 'pause'];
  const own = (r: ControlRow) => (r.action === 'steer' ? undefined : names[r.action]);
  return rows
    .filter((r) => r.keys.length > 0 && own(r) !== null && (only === 'all' || basic.includes(r.action)))
    .map((r) => ({ keys: only === 'all' ? r.keys.join(' / ') : r.keys[0]!, action: own(r) ?? r.label }));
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
  /** The keys or buttons that change gear, empty where there is none. */
  shifts(): { up: string; down: string };
  /** The key or button that leaves a panel. */
  back(): string;
  /** The controller's button that shows the demo instead of starting. Empty when it has none. */
  watch(): string;
}

export function createHints(
  bindings: () => Bindings,
  pad: UiPad | null,
  inUse: () => boolean,
  names: Names = {},
  /** The player changes gear: the short list says how. */
  manual: () => boolean = () => false,
): Hints {
  const buttons = (only: 'all' | 'driving') => padControls(pad!.padRows(), only, names, manual());
  const main = (action: ShiftAction): string => {
    if (inUse() && pad) return pad.padRows().find((r) => r.action === action)?.keys[0] ?? '';
    const code = bindings()[action][0];
    return code === undefined ? '' : keyLabel(code, layout);
  };
  return {
    get pad() { return inUse(); },
    driving: () => (inUse() ? buttons('driving') : drivingControls(bindings(), names, manual())),
    all: (device = inUse() ? 'pad' : 'keys') => (device === 'pad' && pad ? buttons('all') : allControls(bindings(), names)),
    shifts: () => ({ up: main('shiftUp'), down: main('shiftDown') }),
    back() {
      return (inUse() && pad?.padButtonName(menuButtons(pad.getPad()?.style).back)) || 'Esc';
    },
    watch: () => pad?.padButtonName(WATCH_BUTTON) ?? '',
  };
}
