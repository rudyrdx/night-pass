/** Text for the camera overlay. Times are in seconds. */

const two = (n: number): string => (n < 10 ? '0' + n : String(n));

/** 83.42 -> "1:23.4" (digits = 1) or "1:23.42" (digits = 2). Cuts, never rounds up. */
export function clock(seconds: number, digits: 1 | 2): string {
  const scale = digits === 1 ? 10 : 100;
  const t = Math.max(0, Math.floor(seconds * scale + 1e-6));
  const whole = Math.floor(t / scale);
  const part = t % scale;
  return `${Math.floor(whole / 60)}:${two(whole % 60)}.${digits === 1 ? part : two(part)}`;
}

/** A signed difference: "-0.3", "+1.2"; zero carries no sign. */
export function difference(seconds: number, digits: 1 | 2): string {
  const text = Math.abs(seconds).toFixed(digits);
  if (Number(text) === 0) return ' ' + text;
  return (seconds < 0 ? '-' : '+') + text;
}

/** Drift points: "12,480". */
export const points = (value: number): string => String(Math.round(value)).replace(/\B(?=(\d{3})+$)/g, ',');

export const horsepower = (power: number): string => `${power} hp`;

/** The camera's name for a clip: "REC 0014". */
export const clipName = (clip: number): string => `REC ${String(clip).padStart(4, '0')}`;

/** "2026/12/22 01:12:07" */
export function stamp(d: Date): string {
  return (
    `${d.getFullYear()}/${two(d.getMonth() + 1)}/${two(d.getDate())} ` +
    `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`
  );
}
