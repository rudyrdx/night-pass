/** A window made of nothing but events, a clock, a focus flag and a list of gamepads. */

class FakeDocument extends EventTarget {
  hidden = false;
  focused = true;
  /** Time of the current rendered frame, ms. */
  readonly timeline = { currentTime: 1000 };
  hasFocus(): boolean {
    return this.focused;
  }
}

/** One call to playEffect or reset. */
export interface Effect {
  type: string;
  at: number;
  duration?: number;
  strongMagnitude?: number;
  weakMagnitude?: number;
  leftTrigger?: number;
  rightTrigger?: number;
}

export interface FakePad {
  id: string;
  index: number;
  connected: boolean;
  mapping: string;
  axes: number[];
  buttons: { pressed: boolean; value: number }[];
  vibrationActuator?: unknown;
}

interface KeyInit {
  repeat?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  /** When it happened, ms. Defaults to the time of the current frame. */
  timeStamp?: number;
  /** Pretend the event was sent to this element. */
  target?: object;
}

export class FakeStorage {
  readonly items = new Map<string, string>();
  getItem(name: string): string | null {
    return this.items.get(name) ?? null;
  }
  setItem(name: string, value: string): void {
    this.items.set(name, value);
  }
}

export class FakeWindow extends EventTarget {
  readonly document = new FakeDocument();
  pads: (FakePad | null)[] = [null, null, null, null];
  gamepadReads = 0;
  /** Hand it to another window to play a reload of the page. */
  localStorage = new FakeStorage();
  readonly navigator = {
    getGamepads: () => {
      this.gamepadReads++;
      return this.pads;
    },
  };

  asWindow(): Window {
    return this as unknown as Window;
  }

  /** Returns true when the browser's own handling was prevented. */
  key(type: 'keydown' | 'keyup', code: string, init: KeyInit = {}): boolean {
    const { target, timeStamp = this.document.timeline.currentTime, ...fields } = init;
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, {
      code,
      repeat: false,
      ctrlKey: false,
      altKey: false,
      metaKey: false,
      shiftKey: false,
      ...fields,
    });
    Object.defineProperty(event, 'timeStamp', { value: timeStamp });
    if (target) Object.defineProperty(event, 'target', { value: target });
    this.dispatchEvent(event);
    return event.defaultPrevented;
  }

  down(code: string, init?: KeyInit): boolean {
    return this.key('keydown', code, init);
  }

  up(code: string, init?: KeyInit): boolean {
    return this.key('keyup', code, init);
  }

  tap(code: string): void {
    this.down(code);
    this.up(code);
  }

  blur(): void {
    this.document.focused = false;
    this.dispatchEvent(new Event('blur'));
  }

  focus(): void {
    this.document.focused = true;
    this.dispatchEvent(new Event('focus'));
  }

  setHidden(hidden: boolean): void {
    this.document.hidden = hidden;
    this.document.dispatchEvent(new Event('visibilitychange'));
  }

  /** The browser shows the pad with whatever `prepare` has pressed already down. */
  connectPad(mapping = 'standard', prepare?: (pad: FakePad) => void): FakePad {
    const pad: FakePad = {
      id: 'Xbox 360 Controller (XInput STANDARD GAMEPAD)',
      index: 1,
      connected: true,
      mapping,
      axes: [0, 0, 0, 0],
      buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })),
    };
    prepare?.(pad);
    this.pads[1] = pad;
    this.dispatchEvent(new Event('gamepadconnected'));
    return pad;
  }

  disconnectPad(): void {
    this.pads[1] = null;
    this.dispatchEvent(new Event('gamepaddisconnected'));
  }
}

export function setButton(pad: FakePad, index: number, value: number): void {
  pad.buttons[index] = { pressed: value > 0, value };
}
