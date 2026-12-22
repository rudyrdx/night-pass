/**
 * Stand-in overlay: speed, gear, revs and lap times as plain text. Used when
 * src/ui is missing or cannot run. It reads through a small function so that
 * it works with the real game module and with the stand-in loop alike.
 */

export interface HudData {
  speedKmh: number;
  gear: number;
  rpm: number;
  lap: number;
  /** Seconds, or null before the clock starts. */
  lapTime: number | null;
  delta: number | null;
  last: number | null;
  best: number | null;
  note?: string;
}

const fmt = (t: number | null | undefined): string => {
  if (t === null || t === undefined) return '--:--.---';
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(3).padStart(6, '0')}`;
};

export function createStubUI(root: HTMLElement, read: () => HudData, onStart: () => void): void {
  const el = document.createElement('div');
  el.style.cssText = 'position:fixed;left:16px;bottom:14px;font:13px/1.45 ui-monospace,Consolas,monospace;color:#e8e0d0;text-shadow:0 0 4px #000;pointer-events:none;white-space:pre;opacity:.85';
  root.appendChild(el);
  const hint = document.createElement('div');
  hint.style.cssText = 'position:fixed;left:0;right:0;top:42%;text-align:center;font:15px ui-monospace,Consolas,monospace;color:#e8e0d0;text-shadow:0 0 6px #000;pointer-events:none';
  hint.textContent = 'press any key';
  root.appendChild(hint);
  // The key that starts the game is not swallowed: a held W drives off at once.
  const begin = (): void => {
    hint.remove();
    window.removeEventListener('keydown', begin);
    window.removeEventListener('pointerdown', begin);
    onStart();
  };
  window.addEventListener('keydown', begin);
  window.addEventListener('pointerdown', begin);
  setInterval(() => {
    const d = read();
    const gear = d.gear === -1 ? 'R' : d.gear === 0 ? 'N' : String(d.gear);
    const delta = d.delta === null ? '' : `  ${d.delta >= 0 ? '+' : ''}${d.delta.toFixed(2)}`;
    el.textContent =
      `${d.speedKmh.toFixed(0).padStart(4)} km/h   gear ${gear}   ${d.rpm.toFixed(0).padStart(4)} rpm\n` +
      `lap ${d.lap}  ${fmt(d.lapTime)}${delta}${d.note ? '   ' + d.note : ''}\n` +
      `last ${fmt(d.last)}   best ${fmt(d.best)}`;
  }, 100);
}
