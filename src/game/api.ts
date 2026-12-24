/**
 * Public surface of the game module. `Game` is the contract of
 * `src/core/types.ts` plus what the interface, the tests and other tools need.
 *
 * Plain TypeScript: no DOM types beyond Window, no three.js.
 */
import type { GameDeps as CoreGameDeps } from '../core/scene';
import type {
  Assists,
  CameraMount,
  CameraRig as CoreCameraRig,
  Controls,
  DriveMode,
  FrameContext,
  Game as CoreGame,
  GameSettings as CoreGameSettings,
  GameStats as CoreGameStats,
  GhostState,
  IgnitionState,
  InputSource,
  GameAudio as CoreGameAudio,
  SimEvent,
  StartPose,
  Track,
  VehicleInfo,
  VehicleSim,
  VehicleState,
} from '../core/types';
import type { Practice, PracticeEvent } from './practice';

export type { BendResult, Practice, PracticeEvent, PracticeReadout, SlideResult } from './practice';

// ---------------------------------------------------------------------------
// What the game is assembled from
// ---------------------------------------------------------------------------

export interface CameraRig extends CoreCameraRig {
  /** Forget all motion, after the car was moved. */
  reset?(): void;
  /** 0..1 */
  setIntensity?(value: number): void;
}

export interface GameInput extends Omit<InputSource, 'rumble'> {
  /**
   * Shake the controller, each motor 0..1, for `ms`. Called every frame while
   * the player drives with a controller, with zeros once when that ends. The
   * object is reused: do not keep it.
   */
  rumble?(effect: {
    low: number;
    high: number;
    leftTrigger?: number;
    rightTrigger?: number;
    ms: number;
  }): void;
}

export interface GameAudio extends CoreGameAudio {
  /** Silence the car without stopping the stereo. Without it a pause suspends the whole context. */
  setPaused?(paused: boolean): void;
}

/** The part of localStorage the game needs. */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/**
 * The assembler passes everything in core's GameDeps; the first four are
 * enough. Of the others only `renderer` (scale, statistics) and `audio`
 * (volume, pause) are used: updating the modules and drawing is done by
 * whoever listens to onFrame().
 */
export interface GameDeps extends Partial<Omit<CoreGameDeps, 'input' | 'camera' | 'audio'>> {
  track: Track;
  sim: VehicleSim;
  input: GameInput;
  camera: CameraRig;
  audio?: GameAudio | null;
  /** Defaults to localStorage when there is one; pass null to save nothing. */
  storage?: KeyValueStore | null;
  /** Where focus and frame callbacks come from. Defaults to the page's window; null for none. */
  window?: Window | null;
  settings?: Partial<GameSettings>;
  /**
   * Most frames to draw per second. Steady pacing beats a higher, uneven rate:
   * at 72 a 144 Hz screen shows every frame for exactly two refreshes.
   */
  maxFps?: number;
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export interface GameSettings extends CoreGameSettings {
  /** 0 clear .. 1 thick. */
  mist: number;
  /** Horsepower, see POWER in ./car. A change takes effect at the next restart: `LapStatus.power` is what is being driven. */
  enginePower: number;
  /**
   * Degrees across the driver's view, see FOV in ../camera/fov; the other views follow in proportion. Only for the
   * player's own driving: the demo, a replay and the autopilot are shown as the picture was designed.
   */
  fieldOfView: number;
}

// ---------------------------------------------------------------------------
// Timing
// ---------------------------------------------------------------------------

/** Who drove a lap. Only 'player' laps can become the saved best. */
export type Driver = 'player' | 'autopilot' | 'replay';

/** Live lap data, updated in place. Times are in seconds. */
export interface LapStatus {
  /** 'waiting' until the start line is crossed; 'finished' only on a point-to-point stage. */
  phase: 'waiting' | 'running' | 'finished';
  /** 1 for the first lap after a restart. */
  number: number;
  /** Time on the clock. 0 while waiting. */
  time: number;
  /** Metres from the start line along the centreline. Negative while waiting. */
  distance: number;
  /** Sector the car is in, from 0. */
  sector: number;
  /** Clock at each split line crossed so far this lap; null where not reached. */
  splits: (number | null)[];
  /** False once this lap does not count: after a respawn or a short cut. */
  valid: boolean;
  /** Current time minus the best lap's time at this distance; null without a best lap. */
  delta: number | null;
  /** Number of the "recording" on the camera text: 1, then one more at every restart or respawn. */
  clip: number;
  /** Engine power of the car on the road, horsepower. */
  power: number;
  /**
   * Drive mode of the car on the road. Missing means 'realistic'. While it differs from `settings.assists.drive`,
   * the player's choice waits for the next restart.
   */
  drive?: DriveMode;
}

export interface LapResult {
  driver: Driver;
  number: number;
  time: number;
  /** Duration of each sector; one more entry than there are split lines. */
  sectors: number[];
  valid: boolean;
  /**
   * 'best': the new best lap. 'close': it counts and was within half a second
   * of the best. Everything else is 'other', also laps that do not count.
   */
  rating: 'best' | 'close' | 'other';
  /** Same as rating === 'best'. */
  isBest: boolean;
  /** Against the best lap that stood before this one; null if there was none. */
  deltaToBest: number | null;
  /** Engine power it was driven with. Every power has a best lap of its own; only the standard car wins medals. */
  power: number;
  /** Drive mode it was driven in. Missing means 'realistic'. Each has best laps of its own; only 'realistic' wins medals. */
  drive?: DriveMode;
  /** Arcade only: the drift points banked in this lap, and whether that is the new best for this map. */
  drift?: { points: number; isBest: boolean } | null;
}

/**
 * The live drift score. All zero and `active` false in 'realistic'. Updated in place every simulation step; how the
 * points come about is written in ./drift.
 */
export interface DriftStatus {
  /** A slide that scores is going on. */
  active: boolean;
  /** Degrees between where the car points and where it goes, + = tail out to the left (a right-hand bend). 0 when not sliding. */
  angle: number;
  /** What this slide is worth so far, multiplier included, not banked yet. */
  points: number;
  /** The multiplier, 1 or more. It stays up for a moment after a slide, while the next one can still be linked. */
  chain: number;
  /** Banked this lap. On a practice map: since the car was last put back. */
  lap: number;
  /** Best lap total for this map in Arcade with the engine power on the road; null before there is one, and on a practice map. */
  best: number | null;
  /** The slide that just ended: banked, or lost to a wall or a spin. Null after a restart until one has ended. */
  last: { points: number; kept: boolean } | null;
}

export interface BestTimes {
  /** Seconds, or null when no lap that counts has been driven. */
  lap: number | null;
  /** Best duration of each sector. */
  sectors: (number | null)[];
  /** The sector times of the best lap itself. */
  lapSectors: number[] | null;
  /** The clip in which the best lap was driven, see LapStatus.clip. It may be from an earlier visit. */
  clip: number | null;
}

/** A time to beat. */
export interface Target {
  name: string;
  /** Seconds. */
  time: number;
}

// ---------------------------------------------------------------------------
// Recordings
// ---------------------------------------------------------------------------

/**
 * Everything needed to drive a run again: the start pose, the assists, and the
 * controls of every simulation step, run-length encoded. A run starts at a
 * restart, so a flying lap includes the laps before it.
 */
export interface ControlRecording {
  version: 1;
  trackId: string;
  /** Fingerprint of the track and the car's physics; a recording is refused on any other. */
  key: string;
  driver: Driver;
  start: StartPose;
  assists: Assists;
  /** Engine power, horsepower. Missing: the standard car. */
  power?: number;
  /** Number of simulation steps. */
  steps: number;
  /** [count, steer, throttle, brake, handbrake, flags]; flags: 1 up, 2 down, 4 analog. */
  runs: [number, number, number, number, number, number][];
  /** Things that happened between steps, in order. */
  ops: RecordedOp[];
  /** The step at which the recorded lap started and ended, and its time. */
  lap: { startStep: number; endStep: number; time: number } | null;
  /** Hash of the vehicle state after the last step, to prove an exact replay. */
  endHash: string;
}

export type RecordedOp =
  | { step: number; type: 'respawn'; to: RespawnPoint }
  | { step: number; type: 'assists'; assists: Assists };

export interface RespawnPoint {
  pose: StartPose;
  /** Sector that starts here, and what the clock shows. */
  sector: number;
  time: number;
}

/**
 * A lap kept as the states of the car instead of its controls. Browsers round sines and the like differently, so
 * controls drive a car the same way only in the browser that recorded them; states look the same everywhere.
 * Time runs on for ever: after `duration` seconds the lap comes round again. See `./demo-laps`.
 */
export interface StateRecording {
  readonly duration: number;
  /** When the car crosses the start line, seconds into the lap. */
  readonly lineAt: number;
  /** Writes the car as it is at `t` into `out`. Called every simulation step. */
  sample(t: number, out: VehicleState): void;
  /** The pedals and the stick at that time. */
  controls(t: number, out: Controls): void;
  /** Adds what happened after `from`, up to and including `to`. */
  events(from: number, to: number, out: SimEvent[]): void;
}

/** The path of a lap. 30 samples a second. */
export interface PathRecording {
  hz: number;
  /** Seconds. */
  duration: number;
  count: number;
  /** count * 10: x, y, z, qx, qy, qz, qw, distance from the start line, brake 0..1, gear. */
  data: Float32Array;
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

/** Why a lap does not count: 'moved' by a jump, 'drive' when it was driven partly in each drive mode. */
export type LapSpoiler = 'respawn' | 'shortcut' | 'moved' | 'drive';

/** What onEvent() reports: richer than core's GameEvent, which on() reports. */
export type GameEvent =
  /** The opening moved on: the starter turns, or the engine has caught. */
  | { type: 'ignition'; state: 'cranking' | 'running' }
  | { type: 'restart' }
  /** Put back at the last split line; this lap does not count any more. */
  | { type: 'respawn'; sector: number }
  /**
   * The picture jumps: the car was moved, not driven (restart, respawn, jump,
   * replay start), or the camera changed its mount. Drop temporal history:
   * motion vectors, upscaler, exposure.
   */
  | { type: 'cut' }
  | { type: 'lapStart'; number: number }
  | {
      type: 'split';
      /** Index of the split line, from 0. */
      index: number;
      /** Clock at the line. */
      time: number;
      /** Duration of the sector just finished. */
      sectorTime: number;
      /** Clock against the best lap's at this line; null without one. */
      delta: number | null;
      /** This sector beat the best sector. */
      isBestSector: boolean;
    }
  /** Once per finished lap. The next lap is already running. */
  | { type: 'lapEnd'; result: LapResult }
  | { type: 'lapInvalid'; reason: LapSpoiler }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'driver'; driver: Driver }
  /** On a practice map: a slide or a marked bend is over, the mark was set, the car was put back. */
  | { type: 'practice'; event: PracticeEvent }
  /** Arcade: a slide that was worth something is over, its points banked or lost. */
  | { type: 'drift'; kept: boolean; points: number }
  /** A key that is not the game's, by its name in `src/input`: stereo, ghost, main beam, overlay. */
  | { type: 'action'; action: string }
  /** `exact` is true when the final state matched the recording bit for bit. */
  | { type: 'replayEnd'; exact: boolean };

// ---------------------------------------------------------------------------
// The game
// ---------------------------------------------------------------------------

export interface GameStats extends CoreGameStats {
  phase: 'title' | 'driving';
  paused: boolean;
  driver: Driver;
  /** Frames drawn since creation. */
  frames: number;
  /** Simulated time thrown away because the machine could not keep up, seconds. */
  droppedTime: number;
  speedKmh: number;
  s: number;
  d: number;
  gear: number;
  rpm: number;
  onRoad: boolean;
  /** Since the last restart: barrier hits, respawns, largest scrape 0..1. */
  impacts: number;
  respawns: number;
  maxScrape: number;
  lap: LapStatus;
  best: BestTimes;
  drift: DriftStatus;
  lastLap: LapResult | null;
  /** Whether the last replay ended in exactly the recorded state; null before one has ended. */
  replayExact: boolean | null;
  /** Hash of the vehicle state: equal hashes mean bit-identical simulation. */
  hash: string;
}

/** Also what automated checks find at `window.__game`. */
export interface Game extends CoreGame {
  readonly info: VehicleInfo;
  readonly settings: Readonly<GameSettings>;
  readonly lap: LapStatus;
  /** With the drive mode and the engine power now on the road. */
  readonly best: BestTimes;
  /** Of the standard car in 'realistic', whatever is being driven: the targets are held against this one. */
  readonly standardBest: BestTimes;
  readonly lastLap: LapResult | null;
  /**
   * Slowest first. The last one is to be kept secret until the one before it is beaten. Empty while the Arcade car is
   * on the road, for which nobody has set times, and on a map without any.
   */
  readonly targets: readonly Target[];
  /**
   * On a practice map: what its readout shows. Null on a map with laps. There restart() goes back to the mark, or
   * without one to the nearest station, and respawn() sets the mark; the lap clock never starts.
   */
  readonly practice: Practice | null;
  readonly drift: Readonly<DriftStatus>;
  /**
   * Also `frame.ghost`: the best lap at the time on the clock, whether it is
   * ahead or behind, until the player crosses the line. After a new best lap it
   * stays away until the player has fallen behind it.
   */
  readonly ghost: GhostState;

  /**
   * Also `frame.ignition`. The simulated engine idles from the beginning, so
   * whoever shows or sounds it must treat it as off until this says 'running'.
   */
  readonly ignition: Readonly<IgnitionState>;
  /** 'title' until start() is called: the car sits on the grid and ignores the keys. */
  readonly phase: 'title' | 'driving';
  readonly paused: boolean;
  readonly driver: Driver;

  /**
   * Draw and simulate in real time. Call it once everything is loaded, so the
   * car can be seen behind the title; start() also calls it.
   */
  run(): void;
  /** Stop the real-time loop. The methods that step by hand still work. */
  stop(): void;
  /**
   * Leave the title: the engine is started, standing on the grid. A key held
   * meanwhile takes effect when it catches. Does nothing later on.
   */
  start(): void;
  /** At once to a rolling start before the line. The clock starts at the line. */
  restart(): void;
  /**
   * Back to the last split line at the speed the best lap had there. The clock
   * goes back too, so the delta still works, but the lap does not count.
   */
  respawn(): void;
  /** Also `frame.camera.mount`. */
  readonly cameraMount: CameraMount;
  /** Any time, also on the title or paused. The choice is remembered. Throws on an unknown name. */
  setCamera(mount: CameraMount): void;
  setSettings(change: Partial<GameSettings>): void;
  /**
   * `drive` puts the standard aids back too. A change of drive mode is made at once while the car stands still or on
   * the title, else at the next restart: `lap.drive` is what is on the road. Everything else takes effect at once.
   * While the demo, the autopilot or a replay drives, the player's choices wait until the car is handed back.
   */
  setAssists(change: Partial<Assists>): void;
  /** Forget the saved best lap, sectors and drift total of the car on the road. */
  clearBest(): void;
  /**
   * Pause, restart, respawn or camera, by the name in `src/input` or core's
   * InputAction. False for any other. The loop calls this for everything
   * `input.drainEvents` delivers, so nobody else has to.
   */
  handleAction(action: string): boolean;

  /** Move the car to a distance around the lap; the clock waits for the start line. */
  jumpTo(s: number, speed?: number): void;

  /** Controls of the best lap, or of the current run when `which` is 'current'. */
  getReplay(which?: 'best' | 'current'): ControlRecording | null;
  /** Drive a recording (or its JSON text). Throws if it belongs to another track or car. */
  playReplay(recording: ControlRecording | string): void;
  /** Show a recorded lap round and round, without simulating anything, until somebody else drives. */
  playStates(recording: StateRecording): void;
  /** Path of the best lap, or null. */
  readonly bestPath: PathRecording | null;

  /**
   * Called once per frame, when simulation, camera, environment and ghost are
   * up to date: fill `frame.headlights`, update the scene modules, draw, feed
   * the audio. `simEvents` holds what the car did since the last frame and is
   * reused.
   */
  onFrame(listener: (frame: FrameContext, simEvents: readonly SimEvent[]) => void): () => void;
  onEvent(listener: (event: GameEvent) => void): () => void;

  /** One frame at a wall-clock time in milliseconds. The real-time loop calls this. */
  tick(nowMs: number): void;
  /** Advance by hand: n frames of `dt` seconds (default 1/60). Ignores pause; stop() the loop first. */
  stepFrames(n: number, dt?: number): void;
  /** Exactly n simulation steps, then one frame. Ignores pause. */
  step(n: number): void;
  /** Exactly n simulation steps and no frame: as fast as the machine can. */
  stepSim(n: number): void;

  stats(): GameStats;
  dispose(): void;
}

