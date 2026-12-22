/**
 * Setting up a controller the browser does not know: an offer, then one prompt
 * at a time. The input module does the learning; this only shows how far it is.
 * Everything can be done on the controller itself, and Space skips.
 */
import type { PadSetupStatus } from '../input';
import { CharLine } from './chargen';
import { chars, el } from './dom';
import type { UiPad } from './pad';
import { buttonStop } from './stops';

export interface SetupPanel {
  readonly element: HTMLElement;
  /** Ask first, or begin at once. */
  open(ask: boolean): void;
  close(): void;
  /** Any button of the controller. */
  press(): void;
  skip(): void;
  go(direction: 'up' | 'down'): void;
  /** Every frame while it is open. */
  update(): void;
}

/** The press that brought the offer up must not answer it. */
const ANSWER_AFTER_MS = 400;

export function createSetup(pad: UiPad, done: () => void): SetupPanel {
  const name = new CharLine();
  const step = new CharLine();
  const prompt = new CharLine(2.5);
  const note = new CharLine();
  const moved = el('i', 'np-out');
  const bar = el('div', 'np-bar', moved);
  const learned = el('div', 'np-learned');
  let asking = false;
  let openedAt = 0;

  const skip = () => {
    if (asking) return done();
    pad.skipPadSetupStep();
    update();
  };
  const next = buttonStop(() => (asking ? 'Not now     Space' : 'Skip this   Space'), skip);
  const cancel = buttonStop('Cancel      Esc', done);
  const element = el(
    'section',
    'np-panel np-setup',
    name.element,
    step.element,
    el('div', 'np-prompt', prompt.element),
    bar,
    note.element,
    el('div', '', next.element, cancel.element),
    learned,
  );
  element.setAttribute('role', 'dialog');
  element.setAttribute('aria-modal', 'true');
  element.setAttribute('aria-label', 'Controller set-up');
  element.hidden = true;

  let listed = '';
  function list(rows: PadSetupStatus['learned']): void {
    const text = JSON.stringify(rows);
    if (text === listed) return;
    listed = text;
    learned.replaceChildren(...rows.map(({ label, source }) => chars([label.padEnd(12), 'dim'], source)));
  }

  function update(): void {
    if (asking || element.hidden) return;
    const status = pad.getPadSetup();
    if (!status) return done(); // The last step is done, or the controller has gone.
    step.set([`Set-up ${status.step} of ${status.steps}`, 'dim']);
    prompt.set(status.release ? status.prompt : [status.prompt, 'amber']);
    moved.style.transform = `scaleX(${status.moved})`;
    note.set([status.note, 'dim']);
    list(status.learned);
  }

  function begin(): void {
    asking = false;
    bar.hidden = false;
    cancel.element.hidden = false;
    next.refresh!();
    if (!pad.startPadSetup()) return done();
    update();
  }

  return {
    element,
    open(ask) {
      openedAt = performance.now();
      asking = ask;
      name.set(pad.getPad()?.name ?? '');
      list([]);
      element.hidden = false;
      if (ask) {
        step.set(['The browser does not know its layout. We have guessed one.', 'dim']);
        prompt.set('Press ', ['any button on it', 'amber'], ' to set it up');
        note.set(['Takes a minute. Later: pause, Controller.', 'dim']);
        bar.hidden = true;
        cancel.element.hidden = true;
        next.refresh!();
      } else begin();
      next.focus();
    },
    close() {
      element.hidden = true;
      asking = false;
      pad.cancelPadSetup();
      if (element.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
    },
    press() {
      if (asking && performance.now() - openedAt > ANSWER_AFTER_MS) begin();
    },
    skip,
    go(direction) {
      if (!asking) (direction === 'down' ? cancel : next).focus();
    },
    update,
  };
}
