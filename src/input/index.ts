/**
 * Keyboard and gamepad to `Controls`, plus one-shot events for everything that
 * is not driving. Reports what the player does and nothing more: turning on/off
 * keys into smooth steering and pedals is the simulation's job.
 */

import {
  SIM_DT,
  type Controls,
  type InputAction,
  type InputSource,
} from '../core/types';
import {
  DEFAULT_BINDINGS,
  EVENT_ACTIONS,
  HELD_ACTIONS,
  BOUND_ACTIONS,
  SHIFT_ACTIONS,
  checkedBindings,
  keyRows,
  type Bindings,
  type ControlRow,
  type EventAction,
  type HeldAction,
  type ShiftAction,
  type BoundAction,
} from './bindings';
import {
  AxisWatch,
  guessKind,
  guessLayout,
  hatStep,
  isPressed as isSourcePressed,
  loadDevice,
  readSource,
  readSteer,
  sameSource,
  saveDevice,
  sourceLabel,
  standardLayout,
  withAnswers,
  type PadKind,
  type PadLayout,
  type SavedDevice,
  type Source,
} from './device';
import {
  DEFAULT_PAD_BINDINGS,
  DEFAULT_PAD_SETTINGS,
  PAD_ACTIONS,
  PAD_BUTTON_COUNT,
  applyCurve,
  changedPadSettings,
  checkedPadBindings,
  cleanValue,
  loadPadChoices,
  padName,
  padRows,
  padStyle,
  savePadChoices,
  travelPast,
  type PadBindings,
  type PadSettings,
  type PadStyle,
} from './pad';
import { canRumble, createRumble, type PadActuator, type RumbleRequest } from './rumble';
import { createPadSetup, type PadSetup, type PadSetupStatus, type SetupAction } from './setup';

export * from './bindings';
export {
  DEFAULT_PAD_BINDINGS,
  DEFAULT_PAD_SETTINGS,
  PAD_ACTIONS,
  PAD_BUTTON,
  PAD_BUTTON_COUNT,
  PAD_SETTINGS,
  padButtonLabel,
  padRows,
  type PadAction,
  type PadBindings,
  type PadChoiceInfo,
  type PadLevelInfo,
  type PadSettingInfo,
  type PadSettings,
  type PadStyle,
} from './pad';
export type { PadKind } from './device';
export type { RumbleRequest } from './rumble';
export { SETUP_STEPS, type PadSetupStatus } from './setup';

export interface InputEvent {
  readonly type: EventAction;
}

export interface PadStatus {
  /** For the player, for example "Xbox 360 Controller". */
  readonly name: string;
  /** Whose symbols its buttons carry, for `padButtonLabel`. */
  readonly style: PadStyle;
  readonly kind: PadKind;
  /**
   * Where the meaning of its buttons and axes comes from: the browser knows the
   * device, we have guessed, or the player has shown us in the set-up.
   */
  readonly layout: 'standard' | 'guessed' | 'player';
  /** The layout is a guess and the player has not been asked to set it up yet. */
  readonly offerSetup: boolean;
  /** Whether the player is using it, rather than the keyboard. */
  readonly active: boolean;
  /** Whether it can vibrate in this browser. */
  readonly vibration: boolean;
}

/** For showing the controller at work. `raw`: what it reports. `out`: what the car gets, after the settings. */
export interface PadLevels {
  steer: { raw: number; out: number };
  throttle: { raw: number; out: number };
  brake: { raw: number; out: number };
  /** The left stick whichever one steers, for menus: -1 left and up, 1 right and down. */
  stickX: number;
  stickY: number;
}

/**
 * 'connected' and 'disconnected': a controller came or went. With several, only
 * the one the player uses counts: 'connected' also says that another one has
 * taken its place. 'active' and 'inactive': the player switched to it, or back
 * to the keyboard. 'layout': its buttons mean something else now. `pad` is the
 * controller as it is now; for 'disconnected', as it was just before, so
 * `pad.active` tells whether the player has just lost the controls.
 */
export interface PadEvent {
  readonly type: 'connected' | 'disconnected' | 'active' | 'inactive' | 'layout';
  readonly pad: PadStatus;
}

export interface Input extends InputSource {
  /**
   * Call exactly once per simulation step. Always returns the same object,
   * filled in place. A key counts from the step during which it was really
   * pressed, however many steps are run per rendered frame.
   */
  sample(): Controls;
  /**
   * `held('horn')` is true while the horn key or button is down; any other name gives
   * false. Ask once per frame. It follows the key at once, not step by step, so
   * it also goes off when the key is let go or the focus is lost during a pause.
   */
  held(name: string): boolean;
  /**
   * Superseded: the game loop collects actions with `drainEvents`. A press is
   * only ever reported once, so while there is a listener here the loop does
   * not get the actions the listener gets.
   */
  onAction(listener: (action: InputAction) => void): () => void;
  /**
   * Move the events raised since the last call into `out` (appends), oldest first.
   * Also looks at the controller, so its buttons work while nothing is sampled:
   * keep calling it once per frame on the start screen and during a pause.
   */
  drainEvents(out: InputEvent[]): void;
  /**
   * Forget shifts and events that nobody has collected yet; held keys stay held.
   * Call it when resuming after a time without `sample()`, or gear keys pressed
   * during the pause will all shift at once.
   */
  clearPending(): void;
  getBindings(): Bindings;
  /** Replace the whole table. Releases every key. Throws if one key is used twice. */
  setBindings(bindings: Bindings): void;

  /** What the player is using: `getPad()?.active` in the words of core/types.ts. */
  readonly activeDevice: 'keyboard' | 'gamepad';
  /** The controls of the device in use, ready to draw. Ask again on every `onPadChange`. `layout` as for `keyLabel`. */
  controlRows(layout?: Parameters<typeof keyRows>[1]): ControlRow[];
  /** The controller, or null when there is none. Browsers hide it until one of its buttons is pressed. */
  getPad(): PadStatus | null;
  /** The controls of the controller, whatever is in use. Actions it has no button for have no keys. */
  padRows(): ControlRow[];
  /** What to call one of its buttons. Empty when it has none in that place. */
  padButtonName(button: number): string;
  /** As of the last look, see `readPadLevels`. */
  isPadButtonDown(button: number): boolean;
  /** Every device as the browser reports it, for a report from a player. One line and one of axis values each. */
  describePads(): string;

  /** Learn the controller step by step. It drives nothing meanwhile. False when there is none. */
  startPadSetup(): boolean;
  /** How far that is; null when it is not running. Ask every frame. It ends by itself after the last step. */
  getPadSetup(): PadSetupStatus | null;
  /** Leave the control of this step as it was. */
  skipPadSetupStep(): void;
  /** Everything stays as it was before. Without a running set-up: do not offer it for this device again. */
  cancelPadSetup(): void;
  /** Go back to the browser's layout, or to our guess. */
  forgetPadSetup(): void;
  /** Whether it steers like a stick or like a wheel. */
  setPadKind(kind: PadKind): void;

  onPadChange(listener: (event: PadEvent) => void): () => void;
  /**
   * Hears every press of any button, bound or not, by its number (`PAD_BUTTON_COUNT`
   * for one without a place on a standard pad): for "press any button", menus and rebinding. If a listener returns true the press is used up
   * and the button does nothing else until it is pressed again.
   */
  onPadButton(listener: (button: number) => boolean | void): () => void;
  /**
   * Fills `out` with what `drainEvents` or `sample` last saw, so it also works
   * during a pause. False, with `out` untouched, when no controller can be read.
   */
  readPadLevels(out: PadLevels): boolean;
  /** What there is to set, with names and ranges, is in `PAD_SETTINGS`. */
  getPadSettings(): PadSettings;
  /** Takes effect at once and is kept for the next visit. Numbers are brought into range, nonsense is ignored. */
  setPadSettings(change: Partial<PadSettings>): void;
  resetPadSettings(): void;
  getPadBindings(): PadBindings;
  /** Replace the whole table and keep it for the next visit. Throws if one button is used twice. */
  setPadBindings(bindings: PadBindings): void;
  /** Vibrate, if the player is using a controller that can. May be called every frame. */
  rumble(request: RumbleRequest): void;

  dispose(): void;
}

/** Counts once per press, however long the key is held. */
type PressAction = ShiftAction | EventAction;

interface Key {
  readonly action: BoundAction;
  down: boolean;
  /** Went down since the last sample, so a very short tap still counts for one step. */
  tapped: boolean;
}

/** A key going down or up, waiting for the step it belongs to. */
interface KeyChange {
  readonly time: number;
  readonly key: Key;
  readonly down: boolean;
}

interface PadAxis {
  /** As the device reports it. */
  raw: number;
  /** Dead zone taken off, response curve not yet applied. */
  value: number;
  /** Where the axis was left when the keyboard took over; it must be pushed past this to count as use. */
  rest: number;
  /** How much it trembles by itself. */
  noise: number;
  /** To which side it has been pushed past that, and since when. */
  side: number;
  since: number;
}

/** One device the browser reports. */
interface PadDevice {
  readonly id: string;
  /** The browser knows its layout. */
  readonly standard: boolean;
  readonly watch: AxisWatch;
  readonly saved: SavedDevice;
  layout: PadLayout;
  /** Its buttons that have no place in the layout. */
  loose: readonly number[];
  actuator: PadActuator | null;
  /** Its own buttons at the last look, and when one last went down. */
  down: boolean[];
  pressedAt: number;
  /** While another one is in use: how far each axis was from its rest, and since when one has been further. */
  parked: number[];
  movedAt: number;
}

/** Our events under the names `onAction` gives them. */
const CORE_ACTIONS: Readonly<Partial<Record<EventAction, InputAction>>> = {
  pause: 'pause',
  restartLap: 'restart',
  respawn: 'respawn',
  toggleGhost: 'ghostToggle',
  toggleHighBeam: 'highBeam',
  toggleMusic: 'musicToggle',
  nextTrack: 'musicNext',
};

const STEP_MS = SIM_DT * 1000;
/** The loop never simulates more than this for one frame; after a longer stutter it drops the rest. */
const LONGEST_FRAME_MS = 100;
/** After this long without a sample nobody was driving: start afresh. */
const PAUSE_MS = 1000;

/** How far past its resting place an axis must go to take over from the keyboard. */
const PAD_TAKEOVER = 0.15;
/**
 * How long it must stay there when a stray value is likely (the browser does not
 * know the device) or would hurt (somebody is driving with the keys).
 */
const DELIBERATE_MS = 100;
/** How far an axis of another controller must move for that one to be taken up, on its scale from -1 to 1. */
const PICKED_UP = 0.3;
/**
 * Helpers like Steam may show one controller as two, which then do everything
 * at the same time. So one that was used this recently is not given up.
 */
const SAME_HAND_MS = 250;
/** Browsers announce a controller, but asking now and then costs nothing. */
const ASK_AGAIN_MS = 1000;
const ALL_BUTTONS = ~0;
/** Stands for every button without a place in the layout. */
const LOOSE_BUTTON = PAD_BUTTON_COUNT;

export function createInput(target: Window): Input {
  const doc = target.document;

  const controls: Controls = {
    steer: 0,
    throttle: 0,
    brake: 0,
    handbrake: 0,
    shiftUp: false,
    shiftDown: false,
    analog: false,
  };

  let bindings = DEFAULT_BINDINGS;
  let keys = new Map<string, Key>();
  let held = {} as Record<HeldAction, Key[]>;
  let hornKeys: Key[] = [];

  const changes: KeyChange[] = [];
  let lastSteer: -1 | 1 = 1;
  let pendingUp = 0;
  let pendingDown = 0;
  const events: InputEvent[] = [];
  const listeners = new Set<(action: InputAction) => void>();

  /** Time of the frame that took the last sample, and the end of the step it was for. */
  let frameTime = -Infinity;
  let stepEnd = 0;
  /** When the controls were last asked for. */
  let sampledAt = Number(doc.timeline.currentTime);

  let focused = doc.hasFocus();
  /** Whether `Controls` come from the pad. */
  let usingPad = false;
  /**
   * What the player has in their hands. The same, except that it outlasts a loss
   * of focus, and that a pad counts from the moment it appears: browsers show
   * it only once it is touched.
   */
  let device: 'keyboard' | 'pad' = 'keyboard';
  /** Asking for the gamepads allocates, so it is only done now and then until one has shown up. */
  let padPresent = false;
  let askAt = Number(doc.timeline.currentTime) + ASK_AGAIN_MS;
  /** Everything that is connected, in the browser's order. */
  const devices: (PadDevice | null)[] = [];
  /** The one that counts: the last one that was used. */
  let known: PadDevice | null = null;
  let setup: PadSetup | null = null;
  /** When a control of `known` last moved. */
  let busyAt = -Infinity;
  /** Bit per button that was down at the last look. */
  let padButtons = 0;
  /** Bit per button whose press has been used up: it does nothing until it is let go. */
  let spentButtons = 0;
  let padHorn = false;
  const pad: Record<'steer' | 'throttle' | 'brake' | 'handbrake', PadAxis> = {
    steer: { raw: 0, value: 0, rest: 0, noise: 0, side: 0, since: 0 },
    throttle: { raw: 0, value: 0, rest: 0, noise: 0, side: 0, since: 0 },
    brake: { raw: 0, value: 0, rest: 0, noise: 0, side: 0, since: 0 },
    handbrake: { raw: 0, value: 0, rest: 0, noise: 0, side: 0, since: 0 },
  };
  let leftStickX = 0;
  let leftStickY = 0;
  const padAxes = Object.values(pad);
  let { settings: padSettings, bindings: padBindings } = loadPadChoices(target);
  let padPresses = pressTable(padBindings);
  const padListeners = new Set<(event: PadEvent) => void>();
  const buttonListeners = new Set<(button: number) => boolean | void>();
  const rumble = createRumble();

  function trigger(action: PressAction): void {
    if (action === 'shiftUp') pendingUp++;
    else if (action === 'shiftDown') pendingDown++;
    else {
      const coreAction = CORE_ACTIONS[action];
      if (coreAction && listeners.size > 0) for (const listener of listeners) listener(coreAction);
      else events.push({ type: action });
    }
  }

  /** Gear keys pressed while nobody was driving, for example during the demo, are not meant for the car now taken over. */
  function forgetShifts(): void {
    pendingUp = 0;
    pendingDown = 0;
    for (let i = changes.length - 1; i >= 0; i--) if (isShiftAction(changes[i]!.key.action)) changes.splice(i, 1);
  }

  function releaseAll(): void {
    for (const key of keys.values()) {
      key.down = false;
      key.tapped = false;
    }
    changes.length = 0;
    pendingUp = 0;
    pendingDown = 0;
    usingPad = false;
    padHorn = false;
    // A button still held when focus comes back is not a new press.
    padButtons = ALL_BUTTONS;
    rumble.stop(known?.actuator ?? null);
  }

  function setBindings(next: Bindings): void {
    bindings = checkedBindings(next);
    changes.length = 0;
    keys = new Map();
    held = {} as Record<HeldAction, Key[]>;
    for (const action of BOUND_ACTIONS) {
      const list = bindings[action].map((): Key => ({ action, down: false, tapped: false }));
      bindings[action].forEach((code, i) => keys.set(code, list[i]!));
      if (isHeldAction(action)) held[action] = list;
      else if (action === 'horn') hornKeys = list;
    }
  }

  // --- Keyboard -------------------------------------------------------------

  function onKeyDown(event: KeyboardEvent): void {
    // With one of these held it is a browser shortcut, not a game key.
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const key = keys.get(event.code);
    if (!key || event.defaultPrevented || elementWantsKey(event)) return;

    event.preventDefault();
    if (event.repeat) return;
    if (key.action === 'horn') key.down = true;
    else if (isEventAction(key.action)) trigger(key.action);
    else changes.push({ time: event.timeStamp, key, down: true });
  }

  function onKeyUp(event: KeyboardEvent): void {
    const key = keys.get(event.code);
    if (key?.action === 'horn') key.down = false;
    else if (key && !isEventAction(key.action)) {
      changes.push({ time: event.timeStamp, key, down: false });
    }
  }

  /**
   * The loop runs several steps in a row for each rendered frame. This gives the
   * moment in real time at which the step now being sampled ends, on the clock
   * of `event.timeStamp`.
   *
   * The loop does not tell us, but the last step of a frame always ends within
   * one step before the frame's own time. Holding on to those two limits keeps
   * us at the loop's exact time or up to one step ahead, never behind: a key can
   * count one step early but is never late.
   */
  function nextStepEnd(): number {
    const frame = Number(doc.timeline.currentTime);
    if (frame - frameTime > PAUSE_MS) stepEnd = frame - STEP_MS;
    else if (frame !== frameTime) {
      stepEnd = Math.max(stepEnd, frameTime - STEP_MS, frame - LONGEST_FRAME_MS);
    }
    frameTime = frame;
    // More steps than real time has room for: someone is stepping by hand.
    if (stepEnd >= frame) return Infinity;
    stepEnd = Math.min(stepEnd + STEP_MS, frame);
    return stepEnd;
  }

  /** Carry out the key changes that happened up to `time`. */
  function applyChanges(time: number): void {
    let count = 0;
    while (count < changes.length && changes[count]!.time <= time) {
      const { key, down } = changes[count++]!;
      key.down = down;
      if (!down) continue;
      if (isShiftAction(key.action)) {
        trigger(key.action);
        continue;
      }
      key.tapped = true;
      if (key.action === 'steerLeft') lastSteer = -1;
      else if (key.action === 'steerRight') lastSteer = 1;
      if (usingPad) {
        usingPad = false;
        for (const axis of padAxes) {
          axis.rest = Math.abs(axis.value);
          axis.side = 0;
        }
      }
      useDevice('keyboard');
    }
    if (count > 0) changes.splice(0, count);
  }

  // --- Gamepad --------------------------------------------------------------

  /** Null: this page may not use controllers. */
  function listPads(): readonly (Gamepad | null)[] | null {
    try {
      return target.navigator.getGamepads();
    } catch {
      return null; // Missing, or forbidden by a page that embeds the game.
    }
  }

  function padStatus(): PadStatus | null {
    if (!known) return null;
    const { id, standard, saved } = known;
    const layout = saved.answers ? 'player' : standard ? 'standard' : 'guessed';
    return {
      name: padName(id),
      style: padStyle(id),
      kind: known.layout.kind,
      layout,
      offerSetup: layout === 'guessed' && !saved.asked,
      active: device === 'pad',
      vibration: known.actuator !== null,
    };
  }

  function nameOfButton(button: number): string {
    const source = known?.layout.buttons[button];
    return source ? sourceLabel(source, known!.standard ? padStyle(known!.id) : undefined) : '';
  }

  function rowsOfPad(): ControlRow[] {
    const { steeringStick } = padSettings;
    if (!known) return padRows(padBindings, steeringStick);
    const { layout, id } = known;
    const steer = layout.kind === 'wheel' ? 'Wheel' : layout.steer ? `Axis ${layout.steer.axis + 1}` : undefined;
    return padRows(padBindings, steeringStick, padStyle(id), nameOfButton, steer);
  }

  function describePads(): string {
    const pads = listPads();
    if (!pads) return 'This page may not use controllers in this browser.';
    const lines = Array.from(pads).flatMap((gamepad, i) => {
      if (!gamepad?.connected) return [];
      const { id, mapping, axes, buttons } = gamepad;
      const unit = devices[i];
      const layout = !unit ? '' : ` | ${unit.saved.answers ? 'set up by player' : unit.standard ? 'standard' : 'guessed'}, ${unit.layout.kind}`;
      return [
        `${i + 1}. ${id || 'no name'} | mapping: ${mapping || 'none'} | ${axes.length} axes, ${buttons.length} buttons${layout}`,
        `   axes now: ${Array.from(axes, (v) => Number(Number(v).toFixed(2))).join(' ')}`,
      ];
    });
    return lines.join('\n') || 'No controller seen yet.';
  }

  function tellPadListeners(type: PadEvent['type'], status: PadStatus): void {
    for (const listener of padListeners) listener({ type, pad: status });
  }

  function useDevice(next: typeof device): void {
    if (device === next) return;
    device = next;
    if (next === 'keyboard') rumble.stop(known?.actuator ?? null);
    const status = padStatus();
    if (status) tellPadListeners(next === 'pad' ? 'active' : 'inactive', status);
  }

  function drivingKeyDown(): boolean {
    for (let i = 0; i < HELD_ACTIONS.length; i++) if (held[HELD_ACTIONS[i]!].some(isDown)) return true;
    return false;
  }

  // --- Which controller

  /** Work out the layout of a device from all that is known about it. */
  function arrange(unit: PadDevice, gamepad: Gamepad): void {
    const kind = unit.saved.kind ?? guessKind(unit.id);
    const start = unit.standard ? standardLayout(kind) : guessLayout(unit.id, kind, gamepad, unit.watch);
    unit.layout = unit.saved.answers ? withAnswers(start, unit.saved.answers) : start;
    unit.loose = Array.from(gamepad.buttons, (_, i) => i).filter(
      (i) => !unit.layout.buttons.some((source) => source && 'button' in source && source.button === i),
    );
  }

  function meet(gamepad: Gamepad, now: number): PadDevice {
    const unit: PadDevice = {
      id: gamepad.id,
      standard: gamepad.mapping === 'standard',
      watch: new AxisWatch(),
      saved: loadDevice(target, gamepad.id),
      layout: standardLayout('pad'),
      loose: [],
      actuator: actuatorOf(gamepad),
      down: [],
      pressedAt: -Infinity,
      parked: [],
      movedAt: -1,
    };
    unit.watch.look(gamepad.axes, now);
    arrange(unit, gamepad);
    park(unit, gamepad);
    return unit;
  }

  /** From now on this one has to be picked up again to count. */
  function park(unit: PadDevice, gamepad: Gamepad): void {
    unit.down = Array.from(gamepad.buttons, isButtonPressed);
    unit.parked = Array.from(gamepad.axes, (value, i) => awayFromRest(unit, i, value));
    unit.movedAt = -1;
  }

  /** Whether the player has just reached for a controller that was lying about. */
  function isPickedUp(unit: PadDevice, gamepad: Gamepad, now: number): boolean {
    let moved = false;
    for (let i = 0; i < gamepad.axes.length; i++) {
      const away = awayFromRest(unit, i, gamepad.axes[i]!);
      if (away > unit.parked[i]! + PICKED_UP + unit.watch.noise(i, now)) moved = true;
      else if (away < unit.parked[i]!) unit.parked[i] = away;
    }
    if (!moved) unit.movedAt = -1;
    else if (unit.movedAt < 0) unit.movedAt = now;
    if (now - Math.max(known!.pressedAt, busyAt) < SAME_HAND_MS) return false;
    // While one is steering, only a button gives way to another: an axis may be a pedal somebody rests a foot on.
    const free = !usingPad || padIsIdle();
    return unit.pressedAt === now || (moved && free && now - unit.movedAt >= DELIBERATE_MS);
  }

  function noteButtons(unit: PadDevice, gamepad: Gamepad, now: number): void {
    for (let i = 0; i < gamepad.buttons.length; i++) {
      const down = isButtonPressed(gamepad.buttons[i]);
      if (down && !unit.down[i]) unit.pressedAt = now;
      unit.down[i] = down;
    }
  }

  /** Forget what the pad was doing. */
  function letGoOfPad(): void {
    usingPad = false;
    padHorn = false;
    leftStickX = leftStickY = 0;
    for (const axis of padAxes) axis.raw = axis.value = axis.rest = axis.noise = axis.side = 0;
  }

  /** Make this the controller that counts. */
  function adopt(unit: PadDevice, gamepad: Gamepad, inHand: boolean): void {
    if (known) rumble.stop(known.actuator);
    known = unit;
    letGoOfPad();
    // The press that made the browser show it, or that brought it here, only says hello.
    padButtons = buttonsDown(unit, gamepad);
    spentButtons = 0;
    busyAt = -Infinity;
    if (unit.movedAt < 0) startFromHere(gamepad); // Otherwise the movement that brought it here counts.
    if ((inHand || unit.standard) && !drivingKeyDown()) device = 'pad';
    tellPadListeners('connected', padStatus()!);
  }

  /** Whatever an unknown device reports now is where it rests, not something the player does. */
  function startFromHere(gamepad: Gamepad): void {
    if (known!.standard) return;
    readControls(gamepad, known!);
    for (const axis of padAxes) axis.rest = Math.abs(axis.value);
  }

  /** The controller that counts as it is now, or null if there is none. Announces those that came or went. */
  function lookForPad(): Gamepad | null {
    const pads = listPads() ?? [];
    const now = Number(doc.timeline.currentTime);
    let next: Gamepad | null = null;
    let nextUnit: PadDevice | null = null;
    let best = -1;
    let current: Gamepad | null = null;

    for (let i = 0; i < Math.max(pads.length, devices.length); i++) {
      const gamepad = pads[i]?.connected ? pads[i]! : null;
      let unit = devices[i] ?? null;
      if (unit && (gamepad?.id !== unit.id || (gamepad.mapping === 'standard') !== unit.standard)) {
        devices[i] = null;
        if (unit === known) lose();
        unit = null;
      }
      if (!gamepad) continue;
      let used = false;
      if (!unit) {
        unit = devices[i] = meet(gamepad, now);
        used = unit.down.includes(true);
      } else {
        if (unit.watch.look(gamepad.axes, now)) {
          arrange(unit, gamepad);
          park(unit, gamepad);
          if (unit === known && !usingPad) startFromHere(gamepad);
        }
        noteButtons(unit, gamepad, now);
        if (unit !== known && known && !setup) {
          // It may come later in the list: a press on both counts for the one in use.
          const inUse = pads[devices.indexOf(known)];
          if (inUse) noteButtons(known, inUse, now);
          used = isPickedUp(unit, gamepad, now);
        }
      }
      if (unit === known) current = gamepad;
      // Without one so far: the one being touched, and rather one the browser knows.
      const rank = (used ? 2 : 0) + (unit.standard ? 1 : 0);
      if (unit !== known && rank > best) {
        best = rank;
        next = gamepad;
        nextUnit = unit;
      }
    }
    padPresent = devices.some((unit) => unit !== null);
    if (!next || !nextUnit || setup || (known && best < 2)) return current;
    if (known && current) park(known, current);
    adopt(nextUnit, next, best >= 2);
    return next;
  }

  function lose(): void {
    const lost = padStatus()!;
    rumble.stop(known!.actuator);
    known = null;
    setup = null;
    device = 'keyboard';
    letGoOfPad();
    tellPadListeners('disconnected', lost);
  }

  /** The saved choices of the controller have changed. */
  function changeLayout(): void {
    if (!known) return;
    saveDevice(target, known.id, known.saved);
    const gamepad = listPads()?.[devices.indexOf(known)];
    if (!gamepad) return;
    arrange(known, gamepad);
    letGoOfPad();
    padButtons = ALL_BUTTONS; // What is down now was not pressed for its new purpose.
    startFromHere(gamepad);
    tellPadListeners('layout', padStatus()!);
  }

  function finishSetup(): void {
    const { steer, actions } = setup!.result!;
    setup = null;
    const { saved } = known!;
    const shown = Object.entries(actions) as [SetupAction, Source][];
    const buttons: Record<number, Source> = {};
    // Earlier answers stay, except where the same button now has another use.
    for (const [place, source] of Object.entries(saved.answers?.buttons ?? {})) {
      if (!shown.some(([, other]) => sameSource(other, source))) buttons[Number(place)] = source;
    }
    for (const [action, source] of shown) {
      buttons[padBindings[action][0] ?? DEFAULT_PAD_BINDINGS[action][0]!] = source;
    }
    const steering = steer ?? saved.answers?.steer;
    saved.asked = true;
    if (steering || Object.keys(buttons).length > 0) saved.answers = { ...(steering && { steer: steering }), buttons };
    changeLayout();
  }

  // --- Reading it

  function pressButton(button: number): void {
    for (const listener of buttonListeners) if (listener(button) === true) spentButtons |= 1 << button;
    const action = padPresses.get(button);
    if (action && !(spentButtons & (1 << button))) trigger(action);
  }

  /** How far the pedal is pressed: its strongest button counts. */
  function readPedal(axis: PadAxis, gamepad: Gamepad, unit: PadDevice, buttons: readonly number[], deadZone: number): void {
    let most = 0;
    axis.noise = 0;
    for (let i = 0; i < buttons.length; i++) {
      if (spentButtons & (1 << buttons[i]!)) continue;
      const source = unit.layout.buttons[buttons[i]!];
      most = Math.max(most, readSource(source, gamepad, unit.watch));
      if (source && 'axis' in source) axis.noise = Math.max(axis.noise, unit.watch.noise(source.axis, Number(doc.timeline.currentTime)));
    }
    axis.raw = most;
    axis.value = travelPast(deadZone, most);
  }

  function isPressed(buttons: readonly number[]): boolean {
    for (let i = 0; i < buttons.length; i++) {
      if (padButtons & ~spentButtons & (1 << buttons[i]!)) return true;
    }
    return false;
  }

  function readControls(gamepad: Gamepad, unit: PadDevice): void {
    const { layout, watch } = unit;
    const { steeringStick, steeringDeadZone, steeringSaturation, wheelDeadZone, wheelRange } = padSettings;
    const wheel = layout.kind === 'wheel';
    const before = pad.steer.raw + 4 * pad.throttle.raw + 16 * pad.brake.raw;
    const stick = steeringStick === 'left' ? layout.leftX : layout.rightX;
    // Turning a wheel must not move the cursor of a menu.
    leftStickX = wheel ? 0 : cleanValue(gamepad.axes[layout.leftX], -1);
    leftStickY = layout.leftY === null ? 0 : cleanValue(gamepad.axes[layout.leftY], -1);
    pad.steer.raw = layout.steer ? readSteer(layout.steer, gamepad) : cleanValue(gamepad.axes[stick], -1);
    pad.steer.value = wheel
      ? travelPast(wheelDeadZone, pad.steer.raw, wheelRange)
      : travelPast(steeringDeadZone, pad.steer.raw, steeringSaturation);
    pad.steer.noise = watch.noise(layout.steer?.axis ?? stick, Number(doc.timeline.currentTime));
    readPedal(pad.throttle, gamepad, unit, padBindings.throttle, padSettings.throttleDeadZone);
    readPedal(pad.brake, gamepad, unit, padBindings.brake, padSettings.brakeDeadZone);
    if (Math.abs(pad.steer.raw + 4 * pad.throttle.raw + 16 * pad.brake.raw - before) > 0.02) busyAt = Number(doc.timeline.currentTime);
    pad.handbrake.value = isPressed(padBindings.handbrake) ? 1 : 0;
    padHorn = isPressed(padBindings.horn);
  }

  /** A wheel turns the car's wheel evenly; a stick is too short for that. */
  function steerOut(): number {
    return known?.layout.kind === 'wheel' ? pad.steer.value : applyCurve(padSettings.steeringCurve, pad.steer.value);
  }

  /** Whether the player, who has been using the keys, is now driving with the pad. A stray value is not enough. */
  function isTakenUp(now: number): boolean {
    const wait = !known!.standard || drivingKeyDown() ? DELIBERATE_MS : 0;
    let taken = false;
    for (let i = 0; i < padAxes.length; i++) {
      const axis = padAxes[i]!;
      const size = Math.abs(axis.value);
      if (size > axis.rest + PAD_TAKEOVER + axis.noise) {
        const side = Math.sign(axis.value);
        if (axis.side !== side) {
          axis.side = side;
          axis.since = now;
        }
        if (now - axis.since >= wait) taken = true;
      } else {
        axis.side = 0;
        if (size < axis.rest) axis.rest = size;
      }
    }
    return taken;
  }

  function readPad(): void {
    if (!focused) return;
    const now = Number(doc.timeline.currentTime);
    if (!padPresent) {
      if (now < askAt) return;
      askAt = now + ASK_AGAIN_MS;
    }
    const gamepad = lookForPad();
    if (!gamepad || !known) return;

    known.actuator = actuatorOf(gamepad); // Not promised to be there from the first moment.
    if (setup) {
      setup.look(gamepad, known.watch, now);
      if (setup.result) finishSetup();
      return;
    }
    const down = buttonsDown(known, gamepad);
    const fresh = down & ~padButtons;
    padButtons = down;
    spentButtons &= down;
    // An unknown device is offered a set-up as soon as it is touched, which takes no more than a button.
    if (fresh && padStatus()!.offerSetup && !drivingKeyDown()) useDevice('pad');
    for (let button = 0; button <= LOOSE_BUTTON; button++) {
      if (fresh & (1 << button)) pressButton(button);
    }
    if (setup || !known) return; // A listener has started the set-up.

    readControls(gamepad, known);
    if (!usingPad && isTakenUp(now)) {
      usingPad = true;
      for (let i = 0; i < padAxes.length; i++) padAxes[i]!.rest = 0;
      useDevice('pad');
    }
    deliverRumble();
  }

  function deliverRumble(): void {
    if (device !== 'pad' || !focused || !known?.actuator) return;
    rumble.deliver(known.actuator, padSettings.vibration, Number(doc.timeline.currentTime));
  }

  function padIsIdle(): boolean {
    for (let i = 0; i < padAxes.length; i++) if (padAxes[i]!.value !== 0) return false;
    return true;
  }

  function changePadSettings(next: PadSettings): void {
    padSettings = next;
    if (next.vibration === 0) rumble.stop(known?.actuator ?? null);
    savePadChoices(target, { settings: padSettings, bindings: padBindings });
  }

  // --- Focus ----------------------------------------------------------------

  function onBlur(): void {
    focused = false;
    releaseAll();
  }

  function onFocus(): void {
    focused = true;
  }

  function onVisibilityChange(): void {
    if (doc.hidden) onBlur();
    else focused = doc.hasFocus();
  }

  // --------------------------------------------------------------------------

  setBindings(DEFAULT_BINDINGS);
  lookForPad();

  // Bubble phase on the window: the interface sees a key first and can claim it
  // with preventDefault().
  target.addEventListener('keydown', onKeyDown);
  target.addEventListener('keyup', onKeyUp);
  target.addEventListener('blur', onBlur);
  target.addEventListener('focus', onFocus);
  target.addEventListener('gamepadconnected', lookForPad);
  target.addEventListener('gamepaddisconnected', lookForPad);
  doc.addEventListener('visibilitychange', onVisibilityChange);

  return {
    sample() {
      const now = Number(doc.timeline.currentTime);
      if (now - sampledAt > PAUSE_MS) forgetShifts();
      sampledAt = now;
      applyChanges(nextStepEnd());
      const throttle = takeLevel(held.throttle);
      const brake = takeLevel(held.brake);
      const left = takeLevel(held.steerLeft);
      const right = takeLevel(held.steerRight);
      const handbrake = takeLevel(held.handbrake);

      readPad();
      // Nudging the pad must not strand somebody who is driving with the keys.
      if (usingPad && throttle + brake + left + right + handbrake > 0 && padIsIdle()) {
        usingPad = false;
        useDevice('keyboard');
      }

      controls.analog = usingPad;
      controls.steer = usingPad
        ? steerOut()
        : left && right ? lastSteer : right - left;
      controls.throttle = usingPad ? pad.throttle.value : throttle;
      controls.brake = usingPad ? pad.brake.value : brake;
      controls.handbrake = usingPad ? pad.handbrake.value : handbrake;

      controls.shiftUp = pendingUp > 0;
      if (pendingUp > 0) pendingUp--;
      controls.shiftDown = pendingDown > 0;
      if (pendingDown > 0) pendingDown--;
      return controls;
    },

    held: (name) => name === 'horn' && (padHorn || hornKeys.some(isDown)),

    onAction(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    drainEvents(out) {
      readPad();
      for (let i = 0; i < events.length; i++) out.push(events[i]!);
      events.length = 0;
    },

    clearPending() {
      applyChanges(Infinity);
      frameTime = -Infinity;
      sampledAt = Number(doc.timeline.currentTime);
      for (const key of keys.values()) key.tapped = false;
      pendingUp = 0;
      pendingDown = 0;
      events.length = 0;
    },

    getBindings: () => bindings,
    setBindings,

    get activeDevice() {
      return device === 'pad' ? 'gamepad' : 'keyboard';
    },
    controlRows(layout) {
      if (device === 'keyboard') return keyRows(bindings, layout);
      return rowsOfPad();
    },
    getPad: padStatus,
    padRows: rowsOfPad,
    padButtonName: nameOfButton,
    isPadButtonDown: (button) => padButtons !== ALL_BUTTONS && (padButtons & (1 << button)) !== 0,
    describePads,

    startPadSetup() {
      if (!known) return false;
      letGoOfPad();
      padButtons = ALL_BUTTONS;
      rumble.stop(known.actuator);
      setup = createPadSetup(known.layout.kind);
      return true;
    },
    getPadSetup: () => setup?.status ?? null,
    skipPadSetupStep() {
      setup?.skip();
      if (setup?.result) finishSetup();
    },
    cancelPadSetup() {
      setup = null;
      padButtons = ALL_BUTTONS;
      if (known && !known.saved.asked) {
        known.saved.asked = true;
        saveDevice(target, known.id, known.saved);
      }
    },
    forgetPadSetup() {
      if (!known) return;
      delete known.saved.answers;
      changeLayout();
    },
    setPadKind(kind) {
      if (!known || known.layout.kind === kind) return;
      if (kind === guessKind(known.id)) delete known.saved.kind;
      else known.saved.kind = kind;
      changeLayout();
    },
    onPadChange(listener) {
      padListeners.add(listener);
      return () => padListeners.delete(listener);
    },
    onPadButton(listener) {
      buttonListeners.add(listener);
      return () => buttonListeners.delete(listener);
    },

    readPadLevels(out) {
      if (!known || setup || !focused) return false;
      out.steer.raw = pad.steer.raw;
      out.steer.out = steerOut();
      out.throttle.raw = pad.throttle.raw;
      out.throttle.out = pad.throttle.value;
      out.brake.raw = pad.brake.raw;
      out.brake.out = pad.brake.value;
      out.stickX = leftStickX;
      out.stickY = leftStickY;
      return true;
    },

    getPadSettings: () => padSettings,
    setPadSettings: (change) => changePadSettings(changedPadSettings(padSettings, change)),
    resetPadSettings: () => changePadSettings(DEFAULT_PAD_SETTINGS),
    getPadBindings: () => padBindings,
    setPadBindings(next) {
      padBindings = checkedPadBindings(next);
      padPresses = pressTable(padBindings);
      // A button that is down right now was not pressed for its new purpose.
      spentButtons |= padButtons;
      savePadChoices(target, { settings: padSettings, bindings: padBindings });
    },

    rumble(request) {
      if (device !== 'pad' || !focused || !known?.actuator) return;
      rumble.request(request, Number(doc.timeline.currentTime));
      deliverRumble();
    },

    dispose() {
      target.removeEventListener('keydown', onKeyDown);
      target.removeEventListener('keyup', onKeyUp);
      target.removeEventListener('blur', onBlur);
      target.removeEventListener('focus', onFocus);
      target.removeEventListener('gamepadconnected', lookForPad);
      target.removeEventListener('gamepaddisconnected', lookForPad);
      doc.removeEventListener('visibilitychange', onVisibilityChange);
      releaseAll();
      events.length = 0;
      listeners.clear();
      padListeners.clear();
      buttonListeners.clear();
      padPresent = false;
      askAt = Infinity;
      devices.length = 0;
      known = setup = null;
    },
  };
}

function isHeldAction(action: BoundAction): action is HeldAction {
  return (HELD_ACTIONS as readonly BoundAction[]).includes(action);
}

function isShiftAction(action: BoundAction): action is ShiftAction {
  return (SHIFT_ACTIONS as readonly BoundAction[]).includes(action);
}

function isEventAction(action: BoundAction): action is EventAction {
  return (EVENT_ACTIONS as readonly BoundAction[]).includes(action);
}

function isDown(key: Key): boolean {
  return key.down;
}

/** 1 if any of the keys is held or was tapped since the last call. */
function takeLevel(keys: Key[]): 0 | 1 {
  let level: 0 | 1 = 0;
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    if (key.down || key.tapped) level = 1;
    key.tapped = false;
  }
  return level;
}

/** The buttons that count once per press. Throttle, brake, handbrake and horn are held instead. */
function pressTable(bindings: PadBindings): Map<number, PressAction> {
  const table = new Map<number, PressAction>();
  for (const action of PAD_ACTIONS) {
    if (action === 'horn' || isHeldAction(action)) continue;
    for (const button of bindings[action]) table.set(button, action);
  }
  return table;
}

function actuatorOf(gamepad: Gamepad): PadActuator | null {
  const actuator = gamepad.vibrationActuator as PadActuator | null | undefined;
  return canRumble(actuator) ? actuator : null;
}

const isButtonPressed = (button: GamepadButton | undefined): boolean => button?.pressed === true;

/** Bit per place in the layout whose button is down, and one more for all buttons without a place. */
function buttonsDown({ layout, loose, watch }: PadDevice, gamepad: Gamepad): number {
  let bits = 0;
  for (let i = 0; i < PAD_BUTTON_COUNT; i++) if (isSourcePressed(layout.buttons[i], gamepad, watch)) bits |= 1 << i;
  for (let i = 0; i < loose.length; i++) if (isButtonPressed(gamepad.buttons[loose[i]!])) bits |= 1 << LOOSE_BUTTON;
  return bits;
}

/** How far an axis is from where it lies untouched, on its scale from -1 to 1. A d-pad is there or not. */
function awayFromRest({ watch }: PadDevice, axis: number, value: number): number {
  if (!Number.isFinite(value)) return 0;
  return watch.hat[axis] ? (hatStep(value) >= 0 ? 1 : 0) : Math.abs(value - watch.rest[axis]!);
}

/**
 * True when the focused element needs this key itself, for example Space on a
 * button or the arrows on a slider. Every other key still belongs to the game,
 * so a menu control that keeps focus cannot switch off the driving keys.
 */
function elementWantsKey(event: KeyboardEvent): boolean {
  const element = event.target as Partial<HTMLInputElement> | null;
  if (element?.isContentEditable) return true;
  const activates = event.code === 'Space' || event.code === 'Enter';
  const moves = event.code.startsWith('Arrow');
  switch (element?.tagName) {
    case 'TEXTAREA':
      return true;
    case 'SELECT':
      return activates || moves;
    case 'BUTTON':
    case 'A':
    case 'SUMMARY':
      return activates;
    case 'INPUT':
      switch (element.type) {
        case 'button':
        case 'checkbox':
        case 'submit':
          return activates;
        case 'radio':
        case 'range':
          return activates || moves;
        default:
          return true;
      }
    default:
      return false;
  }
}
