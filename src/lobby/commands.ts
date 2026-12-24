import { SIM_HZ } from '../core/types';
import { newControls } from '../game/recording';
import type { Command } from './packets';

export const WINDOW = 96;
const PREFILL = 8;
/** What a queue that has just been filled falls to before the next bundle comes in. */
const SPARE = PREFILL / 2;
/** A reset settles the car for 180 ticks' worth of work, so one in half a second is all a driver gets. */
export const RESET_GAP = SIM_HZ / 2;
export const neutral = (): Command => ({ ...newControls(), reset: false });

/** Host-side playout. One resolved guest command per host tick, including short gaps. */
export class Commands {
  private readonly waiting = new Map<number, Command>();
  private newest = 0;
  private last = neutral();
  private playing = false;
  private missed = 0;
  private waited = 0;
  private resetAt = -RESET_GAP;
  private low = Infinity;
  private seen = 0;
  private surplus = 0;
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
      let command = this.waiting.get(++this.ack);
      if (command) {
        this.waiting.delete(this.ack);
        this.missed = 0;
        // The guest's own game keeps to the same rule, so only a changed one ever loses a reset here.
        if (command.reset && this.ack - this.resetAt < RESET_GAP) command = { ...command, reset: false };
        else if (command.reset) this.resetAt = this.ack;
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

  /**
   * A second command for this tick, or null. A stall here or an outage leaves the queue longer than before, and at one
   * command per tick it would stay so: the guest's car would trail behind for the rest of the drive. What the queue
   * never fell below in the last second is delay without use. No command is skipped, so the guest sees no correction.
   */
  extra(): Command | null {
    if (!this.playing) {
      this.low = Infinity;
      this.seen = this.surplus = 0;
      return null;
    }
    this.low = Math.min(this.low, this.newest - this.ack);
    if (++this.seen >= SIM_HZ) {
      this.surplus = this.low - SPARE;
      this.low = Infinity;
      this.seen = 0;
    }
    return this.surplus-- > 0 ? this.next() : null;
  }
}
