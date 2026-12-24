/**
 * The game: runs the loop, keeps the time, and decides who is driving.
 *
 *   const game = createGame(deps);
 *   game.onFrame((frame, simEvents) => { ...update modules, draw, audio... });
 *   game.run();                      // the car is on the grid behind the title
 *   game.start();                    // from a key press
 *
 * One mode: time attack. Laps follow each other without stopping. Drawing and
 * sound belong to the assembler, which does them in its onFrame listener.
 */
import {
  CAMERA_MOUNTS,
  SIM_DT,
  type Assists,
  type CameraMount,
  type CameraState,
  type Controls,
  type DriveMode,
  type FrameContext,
  type GameEvent as CoreGameEvent,
  type GamePhase,
  type GhostState,
  type IgnitionState,
  type RaceState,
  type SimEvent,
  type StartPose,
  type Track,
  type VehicleInfo,
  type VehicleSim,
} from '../core/types';
import { FOV, fovOf } from '../camera/fov';
import type {
  BestTimes,
  ControlRecording,
  DriftStatus,
  Driver,
  Game,
  GameDeps,
  GameEvent,
  GameSettings,
  GameStats,
  LapSpoiler,
  KeyValueStore,
  LapResult,
  LapStatus,
  PathRecording,
  RespawnPoint,
  StateRecording,
} from './api';
import { Autopilot } from './autopilot';
import { POWER, STANDARD_AIDS, driveOf, powerOf } from './car';
import { DriftScore, Progress } from './drift';
import { Environment } from './env';
import { FixedClock, FrameTimes } from './loop';
import { PracticeTools, yardOf } from './practice';
import type { Place } from '../track-yard';
import { copyPose, hashState, lerpPose, mod, newPose, newTrackFrame } from './maths';
import {
  ControlPlayer,
  ControlRecorder,
  PathRecorder,
  copyControls,
  newControls,
  samplePath,
} from './recording';
import { Records, versionKeys, type RecordsOf } from './records';
import { FEEL, hitOf, newRumble, rumbleOf } from './rumble';
import { targetsOf } from './targets';
import { LapTimer, TRACE_STEP, traceSpeed, traceTime } from './timing';

export type * from './api';
export { createDemo, type Demo } from './attract';

const DEFAULT_SETTINGS: Omit<GameSettings, 'assists'> = {
  renderScale: 0.75,
  masterVolume: 0.8,
  musicVolume: 0.5,
  musicOn: true,
  cameraShake: 0.75,
  units: 'kmh',
  ghost: true,
  rain: 0.5,
  mist: 0.3,
  enginePower: POWER.standard,
  fieldOfView: FOV.standard,
};

/** What a new player drives. The gear mode is the simulation's own default, automatic. */
const DEFAULT_DRIVE: DriveMode = 'arcade';

const CAMERA_KEY = 'night-pass.camera';

const DEFAULT_MAX_FPS = 72;
/** Length of a frame when there is no earlier one to measure from. */
const NOMINAL_FRAME = 1 / 60;
/** A frame drawn while paused: modules divide by dt, so it is short rather than zero. */
const STILL_FRAME = 1e-3;
/** Frames drawn after a change during a pause, enough for the upscaler to settle. */
const STILL_FRAMES = 24;

/** How long the starter turns before the engine catches, seconds. */
const CRANK_TIME = 0.7;

/** Longer than a frame, so that the motors run on evenly from one frame to the next, ms. */
const RUMBLE_MS = 80;

/** A lap this close to the best is worth a sound, seconds. */
const CLOSE = 0.5;
/** This far behind, the ghost of a lap just driven is let back onto the road, seconds. */
const FALLEN_BEHIND = 0.05;

/** Slower than this the car stands, and another one can be put in its place, m/s. */
const STANDING = 0.5;

/** The rolling start: this far before the line, or as much of it as is straight. */
const ROLL_DISTANCE = 120;
const ROLL_SPEED = 80 / 3.6;
const ROLL_MAX_CURVATURE = 1 / 300;

/** A recorded lap is shown from this long before the line, seconds. */
const STATES_LEAD = 2;

export function createGame(deps: GameDeps): Game {
  return new NightPass(deps);
}

class NightPass implements Game {
  readonly track: Track;
  readonly sim: VehicleSim;
  readonly info: VehicleInfo;
  readonly frame: FrameContext;
  readonly ignition: IgnitionState = { state: 'standby', time: 0 };
  readonly settings: GameSettings;
  readonly lap: LapStatus & { drive: DriveMode };
  readonly race: RaceState;
  readonly ghost: GhostState = { visible: false, pose: newPose(), brake: 0 };
  /** The mark, the readout and the bends of a practice map. Null on a map with laps. */
  readonly practice: PracticeTools | null = null;
  phase: 'title' | 'driving' = 'title';
  paused = false;
  driver: Driver = 'player';
  cameraMount: CameraMount = 'head';
  lastLap: LapResult | null = null;

  private readonly window: Window | null;
  private readonly store: KeyValueStore | null;
  private readonly minFrameMs: number;
  private readonly clock = new FixedClock();
  private readonly frameTimes = new FrameTimes();
  private readonly env: Environment;
  private readonly timer: LapTimer;
  /** By drive mode and engine power. `records` are those of the car on the road. */
  private readonly recordsByCar = new Map<string, Records>();
  private records: Records;
  private readonly keys: Readonly<Record<DriveMode, string>>;
  private readonly recorder = new ControlRecorder();
  private readonly path = new PathRecorder();
  private readonly controls: Controls = newControls();
  /** The car at the ends of the latest simulation step. */
  private readonly before = newPose();
  private readonly now = newPose();
  private readonly rollingStart: StartPose;

  private autopilot: Autopilot | null = null;
  private replay: ControlPlayer | null = null;
  private replayExact: boolean | null = null;
  /** A lap shown from its states: the simulation stands still meanwhile, and only its state object is used. */
  private states: StateRecording | null = null;
  private statesTime = 0;
  /** The car is lent to a replay, the demo or the autopilot, with their assists. The player's wait in `settings`. */
  private lent = false;

  /** Only the Arcade car has one; for the other it stays at zero. */
  private readonly score = new DriftScore();
  private readonly progress = new Progress();

  /** Whose lap this is: once somebody else has driven part of it, it is not the player's. */
  private lapDriver: Driver = 'player';
  /** And in which car it began: a lap driven partly in each does not count. */
  private lapDrive: DriveMode = 'realistic';
  /** The best lap was driven just now: its ghost would sit on top of the player. */
  private ghostHeld = false;
  private lapStartStep = 0;
  private clockBefore = 0;
  /** Speed at which the car crossed the line where this sector starts. */
  private lineSpeed = 0;

  private readonly rumble = { ...newRumble(), ms: RUMBLE_MS };
  private rumbling = false;
  /** What can still be felt of the last blow, 0..1. */
  private hit = 0;

  private readonly simEvents: SimEvent[] = [];
  private readonly actions: { readonly type: string }[] = [];
  private readonly queue: GameEvent[] = [];
  private readonly coreQueue: CoreGameEvent[] = [];
  private readonly frameListeners = new Set<Parameters<Game['onFrame']>[0]>();
  private readonly eventListeners = new Set<(event: GameEvent) => void>();
  private readonly coreListeners = new Set<(event: CoreGameEvent) => void>();

  private request = 0;
  private running = false;
  private lastTick: number | null = null;
  private stillFrames = 0;
  private frames = 0;
  private steps = 0;
  private simMs = 0;
  private impacts = 0;
  private respawns = 0;
  private maxScrape = 0;
  private saveWaiting = false;
  private readonly undo: (() => void)[] = [];

  constructor(private readonly deps: GameDeps) {
    const { track, sim } = deps;
    this.track = track;
    this.sim = sim;
    this.info = sim.info;
    this.window =
      deps.window === undefined ? (typeof window === 'undefined' ? null : window) : deps.window;
    this.minFrameMs = 1000 / (deps.maxFps ?? DEFAULT_MAX_FPS);

    this.env = new Environment(track);
    this.timer = new LapTimer(track, {
      onStart: () => this.lapStarted(),
      onSplit: (index, time, sectorTime) => this.splitCrossed(index, time, sectorTime),
      onFinish: (time, sectors) => this.lapFinished(time, sectors),
    });
    sim.setPower?.(POWER.standard);
    this.keys = versionKeys(track, sim);
    this.store = deps.storage === undefined ? browserStorage(this.window) : deps.storage;
    this.records = this.recordsOf({ drive: 'realistic', power: POWER.standard });
    this.rollingStart = findRollingStart(track);
    const yard = yardOf(track);
    if (yard) this.practice = new PracticeTools(yard, this.store);

    this.lap = {
      phase: 'waiting',
      number: 1,
      time: 0,
      distance: 0,
      sector: 0,
      splits: this.timer.splits,
      valid: true,
      delta: null,
      clip: 1,
      power: POWER.standard,
      drive: 'realistic',
    };
    this.race = {
      phase: 'ready',
      lap: 0,
      lapTime: 0,
      sector: 0,
      sectorTimes: [],
      lastLap: null,
      bestLap: null,
      delta: null,
      wrongWay: false,
    };
    this.frame = {
      dt: NOMINAL_FRAME,
      vehicle: sim.state,
      pose: newPose(),
      camera: newCameraState(),
      env: this.env.state,
      controls: this.controls,
      ghost: this.ghost,
      ignition: this.ignition,
    };

    this.settings = { ...DEFAULT_SETTINGS, assists: { ...sim.getAssists(), drive: DEFAULT_DRIVE } };
    // The renderer starts at the scale of its quality level: only a scale that was asked for replaces it.
    const { renderScale: _usual, ...defaults } = DEFAULT_SETTINGS;
    this.setSettings({ ...defaults, ...deps.settings });
    this.setMount(this.savedMount());
    this.beginVisit();
    copyPose(this.now, this.frame.pose);
    this.attach();
  }

  get best(): BestTimes {
    return this.records.best;
  }

  get standardBest(): BestTimes {
    return this.recordsOf({ drive: 'realistic', power: POWER.standard }).best;
  }

  get targets(): Game['targets'] {
    return this.lap.drive === 'arcade' ? [] : targetsOf(this.track.id);
  }

  get drift(): DriftStatus {
    return this.score.status;
  }

  private recordsOf(car: RecordsOf): Records {
    const name = `${car.drive} ${car.power}`;
    let records = this.recordsByCar.get(name);
    if (!records) {
      records = new Records(this.store, this.track, this.keys[car.drive], this.timer.splitDistance.length + 1, car);
      this.recordsByCar.set(name, records);
    }
    return records;
  }

  /** After every change of drive mode or power: from here on it is about the car now on the road. */
  private carChanged(drive: DriveMode, power: number): void {
    this.lap.drive = drive;
    this.lap.power = power;
    this.frame.drive = drive;
    const records = this.recordsOf({ drive, power });
    // A best lap may still be waiting to be written.
    if (this.saveWaiting && records !== this.records) this.records.save();
    this.records = records;
    this.score.status.best = this.practice ? null : records.drift;
    this.practice?.use(`${this.keys[drive]} ${power}hp`);
  }

  get bestPath(): PathRecording | null {
    return this.records.lap?.path ?? null;
  }

  // --- What the player and the interface can do ------------------------------

  start(): void {
    void this.deps.audio?.resume();
    this.run();
    if (this.phase === 'driving') return;
    this.beginVisit();
    this.phase = 'driving';
    this.turnKey('cranking');
    this.flush();
  }

  restart(): void {
    if (this.phase === 'title') return this.start();
    this.endReplay();
    this.rollAgain();
    this.resume();
    this.flush();
  }

  respawn(): void {
    if (this.phase === 'title' || this.replay || this.states) return;
    if (this.practice) return this.mark(this.practice);
    this.goBack();
    this.resume();
    this.flush();
  }

  pause(): void {
    if (this.paused || this.phase === 'title') return;
    this.paused = true;
    this.stopRumble();
    const { audio } = this.deps;
    if (audio?.setPaused) audio.setPaused(true);
    else void audio?.context?.suspend();
    this.emit({ type: 'pause' });
    this.flush();
  }

  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    this.lastTick = null;
    // Whatever was pressed during the pause was not meant for the car.
    this.deps.input.clearPending?.();
    const { audio } = this.deps;
    if (audio?.setPaused) audio.setPaused(false);
    else void audio?.context?.resume();
    this.emit({ type: 'resume' });
    this.flush();
  }

  setSettings(change: Partial<GameSettings>): void {
    const { settings } = this;
    const { audio, renderer, camera } = this.deps;
    const { assists, ...rest } = change;
    Object.assign(settings, rest);
    if (rest.enginePower !== undefined) settings.enginePower = powerOf(rest.enginePower);
    if (assists) this.setAssists(assists);
    if (rest.renderScale !== undefined) renderer?.setScale(settings.renderScale);
    if (rest.masterVolume !== undefined) audio?.setVolume(settings.masterVolume);
    if (rest.musicVolume !== undefined) audio?.setMusicVolume?.(settings.musicVolume);
    if (rest.cameraShake !== undefined) camera.setIntensity?.(settings.cameraShake);
    if (rest.fieldOfView !== undefined) {
      settings.fieldOfView = fovOf(rest.fieldOfView);
      this.setLens();
    }
    this.stillFrames = STILL_FRAMES;
  }

  /** The player's field of view belongs to the player's driving. What is shown of a lent car is a designed picture. */
  private setLens(): void {
    this.deps.camera.setFieldOfView?.(this.driver === 'player' ? this.settings.fieldOfView : FOV.standard);
  }

  setCamera(mount: CameraMount): void {
    if (!CAMERA_MOUNTS.includes(mount)) throw new Error(`No camera mount called ${mount}`);
    if (mount === this.cameraMount) return;
    this.setMount(mount);
    try {
      this.store?.setItem(CAMERA_KEY, mount);
    } catch {
      // Not remembered, that is all.
    }
    this.stillFrames = STILL_FRAMES;
    this.emit({ type: 'cut' });
    this.flush();
  }

  private setMount(mount: CameraMount): void {
    this.cameraMount = mount;
    this.deps.camera.setMount?.(mount);
  }

  private savedMount(): CameraMount {
    try {
      const saved = this.store?.getItem(CAMERA_KEY);
      return CAMERA_MOUNTS.find((mount) => mount === saved) ?? 'head';
    } catch {
      return 'head';
    }
  }

  /**
   * Goes through here, not straight to the sim, so that recordings stay exact. Another drive mode is another car: a
   * moving one is not exchanged under the player, the change waits for the next restart as engine power does.
   */
  setAssists(change: Partial<Assists>): void {
    const aids = change.drive ? STANDARD_AIDS : {};
    const assists = (this.settings.assists = { ...this.settings.assists, ...aids, ...change });
    if (this.lent) return;
    this.useAssists(this.standing ? assists : { ...assists, drive: this.lap.drive });
  }

  /** At once, whatever the car is doing. */
  private useAssists(assists: Assists): void {
    this.sim.setAssists(assists);
    const now = this.sim.getAssists();
    this.recorder.setAssists(now);
    const drive = driveOf(now);
    if (drive === this.lap.drive) return;
    this.carChanged(drive, this.lap.power);
    this.score.reset();
    this.practice?.placed();
    this.syncLap();
  }

  private handBack(): void {
    if (!this.lent) return;
    this.lent = false;
    this.useAssists(this.settings.assists);
  }

  private get standing(): boolean {
    const [across, , back] = this.sim.state.localVelocity;
    return this.phase === 'title' || Math.hypot(across, back) < STANDING;
  }

  clearBest(): void {
    this.records.clear();
    this.score.status.best = null;
    this.syncLap();
  }

  setAutopilot(on: boolean): void {
    if (on) this.start();
    this.endReplay();
    if (on) {
      this.autopilot ??= new Autopilot(this.track, this.info);
      this.autopilot.reset();
      this.lent = true;
      this.useAssists(PILOT_ASSISTS);
    } else this.handBack();
    this.setDriver(on ? 'autopilot' : 'player');
    this.flush();
  }

  jumpTo(s: number, speed = 0): void {
    this.start();
    this.endReplay();
    if (this.timer.phase === 'running') this.spoilLap('moved');
    this.beginRun({ s: this.track.closed ? mod(s, this.track.length) : s, d: 0, speed });
    this.emit({ type: 'cut' });
    this.flush();
  }

  getReplay(which: 'best' | 'current' = 'best'): ControlRecording | null {
    if (which === 'best') return this.records.lap?.replay ?? null;
    return this.record(this.driver, null);
  }

  playReplay(source: ControlRecording | string): void {
    const recording = typeof source === 'string' ? (JSON.parse(source) as ControlRecording) : source;
    if (recording.version !== 1 || recording.key !== this.keys[carOf(recording)]) {
      throw new Error('This recording was made on another version of the track or the car');
    }
    this.start();
    this.endReplay();
    this.lent = true;
    // Older recordings know nothing of drive modes, nor of "Drift".
    this.useAssists({ drive: 'realistic', driftAssist: false, ...recording.assists });
    this.replay = new ControlPlayer(recording);
    this.replayExact = null;
    this.setDriver('replay');
    this.beginRun(recording.start, recording.power ?? POWER.standard);
    this.emit({ type: 'cut' });
    this.resume();
    this.flush();
  }

  playStates(recording: StateRecording): void {
    this.start();
    this.endReplay();
    // From shortly before the line, so that the clock starts at once.
    const from = Math.max(0, recording.lineAt + (recording.lineAt < STATES_LEAD ? recording.duration : 0) - STATES_LEAD);
    this.lent = true;
    this.useAssists(PILOT_ASSISTS);
    const { state } = this.sim;
    recording.sample(from, state);
    this.beginRun({ s: state.s, d: state.d, speed: state.speed }, POWER.standard);
    recording.sample(from, state);
    this.carMoved();
    this.states = recording;
    this.statesTime = from;
    this.setDriver('replay');
    this.emit({ type: 'cut' });
    this.resume();
    this.flush();
  }

  handleAction(action: string): boolean {
    switch (action) {
      case 'pause':
        if (this.paused) this.resume();
        else this.pause();
        return true;
      case 'restartLap':
      case 'restart':
        if (this.phase === 'driving') this.restart();
        return true;
      case 'respawn':
        this.respawn();
        return true;
      case 'camera': {
        const next = (CAMERA_MOUNTS.indexOf(this.cameraMount) + 1) % CAMERA_MOUNTS.length;
        this.setCamera(CAMERA_MOUNTS[next]!);
        return true;
      }
      default:
        return false;
    }
  }

  onFrame(listener: Parameters<Game['onFrame']>[0]): () => void {
    this.frameListeners.add(listener);
    return () => void this.frameListeners.delete(listener);
  }

  onEvent(listener: (event: GameEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => void this.eventListeners.delete(listener);
  }

  on(listener: (event: CoreGameEvent) => void): () => void {
    this.coreListeners.add(listener);
    return () => void this.coreListeners.delete(listener);
  }

  // --- The loop --------------------------------------------------------------

  run(): void {
    const win = this.window;
    if (this.running || !win) return;
    this.running = true;
    // Only now, when everything is loaded, may automated checks find the game.
    (win as Window & { __game?: Game }).__game = this;
    this.lastTick = null;
    let drawn = -Infinity;
    const next = (time: number) => {
      if (!this.running) return;
      this.request = win.requestAnimationFrame(next);
      // Refreshes come at slightly uneven times; do not miss one by a hair.
      if (time - drawn < this.minFrameMs - 2) return;
      drawn = time;
      this.tick(time);
    };
    this.request = win.requestAnimationFrame(next);
  }

  stop(): void {
    this.running = false;
    this.window?.cancelAnimationFrame(this.request);
  }

  tick(nowMs: number): void {
    this.obeyKeys();
    if (this.paused) {
      this.lastTick = null;
      if (this.stillFrames > 0) {
        this.stillFrames--;
        this.draw(STILL_FRAME);
      }
      return;
    }
    const dt = this.lastTick === null ? NOMINAL_FRAME : (nowMs - this.lastTick) / 1000;
    if (dt <= 0) return;
    if (this.lastTick !== null) this.frameTimes.add(dt * 1000);
    this.lastTick = nowMs;
    this.advance(dt);
  }

  stepFrames(n: number, dt = NOMINAL_FRAME): void {
    for (let i = 0; i < n; i++) {
      this.obeyKeys();
      this.advance(dt);
    }
  }

  step(n: number): void {
    for (let i = 0; i < n; i++) this.stepOnce();
    this.clock.reset();
    copyPose(this.now, this.before);
    this.draw(Math.max(STILL_FRAME, Math.min(0.1, n * SIM_DT)));
  }

  stepSim(n: number): void {
    for (let i = 0; i < n; i++) this.stepOnce();
    this.simEvents.length = 0;
    this.flush();
  }

  private advance(dt: number): void {
    const steps = this.clock.advance(dt);
    if (steps > 0) {
      const from = performance.now();
      for (let i = 0; i < steps; i++) this.stepOnce();
      this.simMs += (performance.now() - from - this.simMs) * 0.05;
    }
    this.draw(Math.min(dt, 0.1));
  }

  /** Bring everything that depends on the frame up to date, then let the listeners draw it. */
  private draw(dt: number): void {
    const { frame, sim, timer } = this;
    const { alpha } = this.clock;
    this.flush();

    frame.dt = dt;
    frame.horn = this.deps.input.held?.('horn') ?? false;
    lerpPose(this.before, this.now, alpha, frame.pose);
    this.env.update(this.settings, sim.state.s, dt, this.ignition.state === 'running');
    frame.drive = this.lap.drive;
    this.deps.camera.update(sim.state, frame.pose, this.controls, dt, frame.camera, frame.drive);
    frame.camera.mount = this.cameraMount;

    this.ghost.visible = false;
    if ((this.lap.delta ?? 0) > FALLEN_BEHIND) this.ghostHeld = false;
    if (this.settings.ghost && this.bestPath && timer.phase === 'running' && !this.ghostHeld) {
      // The drawn car lies between two steps, so the ghost is taken at the same moment.
      const time = Math.max(0, timer.time - (1 - alpha) * SIM_DT);
      samplePath(this.bestPath, time, this.ghost);
    }

    this.shakeController(dt);
    this.frames++;
    for (const listener of this.frameListeners) listener(frame, this.simEvents);
    this.simEvents.length = 0;
  }

  /** Only for a player who is driving with a controller right now. */
  private shakeController(dt: number): void {
    const { input } = this.deps;
    this.hit = Math.max(this.hit * Math.exp(-dt / FEEL.hitFade), hitOf(this.simEvents));
    const device = input.activeDevice ?? (this.controls.analog ? 'gamepad' : 'keyboard');
    const driving = this.driver === 'player' && this.ignition.state === 'running' && !this.paused;
    if (!input.rumble || !driving || device !== 'gamepad') return this.stopRumble();
    rumbleOf(this.sim.state, this.info.idleRpm, this.hit, this.rumble);
    input.rumble(this.rumble);
    this.rumbling = true;
  }

  private stopRumble(): void {
    if (!this.rumbling) return;
    this.rumbling = false;
    this.hit = 0;
    this.deps.input.rumble?.(Object.assign(this.rumble, newRumble()));
  }

  /** One simulation step of SIM_DT. Everything that affects the car happens in here. */
  private stepOnce(): void {
    const { sim, controls, timer } = this;
    copyPose(this.now, this.before);
    if (this.states) {
      this.showNext(this.states);
    } else {
      this.chooseControls();
      this.recorder.add(controls);
      sim.step(controls);
    }
    copyPose(sim.state, this.now);
    this.steps++;
    this.ignition.time += SIM_DT;
    if (this.ignition.state === 'cranking' && this.ignition.time >= CRANK_TIME) {
      this.turnKey('running');
    }

    const seen = this.simEvents.length;
    const { impacts } = this;
    sim.drainEvents(this.simEvents);
    for (let i = seen; i < this.simEvents.length; i++) {
      if (this.simEvents[i]!.type === 'impact') this.impacts++;
    }
    this.maxScrape = Math.max(this.maxScrape, sim.state.scrape);
    if (this.phase === 'title') return;
    const touching = this.impacts > impacts || sim.state.scrape > 0;
    if (this.practice) {
      this.watchDrift(touching);
      this.practice.step(sim.state, SIM_DT);
      this.tellPractice(this.practice);
      if (this.replay?.done) this.finishReplay();
      return;
    }

    this.clockBefore = timer.time;
    if (timer.phase === 'running' && this.lap.drive !== this.lapDrive) this.spoilLap('drive');
    timer.step(sim.state.s, SIM_DT);
    if (timer.phase === 'running') {
      this.recordPath(timer.time);
      if (timer.jumped) this.spoilLap('shortcut');
    }
    this.watchDrift(touching);
    this.syncLap();
    if (this.replay?.done) this.finishReplay();
  }

  private watchDrift(touching: boolean): void {
    if (this.lap.drive !== 'arcade') return;
    const { state } = this.sim;
    const way = Math.hypot(state.velocity[0], state.velocity[2]) * SIM_DT;
    const metres = this.practice ? way : this.progress.reach(this.timer.distance, way);
    if (this.score.step(state, metres, touching, SIM_DT)) this.emit({ type: 'drift', ...this.drift.last! });
  }

  /** In place of a simulation step: the recorded lap one step further on. */
  private showNext(lap: StateRecording): void {
    const from = this.statesTime;
    this.statesTime += SIM_DT;
    lap.sample(this.statesTime, this.sim.state);
    lap.controls(this.statesTime, this.controls);
    lap.events(from, this.statesTime, this.simEvents);
  }

  private chooseControls(): void {
    const { controls, sim } = this;
    if (this.ignition.state !== 'running') {
      copyControls(PARKED, controls);
    } else if (this.replay) {
      for (let op = this.replay.nextOp(); op; op = this.replay.nextOp()) {
        if (op.type === 'respawn') {
          this.placeOnLine(op.to);
        } else {
          this.useAssists(op.assists);
        }
      }
      this.replay.next(controls);
    } else if (this.driver === 'autopilot') {
      const pilot = this.autopilot!;
      if (pilot.stuck) this.goBack();
      pilot.drive(sim.state, SIM_DT, false, controls);
    } else {
      copyControls(this.deps.input.sample(), controls);
    }
  }

  private obeyKeys(): void {
    const { actions } = this;
    this.deps.input.drainEvents?.(actions);
    for (const { type } of actions) {
      if (this.handleAction(type)) continue;
      this.emit({ type: 'action', action: type });
      this.coreQueue.push({ type: 'action', action: type });
    }
    actions.length = 0;
    this.flush();
  }

  // --- Moving the car ----------------------------------------------------------

  /** Standing where this map starts: on the grid, or at the first station of a practice map. */
  private beginVisit(): void {
    if (this.practice) this.beginAt(this.practice.home());
    else this.beginRun({ s: this.track.gridS, d: 0, speed: 0 });
  }

  /** Practice maps only: a run from any place, facing any way. */
  private beginAt(place: Place): void {
    const yard = yardOf(this.track)!;
    yard.facing(place.heading, () => this.beginRun(yard.poseOf(place)));
  }

  private mark(practice: PracticeTools): void {
    if (this.paused) return;
    practice.setMark(this.sim.state);
    this.tellPractice(practice);
    this.flush();
  }

  private tellPractice({ events }: PracticeTools): void {
    for (const event of events) this.emit({ type: 'practice', event });
    events.length = 0;
  }

  private turnKey(state: 'cranking' | 'running'): void {
    if (this.ignition.state === state) return;
    this.ignition.state = state;
    this.ignition.time = 0;
    // Shifts pressed while the starter turned are forgotten; a held pedal stays held.
    if (state === 'running') this.deps.input.clearPending?.();
    this.emit({ type: 'ignition', state });
  }

  /** A new run: the recording, the clock and the counters start again from this pose. */
  private beginRun(start: StartPose, power = this.settings.enginePower): void {
    this.sim.setPower?.(power);
    if (!this.lent) this.sim.setAssists(this.settings.assists);
    this.carChanged(driveOf(this.sim.getAssists()), this.sim.setPower ? power : POWER.standard);
    this.sim.reset(start);
    if (this.phase === 'driving') this.turnKey('running');
    this.recorder.begin(start, this.sim.getAssists());
    this.timer.place(start.s);
    this.progress.start(this.timer.distance);
    this.score.reset();
    this.autopilot?.reset();
    this.clock.reset();
    this.impacts = 0;
    this.respawns = 0;
    this.maxScrape = 0;
    this.ghostHeld = false;
    this.lap.number = 1;
    this.lap.valid = true;
    this.lapDriver = this.driver;
    this.practice?.placed();
    this.carMoved();
    this.syncLap();
  }

  private rollAgain(): void {
    if (this.practice) this.beginAt(this.practice.target(this.sim.state));
    else this.beginRun(this.rollingStart);
    this.lap.clip++;
    this.emit({ type: 'restart' });
    if (this.practice) this.tellPractice(this.practice);
    this.emit({ type: 'cut' });
    this.coreQueue.push({ type: 'reset' });
  }

  /** To the start of this sector, as the best lap went through it. */
  private goBack(): void {
    const { timer, records } = this;
    if (timer.phase !== 'running') return this.rollAgain();
    const { sector } = timer;
    const distance = sector > 0 ? timer.splitDistance[sector - 1]! : 0;
    const s = this.track.startS + distance;
    const own = sector > 0 ? timer.splits[sector - 1]! : 0;
    this.placeOnLine({
      pose: {
        s: this.track.closed ? mod(s, this.track.length) : s,
        d: 0,
        speed: records.lap ? traceSpeed(records.lap.trace, distance) : this.lineSpeed,
      },
      sector,
      time: sector > 0 ? (records.splitTime(sector - 1) ?? own) : 0,
    });
  }

  private placeOnLine(to: RespawnPoint): void {
    this.recorder.respawn(to);
    this.sim.reset(to.pose);
    this.timer.placeInLap(to.sector, to.time);
    this.progress.start(this.timer.distance);
    this.score.placed();
    this.autopilot?.reset();
    this.respawns++;
    this.ghostHeld = false;
    this.lap.clip++;
    this.carMoved();
    this.spoilLap('respawn');
    this.emit({ type: 'respawn', sector: to.sector });
    this.emit({ type: 'cut' });
    this.coreQueue.push({ type: 'reset' });
    this.syncLap();
  }

  private carMoved(): void {
    copyPose(this.sim.state, this.now);
    copyPose(this.sim.state, this.before);
    this.hit = 0;
    this.deps.camera.reset?.();
  }

  private setDriver(driver: Driver): void {
    if (driver === this.driver) return;
    this.driver = driver;
    if (driver !== 'player') this.lapDriver = driver;
    this.setLens();
    this.emit({ type: 'driver', driver });
  }

  private finishReplay(): void {
    this.replayExact = hashState(this.sim.state) === this.replay!.recording.endHash;
    this.emit({ type: 'replayEnd', exact: this.replayExact });
    this.endReplay();
  }

  /** The player takes over from wherever the car is. */
  private endReplay(): void {
    if (this.states) {
      // The simulation knows nothing of the lap that was shown: put its car where the picture has it.
      this.states = null;
      const { s, d, speed } = this.sim.state;
      this.sim.reset({ s, d, speed });
      this.carMoved();
      this.handBack();
      this.setDriver('player');
    }
    if (!this.replay) return;
    this.replay = null;
    this.handBack();
    this.setDriver('player');
  }

  // --- Laps --------------------------------------------------------------------

  private lapStarted(): void {
    this.lapStartStep = this.recorder.steps - 1;
    this.lapDriver = this.driver;
    this.lapDrive = this.lap.drive;
    this.progress.start(0);
    this.score.newLap();
    this.lineSpeed = this.sim.state.speed;
    this.lap.valid = true;
    this.path.begin();
    this.syncLap();
    this.emit({ type: 'lapStart', number: this.lap.number });
  }

  /** Only a whole lap driven by the player sets records. */
  private get counts(): boolean {
    return this.lapDriver === 'player' && this.lap.valid && !this.timer.jumped;
  }

  private spoilLap(reason: LapSpoiler): void {
    if (!this.lap.valid) return;
    this.lap.valid = false;
    this.emit({ type: 'lapInvalid', reason });
  }

  private splitCrossed(index: number, time: number, sectorTime: number): void {
    const { records } = this;
    this.lineSpeed = this.sim.state.speed;
    const bestTime = records.splitTime(index);
    const bestSector = records.best.lapSectors?.[index];
    const isBestSector = this.counts && records.offerSector(index, sectorTime);
    this.emit({
      type: 'split',
      index,
      time,
      sectorTime,
      delta: bestTime === null ? null : time - bestTime,
      isBestSector,
    });
    this.coreQueue.push({
      type: 'sector',
      index,
      time: sectorTime,
      delta: bestSector === undefined ? null : sectorTime - bestSector,
    });
    if (isBestSector) this.saveSoon();
  }

  private lapFinished(time: number, sectors: number[]): void {
    const { timer, records } = this;
    const old = records.best.lap;
    const last = sectors.length - 1;
    const oldLast = records.best.lapSectors?.[last];
    const { counts } = this;
    const valid = this.lap.valid && !timer.jumped;
    const isBest = counts && (old === null || time < old);
    const isBestSector = counts && records.offerSector(last, sectors[last]!);
    if (isBest) {
      this.recordPath(this.clockBefore + SIM_DT);
      this.ghostHeld = true;
      records.setLap({
        time,
        sectors,
        clip: this.lap.clip,
        trace: finishedTrace(timer, time),
        path: this.path.snapshot(time),
        // The controls take the most room in the browser, and nothing in the game plays them: only for the standard car.
        replay:
          this.lap.power === POWER.standard && this.lap.drive === 'realistic'
            ? this.record('player', { startStep: this.lapStartStep, endStep: this.recorder.steps, time })
            : null,
      });
    }
    const drift = this.lap.drive === 'arcade' ? { points: this.drift.lap, isBest: false } : null;
    if (drift && counts && drift.points > (records.drift ?? 0)) {
      drift.isBest = true;
      this.drift.best = records.drift = drift.points;
    }
    this.lastLap = {
      driver: this.lapDriver,
      number: this.lap.number,
      time,
      sectors,
      valid,
      rating: isBest ? 'best' : counts && time - old! <= CLOSE ? 'close' : 'other',
      isBest,
      deltaToBest: old === null ? null : time - old,
      power: this.lap.power,
      drive: this.lap.drive,
      drift,
    };
    this.race.lastLap = { time, sectors, valid };
    this.emit({ type: 'lapEnd', result: this.lastLap });
    this.coreQueue.push(
      {
        type: 'sector',
        index: last,
        time: sectors[last]!,
        delta: oldLast === undefined ? null : sectors[last]! - oldLast,
      },
      { type: 'lap', lap: this.race.lastLap, best: isBest },
    );
    this.lap.number++;
    if (isBest || isBestSector || drift?.isBest) this.saveSoon();
  }

  private record(driver: Driver, lap: ControlRecording['lap']): ControlRecording {
    const recording = this.recorder.snapshot(this.track.id, '', driver, hashState(this.sim.state), lap);
    recording.key = this.keys[carOf(recording)];
    if (this.lap.power !== POWER.standard) recording.power = this.lap.power;
    return recording;
  }

  private recordPath(time: number): void {
    const { brake, gear } = this.sim.state;
    this.path.step(this.before, this.now, time, this.timer.distance, brake, gear);
  }

  private syncLap(): void {
    const { lap, timer } = this;
    lap.phase = timer.phase;
    lap.time = timer.time;
    lap.distance = timer.distance;
    lap.sector = timer.sector;
    const best = this.records.lap;
    lap.delta =
      best && timer.phase === 'running' ? timer.time - traceTime(best.trace, timer.distance) : null;
  }

  /** The same facts in the words of core's contract. */
  private syncRace(): void {
    const { race, lap, best } = this;
    const { state } = this.sim;
    race.lap = lap.phase === 'waiting' && lap.number === 1 ? 0 : lap.number;
    race.lapTime = lap.time;
    race.sector = lap.sector;
    race.sectorTimes.length = lap.sector;
    for (let i = 0; i < lap.sector; i++) {
      race.sectorTimes[i] = lap.splits[i]! - (i > 0 ? lap.splits[i - 1]! : 0);
    }
    race.delta = lap.delta;
    if (best.lap === null) race.bestLap = null;
    else if (race.bestLap?.time !== best.lap) {
      race.bestLap = { time: best.lap, sectors: best.lapSectors!, valid: true };
    }
    const f = this.track.frameAt(state.s, trackFrame);
    const along =
      state.velocity[0] * f.tangent[0] +
      state.velocity[1] * f.tangent[1] +
      state.velocity[2] * f.tangent[2];
    race.wrongWay = along < -3;

    let phase: GamePhase = 'driving';
    if (this.phase === 'title') phase = 'ready';
    else if (this.paused) phase = 'paused';
    else if (lap.phase === 'finished') phase = 'finished';
    if (phase !== race.phase) {
      race.phase = phase;
      this.coreQueue.push({ type: 'phase', phase });
    }
  }

  // --- Events, saving, page ------------------------------------------------------

  /** Events wait until the current step is over, so that a listener may call any method. */
  private emit(event: GameEvent): void {
    this.queue.push(event);
  }

  private flush(): void {
    this.syncRace();
    while (this.queue.length > 0) {
      const event = this.queue.shift()!;
      for (const listener of this.eventListeners) listener(event);
    }
    while (this.coreQueue.length > 0) {
      const event = this.coreQueue.shift()!;
      for (const listener of this.coreListeners) listener(event);
    }
  }

  /** Writing a lap takes a few milliseconds: not in the frame that crosses the line. */
  private saveSoon(): void {
    if (this.saveWaiting) return;
    const save = () => {
      this.saveWaiting = false;
      this.records.save();
    };
    if (!this.window) return save();
    this.saveWaiting = true;
    if (this.window.requestIdleCallback) this.window.requestIdleCallback(save, { timeout: 2000 });
    else this.window.setTimeout(save, 200);
  }

  private attach(): void {
    const win = this.window;
    if (!win) return;
    // A car that drives itself needs nobody's attention: it goes on beside another window.
    const pause = () => {
      if (this.driver === 'player') this.pause();
    };
    const visibility = () => {
      if (win.document.hidden) this.pause();
    };
    const leave = () => {
      if (this.saveWaiting) this.records.save();
    };
    const resized = () => {
      this.stillFrames = STILL_FRAMES;
    };
    win.addEventListener('blur', pause);
    win.addEventListener('pagehide', leave);
    win.addEventListener('resize', resized);
    win.document.addEventListener('visibilitychange', visibility);
    const holder = win as Window & { __game?: Game };
    this.undo.push(
      () => win.removeEventListener('blur', pause),
      () => win.removeEventListener('pagehide', leave),
      () => win.removeEventListener('resize', resized),
      () => win.document.removeEventListener('visibilitychange', visibility),
      () => {
        if (holder.__game === this) delete holder.__game;
      },
    );
  }

  stats(): GameStats {
    const { state } = this.sim;
    return {
      ...this.frameTimes.summary(),
      modules: { ...this.deps.moduleStatus },
      simMs: this.simMs,
      simSteps: this.steps,
      render: this.deps.renderer?.stats() ?? null,
      phase: this.phase,
      paused: this.paused,
      driver: this.driver,
      frames: this.frames,
      droppedTime: this.clock.dropped,
      speedKmh: state.speed * 3.6,
      s: state.s,
      d: state.d,
      gear: state.gear,
      rpm: state.engine.rpm,
      onRoad: state.onRoad,
      impacts: this.impacts,
      respawns: this.respawns,
      maxScrape: this.maxScrape,
      lap: { ...this.lap, splits: [...this.lap.splits] },
      best: structuredClone(this.best),
      drift: structuredClone(this.drift),
      lastLap: this.lastLap,
      replayExact: this.replayExact,
      hash: hashState(state),
    };
  }

  dispose(): void {
    this.stop();
    this.stopRumble();
    if (this.saveWaiting) this.records.save();
    for (const undo of this.undo) undo();
    this.undo.length = 0;
    this.frameListeners.clear();
    this.eventListeners.clear();
    this.coreListeners.clear();
  }
}

/** The demo and the autopilot: always today's car with the automatic gearbox, whatever the player has chosen. */
const PILOT_ASSISTS: Assists = { ...STANDARD_AIDS, drive: 'realistic', stability: false, autoShift: true, autoClutch: true };

/** Arcade if any part of the recorded run was: then it plays the same only while that handling is the same too. */
const carOf = ({ assists, ops }: ControlRecording): DriveMode =>
  [assists, ...ops.flatMap((op) => (op.type === 'assists' ? [op.assists] : []))].some((a) => a.drive === 'arcade')
    ? 'arcade'
    : 'realistic';

/** Handbrake on, with the engine off. */
const PARKED: Controls = { ...newControls(), handbrake: 1 };

const trackFrame = newTrackFrame();

const newCameraState = (): CameraState => ({
  position: [0, 0, 0],
  orientation: [0, 0, 0, 1],
  fovY: 1,
  velocity: [0, 0, 0],
  angularVelocity: [0, 0, 0],
  shutter: 0.5,
  shake: 0,
});

/** As far before the line as the road stays straight enough to appear on it at speed. */
function findRollingStart(track: Track): StartPose {
  let distance = 5;
  while (distance < ROLL_DISTANCE) {
    const s = track.startS - distance - 5;
    if (!track.closed && s < 0) break;
    if (Math.abs(track.frameAt(mod(s, track.length), trackFrame).curvature) > ROLL_MAX_CURVATURE) break;
    distance += 5;
  }
  return { s: mod(track.startS - distance, track.length), d: 0, speed: ROLL_SPEED };
}

/** The trace with its last entries, beyond the line, continued at the final pace. */
function finishedTrace(timer: LapTimer, time: number): Float32Array {
  const trace = timer.trace.slice();
  const n = timer.traceCount;
  const last = trace[n - 1]!;
  const gap = timer.lapDistance - (n - 1) * TRACE_STEP;
  const pace = gap > 0 ? (time - last) / gap : 0;
  for (let i = n; i < trace.length; i++) trace[i] = last + (i - n + 1) * TRACE_STEP * pace;
  return trace;
}

/** Reading `localStorage` throws when the browser blocks it. */
function browserStorage(win: Window | null): KeyValueStore | null {
  try {
    return win?.localStorage ?? null;
  } catch {
    return null;
  }
}
