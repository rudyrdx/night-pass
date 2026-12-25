/**
 * The interface: the camera's own text over the picture, and nothing that
 * looks like a game. A title until a key is pressed, two lines of camera text
 * while driving, one pause screen, credits and a benchmark result.
 *
 *   createUI(document.body, game, { onStart, music, input, map, sourceUrl, feedbackUrl });
 */
import './style.css';
import { DEFAULT_BINDINGS, HELD_ACTIONS } from '../input';
import { createBenchmark } from './benchmark';
import { bound, createHints, layoutReady, PRACTICE_NAMES } from './controls';
import { createCredits, webAddress } from './credits';
import { button, chars, el } from './dom';
import { createOsd } from './osd';
import {
  createRepeat,
  dpadDirection,
  drives,
  isPedal,
  menuButtons,
  newLevels,
  padOf,
  stickDirection,
  WATCH_BUTTON,
  type Direction,
} from './pad';
import { createPause } from './pause';
import type { BenchmarkResult, UiGame, UiOptions } from './ports';
import { createSettings } from './settings';
import { createSetup } from './setup';
import { createStart } from './start';
import { gearModeOf, modesText } from './modes';
import { createStore } from './store';

export type { BenchmarkResult, UiGame, UiOptions } from './ports';

export interface Ui {
  /** Show the numbers of a benchmark run. Escape closes the panel. */
  showBenchmark(result: BenchmarkResult): void;
  /** Take the camera text off the picture, or put it back. The overlay key does the same. */
  setOverlayHidden(hidden: boolean): void;
  dispose(): void;
}

type View = 'start' | 'none' | 'pause' | 'credits' | 'benchmark' | 'setup';

/** Keys that do not count as "any key": modifiers, function keys, and those the browser keeps. */
const NOT_A_START = /^(F\d+|Escape|Tab|CapsLock|NumLock|ScrollLock|(Shift|Control|Alt|Meta)(Left|Right)|ContextMenu|PrintScreen|Pause)$/;

export function createUI(root: HTMLElement, game: UiGame, options: UiOptions = {}): Ui {
  const bindings = () => options.input?.getBindings() ?? DEFAULT_BINDINGS;
  const pad = padOf(options.input);
  /** What the player touched last. Not the input module's answer: that does not hear keys pressed in a menu. */
  let padInUse = pad?.getPad()?.active ?? false;
  const manual = () => gearModeOf(game.settings.assists) === 'manual';
  const hints = createHints(bindings, pad, () => padInUse, game.practice ? PRACTICE_NAMES : {}, manual);
  const store = createStore(options.storage);
  // First of all: from here on the game has the player's own settings, and what is written below is about those.
  const rows = createSettings(game, store, options, hints);
  const { demo } = options;
  const osd = createOsd(game, demo);
  const maps = options.map?.list ?? [];
  const mapName = maps.length > 1 ? maps.find((m) => m.id === options.map!.id)?.name : undefined;
  const start = createStart(hints, () => begin(), mapName, () => modesText(game.settings.assists), demo && (() => demo.start()));
  const pause = createPause({
    game,
    music: options.music,
    demo,
    rows,
    hints,
    pad,
    setUpPad: () => openSetup(false),
    resume: () => game.resume(),
    credits: () => show('credits'),
    lobby: options.lobby,
    feedbackUrl: webAddress(options.feedbackUrl),
  });
  const credits = createCredits(hints, () => show(resting()), options);
  const benchmark = createBenchmark(hints, () => show(resting()));
  const setup = pad && createSetup(pad, () => show(resting()));
  const layer = el('div', 'np-ui np-loading', osd.element, start.element, pause.element, credits.element, benchmark.element);
  if (setup) layer.append(setup.element);
  let loading = true;
  let back: HTMLElement | null = null;
  if (demo?.back) {
    back = button('Back to the maps', () => demo.back!(), chars(['> Maps', 'dim']));
    back.className = 'np-watch np-back'; // The start screen, which has the same corner, is gone by then.
    back.hidden = true;
    layer.append(back);
  }
  root.append(layer);
  void layoutReady.then(start.refresh);

  let view: View = 'none';

  /** What belongs on screen when nothing has been opened. */
  function resting(): View {
    return game.phase === 'title' ? 'start' : game.paused ? 'pause' : 'none';
  }

  function show(next: View): void {
    if (next === view) return;
    if (view === 'pause') pause.close();
    if (view === 'credits') credits.close();
    if (view === 'benchmark') benchmark.close();
    const last = view;
    view = next;
    if (last === 'setup') setup!.close();
    start.element.hidden = next !== 'start';
    if (next === 'pause') pause.open();
    if (next === 'credits') credits.open();
    if (pad && watching === 0 && watched()) watch();
  }

  /** One step back: the key or button that pauses does this too. */
  function leave(): void {
    if (view === 'pause') game.resume();
    else show(resting());
  }

  function begin(): void {
    if (game.phase !== 'title') return;
    options.onStart?.();
    game.start();
    show(resting());
    osd.update();
  }

  // --- The controller ---------------------------------------------------------

  function usePad(now: boolean): void {
    if (now === padInUse) return;
    padInUse = now;
    start.refresh();
    pause.refreshHints();
    credits.refresh();
    benchmark.refresh();
  }

  function openSetup(ask: boolean): void {
    if (view === 'none') game.pause();
    show('setup');
    setup!.open(ask);
  }

  /** Once for every controller the browser does not know, as soon as the player touches it. */
  function offerSetup(): void {
    const status = pad!.getPad();
    if (status?.offerSetup && status.active && (view === 'start' || view === 'none' || view === 'pause')) openSetup(true);
  }

  /**
   * A game started from the controller may be silent: whether a button counts as the touch that
   * browsers want before they play sound is up to them. Try again as soon as one does.
   */
  function wakeSound(): void {
    if (demo?.silent && game.phase !== 'title' && navigator.userActivation?.hasBeenActive) game.start(); // Under way already: only resumes the sound.
  }

  /** Any press of any button. True keeps the button from doing what it does while driving. */
  function onButton(button: number): boolean {
    usePad(true);
    wakeSound();
    if (view === 'setup') {
      setup!.press();
      return true;
    }
    const table = pad!.getPadBindings();
    if (view === 'none') {
      if (demo?.on && drives(table, button)) demo.stop();
      return false;
    }
    if (view === 'start') {
      if (demo && button === WATCH_BUTTON) {
        demo.start();
        return true;
      }
      begin();
      return !drives(table, button); // As with the keys, a driving button goes on to the car.
    }
    if (isPedal(table, button)) return false; // Moves the readout, and may stay down until the car is back.
    const { accept, back } = menuButtons(pad!.getPad()?.style);
    if (button === back || table.pause.includes(button)) leave();
    else if (button === accept) {
      if (view === 'pause') pause.accept();
      else leave();
    }
    return true; // The directions are followed below, because they repeat while held.
  }

  const levels = newLevels();
  let repeat = createRepeat();
  let watching = 0;
  const watched = () => view === 'pause' || view === 'credits' || view === 'setup';

  /** Every frame while a panel with rows or a list is open. The game's own frames stop during a pause. */
  function watch(): void {
    watching = 0;
    if (!watched()) {
      repeat = createRepeat();
      return;
    }
    watching = requestAnimationFrame(watch);
    if (view === 'setup') return setup!.update();
    if (!document.hasFocus() || !pad!.readPadLevels(levels)) return;
    if (view === 'pause') pause.show(levels);
    // Sideways the stick moves the readout, so that the steering can be tried without changing its settings.
    let stick = stickDirection(levels);
    if ((stick === 'left' || stick === 'right') && pause.onController) stick = null;
    const step = repeat(dpadDirection(pad!) ?? stick, performance.now());
    if (!step) return;
    usePad(true);
    if (view === 'pause') pause.go(step);
    else if (step === 'up' || step === 'down') credits.scroll(step === 'up' ? -1 : 1);
  }

  // --- The keyboard -----------------------------------------------------------

  /** Runs before the input module sees the key; `preventDefault` keeps the key from the car. */
  function onKey(e: KeyboardEvent): void {
    const table = bindings();
    wakeSound();
    if (!NOT_A_START.test(e.code) || view !== 'start') usePad(false);

    if (view === 'start') {
      // The one thing on this screen that a key can stand on.
      if ((e.code === 'Enter' || e.code === 'Space') && document.activeElement?.classList.contains('np-watch')) return;
      if (e.repeat || e.altKey || e.metaKey || e.ctrlKey || NOT_A_START.test(e.code)) return;
      begin();
      // A driving key goes on to the car, which sets off with this same press.
      if (!bound(table, e.code, ...HELD_ACTIONS)) claim(e);
      return;
    }
    if (e.altKey || e.metaKey || (e.ctrlKey && view !== 'none')) return; // Browser shortcuts.

    const pauseKey = e.code === 'Escape' || bound(table, e.code, 'pause');
    if (pauseKey) {
      if (!e.repeat) {
        if (view === 'none') game.pause();
        else leave();
      }
      claim(e);
      return;
    }
    if (view === 'none') {
      // The same press goes on to the car.
      if (demo?.on && bound(table, e.code, ...HELD_ACTIONS)) demo.stop();
      if (!bound(table, e.code, 'toggleOverlay')) return; // Everything else belongs to the car.
      if (!e.repeat) osd.hidden = !osd.hidden;
      claim(e);
      return;
    }

    // A panel is open: its keys must not reach the car. Key releases still do,
    // and so do the stereo's own keys.
    if (panelKey(e)) claim(e);
    else if (!/^F\d+$/.test(e.code) && !bound(table, e.code, 'toggleMusic', 'nextTrack')) {
      e.stopImmediatePropagation();
    }
  }

  /** Returns true when the open panel used the key. Enter and Space reach the focused control by themselves. */
  function panelKey(e: KeyboardEvent): boolean {
    const arrow = /^Arrow(Up|Down|Left|Right)$/.exec(e.code)?.[1]?.toLowerCase() as Direction | undefined;
    if (view === 'setup') {
      if (e.code === 'Space') {
        if (!e.repeat) setup!.skip();
      } else if (arrow === 'up' || arrow === 'down') setup!.go(arrow);
      else if (e.code === 'Tab') setup!.go(e.shiftKey ? 'up' : 'down');
      else return false;
      return true;
    }
    if (view === 'pause') {
      if (arrow) pause.go(arrow);
      else if (e.code === 'Tab') pause.go(e.shiftKey ? 'up' : 'down');
      else return false;
      return true;
    }
    if (view !== 'credits' || (arrow !== 'up' && arrow !== 'down')) return false;
    credits.scroll(arrow === 'up' ? -1 : 1);
    return true;
  }

  function claim(e: KeyboardEvent): void {
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  window.addEventListener('keydown', onKey, { capture: true });
  const offPad = pad?.onPadChange(({ type, pad: status }) => {
    if (type === 'connected' || type === 'disconnected' || type === 'layout') pause.rebuild();
    // Nobody is holding the car any more: stop, and let the pause screen say so.
    if (type === 'disconnected' && status.active && view === 'none') game.pause();
    usePad(type !== 'disconnected' && status.active);
    start.refresh();
    // A working controller and a broken one must not look the same.
    if (type === 'connected') osd.notice(status.name);
    if (type === 'disconnected') osd.notice('Disconnected');
    if (type !== 'disconnected') offerSetup();
  });
  const offButton = pad?.onPadButton(onButton);
  const offFrame = game.onFrame(() => {
    // Until the first picture the page's own loading line stands where the camera text goes.
    if (loading) {
      loading = false;
      layer.classList.remove('np-loading');
      // A controller may have been touched while everything was loading.
      const status = pad?.getPad();
      if (status) {
        osd.notice(status.name);
        offerSetup();
      }
    }
    if (back) back.hidden = !demo!.on;
    osd.update();
  });
  const offEvent = game.onEvent((e) => {
    osd.event(e);
    if (e.type === 'lapEnd') pause.lap(e.result);
    if (e.type === 'action' && e.action === 'toggleOverlay' && view === 'none') osd.hidden = !osd.hidden;
    // A controller's button can resume from under an open panel.
    if (e.type === 'resume' || (view !== 'credits' && view !== 'benchmark' && view !== 'setup')) show(resting());
    osd.update();
  });

  show(resting());
  osd.update();

  return {
    showBenchmark(result) {
      show('benchmark');
      benchmark.open(result);
    },
    setOverlayHidden(hidden) {
      osd.hidden = hidden;
    },
    dispose() {
      window.removeEventListener('keydown', onKey, { capture: true });
      offPad?.();
      offButton?.();
      cancelAnimationFrame(watching);
      offFrame();
      offEvent();
      if (view === 'pause') pause.close();
      layer.remove();
    },
  };
}
