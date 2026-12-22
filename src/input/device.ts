/**
 * Any controller, wheel or pedal set as the pad the rest of this module knows:
 * a table that says which of the device's own axes and buttons stands in for
 * each place of the W3C "standard" pad. Where the browser does not know the
 * device the table is a guess, until the player has shown us (setup.ts).
 */

import { PAD_BUTTON, PAD_BUTTON_COUNT, cleanValue, type PadStyle, padButtonLabel } from './pad';

export type PadKind = 'pad' | 'wheel';
/** The part of a `Gamepad` that is read here. */
export type RawPad = Pick<Gamepad, 'axes' | 'buttons'>;

/** Sides of a d-pad in eighths of a turn, clockwise from the top. */
export type Side = 0 | 2 | 4 | 6;
/** One thing on the device that can be pressed. */
export type Source =
  | { readonly button: number }
  /** A pedal, trigger or lever: untouched at `rest`, all the way at `full`, in either direction. */
  | { readonly axis: number; readonly rest: number; readonly full: number }
  /** A d-pad that is reported as one axis. */
  | { readonly axis: number; readonly hat: Side };

export interface SteerSource {
  readonly axis: number;
  readonly left: number;
  readonly centre: number;
  readonly right: number;
}

export interface PadLayout {
  readonly kind: PadKind;
  /** What steers. Null: one of the two sticks, as the player has set it. */
  readonly steer: SteerSource | null;
  readonly leftX: number;
  /** For menus. Null where no such axis is known, or where it is a pedal. */
  readonly leftY: number | null;
  readonly rightX: number;
  /** By `PAD_BUTTON` number. */
  readonly buttons: readonly (Source | null)[];
}

// --- Reading ------------------------------------------------------------------------

/** Untouched d-pads lie outside the range of a real axis. */
const BEYOND = 1.01;
/** An axis that lies further out than this when untouched is a pedal or a trigger. */
const END = 0.9;

/** Which way a d-pad axis points, in eighths of a turn from the top, or -1. */
export function hatStep(value: number): number {
  const step = (value + 1) * 3.5;
  const near = Math.round(step);
  return near >= 0 && near <= 7 && Math.abs(step - near) < 0.2 ? near : -1;
}

/** How far it is pressed, 0 to 1. */
export function readSource(source: Source | null | undefined, pad: RawPad, watch: AxisWatch): number {
  if (!source) return 0;
  if ('button' in source) return cleanValue(pad.buttons[source.button]?.value, 0);
  const value = pad.axes[source.axis];
  if (!Number.isFinite(value)) return 0;
  if ('hat' in source) {
    const step = hatStep(value!);
    if (step < 0) return 0;
    const apart = (step - source.hat + 8) % 8;
    return apart <= 1 || apart === 7 ? 1 : 0; // A corner counts for both of its sides.
  }
  if (!watch.heard(source.axis)) return 0;
  return Math.min(Math.max((value! - source.rest) / (source.full - source.rest), 0), 1);
}

export function isPressed(source: Source | null | undefined, pad: RawPad, watch: AxisWatch): boolean {
  if (source && 'button' in source) return pad.buttons[source.button]?.pressed === true;
  return readSource(source, pad, watch) > 0.5;
}

/** -1 to 1. */
export function readSteer({ axis, left, centre, right }: SteerSource, pad: RawPad): number {
  const value = pad.axes[axis];
  if (!Number.isFinite(value)) return 0;
  const toRight = (value! - centre) / (right - centre);
  return toRight >= 0 ? Math.min(toRight, 1) : -Math.min((value! - centre) / (left - centre), 1);
}

// --- What an axis does when nobody touches it ------------------------------------------

/** Back and forth faster than this is not a hand. */
const JITTER_MS = 60;
const JITTER_TURNS = 3;
/** How long an axis is remembered as noisy. */
const NOISY_MS = 1000;

/**
 * Follows every axis of one device: where it lies when untouched, whether it is
 * a d-pad, and how much it trembles.
 */
export class AxisWatch {
  readonly rest: number[] = [];
  readonly hat: boolean[] = [];
  private readonly last: number[] = [];
  private readonly turnedAt: number[] = [];
  private readonly turnedFrom: number[] = [];
  private readonly rising: number[] = [];
  private readonly turns: number[] = [];
  private readonly swing: number[] = [];

  /** True when something was learned that the layout may depend on. */
  look(axes: readonly number[], now: number): boolean {
    let news = false;
    for (let i = 0; i < axes.length; i++) {
      const value = axes[i];
      if (!Number.isFinite(value)) continue;
      if (this.last[i] === undefined) {
        this.last[i] = this.rest[i] = this.turnedFrom[i] = value!;
        this.turnedAt[i] = now;
        this.rising[i] = this.turns[i] = this.swing[i] = 0;
        // Chrome on Windows files axes under their USB usage number; number 9 is the d-pad.
        this.hat[i] = i === 9 && axes.length === 10;
      }
      if (Math.abs(value!) > BEYOND && !this.hat[i]) news = this.hat[i] = true;
      if (value !== this.last[i]) {
        // Axes read exactly 0 until the device first reports them: that jump is no movement.
        if (!this.heard(i) && Math.abs(value!) > END) {
          this.rest[i] = value!;
          news = true;
        } else this.follow(i, value!, now);
        this.last[i] = value!;
      }
    }
    return news;
  }

  /** False while the device has never reported this axis. */
  heard(axis: number): boolean {
    return this.last[axis] !== 0 || this.rest[axis] !== 0 || this.rising[axis] !== 0;
  }

  /** Lies at one end when untouched, like a pedal. */
  atEnd(axis: number): boolean {
    return !this.hat[axis] && Math.abs(this.rest[axis] ?? 0) > END;
  }

  /** How far the axis trembles by itself. 0 for one that holds still or is moved by hand. */
  noise(axis: number, now: number): number {
    return this.turns[axis]! >= JITTER_TURNS && now - this.turnedAt[axis]! < NOISY_MS ? this.swing[axis]! : 0;
  }

  private follow(i: number, value: number, now: number): void {
    const rising = Math.sign(value - this.last[i]!);
    if (rising === this.rising[i]) return;
    const took = now - this.turnedAt[i]!;
    const swing = Math.abs(this.last[i]! - this.turnedFrom[i]!);
    if (took >= NOISY_MS) this.turns[i] = this.swing[i] = 0;
    if (took > 0 && took < JITTER_MS && swing > 0.02) {
      this.turns[i]!++;
      this.swing[i] = Math.max(this.swing[i]!, swing);
    }
    this.rising[i] = rising;
    this.turnedFrom[i] = this.last[i]!;
    this.turnedAt[i] = now;
  }
}

// --- Layouts --------------------------------------------------------------------------

const whole = (axis: number): SteerSource => ({ axis, left: -1, centre: 0, right: 1 });

/** Which of the device's buttons is in each place. */
type Places = Partial<Record<keyof typeof PAD_BUTTON, number>>;
function placed(places: Places): (Source | null)[] {
  const buttons: (Source | null)[] = Array.from({ length: PAD_BUTTON_COUNT }, () => null);
  for (const [name, button] of Object.entries(places)) buttons[PAD_BUTTON[name as keyof typeof PAD_BUTTON]] = { button };
  return buttons;
}

export function standardLayout(kind: PadKind): PadLayout {
  return {
    kind,
    steer: kind === 'wheel' ? whole(0) : null,
    leftX: 0,
    leftY: kind === 'wheel' ? null : 1,
    rightX: 2,
    buttons: placed(PAD_BUTTON),
  };
}

/** By name, or by the maker's and the product's USB numbers. */
const WHEEL_NAMES =
  /wheel|racing|driving force|momo|formula|fanatec|clubsport|podium|\bcsl\b|\bmoza\b|simagic|simucube|cammus|asetek|\bG(25|27|29|920|923)\b|\bT(80|128|150|248|300|500|598|818)/i;
const WHEEL_NUMBERS =
  /\b(046d\b.*\b(c24f|c26[0-9a-e]|c272|c29[4589ab]|ca0[34])|044f\b.*\b(b65[de]|b66[49def]|b677|b689|b69[26])|0eb7|346e)\b/i;

export function guessKind(id: string): PadKind {
  return WHEEL_NAMES.test(id) || WHEEL_NUMBERS.test(id) ? 'wheel' : 'pad';
}

/** Lower, right, left and upper button of the four, where a device does not count them like most do. */
const FACE_FROM_TOP = /\b(0079\b.*\b0006|0810\b.*\b0001|0e8f\b.*\b0003)\b/i;

/**
 * Pedal axes and shift paddles of common wheels. From memory, not tried on the
 * hardware: only a better start than none.
 */
const WHEELS: readonly { id: RegExp; throttle: number; brake: number; places: Places }[] = [
  {
    // Logitech G920 and the Xbox version of the G923.
    id: /\b046d\b.*\b(c26[12de])\b|\bG920\b/i,
    throttle: 1,
    brake: 2,
    places: { a: 0, b: 1, x: 2, y: 3, rb: 4, lb: 5, start: 6, back: 7, rightStick: 8, leftStick: 9 },
  },
  {
    // Logitech G25, G27, G29 and the PlayStation version of the G923.
    id: /\b046d\b|\bG2[579]\b|\bG923\b/i,
    throttle: 2,
    brake: 5,
    places: { a: 0, x: 1, b: 2, y: 3, rb: 4, lb: 5, back: 8, start: 9, rightStick: 10, leftStick: 11 },
  },
  {
    id: /\b044f\b|thrustmaster/i,
    throttle: 5,
    brake: 1,
    places: { lb: 0, rb: 1, a: 5, b: 4, x: 3, y: 2, back: 6, start: 7, leftStick: 8, rightStick: 9 },
  },
];

/** Something to drive with at once, from what the device says about itself. */
export function guessLayout(id: string, kind: PadKind, pad: RawPad, watch: AxisWatch): PadLayout {
  const axes = pad.axes.length;
  const count = pad.buttons.length;
  const { up, down, left, right, rt, lt } = PAD_BUTTON;
  let layout: { leftY: number | null; rightX: number; buttons: (Source | null)[] };

  /** Pressed away from the end where it lies. */
  const pedal = (axis: number, rest = watch.atEnd(axis) ? Math.sign(watch.rest[axis]!) : -1): Source => ({ axis, rest, full: -rest });
  const push = (axis: number, full: number): Source => ({ axis, rest: 0, full });

  if (kind === 'wheel') {
    const wheel = WHEELS.find((w) => w.id.test(id));
    const buttons = placed(wheel?.places ?? { a: 0, b: 1, x: 2, y: 3, rb: 4, lb: 5, back: 8, start: 9, leftStick: 10, rightStick: 11 });
    const pedals: number[] = [];
    for (let i = 1; i < axes; i++) if (watch.atEnd(i)) pedals.push(i);
    if (wheel && (pedals.includes(wheel.throttle) || pedals.includes(wheel.brake))) {
      buttons[rt] = pedal(wheel.throttle);
      buttons[lt] = pedal(wheel.brake);
    } else if (pedals.length > 0) {
      buttons[rt] = pedal(pedals[0]!);
      if (pedals.length > 1) buttons[lt] = pedal(pedals[1]!);
    } else {
      // Nothing lies at an end: both pedals share an axis, forward for the throttle.
      buttons[rt] = push(1, -1);
      buttons[lt] = push(1, 1);
    }
    layout = { leftY: null, rightX: 2, buttons };
  } else if (count >= 16 && axes <= 4) {
    layout = { leftY: 1, rightX: 2, buttons: placed(PAD_BUTTON) };
  } else if (count < 8) {
    // Too few for the usual places: the first ones drive.
    layout = { leftY: null, rightX: 2, buttons: placed({ rt: 0, lt: 1, a: 2, rb: 3, lb: 4, start: 5 }) };
  } else {
    const xbox: Places = { a: 0, b: 1, x: 2, y: 3, lb: 4, rb: 5, back: 6, start: 7, leftStick: 8, rightStick: 9 };
    const shoulders: Places = { lb: 4, rb: 5, lt: 6, rt: 7, back: 8, start: 9, leftStick: 10, rightStick: 11 };
    const usual: Places = FACE_FROM_TOP.test(id)
      ? { y: 0, b: 1, a: 2, x: 3, ...shoulders }
      : { x: 0, a: 1, b: 2, y: 3, ...shoulders };
    if (watch.atEnd(2) && watch.atEnd(5)) {
      // Linux: each trigger stands behind its stick.
      const buttons = placed({ ...xbox, leftStick: 9, rightStick: 10 });
      buttons[lt] = pedal(2);
      buttons[rt] = pedal(5);
      layout = { leftY: 1, rightX: 3, buttons };
    } else if (watch.atEnd(3) && watch.atEnd(4)) {
      // PlayStation pads read directly.
      const buttons = placed(usual);
      buttons[lt] = pedal(3);
      buttons[rt] = pedal(4);
      layout = { leftY: 1, rightX: 2, buttons };
    } else if (count <= 11 && axes >= 5) {
      // Xbox pads through the old Windows interface: both triggers on one axis.
      const buttons = placed(xbox);
      buttons[lt] = push(2, 1);
      buttons[rt] = push(2, -1);
      layout = { leftY: 1, rightX: 3, buttons };
    } else {
      layout = { leftY: 1, rightX: 2, buttons: placed(usual) };
    }
  }

  const { buttons } = layout;
  const hat = watch.hat.indexOf(true);
  if (hat >= 0) {
    buttons[up] = { axis: hat, hat: 0 };
    buttons[right] = { axis: hat, hat: 2 };
    buttons[down] = { axis: hat, hat: 4 };
    buttons[left] = { axis: hat, hat: 6 };
  } else if (axes === 8) {
    buttons[left] = push(6, -1);
    buttons[right] = push(6, 1);
    buttons[up] = push(7, -1);
    buttons[down] = push(7, 1);
  } else if (count >= 16 && kind === 'pad') {
    for (const side of [up, down, left, right]) buttons[side] = { button: side };
  }
  // Places for buttons the device does not have.
  for (let i = 0; i < buttons.length; i++) {
    const source = buttons[i];
    if (source && 'button' in source ? source.button >= count : source && source.axis >= axes) buttons[i] = null;
  }
  return { kind, steer: kind === 'wheel' ? whole(0) : null, leftX: 0, ...layout };
}

// --- What the player has shown ------------------------------------------------------------

/** `buttons` by `PAD_BUTTON` number: the places that were set up. */
export interface PadAnswers {
  readonly steer?: SteerSource;
  readonly buttons: Readonly<Record<number, Source>>;
}

export function sameSource(a: Source | null | undefined, b: Source | null | undefined): boolean {
  if (!a || !b) return false;
  if ('button' in a || 'button' in b) return 'button' in a && 'button' in b && a.button === b.button;
  if (a.axis !== b.axis) return false;
  if ('hat' in a || 'hat' in b) return 'hat' in a && 'hat' in b && a.hat === b.hat;
  return a.full - a.rest > 0 === b.full - b.rest > 0;
}

export function withAnswers(guess: PadLayout, { steer, buttons: shown }: PadAnswers): PadLayout {
  const buttons = [...guess.buttons];
  const used = steer ? [steer.axis] : [];
  for (const [key, source] of Object.entries(shown)) {
    const place = Number(key);
    // Whatever the guess had here takes the place this one leaves, so that no button is lost.
    const from = buttons.findIndex((other) => sameSource(other, source));
    if (from >= 0) buttons[from] = shown[from] ? null : buttons[place]!;
    buttons[place] = source;
    if ('rest' in source) used.push(source.axis);
  }
  // An axis that drives the car must not press anything else as well.
  for (let i = 0; i < buttons.length; i++) {
    const source = buttons[i];
    if (source && 'rest' in source && !shown[i] && used.includes(source.axis)) buttons[i] = null;
  }
  const leftY = guess.leftY !== null && used.includes(guess.leftY) ? null : guess.leftY;
  return { ...guess, steer: steer ?? guess.steer, leftY, buttons };
}

// --- Names -----------------------------------------------------------------------------------

const SIDES = { 0: 'D-pad up', 2: 'D-pad right', 4: 'D-pad down', 6: 'D-pad left' } as const;

/**
 * Buttons are counted from 1, as they are printed on many pads and shown by
 * Windows. With `style` it is a pad whose buttons the browser knows by name.
 */
export function sourceLabel(source: Source, style?: PadStyle): string {
  if ('button' in source) return style ? padButtonLabel(source.button, style) : `Button ${source.button + 1}`;
  if ('hat' in source) return SIDES[source.hat];
  return `Axis ${source.axis + 1}`;
}

// --- Kept between visits, by device id --------------------------------------------------------

const STORAGE_KEY = 'night-pass.pad-layouts';

export interface SavedDevice {
  /** Only where the player disagreed with the guess. */
  kind?: PadKind;
  answers?: PadAnswers;
  /** The player has been offered the set-up. */
  asked?: boolean;
}

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isIndex = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0 && (value as number) < 64;

function cleanSource(value: unknown): Source | null {
  const v = value as Record<string, unknown> | null;
  if (isIndex(v?.['button'])) return { button: v['button'] };
  if (!isIndex(v?.['axis'])) return null;
  const { axis, rest, full, hat } = v;
  if (hat === 0 || hat === 2 || hat === 4 || hat === 6) return { axis, hat };
  return isNumber(rest) && isNumber(full) && Math.abs(full - rest) > 0.1 ? { axis, rest, full } : null;
}

function cleanSteer(value: unknown): SteerSource | null {
  const { axis, left, centre, right } = (value ?? {}) as Record<string, unknown>;
  if (!isIndex(axis) || !isNumber(left) || !isNumber(centre) || !isNumber(right)) return null;
  return (centre - left) * (right - centre) > 0.01 ? { axis, left, centre, right } : null;
}

type Shelf = Record<string, unknown>;
function readShelf(target: Window): Shelf {
  try {
    const all: unknown = JSON.parse(target.localStorage.getItem(STORAGE_KEY) ?? '{}');
    return all && typeof all === 'object' && !Array.isArray(all) ? (all as Shelf) : {};
  } catch {
    return {}; // Blocked or unreadable.
  }
}

export function loadDevice(target: Window, id: string): SavedDevice {
  const shelf = readShelf(target);
  const saved = (Object.hasOwn(shelf, id) ? shelf[id] : null) as Record<string, unknown> | null;
  const result: SavedDevice = {};
  if (!saved || typeof saved !== 'object') return result;
  if (saved['kind'] === 'pad' || saved['kind'] === 'wheel') result.kind = saved['kind'];
  if (saved['asked'] === true) result.asked = true;
  const answers = saved['answers'] as { steer?: unknown; buttons?: unknown } | undefined;
  if (answers && typeof answers === 'object') {
    const steer = cleanSteer(answers.steer);
    const buttons: Record<number, Source> = {};
    for (const [key, value] of Object.entries(answers.buttons ?? {})) {
      const source = cleanSource(value);
      if (source && isIndex(Number(key)) && Number(key) < PAD_BUTTON_COUNT) buttons[Number(key)] = source;
    }
    if (steer || Object.keys(buttons).length > 0) result.answers = { ...(steer && { steer }), buttons };
  }
  return result;
}

export function saveDevice(target: Window, id: string, saved: SavedDevice): void {
  try {
    const shelf = readShelf(target);
    // Defined rather than assigned: an id is whatever the device calls itself.
    Object.defineProperty(shelf, id, { value: saved, enumerable: true, configurable: true, writable: true });
    target.localStorage.setItem(STORAGE_KEY, JSON.stringify(shelf));
  } catch {
    // Full or blocked: it still holds for this session.
  }
}
