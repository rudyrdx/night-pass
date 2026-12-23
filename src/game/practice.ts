/**
 * The tools of a practice map: one mark to come back to, and the numbers of the slide and of the bend just driven.
 * They exist only on a track that brings a `yard` (src/track-yard). There the lap clock stands still: no laps, no
 * ghost, no targets.
 *
 * TWO KEYS. Mark (the key that goes back to the last split elsewhere) keeps where the car is, which way it is going
 * and how fast; pressed twice at once it forgets the mark. Return (the restart key) puts the car back there, every
 * time, however fast it is pressed. Without a mark it goes to the start of the nearest station, and pressed again at
 * once to the next one.
 */
import type { Vec3, VehicleState } from '../core/types';
import type { Bend, LanePoint, Place, YardPlan, YardTrack } from '../track-yard';
import type { KeyValueStore } from './api';
import { SLIDE, SlideWatch } from './slides';

/** Shorter slides are not worth a line, seconds. */
const SLIDE_LEAST = 0.4;

/** Two presses within this time are one gesture, seconds. */
const TWICE = 0.5;
/** Two returns to stations within this time go on to the next station. */
const NEXT_STATION = 1.5;
/** A car this far beside a lane is not driving the bend, metres. */
const LANE_REACH = 14;
/** What of the car can touch a wall: half its width and length. */
const HALF_WIDTH = 0.82;
const HALF_LENGTH = 2.1;

const STORE_KEY = 'night-pass.practice';

export interface SlideResult {
  /** Seconds. */
  time: number;
  /** Largest angle between where the car pointed and where it went, radians. */
  angle: number;
  /** Speed over the ground at both ends, m/s. */
  speedIn: number;
  speedOut: number;
  /** The car went right round. */
  spun: boolean;
  /**
   * Share of the slide in which the car got the reward for a well held slide (`VehicleState.slot`), 0..1. Null until
   * the simulation has given any since the page was opened: a car without that rule has nothing to say about it.
   */
  slot: number | null;
}

export interface BendResult {
  id: string;
  name: string;
  /** Seconds from the 100 m board to the line after the bend. */
  time: number;
  /** Best time before this one, and whether this is the new one. */
  best: number | null;
  isBest: boolean;
  /** How far the car was past the real road's wall at worst, metres; 0 if it kept clear. Such a time does not count. */
  wide: number;
}

/** Live, updated in place every simulation step. */
export interface PracticeReadout {
  /** Angle of slide now, radians, without a sign; and speed over the ground, m/s. */
  angle: number;
  speed: number;
  sliding: boolean;
  /** Seconds in the marked bend, or null outside. */
  bendTime: number | null;
  mark: Place | null;
}

export type PracticeEvent =
  | { type: 'slide'; result: SlideResult }
  | { type: 'bend'; result: BendResult }
  /** Null: the mark was forgotten. */
  | { type: 'mark'; mark: Place | null }
  /** The car was put back: `station` is null when that was to the mark. */
  | { type: 'return'; station: string | null };

export interface Practice {
  readonly now: PracticeReadout;
  /** The bends with their best times so far, for the pause screen. */
  readonly bends: readonly { id: string; name: string; best: number | null }[];
}

export const yardOf = (track: object): YardPlan | null => (track as Partial<YardTrack>).yard ?? null;

export class PracticeTools implements Practice {
  readonly now: PracticeReadout = { angle: 0, speed: 0, sliding: false, bendTime: null, mark: null };
  readonly events: PracticeEvent[] = [];

  private clock = 0;
  private markedAt = -Infinity;
  private returnedAt = -Infinity;
  private station = 0;

  private readonly slide = new SlideWatch();
  private slotTime = 0;
  /** Time in the slot that already counts for sure: up to the last moment the car was sideways. */
  private slotKept = 0;
  private slotSeen = false;

  private bend: Bend | null = null;
  private bendWide = 0;
  /** Where in each lane the car was a step ago; NaN outside. */
  private readonly before: number[];
  private readonly at: LanePoint = { u: 0, d: 0 };
  private readonly corner: LanePoint = { u: 0, d: 0 };
  private best: Record<string, number> = {};
  private kind = '';

  constructor(
    private readonly yard: YardPlan,
    private readonly store: KeyValueStore | null,
  ) {
    this.before = yard.bends.map(() => NaN);
  }

  get bends(): Practice['bends'] {
    return this.yard.bends.map(({ plan }) => ({ id: plan.id, name: plan.name, best: this.best[plan.id] ?? null }));
  }

  /** Best times belong to one car: `kind` names its physics and its engine. */
  use(kind: string): void {
    if (kind === this.kind) return;
    this.kind = kind;
    this.best = this.saved()[kind] ?? {};
  }

  /** Where a new visit begins: standing at the first station. */
  home(): Place {
    return { ...this.yard.stations[0]!.start, speed: 0 };
  }

  // --- The two keys ----------------------------------------------------------

  setMark(car: VehicleState): void {
    if (this.now.mark && this.clock - this.markedAt < TWICE) {
      this.now.mark = null;
      this.markedAt = -Infinity;
    } else {
      this.now.mark = placeOf(car);
      this.markedAt = this.clock;
    }
    this.events.push({ type: 'mark', mark: this.now.mark });
  }

  /** Where the return key goes now. */
  target(car: VehicleState): Place {
    const { stations } = this.yard;
    let to = this.now.mark;
    let name: string | null = null;
    if (!to) {
      if (this.clock - this.returnedAt < NEXT_STATION) this.station = (this.station + 1) % stations.length;
      else {
        const far = (i: number) => Math.hypot(stations[i]!.start.x - car.position[0], stations[i]!.start.z - car.position[2]);
        this.station = stations.reduce((near, _, i) => (far(i) < far(near) ? i : near), 0);
      }
      this.returnedAt = this.clock;
      const station = stations[this.station]!;
      to = station.start;
      name = station.name;
    }
    this.events.push({ type: 'return', station: name });
    return to;
  }

  // --- Watching the car --------------------------------------------------------

  /** The car was put somewhere: whatever was going on did not end, it was cut off. */
  placed(): void {
    this.slide.cut();
    this.now.sliding = false;
    this.bend = null;
    this.now.bendTime = null;
    this.now.angle = 0;
    this.now.speed = 0;
    this.before.fill(NaN);
  }

  /** Once per simulation step, after it. */
  step(car: VehicleState, dt: number): void {
    this.clock += dt;
    this.watchSlide(car, dt);
    this.watchBends(car, dt);
  }

  private watchSlide(car: VehicleState, dt: number): void {
    const { now, slide } = this;
    const change = slide.step(car, dt);
    const angle = Math.abs(slide.angle);
    // Rolling backwards, on purpose or after a spin, is not a slide.
    now.angle = angle > SLIDE.round && change !== 'spin' ? 0 : angle;
    now.speed = slide.speed;
    now.sliding = slide.sliding;
    const slot = car.slot ?? 0;
    if (slot > 0) this.slotSeen = true;
    if (change === 'begin') this.slotTime = this.slotKept = 0;
    if (slide.sliding || change) {
      if (slot > 0) this.slotTime += dt;
      if (angle > SLIDE.to) this.slotKept = this.slotTime;
    }
    if (change !== 'end' && change !== 'spin') return;
    const { time, top, speedIn, speedOut } = slide;
    if (time < SLIDE_LEAST) return;
    this.events.push({
      type: 'slide',
      result: {
        time,
        angle: top,
        speedIn,
        speedOut,
        spun: change === 'spin',
        slot: this.slotSeen ? Math.min(1, this.slotKept / time) : null,
      },
    });
  }

  private watchBends(car: VehicleState, dt: number): void {
    const [x, , z] = car.position;
    const { bends } = this.yard;
    for (let i = 0; i < bends.length; i++) {
      const bend = bends[i]!;
      const was = this.before[i]!;
      const here = bend.project(x, z, LANE_REACH, this.at);
      const u = here ? here.u : NaN;
      this.before[i] = u;
      const { from, to } = bend.clock;
      // The moment inside this step at which the line was crossed.
      if (this.bend === null && was < from && u >= from) {
        this.bend = bend;
        this.bendWide = 0;
        this.now.bendTime = (dt * (u - from)) / (u - was);
        continue;
      }
      if (this.bend !== bend) continue;
      // Out of the lane, turned round or put elsewhere: no time.
      if (!here || u < from) {
        this.bend = null;
        this.now.bendTime = null;
        continue;
      }
      this.bendWide = Math.max(this.bendWide, this.overTheWall(car, bend));
      if (u < to) {
        this.now.bendTime! += dt;
        continue;
      }
      this.finishBend(bend, this.now.bendTime! + (dt * (to - was)) / (u - was));
    }
  }

  private finishBend(bend: Bend, time: number): void {
    const { id, name } = bend.plan;
    const best = this.best[id] ?? null;
    const wide = this.bendWide;
    const isBest = wide === 0 && (best === null || time < best);
    if (isBest) {
      this.best[id] = time;
      this.save();
    }
    this.events.push({ type: 'bend', result: { id, name, time, best, isBest, wide } });
    this.bend = null;
    this.now.bendTime = null;
  }

  /** How far any corner of the car is past the painted line where the real wall stands, metres. */
  private overTheWall(car: VehicleState, bend: Bend): number {
    let most = 0;
    for (const lx of [-HALF_WIDTH, HALF_WIDTH]) {
      for (const lz of [-HALF_LENGTH, HALF_LENGTH]) {
        const [x, z] = level(car, lx, lz);
        const p = bend.project(car.position[0] + x, car.position[2] + z, LANE_REACH + 3, this.corner);
        if (p) most = Math.max(most, Math.abs(p.d) - bend.wall(p.d < 0 ? -1 : 1, p.u));
      }
    }
    return most;
  }

  // --- Kept between visits ---------------------------------------------------------

  private saved(): Record<string, Record<string, number>> {
    try {
      const value: unknown = JSON.parse(this.store?.getItem(STORE_KEY) ?? '{}');
      return value && typeof value === 'object' ? (value as Record<string, Record<string, number>>) : {};
    } catch {
      return {};
    }
  }

  private save(): void {
    try {
      this.store?.setItem(STORE_KEY, JSON.stringify({ ...this.saved(), [this.kind]: this.best }));
    } catch {
      // Not remembered, that is all.
    }
  }
}

/** A point of the body frame seen from above, in world directions. */
function level(car: Pick<VehicleState, 'orientation'>, lx: number, lz: number): [number, number] {
  const [qx, qy, qz, qw] = car.orientation;
  return [
    (1 - 2 * (qy * qy + qz * qz)) * lx + 2 * (qx * qz + qy * qw) * lz,
    2 * (qx * qz - qy * qw) * lx + (1 - 2 * (qx * qx + qy * qy)) * lz,
  ];
}

/** Where the car is, which way it is going and how fast. Crawling or backwards: which way it points. */
function placeOf(car: VehicleState): Place {
  const [vx, , vz]: Vec3 = car.velocity;
  const speed = Math.hypot(vx, vz);
  const going = speed > SLIDE.crawl && car.speed > 0;
  const [nx, nz] = level(car, 0, -1);
  return {
    x: car.position[0],
    z: car.position[2],
    heading: going ? Math.atan2(-vx, -vz) : Math.atan2(-nx, -nz),
    speed: going ? speed : 0,
  };
}
