/**
 * Stand-in keyboard input. Replaced by src/input when it exists. It follows
 * the one-route rule of InputSource: non-driving keys come out of
 * drainEvents() only, with the same names as src/input's EVENT_ACTIONS.
 */
import type { Controls, InputSource } from '../types';

const EVENT_KEYS: Record<string, string> = {
  Escape: 'pause',
  KeyP: 'pause',
  Backspace: 'restartLap',
  Enter: 'respawn',
  KeyG: 'toggleGhost',
  KeyL: 'toggleHighBeam',
  KeyH: 'toggleOverlay',
  KeyM: 'toggleMusic',
  KeyN: 'nextTrack',
};

export function createStubInput(target: Window): InputSource {
  const down = new Set<string>();
  const pending: { type: string }[] = [];
  let up = false;
  let dn = false;
  let lastSteer = 0; // the steer key pressed last wins
  const controls: Controls = { steer: 0, throttle: 0, brake: 0, handbrake: 0, shiftUp: false, shiftDown: false, analog: false };
  const isLeft = (c: string): boolean => c === 'KeyA' || c === 'ArrowLeft';
  const isRight = (c: string): boolean => c === 'KeyD' || c === 'ArrowRight';
  const onDown = (e: KeyboardEvent): void => {
    if (e.code.startsWith('Arrow') || e.code === 'Space' || e.code === 'Backspace') e.preventDefault();
    if (e.repeat) return;
    down.add(e.code);
    if (isLeft(e.code)) lastSteer = -1;
    if (isRight(e.code)) lastSteer = 1;
    if (e.code === 'KeyE' || e.code === 'Period') up = true;
    if (e.code === 'KeyQ' || e.code === 'Comma') dn = true;
    const type = EVENT_KEYS[e.code];
    if (type) pending.push({ type });
  };
  const onUp = (e: KeyboardEvent): void => {
    down.delete(e.code);
  };
  const onBlur = (): void => down.clear();
  target.addEventListener('keydown', onDown);
  target.addEventListener('keyup', onUp);
  target.addEventListener('blur', onBlur);
  const has = (...codes: string[]): boolean => codes.some((c) => down.has(c));
  return {
    sample(): Controls {
      const left = has('KeyA', 'ArrowLeft');
      const right = has('KeyD', 'ArrowRight');
      controls.steer = left && right ? lastSteer : right ? 1 : left ? -1 : 0;
      controls.throttle = has('KeyW', 'ArrowUp') ? 1 : 0;
      controls.brake = has('KeyS', 'ArrowDown') ? 1 : 0;
      controls.handbrake = has('Space') ? 1 : 0;
      controls.shiftUp = up;
      controls.shiftDown = dn;
      up = false;
      dn = false;
      return controls;
    },
    drainEvents(out: { type: string }[]): void {
      for (const e of pending) out.push(e);
      pending.length = 0;
    },
    clearPending(): void {
      pending.length = 0;
      up = false;
      dn = false;
    },
    dispose(): void {
      target.removeEventListener('keydown', onDown);
      target.removeEventListener('keyup', onUp);
      target.removeEventListener('blur', onBlur);
    },
  };
}
