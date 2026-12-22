/**
 * The "Controller" part of the pause screen. Which settings there are, what
 * they are called and how far they go comes from the input module's list.
 */
import { PAD_SETTINGS, type PadLevels, type PadSettingInfo } from '../input';
import { CharLine } from './chargen';
import { chars, el } from './dom';
import type { UiPad } from './pad';
import type { Row } from './settings';
import { buttonStop, percent, settingStop, type Stop } from './stops';

/** One of the controller's settings as a row of the pause screen. */
export function padRow(info: PadSettingInfo, pad: UiPad): Row {
  const { key: id, label } = info;
  if (info.kind === 'choice') {
    return {
      kind: 'choice',
      id,
      label,
      options: info.options,
      get: () => pad.getPadSettings()[info.key],
      set: (value) => pad.setPadSettings({ [id]: value }),
    };
  }
  const { min, max, step } = info;
  return {
    kind: 'level',
    id,
    label,
    min,
    max,
    step,
    get: () => pad.getPadSettings()[info.key],
    set(value) {
      pad.setPadSettings({ [id]: value });
      // The one setting that cannot be seen on the readout.
      if (id === 'vibration') pad.rumble({ low: 0.7, high: 0.4, ms: 180 });
    },
  };
}

/** Two thin lines: above what the controller reports, below what the car gets. */
function bar(centred: boolean) {
  const raw = el('i', 'np-raw');
  const out = el('i', 'np-out');
  const numbers = new CharLine();
  const text = (v: number) => percent(Math.abs(v)).padStart(4);
  return {
    element: el('div', centred ? 'np-bar np-centred' : 'np-bar', raw, out),
    numbers: numbers.element,
    show(level: PadLevels['steer']) {
      raw.style.transform = `scaleX(${level.raw})`;
      out.style.transform = `scaleX(${level.out})`;
      numbers.set([`${text(level.raw)} >`, 'dim'], text(level.out));
    },
  };
}

export interface ControllerSection {
  readonly element: HTMLElement;
  /** The rows the cursor can stand on: none while no controller is connected. */
  readonly stops: readonly Stop[];
  /** Longest label, in characters: the label column makes room for it. 0 without rows. */
  readonly labelLength: number;
  /** After a controller came or went. */
  rebuild(): void;
  show(levels: PadLevels): void;
}

export function createController(pad: UiPad): ControllerSection {
  const element = el('div', 'np-controller');
  const help = new CharLine();
  const steer = bar(true);
  const throttle = bar(false);
  const brake = bar(false);
  const live = el(
    'div',
    'np-live',
    ...([['Steering', steer], ['Throttle', throttle], ['Brake', brake]] as const).flatMap(([label, b]) => [
      chars([label, 'dim']),
      b.element,
      b.numbers,
    ]),
  );

  const reset = buttonStop('Reset controller', () => {
    pad.resetPadSettings();
    for (const s of stops) s.refresh?.();
  });
  const all = PAD_SETTINGS.map((info) => ({ info, stop: settingStop(padRow(info, pad)) }));
  for (const { info, stop } of all) stop.element.addEventListener('focusin', () => help.set([info.help, 'dim']));
  reset.element.addEventListener('focusin', () => help.set(['Puts these settings back as they were.', 'dim']));
  element.addEventListener('focusout', () => help.set(''));
  help.set('');

  let stops: Stop[] = [];
  let labelLength = 0;

  function rebuild(): void {
    const status = pad.getPad();
    stops = [];
    labelLength = 0;
    if (!status) {
      element.replaceChildren(chars(['No controller connected. Keys work too.', 'dim']));
      return;
    }
    if (!status.usable) {
      element.replaceChildren(
        chars(status.name),
        chars(['The browser does not know its buttons.', 'dim']),
        chars(['Keys work.', 'dim']),
      );
      return;
    }
    const shown = all.filter(({ info }) => info.key !== 'vibration' || status.vibration);
    labelLength = Math.max(...shown.map(({ info }) => info.label.length));
    stops = [...shown.map(({ stop }) => stop), reset];
    for (const s of stops) s.refresh?.();
    element.replaceChildren(chars(status.name), live, ...stops.map((s) => s.element), help.element);
  }
  rebuild();

  return {
    element,
    get stops() { return stops; },
    get labelLength() { return labelLength; },
    rebuild,
    show(levels) {
      steer.show(levels.steer);
      throttle.show(levels.throttle);
      brake.show(levels.brake);
    },
  };
}
