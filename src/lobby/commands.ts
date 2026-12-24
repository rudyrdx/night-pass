import { newControls } from '../game/recording';
import type { Command } from './packets';

export const WINDOW = 96;
const PREFILL = 8;
export const neutral = (): Command => ({ ...newControls(), reset: false });

/** Host-side playout. One resolved guest command per host tick, including short gaps. */
export class Commands {
  private readonly waiting = new Map<number, Command>();
  private newest = 0;
  private last = neutral();
  private playing = false;
  private missed = 0;
  private waited = 0;
  ack = 0;
  gaps = 0;

  add(first: number, commands: readonly Command[]) {
    if (first + commands.length - 1 > this.ack + WINDOW) return;
    for (let i = 0; i < commands.length; i++) {
      const id = first + i;
      if (id <= this.ack || this.waiting.has(id)) continue;
      this.waiting.set(id, commands[i]);
      this.newest = Math.max(id, this.newest);
    }
  }

  next(): Command | null {
    // An isolated reliable shift can overtake the first fast bundle. Give the gap one send interval.
    if (!this.playing && this.newest - this.ack >= PREFILL &&
        (this.waiting.has(this.ack + 1) || ++this.waited > 4)) {
      this.playing = true;
      this.waited = 0;
    }
    if (!this.playing && !this.ack) return null; // Keep the car at the initial checkpoint.
    if (this.playing) {
      const command = this.waiting.get(++this.ack);
      if (command) {
        this.waiting.delete(this.ack);
        this.missed = 0;
        this.last = command;
        return command;
      }
      this.gaps++;
      // A stalled sender must be able to catch up. Stop consuming IDs until refilled.
      if (this.ack >= this.newest && this.missed >= 3) this.playing = false;
    }
    const keep = Math.max(0, Math.min(1, (12 - ++this.missed) / 8));
    const last = this.last;
    return { ...neutral(), analog: last.analog, steer: last.steer * keep, throttle: last.throttle * keep,
      brake: last.brake * keep, handbrake: last.handbrake * keep };
  }
}
