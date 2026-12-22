/** What is heard at a split or at the line: the timing loop under the wheels and a tone from the dash. Pure; graph.ts makes the sound. */
import type { GameEvent } from '../core/types.ts';

/** One short tone; two level tones; three rising tones. */
export type Beep = 'split' | 'close' | 'best';

/** The game module's lap result. Its rating alone decides the tone. */
export interface LapEndEvent {
  type: 'lapEnd';
  result: { rating: 'best' | 'close' | 'other' };
}
/** The game module's split; the core contract calls the same thing 'sector'. */
export interface SplitEvent {
  type: 'split';
}
export type ToneEvent = GameEvent | LapEndEvent | SplitEvent;

export class LapTones {
  private pending: Beep | null = null;
  /** The lap ended this frame: its result speaks, not the last split, which falls on the same line. */
  private lapSeen = false;
  private crossed = false;

  on(e: ToneEvent): void {
    switch (e.type) {
      case 'sector':
      case 'split':
        this.crossed = true;
        if (!this.lapSeen) this.pending = 'split';
        break;
      case 'lapEnd': {
        const { rating } = e.result;
        this.crossed = this.lapSeen = true;
        this.pending = rating === 'best' || rating === 'close' ? rating : null;
        break;
      }
      case 'lap':
        // The plain contract event knows only "best"; it never overrules a rating.
        if (!this.lapSeen) this.pending = e.best ? 'best' : null;
        this.crossed = this.lapSeen = true;
        break;
      case 'reset':
        this.pending = null;
        this.crossed = false;
        break;
    }
  }

  /** True once after the car has crossed a split or the line. */
  takeCrossing(): boolean {
    const c = this.crossed;
    this.crossed = false;
    return c;
  }

  /** The tone due now, if any. Call once per frame, after the frame's events. */
  take(): Beep | null {
    const b = this.pending;
    this.pending = null;
    this.lapSeen = false;
    return b;
  }
}
