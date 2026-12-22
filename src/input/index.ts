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

export * from './bindings';
export {
  DEFAULT_PAD_BINDINGS,
  DEFAULT_PAD_SETTINGS,
  PAD_ACTIONS,
  PAD_BUTTON,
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
export type { RumbleRequest } from './rumble';

export interface InputEvent {
  readonly type: EventAction;
}

export interface PadStatus {
  /** For the player, for example "Xbox 360 Controller". */
  readonly name: string;
  /** Whose symbols its buttons carry, for `padButtonLabel`. */
  readonly style: PadStyle;
  /** False when the browser does not know its layout. Such a controller cannot drive. */
  readonly usable: boolean;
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
 * 'connected' and 'disconnected': a controller came or went. 'active' and
 * 'inactive': the player switched to it, or back to the keyboard. `pad` is the
 * controller as it is now; for 'disconnected', as it was just before, so
 * `pad.active` tells whether the player has just lost the controls.
 */
export interface PadEvent {
  readonly type: 'connected' | 'disconnected' | 'active' | 'inactive';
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
  onPadChange(listener: (event: PadEvent) => void): () => void;
  /**
   * Hears every press of any button, bound or not, by its number: for "press any
   * button", menus and rebinding. If a listener returns true the press is used up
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
const ALL_BUTTONS = ~0;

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

  let focused = doc.hasFocus();
  /** Whether `Controls` come from the pad. */
  let usingPad = false;
  /**
   * What the player has in their hands. The same, except that it outlasts a loss
   * of focus, and that a pad counts from the moment it appears: browsers show
   * it only once it is touched.
   */
  let device: 'keyboard' | 'pad' = 'keyboard';
  /** Asking for the gamepads allocates, so it is only done once one has shown up. */
  let padPresent = false;
  let known: { id: string; index: number; usable: boolean; actuator: PadActuator | null } | null = null;
  /** Bit per button that was down at the last look. */
  let padButtons = 0;
  /** Bit per button whose press has been used up: it does nothing until it is let go. */
  let spentButtons = 0;
  let padHorn = false;
  const pad: Record<'steer' | 'throttle' | 'brake' | 'handbrake', PadAxis> = {
    steer: { raw: 0, value: 0, rest: 0 },
    throttle: { raw: 0, value: 0, rest: 0 },
    brake: { raw: 0, value: 0, rest: 0 },
    handbrake: { raw: 0, value: 0, rest: 0 },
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
      if (key.action === 'shiftUp' || key.action === 'shiftDown') {
        trigger(key.action);
        continue;
      }
      key.tapped = true;
      if (key.action === 'steerLeft') lastSteer = -1;
      else if (key.action === 'steerRight') lastSteer = 1;
      if (usingPad) {
        usingPad = false;
        for (const axis of padAxes) axis.rest = Math.abs(axis.value);
      }
      useDevice('keyboard');
    }
    if (count > 0) changes.splice(0, count);
  }

  // --- Gamepad --------------------------------------------------------------

  /** The first controller whose layout is known, or failing that the first one. */
  function findPad(): Gamepad | null {
    let pads: (Gamepad | null)[];
    try {
      pads = target.navigator.getGamepads();
    } catch {
      return null; // Missing, or forbidden by a page that embeds the game.
    }
    let other: Gamepad | null = null;
    for (let i = 0; i < pads.length; i++) {
      const candidate = pads[i];
      if (!candidate?.connected) continue;
      if (candidate.mapping === 'standard') return candidate;
      other ??= candidate;
    }
    return other;
  }

  function padStatus(): PadStatus | null {
    if (!known) return null;
    return {
      name: padName(known.id),
      style: padStyle(known.id),
      usable: known.usable,
      active: device === 'pad',
      vibration: known.actuator !== null,
    };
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

  /** The controller as it is now, or null if there is none that can drive. Announces one that came or went. */
  function lookForPad(): Gamepad | null {
    const found = findPad();
    const usable = found?.mapping === 'standard';
    if (found?.id !== known?.id || found?.index !== known?.index || usable !== (known?.usable ?? false)) {
      const lost = padStatus();
      if (lost) {
        rumble.stop(known!.actuator);
        known = null;
        usingPad = false;
        padHorn = false;
        device = 'keyboard';
        for (const axis of padAxes) axis.raw = axis.value = axis.rest = 0;
        tellPadListeners('disconnected', lost);
      }
      if (found) {
        known = { id: found.id, index: found.index, usable, actuator: actuatorOf(found) };
        // The press that made the browser show it only says hello.
        padButtons = buttonsDown(found);
        spentButtons = 0;
        if (usable && !HELD_ACTIONS.some((action) => held[action].some(isDown))) device = 'pad';
        tellPadListeners('connected', padStatus()!);
      }
      padPresent = known !== null;
    }
    return usable ? found : null;
  }

  function pressButton(button: number): void {
    for (const listener of buttonListeners) if (listener(button) === true) spentButtons |= 1 << button;
    const action = padPresses.get(button);
    if (action && !(spentButtons & (1 << button))) trigger(action);
  }

  /** How far the pedal is pressed: its strongest button counts. */
  function readPedal(axis: PadAxis, gamepad: Gamepad, buttons: readonly number[], deadZone: number): void {
    let most = 0;
    for (let i = 0; i < buttons.length; i++) {
      if (spentButtons & (1 << buttons[i]!)) continue;
      most = Math.max(most, cleanValue(gamepad.buttons[buttons[i]!]?.value, 0));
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

  function readPad(): void {
    if (!padPresent || !focused) return;
    const gamepad = lookForPad();
    if (!gamepad) return;

    known!.actuator = actuatorOf(gamepad); // Not promised to be there from the first moment.
    const down = buttonsDown(gamepad);
    const fresh = down & ~padButtons;
    padButtons = down;
    spentButtons &= down;
    for (let button = 0; button < PAD_BUTTON_COUNT; button++) {
      if (fresh & (1 << button)) pressButton(button);
    }

    const { steeringStick, steeringDeadZone, steeringSaturation, throttleDeadZone, brakeDeadZone } = padSettings;
    leftStickX = cleanValue(gamepad.axes[0], -1);
    leftStickY = cleanValue(gamepad.axes[1], -1);
    pad.steer.raw = steeringStick === 'left' ? leftStickX : cleanValue(gamepad.axes[2], -1);
    pad.steer.value = travelPast(steeringDeadZone, pad.steer.raw, steeringSaturation);
    readPedal(pad.throttle, gamepad, padBindings.throttle, throttleDeadZone);
    readPedal(pad.brake, gamepad, padBindings.brake, brakeDeadZone);
    pad.handbrake.value = isPressed(padBindings.handbrake) ? 1 : 0;
    padHorn = isPressed(padBindings.horn);

    if (!usingPad) {
      for (let i = 0; i < padAxes.length; i++) {
        const axis = padAxes[i]!;
        const size = Math.abs(axis.value);
        if (size > axis.rest + PAD_TAKEOVER) usingPad = true;
        else if (size < axis.rest) axis.rest = size;
      }
      if (usingPad) {
        for (let i = 0; i < padAxes.length; i++) padAxes[i]!.rest = 0;
        useDevice('pad');
      }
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
        ? applyCurve(padSettings.steeringCurve, pad.steer.value)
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
      return padRows(padBindings, padSettings.steeringStick, padStyle(known?.id ?? ''));
    },
    getPad: padStatus,
    onPadChange(listener) {
      padListeners.add(listener);
      return () => padListeners.delete(listener);
    },
    onPadButton(listener) {
      buttonListeners.add(listener);
      return () => buttonListeners.delete(listener);
    },

    readPadLevels(out) {
      if (!known?.usable || !focused) return false;
      out.steer.raw = pad.steer.raw;
      out.steer.out = applyCurve(padSettings.steeringCurve, pad.steer.value);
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
      known = null;
    },
  };
}

function isHeldAction(action: BoundAction): action is HeldAction {
  return (HELD_ACTIONS as readonly BoundAction[]).includes(action);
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

/** Bit per button that is down. */
function buttonsDown(gamepad: Gamepad): number {
  let bits = 0;
  for (let i = 0; i < PAD_BUTTON_COUNT; i++) if (gamepad.buttons[i]?.pressed === true) bits |= 1 << i;
  return bits;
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
