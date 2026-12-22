/**
 * Stand-in game loop: fixed-step simulation with interpolated drawing, the
 * per-frame EnvState, lap timing and a simple autopilot. Used only when
 * src/game is missing or cannot run. Like the real game module it does not
 * draw: it calls the onFrame listeners once per rendered frame and the
 * assembler updates the scene, draws and feeds the audio.
 *
 * The real contract for the game is src/game/api.ts. This file implements the
 * smaller core `Game` interface plus onFrame().
 */
import { clamp, headingOf, qcopy, qnlerp, smoothstep, v3copy, v3lerp } from '../math';
import type { GameDeps } from '../scene';
import {
  SIM_DT,
  type Controls,
  type FrameContext,
  type Game,
  type GameEvent,
  type GameSettings,
  type GameStats,
  type LapRecord,
  type Quat,
  type RaceState,
  type SimEvent,
  type TrackFrame,
  type Vec3,
} from '../types';

export type FrameListener = (frame: FrameContext, simEvents: readonly SimEvent[]) => void;
export type StubGame = Game & { onFrame(listener: FrameListener): () => void };

export function defaultSettings(): GameSettings {
  return {
    renderScale: 0.75,
    masterVolume: 0.8,
    musicVolume: 0.5,
    musicOn: true,
    cameraShake: 0.5,
    assists: { abs: true, tractionControl: true, stability: true, autoShift: true, autoClutch: true, steeringHelp: 0.5 },
    units: 'kmh',
    ghost: true,
    rain: 0.6,
  };
}

function newFrame(): TrackFrame {
  return {
    s: 0, position: [0, 0, 0], tangent: [0, 0, -1], right: [1, 0, 0], up: [0, 1, 0], halfWidth: 4,
    leftLimit: -6, rightLimit: 6, leftBarrier: 'none', rightBarrier: 'none', curvature: 0, grade: 0, bank: 0,
  };
}

const TRACE_STEP = 10; // metres between samples of the lap-time trace used for the live delta
const MAX_STEPS_PER_FRAME = 10;

export function createStubGame(deps: GameDeps): StubGame {
  const { track, sim, input, camera, renderer, audio } = deps;
  const L = track.length;
  const settings = defaultSettings();
  const race: RaceState = { phase: 'ready', lap: 0, lapTime: 0, sector: 0, sectorTimes: [], lastLap: null, bestLap: null, delta: null, wrongWay: false };
  const controls: Controls = { steer: 0, throttle: 0, brake: 0, handbrake: 0, shiftUp: false, shiftDown: false, analog: false };
  const frame: FrameContext = {
    dt: 0,
    vehicle: sim.state,
    pose: { position: [0, 0, 0], orientation: [0, 0, 0, 1] },
    camera: { position: [0, 1, 0], orientation: [0, 0, 0, 1], fovY: 1, velocity: [0, 0, 0], angularVelocity: [0, 0, 0], shutter: 0.5, shake: 0 },
    env: { rain: 0, mist: 0, enclosed: 0, wiper: 0, wiperDirection: 0, time: 0 },
    controls,
  };
  const prevPos: Vec3 = [0, 0, 0];
  const prevQuat: Quat = [0, 0, 0, 1];
  const listeners = new Set<(e: GameEvent) => void>();
  const frameListeners = new Set<FrameListener>();
  const stepEvents: SimEvent[] = [];
  const frameEvents: SimEvent[] = [];

  let running = false;
  let paused = false;
  let driving = false; // false until start(): the car sits still and ignores the keys
  let autopilot = false;
  let lastNow = 0;
  let accumulator = 0;
  let simSteps = 0;
  let simMs = 0;
  let time = 0;

  // timing
  let prevS = 0;
  let dist = 0; // metres travelled since the start line (negative before it)
  let lapValid = true;
  let wrongWayTime = 0;
  let trace: number[] = [];
  let bestTrace: number[] | null = null;
  const lapLength = track.closed ? L : (((track.finishS - track.startS) % L) + L) % L || L;
  const boundaries = track.sectorS.map((s) => (((s - track.startS) % L) + L) % L).sort((a, b) => a - b);

  // wipers: one cycle = sweep out, return, pause. 1 = parked.
  let wiperPhase = 1;

  // frame-time statistics
  const frameTimes = new Float32Array(240);
  let frameCount = 0;

  const emit = (e: GameEvent): void => {
    for (const l of listeners) l(e);
  };
  const signedDs = (a: number, b: number): number => {
    let ds = b - a;
    if (track.closed) {
      if (ds > L / 2) ds -= L;
      else if (ds < -L / 2) ds += L;
    }
    return ds;
  };
  const setPhase = (phase: RaceState['phase']): void => {
    if (race.phase !== phase) {
      race.phase = phase;
      emit({ type: 'phase', phase });
    }
  };

  function resetRace(): void {
    race.lap = 0;
    race.lapTime = 0;
    race.sector = 0;
    race.sectorTimes = [];
    race.delta = null;
    race.wrongWay = false;
    lapValid = true;
    wrongWayTime = 0;
    trace = [];
    prevS = sim.state.s;
    dist = signedDs(track.startS, sim.state.s);
    if (dist > 0) dist = track.closed ? dist - L : 0; // the car starts behind the line
    setPhase('ready');
  }

  function moved(): void {
    v3copy(prevPos, sim.state.position);
    qcopy(prevQuat, sim.state.orientation);
    accumulator = 0;
    input.clearPending?.();
  }

  /** Rolling start: 120 m before the line at 80 km/h, so every lap starts the same (game-design.md). */
  function restart(): void {
    sim.setAssists(settings.assists);
    let s = track.startS - 120;
    if (track.closed) s = ((s % L) + L) % L;
    else s = Math.max(0, s);
    sim.reset({ s, d: 0, speed: driving ? 80 / 3.6 : 0 });
    moved();
    resetRace();
    emit({ type: 'reset' });
  }

  /** Back to the last split line; the lap stops counting. */
  function respawn(): void {
    const from = race.lap === 0 || race.sector === 0 ? 0 : boundaries[race.sector - 1];
    let s = track.startS + from - 3;
    if (track.closed) s = ((s % L) + L) % L;
    sim.reset({ s, d: 0, speed: 20 });
    moved();
    prevS = sim.state.s;
    if (race.lap > 0) dist = from - 3;
    lapValid = false;
    emit({ type: 'reset' });
  }

  // The one route for non-driving keys (see InputSource): drain them here, once per frame.
  const actions: { type: string }[] = [];
  function drainActions(): void {
    if (!input.drainEvents) return;
    actions.length = 0;
    input.drainEvents(actions);
    for (const a of actions) {
      switch (a.type) {
        case 'pause':
          if (paused) game.resume();
          else game.pause();
          break;
        case 'restartLap':
          restart();
          break;
        case 'respawn':
          respawn();
          break;
        default:
          emit({ type: 'action', action: a.type });
      }
    }
  }

  function finishSector(): void {
    const done = race.sectorTimes.reduce((a, b) => a + b, 0);
    const t = race.lapTime - done;
    race.sectorTimes.push(t);
    const best = race.bestLap ? race.bestLap.sectors[race.sector] : undefined;
    emit({ type: 'sector', index: race.sector, time: t, delta: best === undefined ? null : t - best });
    race.sector++;
  }

  function updateRace(): void {
    const st = sim.state;
    const ds = signedDs(prevS, st.s);
    prevS = st.s;
    dist += ds;
    wrongWayTime = ds < -0.01 && Math.abs(st.speed) > 3 ? wrongWayTime + SIM_DT : 0;
    race.wrongWay = wrongWayTime > 1.5;
    if (race.phase === 'finished') return;
    if (race.lap === 0) {
      if (dist >= 0) {
        race.lap = 1;
        race.lapTime = dist / Math.max(Math.abs(st.speed), 1);
        setPhase('driving');
      }
      return;
    }
    race.lapTime += SIM_DT;
    if (dist < -5) lapValid = false; // reversed back over the line
    while (race.sector < boundaries.length && dist >= boundaries[race.sector]) finishSector();
    const idx = Math.floor(dist / TRACE_STEP);
    if (idx >= 0 && trace[idx] === undefined) trace[idx] = race.lapTime;
    if (bestTrace && idx >= 0 && bestTrace[idx] !== undefined) race.delta = race.lapTime - bestTrace[idx];
    if (dist >= lapLength) {
      const over = (dist - lapLength) / Math.max(Math.abs(st.speed), 1);
      race.lapTime -= over;
      finishSector();
      const lap: LapRecord = { time: race.lapTime, sectors: race.sectorTimes.slice(), valid: lapValid };
      const best = lap.valid && (!race.bestLap || lap.time < race.bestLap.time);
      race.lastLap = lap;
      if (best) {
        race.bestLap = lap;
        bestTrace = trace;
      }
      emit({ type: 'lap', lap, best });
      if (track.closed) {
        race.lap++;
        dist -= lapLength;
        race.lapTime = over;
        race.sector = 0;
        race.sectorTimes = [];
        lapValid = true;
        trace = [];
      } else {
        setPhase('finished');
      }
    }
  }

  // --- autopilot: follow the centreline, slow for bends ----------------------
  const f0 = newFrame();
  const pilotControls: Controls = { steer: 0, throttle: 0, brake: 0, handbrake: 0, shiftUp: false, shiftDown: false, analog: true };
  const idleControls: Controls = { steer: 0, throttle: 0, brake: 1, handbrake: 1, shiftUp: false, shiftDown: false, analog: true };
  function pilot(): Controls {
    const st = sim.state;
    const v = Math.max(st.speed, 0);
    const ahead = clamp(6 + v * 0.55, 6, 45);
    const sTarget = track.closed ? st.s + ahead : Math.min(st.s + ahead, L - 0.01);
    track.frameAt(sTarget, f0);
    const dx = f0.position[0] - st.position[0];
    const dz = f0.position[2] - st.position[2];
    let err = Math.atan2(-dx, -dz) - headingOf(st.orientation);
    while (err > Math.PI) err -= 2 * Math.PI;
    while (err < -Math.PI) err += 2 * Math.PI;
    pilotControls.steer = clamp(-err * 2.4, -1, 1);
    let vTarget = 70;
    const aLat = 5.2;
    const aBrake = 4.5;
    const horizon = 40 + v * 4;
    for (let a = 0; a < horizon; a += 8) {
      const s = track.closed ? st.s + a : Math.min(st.s + a, L - 0.01);
      track.frameAt(s, f0);
      const vc = Math.sqrt(aLat / Math.max(Math.abs(f0.curvature), 1e-4));
      vTarget = Math.min(vTarget, Math.sqrt(vc * vc + 2 * aBrake * a));
    }
    const dv = vTarget - v;
    pilotControls.throttle = clamp(dv * 0.5, 0, 1);
    pilotControls.brake = clamp(-dv * 0.4, 0, 1);
    return pilotControls;
  }

  function simStep(): void {
    v3copy(prevPos, sim.state.position);
    qcopy(prevQuat, sim.state.orientation);
    // input is sampled every step, so a key held before start() is already down when driving begins
    const sampled = input.sample();
    const c = autopilot ? pilot() : driving ? sampled : idleControls;
    controls.steer = c.steer;
    controls.throttle = c.throttle;
    controls.brake = c.brake;
    controls.handbrake = c.handbrake;
    controls.shiftUp = c.shiftUp;
    controls.shiftDown = c.shiftDown;
    controls.analog = c.analog;
    sim.step(controls);
    stepEvents.length = 0;
    sim.drainEvents(stepEvents);
    for (const e of stepEvents) frameEvents.push(e);
    updateRace();
    simSteps++;
  }

  function updateEnv(dt: number): void {
    const env = frame.env;
    const s = sim.state.s;
    let enclosed = 0;
    for (const z of track.zones) {
      if (z.kind === 'bridge') continue;
      const inside = smoothstep(z.startS - 12, z.startS + 8, s) * (1 - smoothstep(z.endS - 8, z.endS + 12, s));
      enclosed = Math.max(enclosed, z.kind === 'gallery' ? inside * 0.6 : inside);
    }
    env.enclosed = enclosed;
    env.rain = settings.rain * (1 - enclosed);
    env.mist = 0.25 + 0.1 * enclosed; // exhaust and spray hang in a tunnel
    env.time = time;
    if (wiperPhase >= 1 && env.rain > 0.03) wiperPhase = 0;
    if (wiperPhase < 1) wiperPhase = Math.min(1, wiperPhase + dt / 1.5);
    if (wiperPhase < 0.4) {
      env.wiper = smoothstep(0, 0.4, wiperPhase);
      env.wiperDirection = 1;
    } else if (wiperPhase < 0.8) {
      env.wiper = 1 - smoothstep(0.4, 0.8, wiperPhase);
      env.wiperDirection = -1;
    } else {
      env.wiper = 0;
      env.wiperDirection = 0;
    }
  }

  function drawFrame(alpha: number, dt: number): void {
    frame.dt = dt;
    v3lerp(frame.pose.position, prevPos, sim.state.position, alpha);
    qnlerp(frame.pose.orientation, prevQuat, sim.state.orientation, alpha);
    updateEnv(dt);
    camera.update(sim.state, frame.pose, controls, dt, frame.camera);
    for (const l of frameListeners) l(frame, frameEvents);
    frameEvents.length = 0;
  }

  function tick(now: number): void {
    if (!running) return;
    requestAnimationFrame(tick);
    const dt = Math.min((now - lastNow) / 1000, 0.1);
    lastNow = now;
    frameTimes[frameCount++ % frameTimes.length] = dt * 1000;
    drainActions();
    if (paused) {
      drawFrame(1, 0);
      return;
    }
    time += dt;
    accumulator += dt;
    const t0 = performance.now();
    let n = 0;
    while (accumulator >= SIM_DT && n < MAX_STEPS_PER_FRAME) {
      simStep();
      accumulator -= SIM_DT;
      n++;
    }
    if (accumulator >= SIM_DT) accumulator = 0; // too slow to keep up: run in slow motion rather than spiral
    simMs = performance.now() - t0;
    drawFrame(accumulator / SIM_DT, dt);
  }

  const game: StubGame = {
    track,
    sim,
    race,
    settings,
    frame,
    /** First call starts the frames; the call from the start key also hands the car to the player. */
    start(): void {
      if (!running) {
        running = true;
        lastNow = performance.now();
        requestAnimationFrame(tick);
        return;
      }
      if (!driving) {
        driving = true;
        restart();
      }
    },
    pause(): void {
      if (!paused) {
        paused = true;
        setPhase('paused');
      }
    },
    resume(): void {
      if (paused) {
        paused = false;
        lastNow = performance.now();
        input.clearPending?.();
        setPhase(race.lap === 0 ? 'ready' : 'driving');
      }
    },
    restart,
    setSettings(patch: Partial<GameSettings>): void {
      Object.assign(settings, patch);
      if (patch.assists) sim.setAssists(settings.assists);
      if (patch.renderScale !== undefined) renderer.setScale(settings.renderScale);
      if (patch.masterVolume !== undefined && audio) audio.setVolume(settings.masterVolume);
      if (patch.musicVolume !== undefined && audio?.setMusicVolume) audio.setMusicVolume(settings.musicVolume);
    },
    on(listener: (e: GameEvent) => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onFrame(listener: FrameListener): () => void {
      frameListeners.add(listener);
      return () => frameListeners.delete(listener);
    },
    step(n: number): void {
      for (let i = 0; i < n; i++) simStep();
      time += n * SIM_DT;
      drawFrame(1, n * SIM_DT);
    },
    setAutopilot(on: boolean): void {
      autopilot = on;
      if (on && !driving) {
        driving = true;
        restart();
      }
    },
    stats(): GameStats {
      const count = Math.min(frameCount, frameTimes.length);
      const sorted = Array.from(frameTimes.subarray(0, count)).sort((a, b) => a - b);
      const mean = count ? sorted.reduce((a, b) => a + b, 0) / count : 0;
      const p99 = count ? sorted[Math.min(count - 1, Math.floor(count * 0.99))] : 0;
      let render = null;
      try {
        render = renderer.stats();
      } catch {
        render = null;
      }
      return { modules: { ...deps.moduleStatus }, fps: mean ? 1000 / mean : 0, frameMs: mean, frameMsP99: p99, simMs, simSteps, render };
    },
  };

  renderer.setScale(settings.renderScale);
  restart();
  return game;
}
