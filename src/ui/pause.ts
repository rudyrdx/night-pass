/**
 * The pause screen: the camera's own menu page. Up and down move the cursor,
 * left and right change a value, Enter or Space flips a switch. Every setting
 * is a real form element, so Tab, the mouse and screen readers work as well.
 * A controller moves the same cursor.
 */
import type { DriveMode } from '../core/types';
import type { LapResult } from '../game/api';
import { driveOf, POWER } from '../game/car';
import type { PadLevels } from '../input';
import { CharLine, EMPTY, FULL, type Run } from './chargen';
import { createController } from './controller';
import { controlLines, type Hints } from './controls';
import { chars, el } from './dom';
import { clock, horsepower, points } from './format';
import { DRIVE_NAMES } from './modes';
import type { Direction, UiPad } from './pad';
import type { UiGame, UiOptions } from './ports';
import type { Row } from './settings';
import { buttonStop, settingStop, type Stop } from './stops';
import { targetRows } from './targets';

/** Laps listed, of each drive mode. */
const LAPS_KEPT = 5;
const NO_TIME = '-:--.--';

export interface PausePanel {
  readonly element: HTMLElement;
  open(): void;
  close(): void;
  /** Move the cursor, or change the value it stands on. */
  go(direction: Direction): void;
  /** Press what the cursor stands on. */
  accept(): void;
  /** Whether the cursor stands on one of the controller's settings. */
  readonly onController: boolean;
  /** Move the controller's readout. */
  show(levels: PadLevels): void;
  /** After a controller came or went. */
  rebuild(): void;
  /** After the player changed between keys and controller. */
  refreshHints(): void;
  /** Keep a finished lap for the list. */
  lap(result: LapResult): void;
}

export interface PauseOptions {
  game: UiGame;
  music: UiOptions['music'];
  demo?: UiOptions['demo'];
  rows: Row[];
  hints: Hints;
  pad: UiPad | null;
  /** Start the guided set-up of the controller. */
  setUpPad(): void;
  resume(): void;
  credits(): void;
  lobby?: UiOptions['lobby'];
  feedbackUrl?: string;
}

export function createPause(opts: PauseOptions): PausePanel {
  const { game, music, hints } = opts;
  const laps: LapResult[] = [];
  const track = new CharLine();

  const settings = opts.rows.map(settingStop);
  // The picture has to be seen while one of these is changed; the style sheet clears the panel for it.
  opts.rows.forEach(({ id }, i) => settings[i]!.element.classList.toggle('np-look', id === 'tapeLook' || id === 'fieldOfView'));
  const controller = opts.pad && createController(opts.pad, opts.setUpPad);
  const credits = buttonStop('Credits', opts.credits);
  const { feedbackUrl } = opts;
  // In a tab of its own, so that the game waits here. From a controller the browser may refuse a new tab;
  // the credits show the address.
  const feedback = feedbackUrl ? [buttonStop('Feedback', () => window.open(feedbackUrl, '_blank', 'noopener'))] : [];
  const { demo } = opts;
  const watch = demo ? [buttonStop(() => (demo.on ? 'Drive yourself' : 'Watch demo'), () => (demo.on ? demo.stop() : demo.start()))] : [];
  const lobby = opts.lobby ? [buttonStop('Drive with a friend', opts.lobby.open)] : [];
  const resume = buttonStop(() => (demo?.on ? 'Keep watching' : 'Keep driving'), opts.resume);
  /** From top to bottom. The controller's rows come and go with it. */
  const stops = (): Stop[] => [...settings, ...(controller?.stops ?? []), ...lobby, ...watch, ...feedback, credits, resume];
  const settingRows = settings.map((s) => s.element);
  if (music) {
    const at = opts.rows.findIndex((r) => r.id === 'musicVolume');
    settingRows.splice(at + 1, 0, el('div', 'np-track', track.element));
  }

  // A line under a setting keeps its place while it has nothing to say, so that nothing moves when it speaks. (Not
  // beside a controller's settings: there every row is needed.)
  const notes = opts.rows.flatMap(({ note }, i) => {
    if (!note) return [];
    const line = new CharLine();
    const box = el('div', 'np-track np-note', line.element);
    settingRows.splice(settingRows.indexOf(settings[i]!.element) + 1, 0, box);
    return () => {
      const text = note();
      line.set([text || ' ', 'dim']);
      box.classList.toggle('np-silent', !text);
    };
  });
  const writeNotes = () => notes.forEach((write) => write());

  const times = el('div', 'np-times');
  const keys = el('div', 'np-keylist');
  const column = el(
    'div',
    'np-settings',
    ...settingRows,
    ...(controller ? [el('div', 'np-gap'), controller.element] : []),
    el('div', 'np-gap'),
    ...lobby.map((s) => s.element),
    ...watch.map((s) => s.element),
    ...feedback.map((s) => s.element),
    credits.element,
    resume.element,
  );
  const element = el('section', 'np-panel np-pause', column, times, keys);
  element.setAttribute('role', 'dialog');
  element.setAttribute('aria-modal', 'true');
  element.setAttribute('aria-label', 'Paused');
  element.hidden = true;

  /** The last laps in the car on the road. In Arcade there are two columns, the second under the other values. */
  function lapList(drive: DriveMode): Run[][] {
    const own = laps.filter((l) => driveOf(l) === drive);
    const power = (l: LapResult) => (l.power === POWER.standard ? '' : `  ${horsepower(l.power)}`);
    if (drive !== 'arcade' || own.length === 0) return own.map((l) => [[`Lap ${l.number}`.padEnd(16), 'dim'], clock(l.time, 2), power(l)]);
    return [
      [['       Time     Drift', 'dim']],
      ...own.map((l): Run[] => [
        [`Lap ${l.number}`.padEnd(7), 'dim'],
        `${clock(l.time, 2)}  `,
        (l.drift ? points(l.drift.points) : '-').padEnd(6),
        power(l),
      ]),
    ];
  }
  /** Of the car on the road: each drive mode has best times of its own, and so has each engine. */
  let written = '';
  function writeTimes(): void {
    const { best, drift } = game;
    const { power } = game.lap;
    const line = (name: string, value: string, mark = ''): Run[] => [[name.padEnd(16), 'dim'], value, mark && `  ${mark}`];
    const sum = best.sectors.every((s) => s !== null)
      ? best.sectors.reduce<number>((a, s) => a + (s ?? 0), 0)
      : null;
    const time = (t: number | null) => (t === null ? NO_TIME : clock(t, 2));
    const drive = driveOf(game.lap);
    const car: Run[] = [[DRIVE_NAMES[drive] + (power === POWER.standard ? '' : `  Modified: ${horsepower(power)}`), 'dim']];
    const arcade = drive === 'arcade';
    const driftNow = arcade ? [line(game.practice ? 'Drift this run' : 'Drift this lap', points(drift.lap))] : [];
    const blocks: Run[][][] = game.practice ? [
      // No laps here: only what the marked bends have been driven in.
      [car, ['Best through the bends'], ...game.practice.bends.map((b) => line(b.name, b.best === null ? '-.--' : b.best.toFixed(2)))],
      driftNow,
    ] : [
      [
        car,
        line('Best lap', time(best.lap)), line('Best sectors', time(best.sectors.length ? sum : null)),
        ...(arcade ? [line('Best drift lap', drift.best === null ? '-' : points(drift.best))] : []),
        ...driftNow,
      ],
      targetRows(game.standardBest.lap, game.targets).map(({ target, beaten }) =>
        line(target?.name ?? '------', time(target?.time ?? null), beaten ? FULL : EMPTY),
      ),
      lapList(drive),
    ];
    const text = JSON.stringify(blocks);
    if (text === written) return;
    written = text;
    const lines = (block: Run[][]) => block.map((runs) => chars(...runs));
    times.replaceChildren(
      ...blocks.filter((b) => b.length > 0).flatMap((b, i) => (i ? [el('div', 'np-gap'), ...lines(b)] : lines(b))),
    );
  }

  /** Labels of the controller's settings are long: all rows move over for them, so that the values line up. */
  function fit(): void {
    const length = controller?.labelLength ?? 0;
    element.classList.toggle('np-wide', length > 0);
    if (length > 0) column.style.setProperty('--label-length', String(length));
    else column.style.removeProperty('--label-length');
  }
  fit();

  const onController = () => controller?.element.contains(document.activeElement) ?? false;
  /** What is in the list: the buttons for whoever is holding the controller or setting it up, the keys otherwise. */
  let listed = '';
  function writeKeys(): void {
    const list = hints.all(hints.pad || onController() ? 'pad' : 'keys');
    const text = JSON.stringify(list);
    if (text === listed) return;
    listed = text;
    keys.replaceChildren(...controlLines(list));
  }

  const refresh = () => {
    for (const s of stops()) s.refresh?.();
    writeNotes();
    writeTimes(); // The other car, if it stood still when it was changed.
    if (music) track.set([music.on ? music.trackName : 'Off', 'dim']);
  };

  let last: Stop = stops()[0]!;
  let timer = 0;
  const current = () => stops().find((s) => s.element.contains(document.activeElement));
  const move = (by: number) => {
    const list = stops();
    const from = current();
    // Nothing in focus, after a click beside the rows: come back to where the cursor was.
    last = (from ? list[(list.indexOf(from) + by + list.length) % list.length] : last) ?? list[0]!;
    last.focus();
  };
  column.addEventListener('click', writeNotes); // After the button's own answer to it.
  element.addEventListener('focusin', () => {
    last = current() ?? last;
    writeKeys();
  });

  return {
    element,
    open() {
      writeKeys();
      refresh();
      element.hidden = false;
      last.focus();
      // The track can change by itself, and the stereo's keys work here too.
      timer = window.setInterval(refresh, 250);
    },
    close() {
      // Coming back from the credits, stand where we left; otherwise start at the top of the list.
      last = current() ?? last;
      if (last === resume) last = stops()[0]!;
      window.clearInterval(timer);
      if (element.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
      element.hidden = true;
    },
    go(direction) {
      if (direction === 'up' || direction === 'down') move(direction === 'up' ? -1 : 1);
      else {
        current()?.nudge?.(direction === 'left' ? -1 : 1);
        writeKeys(); // The other stick may steer now.
        writeNotes();
      }
    },
    accept() {
      const focused = document.activeElement;
      if (focused instanceof HTMLButtonElement && element.contains(focused)) focused.click();
      writeKeys();
    },
    get onController() { return onController(); },
    show: (levels) => controller?.show(levels),
    rebuild() {
      const at = element.hidden ? undefined : current();
      controller?.rebuild();
      fit();
      // The row the cursor stood on may be gone.
      if (!stops().includes(last)) last = settings.at(-1)!;
      if (at && !element.contains(document.activeElement)) (stops().includes(at) ? at : last).focus();
      writeKeys();
    },
    refreshHints: writeKeys,
    lap(result) {
      if (!result.valid || result.driver !== 'player') return;
      laps.unshift(result);
      const same = laps.filter((l) => driveOf(l) === driveOf(result));
      if (same.length > LAPS_KEPT) laps.splice(laps.indexOf(same.at(-1)!), 1);
    },
  };
}
