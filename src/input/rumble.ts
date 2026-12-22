/**
 * Delivers vibration to a controller. The game may ask every frame and from
 * several places at once: on each motor the strongest request wins for as long
 * as it lasts, so road noise cannot cut off the thump of an impact.
 */

/** How strongly each motor should turn, 0 to 1, and for how long. */
export interface RumbleRequest {
  /** The heavy motor: impacts, kerbs, sliding. */
  low: number;
  /** The light motor: engine, road texture. */
  high: number;
  /** Motors inside the triggers. Only some controllers have them; elsewhere these two do nothing. */
  leftTrigger?: number;
  rightTrigger?: number;
  /** Milliseconds. For something that goes on, ask again every frame with about 80. */
  ms: number;
}

/** `Gamepad.vibrationActuator`, as far as this browser and this controller have it. */
export interface PadActuator {
  readonly effects?: readonly string[];
  playEffect?(type: string, params: object): Promise<unknown> | undefined;
  reset?(): Promise<unknown> | undefined;
}

export interface Rumble {
  request(request: RumbleRequest, now: number): void;
  /** Send what is due. Call once per frame as well, so that nothing waits for the next request. */
  deliver(actuator: PadActuator, strength: number, now: number): void;
  /** Silence at once, and forget all requests. */
  stop(actuator: PadActuator | null): void;
}

const MOTORS = ['low', 'high', 'leftTrigger', 'rightTrigger'] as const;
/** Every message goes to another process and then over USB or Bluetooth: at most one per this many ms... */
const SEND_GAP_MS = 50;
/** ...unless a motor gets this much stronger. An impact must be felt when it happens. */
const JUMP = 0.25;
/** The browser refuses longer effects. */
const LONGEST_MS = 5000;

export function canRumble(actuator: PadActuator | null | undefined): actuator is PadActuator {
  return typeof actuator?.playEffect === 'function' && actuator.effects?.length !== 0;
}

export function createRumble(): Rumble {
  // The strongest request on each motor, and the one that carries on when it is over.
  const level = MOTORS.map(() => 0);
  const until = MOTORS.map(() => 0);
  const nextLevel = MOTORS.map(() => 0);
  const nextUntil = MOTORS.map(() => 0);
  /** What the controller was last told, after scaling. */
  const sent = MOTORS.map(() => 0);
  let sentAt = -Infinity;
  let sentUntil = 0;

  function endExpired(motor: number, now: number): void {
    if (now < until[motor]!) return;
    level[motor] = now < nextUntil[motor]! ? nextLevel[motor]! : 0;
    until[motor] = nextUntil[motor]!;
    nextUntil[motor] = 0;
  }

  return {
    request(request, now) {
      if (!(request.ms > 0)) return;
      // Shorter than the gap could be over before it is sent; no motor reacts that fast anyway.
      const end = now + Math.min(Math.max(request.ms, SEND_GAP_MS), LONGEST_MS);
      for (let i = 0; i < MOTORS.length; i++) {
        const asked = request[MOTORS[i]!];
        const value = Number.isFinite(asked) ? Math.min(Math.max(asked!, 0), 1) : 0;
        endExpired(i, now);
        if (value === level[i]) {
          until[i] = Math.max(until[i]!, end);
        } else if (value < level[i]!) {
          nextLevel[i] = value;
          nextUntil[i] = end;
        } else {
          if (until[i]! > end) {
            nextLevel[i] = level[i]!;
            nextUntil[i] = until[i]!;
          }
          level[i] = value;
          until[i] = end;
        }
      }
    },

    deliver(actuator, strength, now) {
      const playing = now < sentUntil;
      let end = 0;
      let changed = !playing;
      let jump = false;
      for (let i = 0; i < MOTORS.length; i++) {
        endExpired(i, now);
        const value = level[i]! * strength;
        const before = playing ? sent[i]! : 0;
        if (value > 0) end = Math.max(end, until[i]!, nextLevel[i]! > 0 ? nextUntil[i]! : 0);
        if (value !== before) changed = true;
        if (value >= before + JUMP) jump = true;
      }
      if (end === 0) return;
      // The same again is only needed when the last message is about to run out.
      if (!changed && (end === sentUntil || sentUntil - now > SEND_GAP_MS)) return;
      if (now - sentAt < SEND_GAP_MS && !jump) return;

      for (let i = 0; i < MOTORS.length; i++) sent[i] = level[i]! * strength;
      sentAt = now;
      sentUntil = end;
      const triggers = sent[2]! + sent[3]! > 0 && actuator.effects?.includes('trigger-rumble');
      attempt(() =>
        actuator.playEffect?.(triggers ? 'trigger-rumble' : 'dual-rumble', {
          startDelay: 0,
          duration: end - now,
          strongMagnitude: sent[0],
          weakMagnitude: sent[1],
          ...(triggers && { leftTrigger: sent[2], rightTrigger: sent[3] }),
        }),
      );
    },

    stop(actuator) {
      until.fill(0);
      nextUntil.fill(0);
      level.fill(0);
      if (sentUntil > 0) attempt(() => actuator?.reset?.());
      sentUntil = 0;
      sentAt = -Infinity;
    },
  };
}

/** Vibration is a nicety: whatever goes wrong with it, the game carries on. */
function attempt(send: () => Promise<unknown> | undefined): void {
  try {
    send()?.catch(() => {});
  } catch {
    // Not supported after all.
  }
}
