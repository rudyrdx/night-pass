/** The rows of the pause screen that the cursor can stand on. Each holds a real form element. */
import { CharLine } from './chargen';
import { button, chars, el } from './dom';
import type { Row } from './settings';

export interface Stop {
  readonly element: HTMLElement;
  focus(): void;
  /** Left (-1) or right (+1). */
  nudge?(direction: number): void;
  refresh?(): void;
}

export const percent = (v: number): string => Math.round(v * 100) + '%';

/** Where one press of left or right lands: whole steps, also when starting between two. */
export function stepped(value: number, direction: number, min: number, max: number, step: number): number {
  const at = (value - min) / step;
  const next = direction > 0 ? Math.floor(at + 1e-6) + 1 : Math.ceil(at - 1e-6) - 1;
  return Math.min(max, Math.max(min, Math.round((min + next * step) * 1e4) / 1e4));
}

const row = (...children: Node[]): HTMLElement => {
  const cursor = chars('>');
  cursor.classList.add('np-cursor');
  cursor.setAttribute('aria-hidden', 'true');
  return el('div', 'np-row', cursor, ...children);
};

function levelStop(setting: Row & { kind: 'level' }): Stop {
  const { min = 0, max = 1, step = 0.05, fine = step, format = percent } = setting;
  const input = el('input');
  input.type = 'range';
  input.min = String(min);
  input.max = String(max);
  input.step = String(fine);
  input.setAttribute('aria-label', setting.label);
  const value = new CharLine();
  const refresh = () => {
    const v = setting.get();
    input.value = String(v);
    input.setAttribute('aria-valuetext', format(v));
    input.style.setProperty('--fill', percent((v - min) / (max - min)));
    value.set(format(v).padStart(4));
  };
  input.addEventListener('input', () => {
    setting.set(Number(input.value));
    refresh();
  });
  const element = row(chars(setting.label), input, value.element);
  if (format(max).length > 4) element.classList.add('np-longer'); // More than "100%".
  return {
    element,
    focus: () => input.focus(),
    nudge(direction) {
      setting.set(stepped(setting.get(), direction, min, max, step));
      refresh();
    },
    refresh,
  };
}

function switchStop(setting: Row & { kind: 'switch' }): Stop {
  const value = new CharLine();
  const set = (on: boolean) => {
    if (on !== setting.get()) setting.set(on);
    refresh();
  };
  const b = button(setting.label, () => set(!setting.get()), value.element);
  b.setAttribute('role', 'switch');
  const refresh = () => {
    const on = setting.get();
    b.setAttribute('aria-checked', String(on));
    value.set(on ? 'On' : 'Off');
  };
  return {
    element: row(chars(setting.label), b),
    focus: () => b.focus(),
    nudge: (direction) => set(direction > 0),
    refresh,
  };
}

function choiceStop(setting: Row & { kind: 'choice' }): Stop {
  const value = new CharLine();
  const at = () => setting.options.findIndex((o) => o.value === setting.get());
  const go = (index: number) => {
    const next = setting.options[index];
    if (next && next.value !== setting.get()) setting.set(next.value);
    refresh();
  };
  // The button goes round; left and right stop at the ends, like a slider.
  const b = button(setting.label, () => go((at() + 1) % setting.options.length), value.element);
  const refresh = () => {
    const text = setting.options[at()]?.label ?? '';
    b.setAttribute('aria-label', `${setting.label}: ${text}`);
    value.set(text);
  };
  return {
    element: row(chars(setting.label), b),
    focus: () => b.focus(),
    nudge: (direction) => go(Math.min(setting.options.length - 1, Math.max(0, at() + direction))),
    refresh,
  };
}

export function settingStop(setting: Row): Stop {
  if (setting.kind === 'level') return levelStop(setting);
  return setting.kind === 'switch' ? switchStop(setting) : choiceStop(setting);
}

/** `label` may be a function: it is asked again at every refresh. */
export function buttonStop(label: string | (() => string), action: () => void): Stop {
  const text = typeof label === 'string' ? () => label : label;
  const line = new CharLine();
  const b = button(text(), action, line.element);
  const refresh = () => {
    line.set(text());
    b.setAttribute('aria-label', text());
  };
  refresh();
  return { element: row(b), focus: () => b.focus(), refresh };
}
