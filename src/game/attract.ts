/**
 * The demo: the car drives itself, lap after lap, until somebody takes the wheel.
 *
 * It shows the recorded lap of this map, if ./demo-laps has one that fits the track. Otherwise the autopilot
 * drives. The recording holds states of the car, not controls: see `StateRecording` for why.
 */
import type { Track } from '../core/types';
import type { Game, StateRecording } from './api';

export interface Demo {
  /** True from start() until somebody takes the wheel. */
  readonly on: boolean;
  start(): Promise<void>;
  /** Hand the car to the player, at the rolling start before the line. */
  stop(): void;
}

/** `load` finds the recorded lap of a map; the tests hand over their own. */
export function createDemo(game: Game, map: string, load = loadLap): Demo {
  let on = false;
  /** undefined: not looked for yet. */
  let lap: StateRecording | null | undefined;
  let showGhost = true;
  /** We are moving the car ourselves: the restart that follows is not the player's. */
  let moving = false;
  let pausedByHiding = false;

  function drive(): void {
    moving = true;
    if (lap) {
      game.playStates(lap);
    } else {
      if (game.phase === 'driving') game.restart();
      game.setAutopilot(true);
    }
    moving = false;
  }

  function leave(): void {
    on = false;
    game.setSettings({ ghost: showGhost });
    game.setAutopilot(false);
  }

  game.onEvent((e) => {
    if (!on) return;
    if (e.type === 'restart' && !moving) leave();
    else if (e.type === 'pause') pausedByHiding = typeof document !== 'undefined' && document.hidden;
  });

  // Nobody is there to press "Keep driving" when the page comes back into view.
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (on && pausedByHiding && !document.hidden) game.resume();
    });
  }

  return {
    get on() {
      return on;
    },
    async start() {
      if (on) return;
      on = true;
      showGhost = game.settings.ghost;
      game.setSettings({ ghost: false });
      if (lap === undefined) lap = await load(map, game.track);
      if (!on) return;
      game.resume();
      drive();
    },
    stop() {
      if (!on) return;
      leave();
      game.restart();
    },
  };
}

/** The recorded lap, or null: none was made, it could not be fetched, or it belongs to another version of the track. */
async function loadLap(map: string, track: Track): Promise<StateRecording | null> {
  // The folder may be missing: then this is an empty list, not an error.
  const [laps] = Object.values(
    import.meta.glob<{ loadDemoLap(map: string, baseUrl: string, track: Track): Promise<StateRecording> }>('./demo-laps/index.ts'),
  );
  if (!laps) return null;
  try {
    return await (await laps()).loadDemoLap(map, import.meta.env.BASE_URL, track);
  } catch (e) {
    console.info('[demo] no recorded lap, the autopilot drives:', e);
    return null;
  }
}
