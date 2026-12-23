/**
 * The demo: the car drives itself, lap after lap, until somebody takes the wheel.
 *
 * What is shown is a film of it (../preview/video), a lap drawn ahead of time. With ?demo=live, and whenever the
 * film cannot be shown, the game does it live as described below.
 *
 * It shows the recorded lap of this map, if ./demo-laps has one that fits the track. Otherwise the autopilot
 * drives. The recording holds states of the car, not controls: see `StateRecording` for why.
 */
import type { Track } from '../core/types';
import type { Film } from '../preview/video';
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
  let film: Film | null = null;
  /** Live from the start, or because the film has failed once. */
  let live = typeof document === 'undefined' || new URLSearchParams(location.search).get('demo') === 'live';

  /** Resolves when the film is over: true if it was watched, false if there was none. */
  async function showFilm(): Promise<boolean> {
    const player = await import('../preview/video').catch(() => null);
    if (!player) return false;
    await player.versionReady;
    if (!on) return true;
    // The film has its own sound, and drawing the game behind it would only take away from its smoothness.
    const { masterVolume } = game.settings;
    game.setSettings({ masterVolume: 0 });
    game.stop();
    return new Promise((done) => {
      film = player.playFilm(map, {
        back: 'Back',
        onEnd(how) {
          film = null;
          game.setSettings({ masterVolume });
          game.run();
          if (how !== 'failed') {
            on = false;
            if (how === 'drive') game.restart(); // On the standby screen this turns the key.
          }
          done(how !== 'failed');
        },
      });
    });
  }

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
    // Somebody started the game from under the film: with a controller, whose buttons do not come by here.
    if (film && (e.type === 'ignition' || e.type === 'restart' || e.type === 'resume')) return film.close('left');
    if (!on) return;
    if (e.type === 'restart' && !moving) leave();
    else if (e.type === 'pause') pausedByHiding = typeof document !== 'undefined' && document.hidden;
  });

  // Made before the interface is, and so ahead of it in the queue for keys.
  if (typeof window !== 'undefined') window.addEventListener('keydown', (e) => film?.key(e), { capture: true });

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
      if (!live && (await showFilm())) return;
      live = true;
      if (!on) return;
      showGhost = game.settings.ghost;
      game.setSettings({ ghost: false });
      if (lap === undefined) lap = await load(map, game.track);
      if (!on) return;
      game.resume();
      drive();
    },
    stop() {
      if (!on) return;
      if (film) return film.close('drive');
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
