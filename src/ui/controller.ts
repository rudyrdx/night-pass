/**
 * The "Controller" part of the pause screen. Which settings there are, what
 * they are called and how far they go comes from the input module's list.
 */
import { PAD_SETTINGS, type PadKind, type PadLevels, type PadSettingInfo, type PadStatus } from '../input';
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
  /** The rows the cursor can stand on. */
  readonly stops: readonly Stop[];
  /** Longest label, in characters: the label column makes room for it. 0 without a controller. */
  readonly labelLength: number;
  /** After a controller came or went. */
  rebuild(): void;
  show(levels: PadLevels): void;
}

const LAYOUT_TEXT: Readonly<Record<PadStatus['layout'], string>> = {
  standard: 'Standard layout',
  guessed: 'Guessed layout',
  player: 'Set up by you',
};

/** What a player can copy into a report: the devices exactly as the browser describes them. */
function createReadout(pad: UiPad) {
  const text = el('pre', 'np-seen');
  const box = el('div', 'np-readout', chars(['What the browser sees', 'dim']), text);
  box.tabIndex = -1; // Marking the text must not take it off the screen.
  let label = 'Copy for feedback';
  const refresh = () => {
    const now = pad.describePads();
    const selection = getSelection();
    // The axes never hold still: leave the text alone while somebody is marking it.
    if (now !== text.textContent && !(selection?.type === 'Range' && selection.containsNode(text, true))) text.textContent = now;
  };
  const show = (said: string) => {
    label = said;
    copy.refresh!();
    window.setTimeout(() => {
      label = 'Copy for feedback';
      copy.refresh!();
    }, 2500);
  };
  const copy = buttonStop(() => label, () => {
    // Refused from a controller, or without https: the text is there to be marked by hand.
    void (navigator.clipboard?.writeText(pad.describePads()) ?? Promise.reject()).then(
      () => show('Copied'),
      () => show('Not allowed: mark it below'),
    );
  });
  refresh();
  const stop: Stop = {
    ...copy,
    refresh() {
      copy.refresh!();
      refresh();
      // With a controller it takes room from other rows, so it goes when the cursor is on one of them.
      const at = document.activeElement;
      if (at && at !== document.body && !box.contains(at) && !copy.element.contains(at)) box.hidden = pad.getPad() !== null;
    },
  };
  copy.element.addEventListener('focusin', () => (box.hidden = false));
  return { stop, box };
}

export function createController(pad: UiPad, setUp: () => void): ControllerSection {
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
  const setUpStop = buttonStop('Set up controls', setUp);
  const forget = buttonStop('Forget the set-up', () => pad.forgetPadSetup());
  const kind = settingStop({
    kind: 'choice',
    id: 'padKind',
    label: 'This is a',
    options: [{ value: 'pad', label: 'Controller' }, { value: 'wheel', label: 'Steering wheel' }],
    get: () => pad.getPad()?.kind ?? 'pad',
    set: (value) => pad.setPadKind(value as PadKind),
  });
  const readout = createReadout(pad);
  for (const [stop, text] of [
    [setUpStop, 'Asks for one movement at a time and learns it.'],
    [forget, 'Goes back to how it was before the set-up.'],
    [kind, 'A wheel steers evenly, a stick finely around the middle.'],
  ] as const) stop.element.addEventListener('focusin', () => help.set([text, 'dim']));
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
      stops = [readout.stop];
      readout.stop.refresh!();
      readout.box.hidden = false;
      element.replaceChildren(
        chars('Press any button on your controller'),
        chars(['Browsers hide it until then. Keys work too.', 'dim']),
        chars(['Still nothing? Check that your system lists it.', 'dim']),
        readout.stop.element,
        readout.box,
      );
      return;
    }
    const { layout } = status;
    const shown = all.filter(({ info }) =>
      (!info.only || info.only === status.kind) &&
      (info.key !== 'vibration' || status.vibration) &&
      (info.key !== 'steeringStick' || layout !== 'player'));
    labelLength = Math.max(...shown.map(({ info }) => info.label.length));
    stops = [
      setUpStop,
      ...(layout === 'player' ? [forget] : []),
      ...(layout !== 'standard' || status.kind === 'wheel' ? [kind] : []),
      ...shown.map(({ stop }) => stop),
      reset,
      readout.stop,
    ];
    for (const s of stops) s.refresh?.();
    readout.box.hidden = !readout.stop.element.contains(document.activeElement);
    element.replaceChildren(
      chars(`${status.name}  `, [LAYOUT_TEXT[layout], 'dim']),
      live,
      ...stops.map((s) => s.element),
      readout.box,
      help.element,
    );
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
