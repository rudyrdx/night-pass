/**
 * The demo: the car drives itself, lap after lap, until somebody takes the wheel.
 *
 * It drives a recorded lap when there is one for this map in ./demo-laps, played back step for step by the
 * replay. The file is a `ControlRecording` (JSON, or a module that exports one) with the id of the map or of
 * the track in its name. A recording made on another version of the car or the track is refused by the game;
 * the autopilot drives then, as it does when there is no recording at all.
 *
 * A replay is exact only where sines and roots come out exactly as they did when it was recorded. Another
 * browser engine may round differently, and a car that is sliding forgives nothing. So the lap is watched:
 * once the car has hit something hard, left the road or stopped, the autopilot takes over for good.
 */
import type { ControlRecording, Game } from './api';

export interface Demo {
  /** True from start() until somebody takes the wheel. */
  readonly on: boolean;
  start(): Promise<void>;
  /** Hand the car to the player, at the rolling start before the line. */
  stop(): void;
}

/** Speed into a barrier that no recorded lap has, m/s. */
const CRASH = 5;
/** Seconds off the road, and seconds standing still, that mean the replay has lost its way. */
const LOST_OFF_ROAD = 2.5;
const LOST_STANDING = 5;

/** `load` finds the recorded lap; the tests hand over their own. */
export function createDemo(game: Game, map: string, load = loadLap): Demo {
  let on = false;
  /** undefined: not looked for yet. null: there is none, or it did not work here. */
  let lap: ControlRecording | null | undefined;
  let showGhost = true;
  /** We are moving the car ourselves: the restart that follows is not the player's. */
  let moving = false;
  let pausedByHiding = false;
  let offRoad = 0;
  let standing = 0;
  let lost = false;

  function drive(): void {
    offRoad = standing = 0;
    lost = false;
    moving = true;
    try {
      if (lap) {
        try {
          game.playReplay(lap);
          return;
        } catch (e) {
          console.info('[demo] the recorded lap does not fit this car or track, the autopilot drives:', e);
          lap = null;
        }
      }
      if (game.phase === 'driving') game.restart();
      game.setAutopilot(true);
    } finally {
      moving = false;
    }
  }

  function leave(): void {
    on = false;
    game.setSettings({ ghost: showGhost });
    game.setAutopilot(false);
  }

  game.onEvent((e) => {
    if (!on) return;
    if (e.type === 'replayEnd') drive();
    else if (e.type === 'restart' && !moving) leave();
    else if (e.type === 'pause') pausedByHiding = typeof document !== 'undefined' && document.hidden;
  });

  game.onFrame((frame, events) => {
    if (!on || lost || game.driver !== 'replay') return;
    const { speed, onRoad } = frame.vehicle;
    offRoad = onRoad ? 0 : offRoad + frame.dt;
    standing = Math.abs(speed) > 1 ? 0 : standing + frame.dt;
    lost = offRoad > LOST_OFF_ROAD || standing > LOST_STANDING;
    for (const e of events) if (e.type === 'impact' && e.speed > CRASH) lost = true;
    if (!lost) return;
    lap = null;
    // Not from inside the frame that is being drawn.
    queueMicrotask(() => on && drive());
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
      if (lap === undefined) lap = await load(map, game.track.id);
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

const isLap = (v: unknown): v is ControlRecording =>
  typeof v === 'object' && v !== null && (v as ControlRecording).version === 1 && Array.isArray((v as ControlRecording).runs);

/** The recorded lap of this map, or null. Only this map's file is fetched. */
async function loadLap(map: string, track: string): Promise<ControlRecording | null> {
  const files = import.meta.glob<Record<string, unknown>>(['./demo-laps/*.json', './demo-laps/*.ts', '!./demo-laps/*.test.ts']);
  for (const [path, open] of Object.entries(files)) {
    const name = path.slice(path.lastIndexOf('/') + 1);
    if (!name.includes(map) && !name.includes(track)) continue;
    try {
      const file = await open();
      const found = [file, ...Object.values(file)].find(isLap);
      if (found?.trackId === track) return found;
    } catch (e) {
      console.warn(`[demo] ${name} could not be loaded:`, e);
    }
  }
  return null;
}
