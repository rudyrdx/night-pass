/** A scripted stand-in for the game: laps' worth of numbers, no car. Demo and checks only. */
import type { BestTimes, GameEvent, LapStatus, Target } from '../game/api';
import type { UiGame } from './ports';

/** Lap times and their two split times, seconds. The clock runs through them in order. */
const LAPS = [
  { splits: [47.84, 96.27], time: 147.42 },
  { splits: [46.31, 94.62], time: 144.03 },
  { splits: [46.6, 93.91], time: 142.21 },
  { splits: [45.2, 91.4], time: 137.9 },
];
const TARGETS: Target[] = [
  { name: 'Bronze', time: 160 },
  { name: 'Silver', time: 145 },
  { name: 'Gold', time: 138.5 },
  { name: 'Night Pass', time: 133 },
];

export interface DemoGame extends UiGame {
  /** Jump the script to a point in a lap (from 1) and carry on from there. */
  seek(lap: number, time: number): void;
  advance(dt: number): void;
  restart(): void;
  respawn(): void;
  /** Pass on an action the game has no use for itself, as the real one does. */
  action(name: string): void;
}

export function createDemoGame(): DemoGame {
  const frames = new Set<() => void>();
  const events = new Set<(e: GameEvent) => void>();
  const emit = (e: GameEvent) => events.forEach((f) => f(e));
  const env = { time: 0 };
  const settings = {
    masterVolume: 0.8,
    musicVolume: 0.5,
    cameraShake: 0.5,
    assists: { abs: true, tractionControl: true, stability: false, autoShift: true, autoClutch: true, steeringHelp: 0.7 },
    enginePower: 130,
  };
  const lap: LapStatus = { phase: 'waiting', number: 1, time: 0, distance: -40, sector: 0, splits: [null, null], valid: true, delta: null, clip: 1, power: 130 };
  const best: BestTimes = { lap: null, sectors: [null, null, null], lapSectors: null, clip: null };
  let phase: 'title' | 'driving' = 'title';
  let paused = false;
  let wait = 2;

  const sectorsOf = (l: (typeof LAPS)[number]) => [l.splits[0]!, l.splits[1]! - l.splits[0]!, l.time - l.splits[1]!];

  function step(dt: number): void {
    env.time += dt;
    if (phase === 'title') return;
    if (lap.phase === 'waiting') {
      wait -= dt;
      if (wait > 0) return;
      lap.phase = 'running';
      emit({ type: 'lapStart', number: lap.number });
    }
    const script = LAPS[(lap.number - 1) % LAPS.length]!;
    const sectors = sectorsOf(script);
    lap.time += dt;
    lap.delta = best.lap === null ? null : (script.time - best.lap) * Math.min(1, lap.time / script.time) + 0.12 * Math.sin(lap.time / 7);
    if (lap.sector < 2 && lap.time >= script.splits[lap.sector]!) {
      const index = lap.sector++;
      lap.splits[index] = script.splits[index]!;
      const isBestSector = sectors[index]! < (best.sectors[index] ?? Infinity);
      if (isBestSector) best.sectors[index] = sectors[index]!;
      emit({ type: 'split', index, time: script.splits[index]!, sectorTime: sectors[index]!, delta: lap.delta, isBestSector });
    }
    if (lap.time >= script.time) {
      const deltaToBest = best.lap === null ? null : script.time - best.lap;
      const isBest = lap.valid && (deltaToBest === null || deltaToBest < 0);
      if (isBest) {
        best.lap = script.time;
        best.lapSectors = sectors;
        best.clip = lap.clip;
      }
      best.sectors = best.sectors.map((s, i) => Math.min(sectors[i]!, s ?? Infinity));
      emit({ type: 'lapEnd', result: { driver: 'player', number: lap.number, time: script.time, sectors, valid: lap.valid, rating: isBest ? 'best' : 'other', isBest, deltaToBest, power: lap.power } });
      begin(lap.number + 1);
      emit({ type: 'lapStart', number: lap.number });
    }
  }
  function begin(number: number): void {
    lap.number = number;
    lap.time = 0;
    lap.sector = 0;
    lap.valid = true;
    lap.splits.fill(null);
  }
  const draw = () => frames.forEach((f) => f());

  return {
    get phase() { return phase; },
    get paused() { return paused; },
    targets: TARGETS,
    practice: null,
    lap,
    best,
    standardBest: best,
    settings,
    frame: { env },
    start() {
      if (phase === 'driving') return;
      phase = 'driving';
      emit({ type: 'restart' });
    },
    restart() {
      begin(1);
      lap.power = settings.enginePower;
      lap.phase = 'waiting';
      wait = 2;
      lap.clip++;
      emit({ type: 'restart' });
    },
    respawn() {
      lap.valid = false;
      lap.clip++;
      emit({ type: 'respawn', sector: lap.sector });
    },
    action: (action) => emit({ type: 'action', action }),
    pause() {
      if (paused || phase === 'title') return;
      paused = true;
      emit({ type: 'pause' });
    },
    resume() {
      if (!paused) return;
      paused = false;
      emit({ type: 'resume' });
    },
    setSettings: (change) => void Object.assign(settings, change),
    setAssists: (change) => void Object.assign(settings.assists, change),
    onFrame(f) {
      frames.add(f);
      return () => frames.delete(f);
    },
    onEvent(f) {
      events.add(f);
      return () => events.delete(f);
    },
    advance(dt) {
      if (!paused) step(dt);
      draw();
    },
    seek(number, time) {
      wait = 0;
      while (lap.number < number || (lap.number === number && lap.time < time)) step(1 / 60);
      draw();
    },
  };
}
