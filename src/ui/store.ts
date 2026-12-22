/** The player's own choices, kept for next time. Only what was changed is stored. */
import type { UiOptions } from './ports';

const KEY = 'nightpass.ui.v1';

export interface Store {
  get(name: string): unknown;
  set(name: string, value: unknown): void;
}

export function createStore(given: UiOptions['storage']): Store {
  let storage = given ?? null;
  let values: Record<string, unknown> = {};
  try {
    if (given === undefined) storage = window.localStorage; // Throws where the browser blocks it.
    const parsed: unknown = JSON.parse(storage?.getItem(KEY) ?? '{}');
    if (parsed && typeof parsed === 'object') values = parsed as Record<string, unknown>;
  } catch {
    // Blocked or unreadable: start from the defaults.
  }
  return {
    get: (name) => values[name],
    set(name, value) {
      values[name] = value;
      try {
        storage?.setItem(KEY, JSON.stringify(values));
      } catch {
        // Full or blocked: the choice still holds for this session.
      }
    },
  };
}
