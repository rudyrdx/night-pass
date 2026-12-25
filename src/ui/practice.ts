/**
 * The camera text of a practice map. In place of the lap line: the angle of slide and the speed now. Under it the last
 * slide and the last run through a marked bend, bright while they are new; they stay until the next one, because
 * nobody reads while sliding.
 */
import type { BendResult, GameEvent, SlideResult } from '../game/api';
import { CharLine, type Run } from './chargen';
import { toggle } from './dom';
import type { UiGame } from './ports';

/** How long a result is new, and how long a word about the mark stands on the live line, seconds. */
const NEW_SECONDS = 5;
const WORD_SECONDS = 2;

export const degrees = (radians: number): string => `${Math.round((radians * 180) / Math.PI)}°`;
export const kmh = (speed: number): string => String(Math.round(speed * 3.6));

export function liveText(angle: number, speed: number): string {
  return `Slide ${degrees(angle).padStart(4)}  ${kmh(speed).padStart(3)} km/h`;
}

export function slideText({ time, angle, speedIn, speedOut, spun, slot }: SlideResult): string {
  return (
    `Last  ${time.toFixed(1)} s  max ${degrees(angle)}  in ${kmh(speedIn)}  out ${kmh(speedOut)}` +
    (slot === null ? '' : `  slot ${Math.round(slot * 100)}%`) +
    (spun ? '  spun' : '')
  );
}

export function bendText({ name, time, best, isBest, wide }: BendResult): string {
  const own = `${name}  ${time.toFixed(2)}`;
  if (wide > 0) return `${own}  over the line ${Math.max(0.1, wide).toFixed(1)} m`;
  if (isBest) return best === null ? own : `${own}  best, was ${best.toFixed(2)}`;
  return `${own}  best ${best!.toFixed(2)}`;
}

export interface PracticeOsd {
  /** Lines below the live one. */
  readonly elements: readonly HTMLElement[];
  update(standby: boolean): void;
  event(e: GameEvent): void;
}

export function createPracticeOsd(game: UiGame, live: CharLine): PracticeOsd {
  const row = () => {
    const line = new CharLine();
    return { line, toggle: toggle(line.element), text: '', until: -Infinity };
  };
  const slide = row();
  const bend = row();
  let word = '';
  let wordUntil = -Infinity;
  const now = () => game.frame.env.time;
  const show = (row: typeof slide) => {
    row.toggle(!!row.text);
    if (row.text) row.line.set(now() < row.until ? row.text : ([row.text, 'dim'] as Run));
  };
  const say = (text: string) => {
    word = text;
    wordUntil = now() + WORD_SECONDS;
  };
  const result = (row: typeof slide, text: string) => {
    row.text = text;
    row.until = now() + NEW_SECONDS;
  };
  show(slide);
  show(bend);

  return {
    elements: [slide.line.element, bend.line.element],
    update(standby) {
      const { angle, speed, sliding } = game.practice!.now;
      if (standby) live.set('');
      else if (now() < wordUntil) live.set(word);
      else live.set(sliding ? liveText(angle, speed) : [liveText(angle, speed), 'dim']);
      show(slide);
      show(bend);
    },
    event(e) {
      if (e.type !== 'practice') return;
      const { event } = e;
      if (event.type === 'slide') result(slide, slideText(event.result));
      else if (event.type === 'bend') result(bend, bendText(event.result));
      else if (event.type === 'mark') say(event.mark ? `Mark  ${kmh(event.mark.speed)} km/h` : 'Mark off');
      else if (event.station !== null) say(event.station);
    },
  };
}
