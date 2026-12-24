import { SIM_DT, type Assists, type Controls, type DriveMode, type Track, type VehicleSim } from '../core/types';
import type { BestTimes, ControlRecording, KeyValueStore, PathRecording } from './api';
import { newSurfaceSample } from './autopilot';
import { POWER } from './car';
import { SCORE_RULES } from './drift';
import { hashNumbers, hashState, newTrackFrame } from './maths';

/**
 * Fingerprint of the course and of how the car drives in 'realistic', so that times and ghosts
 * from an older version are dropped. Moves the car: reset it afterwards.
 */
export function versionKey(track: Track, sim: VehicleSim): string {
  return `${shapeOf(track)}-${physicsOf(track, sim, 'realistic')}`;
}

/**
 * The same for both drive modes. The one of 'arcade' changes with either: a run recorded in it may begin in the other.
 * That of 'realistic' takes no notice of 'arcade', so whoever works on that handling costs nobody a lap.
 */
export function versionKeys(track: Track, sim: VehicleSim): Record<DriveMode, string> {
  const realistic = versionKey(track, sim);
  return { realistic, arcade: `${realistic}-${physicsOf(track, sim, 'arcade')}` };
}

/** The state after a short scripted drive depends on every constant of the simulation that matters. */
function physicsOf(track: Track, sim: VehicleSim, drive: DriveMode): string {
  const own = sim.getAssists();
  sim.setAssists({ ...PROBE_ASSISTS, drive });
  sim.reset({ s: track.gridS, d: 0, speed: 20 });
  for (let i = 0; i < 1.5 / SIM_DT; i++) sim.step(PROBE[Math.floor(i / 45) % PROBE.length]!);
  // A stick goes through steering code of its own.
  for (let i = 0; i < 0.75 / SIM_DT; i++) sim.step(STICK_PROBE[Math.floor(i / 30) % STICK_PROBE.length]!);
  // What Arcade has of its own shows in a slide.
  if (drive === 'arcade') {
    sim.reset({ s: track.gridS, d: 0, speed: 20 });
    for (let i = 0; i < 2.5 / SIM_DT; i++) sim.step(SLIDE_PROBE[Math.floor(i / 60) % SLIDE_PROBE.length]!);
  }
  let hash = hashState(sim.state);
  // Its brakes make up for a road that falls. Only a course that has one gets this part, and with it another fingerprint.
  const descent = drive === 'arcade' ? steepestDescent(track) : null;
  if (descent !== null) {
    sim.reset({ s: descent, d: 0, speed: 25 });
    for (let i = 0; i < 1 / SIM_DT; i++) sim.step(BRAKE_PROBE[Math.floor(i / 60) % BRAKE_PROBE.length]!);
    hash += `-${hashState(sim.state)}`;
  }
  sim.setAssists({ drive: 'realistic', ...own });
  sim.drainEvents([]);
  return hash;
}

/** Where the road falls most steeply, or null on a course without a descent of more than 2 %. */
function steepestDescent(track: Track): number | null {
  const f = newTrackFrame();
  let steepest = -0.02;
  let at: number | null = null;
  for (let i = 0; i < 512; i++) {
    const s = (i / 512) * track.length;
    const { grade } = track.frameAt(s, f);
    if (grade >= steepest) continue;
    steepest = grade;
    at = s;
  }
  return at;
}

const probe = (steer: number, throttle: number, brake: number): Controls => ({
  steer,
  throttle,
  brake,
  handbrake: 0,
  shiftUp: false,
  shiftDown: false,
  analog: false,
});
const PROBE = [probe(0, 1, 0), probe(1, 0, 0), probe(-1, 1, 0), probe(0, 0, 1)];
const STICK_PROBE = [
  { ...probe(0.6, 0.8, 0), analog: true },
  { ...probe(-0.4, 0, 0.3), analog: true },
];
const SLIDE_PROBE = [{ ...probe(1, 0, 0), handbrake: 1 }, probe(0, 1, 0), probe(-1, 1, 0), probe(1, 0.5, 0), probe(0, 0, 0)];
/** A light press, where the make-up is still coming in, then all of it. */
const BRAKE_PROBE = [{ ...probe(0, 0, 0.25), analog: true }, probe(0, 0, 1)];
const PROBE_ASSISTS: Assists = {
  abs: true,
  tractionControl: true,
  stability: false,
  autoShift: true,
  autoClutch: true,
  steeringHelp: 0.7,
  driftAssist: false,
};

function shapeOf(track: Track): string {
  const f = newTrackFrame();
  const ground = newSurfaceSample();
  const values = [track.length, track.startS, track.finishS, ...track.sectorS];
  for (let i = 0; i < 64; i++) {
    track.frameAt((i / 64) * track.length, f);
    values.push(...f.position.map((v) => Math.round(v * 100)), Math.round(f.halfWidth * 100));
    // The same road with its puddles elsewhere is another course to drive.
    track.sampleSurface(f.position[0], f.position[2], ground, f.s);
    values.push(Math.round(ground.grip * 100));
  }
  return hashNumbers(values);
}

export interface BestLap {
  time: number;
  sectors: number[];
  clip: number;
  trace: Float32Array;
  path: PathRecording;
  /** Missing when the browser had no room to save it. */
  replay: ControlRecording | null;
}

interface Saved {
  version: 1;
  key: string;
  sectors: (number | null)[];
  /** Best drift total of a lap, and the rules it was counted by. Only in Arcade. */
  drift?: { points: number; rules: string };
  lap: {
    time: number;
    sectors: number[];
    clip: number;
    trace: string;
    path: { hz: number; duration: number; count: number; data: string } | null;
    replay: ControlRecording | null;
  } | null;
}

/** Every car has records of its own: `power` is that of the engine, horsepower. */
export interface RecordsOf {
  readonly drive: DriveMode;
  readonly power: number;
}

/** The player's best lap, sectors and drift total with one car, and their copy in localStorage. */
export class Records {
  readonly best: BestTimes;
  lap: BestLap | null = null;
  /** Most drift points in one lap; null in 'realistic', and before there are any. */
  drift: number | null = null;
  private readonly name: string;

  constructor(
    private readonly store: KeyValueStore | null,
    track: Track,
    private readonly key: string,
    sectorCount: number,
    { drive, power }: RecordsOf = { drive: 'realistic', power: POWER.standard },
  ) {
    // The Realistic car keeps the names from before there were drive modes, and with them what was saved then.
    this.name =
      `night-pass.best.${track.id}` + (drive === 'arcade' ? '.arcade' : '') + (power === POWER.standard ? '' : `.${power}hp`);
    this.best = {
      lap: null,
      sectors: new Array(sectorCount).fill(null),
      lapSectors: null,
      clip: null,
    };
    this.load();
  }

  setLap(lap: BestLap): void {
    this.lap = lap;
    this.best.lap = lap.time;
    this.best.lapSectors = lap.sectors;
    this.best.clip = lap.clip;
  }

  /** Clock of the best lap at the end of a sector, or null. */
  splitTime(sector: number): number | null {
    const { lapSectors } = this.best;
    if (!lapSectors) return null;
    let time = 0;
    for (let i = 0; i <= sector; i++) time += lapSectors[i]!;
    return time;
  }

  /** True when this beats the best time for the sector. */
  offerSector(index: number, time: number): boolean {
    const old = this.best.sectors[index];
    if (old != null && old <= time) return false;
    this.best.sectors[index] = time;
    return true;
  }

  clear(): void {
    this.lap = null;
    this.drift = null;
    this.best.lap = null;
    this.best.lapSectors = null;
    this.best.clip = null;
    this.best.sectors.fill(null);
    try {
      this.store?.removeItem(this.name);
    } catch {
      // Storage may be blocked; the times are gone from memory either way.
    }
  }

  save(): void {
    if (!this.store) return;
    const { lap } = this;
    const saved: Saved = {
      version: 1,
      key: this.key,
      sectors: this.best.sectors,
      ...(this.drift === null ? {} : { drift: { points: this.drift, rules: SCORE_RULES } }),
      lap: lap && {
        time: lap.time,
        sectors: lap.sectors,
        clip: lap.clip,
        trace: toBase64(lap.trace),
        path: { ...lap.path, data: toBase64(lap.path.data) },
        replay: lap.replay,
      },
    };
    try {
      this.store.setItem(this.name, JSON.stringify(saved));
    } catch {
      // Probably over the quota: the times matter more than the recordings.
      if (saved.lap) saved.lap.path = saved.lap.replay = null;
      try {
        this.store.setItem(this.name, JSON.stringify(saved));
      } catch {
        // Storage is blocked. The session still has its times.
      }
    }
  }

  private load(): void {
    try {
      const text = this.store?.getItem(this.name);
      if (!text) return;
      const saved = JSON.parse(text) as Saved;
      if (saved.version !== 1 || saved.key !== this.key) return;
      if (saved.sectors.length === this.best.sectors.length) {
        this.best.sectors.splice(0, saved.sectors.length, ...saved.sectors);
      }
      if (saved.drift?.rules === SCORE_RULES) this.drift = saved.drift.points;
      if (!saved.lap) return;
      const { time, sectors, clip, trace, path, replay } = saved.lap;
      this.setLap({
        time,
        sectors,
        clip,
        trace: fromBase64(trace),
        path: path
          ? { ...path, data: fromBase64(path.data) }
          : { hz: 30, duration: 0, count: 0, data: new Float32Array(0) },
        replay,
      });
    } catch {
      // Unreadable data is treated as no data.
    }
  }
}

function toBase64(values: Float32Array): string {
  const bytes = new Uint8Array(values.buffer, values.byteOffset, values.byteLength);
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(text);
}

function fromBase64(text: string): Float32Array {
  const raw = atob(text);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return new Float32Array(bytes.buffer);
}
