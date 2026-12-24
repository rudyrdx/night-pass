/**
 * The lobby's pages by controller and by arrow keys, moving like the pause screen: up and down go from one control to
 * the next, left and right change a value, one button presses, one goes back. A room code can be written without a
 * keyboard: pressed on the code, a table of its letters opens.
 */
import { createRepeat, dpadDirection, isPedal, menuButtons, newLevels, stickDirection, type Direction, type UiPad } from '../ui/pad';
import { CODE_ALPHABET, CODE_LENGTH } from './coordination';

/** Letters in a row of the table. */
export const ACROSS = 8;

/** Where the cursor lands in the table. Over an edge it comes back in on the other side. */
export function letterAt(at: number, direction: Direction): number {
  const rows = CODE_ALPHABET.length / ACROSS;
  const x = at % ACROSS, y = Math.floor(at / ACROSS);
  if (direction === 'left' || direction === 'right') return y * ACROSS + (x + (direction === 'left' ? ACROSS - 1 : 1)) % ACROSS;
  return ((y + (direction === 'up' ? rows - 1 : 1)) % rows) * ACROSS + x;
}

/** What somebody typed or pasted, as the service writes a code: "abcd-efgh " is ABCDEFGH. */
export const plainCode = (text: string): string => text.replace(/[\s-]/g, '').toUpperCase();
export const isCode = (text: string): boolean => text.length === CODE_LENGTH && [...text].every(c => CODE_ALPHABET.includes(c));

const CONTROLS = 'select, button, input, a[href]';
type Control = HTMLSelectElement | HTMLButtonElement | HTMLInputElement | HTMLAnchorElement;

export interface Page {
  /** What is open now, or null while driving. */
  open(): HTMLElement | null;
  /** The control to begin with when none has the cursor. */
  first(): HTMLElement;
  /** One step back. */
  back(): void;
  /** The field for the room code, the box for the table of letters, and where the cursor goes when the code is complete. */
  code: HTMLInputElement;
  letters: HTMLElement;
  join: HTMLElement;
}

export function remote(page: Page, pad: UiPad | null) {
  const { code, letters } = page;
  const table = [...CODE_ALPHABET].map((letter) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = letter;
    b.tabIndex = -1;
    b.onclick = () => {
      code.value = plainCode(code.value).slice(0, CODE_LENGTH - 1) + letter;
      if (code.value.length === CODE_LENGTH) shut(page.join);
    };
    return b;
  });
  const hint = document.createElement('p');
  letters.append(hint, ...table);
  letters.hidden = true;

  const names = () => {
    const { accept, back } = menuButtons(pad?.getPad()?.style);
    return { accept: pad?.padButtonName(accept) ?? '', back: pad?.padButtonName(back) ?? '' };
  };

  function openLetters() {
    const text = plainCode(code.value);
    code.value = text.length < CODE_LENGTH ? text : ''; // A complete one is there to be replaced.
    hint.textContent = `${names().accept} writes, ${names().back} deletes`;
    letters.hidden = false;
    letters.scrollIntoView({ block: 'nearest' }); // All four rows, not only the one with the cursor.
    table[0]!.focus({ preventScroll: true });
  }
  function shut(then: HTMLElement) {
    letters.hidden = true;
    then.focus();
  }

  const current = () => document.activeElement as Control | null;
  const stops = () => [...page.open()?.querySelectorAll<Control>(CONTROLS) ?? []]
    .filter(c => !c.hasAttribute('disabled') && !letters.contains(c) && c.offsetParent !== null);

  function change(select: HTMLSelectElement, to: number) {
    if (to < 0 || to >= select.options.length || to === select.selectedIndex) return;
    select.selectedIndex = to;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function go(direction: Direction) {
    const at = current();
    if (!letters.hidden) {
      const i = table.indexOf(at as HTMLButtonElement);
      table[i < 0 ? 0 : letterAt(i, direction)]!.focus();
      return;
    }
    const list = stops();
    const i = at ? list.indexOf(at) : -1;
    if (i < 0) page.first().focus();
    else if (direction === 'up' || direction === 'down') list[(i + (direction === 'up' ? -1 : 1) + list.length) % list.length]!.focus();
    else if (at instanceof HTMLSelectElement) change(at, at.selectedIndex + (direction === 'left' ? -1 : 1));
  }

  function accept() {
    const at = current();
    if (!at || !page.open()?.contains(at)) page.first().focus(); // The first press only shows where the cursor is.
    else if (at === code) openLetters();
    else if (at instanceof HTMLSelectElement) change(at, (at.selectedIndex + 1) % at.options.length);
    else if (!(at instanceof HTMLInputElement)) at.click();
  }

  function back() {
    if (letters.hidden) return page.back();
    const text = plainCode(code.value);
    if (text) code.value = text.slice(0, -1);
    else shut(code);
  }

  pad?.onPadButton((button) => {
    if (!page.open()) return false;
    const bindings = pad.getPadBindings();
    if (isPedal(bindings, button)) return false; // Drives nothing in here, and may stay down until the car is back.
    const buttons = menuButtons(pad.getPad()?.style);
    if (button === buttons.accept) accept();
    else if (button === buttons.back) back();
    else if (bindings.pause.includes(button)) page.back();
    return true; // The directions are followed in `frame`, because they repeat while held.
  });

  const levels = newLevels();
  let repeat = createRepeat();
  return {
    names,
    /** Every frame, after the input module has looked at the controller. */
    frame(now: number) {
      if (!pad || !page.open()) {
        repeat = createRepeat();
        return;
      }
      if (!document.hasFocus() || !pad.readPadLevels(levels)) return;
      const step = repeat(dpadDirection(pad) ?? stickDirection(levels), now);
      if (step) go(step);
    },
    /** True when an arrow key was used. A text field and an open list keep theirs. */
    key(e: KeyboardEvent): boolean {
      const direction = /^Arrow(Up|Down|Left|Right)$/.exec(e.code)?.[1]?.toLowerCase() as Direction | undefined;
      if (!direction || e.altKey || e.ctrlKey || e.metaKey || !page.open()) return false;
      const at = current();
      if (at instanceof HTMLInputElement && (direction === 'left' || direction === 'right')) return false;
      if (at instanceof HTMLSelectElement && isOpen(at)) return false;
      go(direction);
      return true;
    },
    /** The page is about to change. */
    shut: () => { letters.hidden = true; },
  };
}

function isOpen(select: HTMLSelectElement): boolean {
  try {
    return select.matches(':open');
  } catch {
    return false; // An older browser cannot say so.
  }
}
