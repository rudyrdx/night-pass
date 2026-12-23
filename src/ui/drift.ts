/**
 * The drift score of Arcade, one line at the top of the picture: the points while a slide builds them, then for a
 * moment whether they were kept or lost, and at the end of a lap its total. The number always stands in the same
 * place, so that a glance finds it.
 */
import type { GameEvent } from '../game/api';
import { driveOf } from '../game/car';
import type { Run } from './chargen';
import { points } from './format';
import type { UiGame } from './ports';

/** How long a word stands, seconds, and how long at least when the next slide has already begun. */
const WORD_SECONDS = 1.5;
const WORD_LEAST = 0.5;
const LAP_SECONDS = 4;

const label = (word: string): string => word.padEnd(6);
const sum = (value: number): string => points(value).padStart(6);
const times = (chain: number): string => (chain > 1 ? `  x${Number(chain.toFixed(1))}` : '');

export interface DriftLine {
  /** What to print now. Empty: nothing. Asked every frame; the numbers move ten times a second. */
  read(): readonly Run[];
  event(e: GameEvent): void;
}

const NOTHING: readonly Run[] = [];

export function createDriftLine(game: UiGame): DriftLine {
  const now = () => game.frame.env.time;
  let word: 'kept' | 'lost' | 'total' | null = null;
  let said: readonly Run[] = NOTHING;
  let since = -Infinity;
  let live: readonly Run[] = NOTHING;
  let shownTenth = NaN;

  function say(what: typeof word, ...runs: Run[]): void {
    word = what;
    said = runs;
    since = now();
    shownTenth = NaN;
  }

  return {
    read() {
      const { drift } = game;
      if (driveOf(game.lap) !== 'arcade') return NOTHING;
      const age = now() - since;
      if (word && (age < WORD_LEAST || !drift.active)) {
        if (age < (word === 'total' ? LAP_SECONDS : WORD_SECONDS)) return said;
        // The next slide can still be linked to this one: that stays in sight for as long as it is true.
        if (word === 'kept' && drift.chain > 1) return said;
      }
      word = null;
      if (!drift.active || drift.points < 1) {
        shownTenth = NaN;
        return NOTHING;
      }
      const tenth = Math.floor(now() * 10);
      if (tenth !== shownTenth) {
        shownTenth = tenth;
        live = [[label('Drift'), 'dim'], sum(drift.points), times(drift.chain)];
      }
      return live;
    },
    event(e) {
      switch (e.type) {
        case 'drift':
          if (e.points < 1) break;
          if (e.kept) say('kept', label('Kept') + sum(e.points), [times(game.drift.chain), 'dim']);
          else say('lost', label('Lost'), [sum(e.points), 'dim']);
          break;
        case 'lapEnd': {
          const { drift } = e.result;
          if (!drift || drift.points < 1 || e.result.driver !== 'player') break;
          const { best } = game.drift;
          say('total', label('Total') + sum(drift.points), drift.isBest ? '  Best' : [best === null ? '' : `  Best ${points(best)}`, 'dim']);
          break;
        }
        case 'restart':
        case 'respawn':
          word = null;
          break;
      }
    },
  };
}
