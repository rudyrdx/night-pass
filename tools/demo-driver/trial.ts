/** One try at a stretch of road from a saved state, and what it is worth. Runs in worker threads. */
import { parentPort, workerData } from 'node:worker_threads';
import { SIM_DT, type SimEvent, type Track, type VehicleSim } from '../../src/core/types';
import { DEMO_ASSISTS, demoCar, DemoCourse, DemoDriver, type DemoPlan } from '../../src/game/demo-driver';
import { mod } from '../../src/game/maths';
import { newControls } from '../../src/game/recording';
import { createVehicleSim } from '../../src/sim';
import { createTrack } from '../../src/track';
import { createCityTrack } from '../../src/track-city';
import { bodySlip, DEG, load, save, wallGap } from './rig';

/** Closest a corner of the body may come to a barrier, metres. */
export const LEAST_GAP = 0.35;

export type MapName = 'mountain' | 'city';

export interface CarState {
  sim: unknown;
  driver: DemoDriver['memory'];
}

export interface Job {
  id: number;
  from: CarState;
  plan: DemoPlan;
  /** The bends judged, by index. */
  bends: number[];
  /** Metres to drive. */
  distance: number;
  /** Then this many more, holding the line, to see that the car can still be driven on from there. */
  beyond: number;
  /** The next bend follows at once: the car may still be sideways at the end. */
  linked: boolean;
  /** The lap is over at the end of this stretch. */
  last: boolean;
  /** The car is put this much to the right, and made this much faster, before it starts. */
  nudge?: { right: number; faster: number };
}

export interface Result {
  id: number;
  score: number;
  ok: boolean;
  time: number;
  gap: number;
  /** What restless hands and feet cost. */
  work: number;
  /** Per judged bend: longest stretch above 27 degrees, seconds; largest angle; share of the turn sideways,
   * where 8 degrees count nothing and 35 in full. */
  slides: { streak: number; peak: number; share: number }[];
  end: CarState | null;
}

export const newMap = (name: MapName): Track => (name === 'city' ? createCityTrack() : createTrack());

export class Trial {
  readonly track: Track;
  readonly sim: VehicleSim;
  readonly course: DemoCourse;
  private readonly controls = newControls();
  private readonly events: SimEvent[] = [];

  constructor(
    name: MapName,
    readonly power: number,
  ) {
    this.track = newMap(name);
    this.sim = createVehicleSim(this.track, { car: demoCar(power) });
    this.sim.setAssists(DEMO_ASSISTS);
    this.course = new DemoCourse(this.track, this.sim.info, demoCar(power));
  }

  /** A car just put on the road, before its first step. */
  start(plan: DemoPlan): CarState {
    const driver = new DemoDriver(this.course, plan);
    this.sim.reset({ s: plan.seam.s, d: 0, speed: plan.seam.speed });
    return { sim: save(this.sim), driver: { ...driver.memory } };
  }

  run(job: Job): Result {
    const { track, sim, course, controls: c, events } = this;
    const { length } = track;
    load(sim, job.from.sim);
    if (job.nudge) {
      const car = sim as unknown as Record<'x' | 'z' | 'vx' | 'vz' | 'rx' | 'rz', number>;
      const { right, faster } = job.nudge;
      car.x += car.rx * right;
      car.z += car.rz * right;
      const k = 1 + faster / Math.max(5, Math.hypot(car.vx, car.vz));
      car.vx *= k;
      car.vz *= k;
    }
    const driver = new DemoDriver(course, job.plan);
    Object.assign(driver.memory, job.from.driver);
    const state = sim.state;
    const slides = job.bends.map(() => ({ streak: 0, peak: 0, share: 0, now: 0, turned: 0, early: NaN }));
    let left = job.distance;
    let last = state.s;
    let time = 0;
    let gap = Infinity;
    let close = 0;
    let steerWork = 0;
    let feet = 0;
    let rough = 0;
    let beyond = 0;
    let crawl = 0;
    let swing = 0;
    let slipBefore = bodySlip(sim);
    let highest = 0;
    let lowest = 0;
    let angleBefore = driver.memory.angle;
    let rateBefore = 0;
    let throttleBefore = driver.memory.throttle;
    let ok = true;
    const limit = job.distance / 7 + 4;
    for (let i = 0; left > 0; i++) {
      driver.drive(state, c);
      sim.step(c);
      time += SIM_DT;
      left -= mod(state.s - last + length / 2, length) - length / 2;
      last = state.s;
      if (state.scrape > 0 || time > limit || state.speed < 2.5) {
        ok = false;
        break;
      }
      const slip = bodySlip(sim);
      if (Math.abs(slip) > 68 * DEG) {
        ok = false;
        break;
      }
      if (i % 2 === 1) {
        const { angle, throttle } = driver.memory;
        const rate = angle - angleBefore;
        steerWork += Math.abs(rate);
        rough += (rate - rateBefore) ** 2;
        feet += Math.abs(throttle - throttleBefore);
        angleBefore = angle;
        rateBefore = rate;
        throttleBefore = throttle;
      }
      if (i % 4 === 0) {
        const g = wallGap(track, sim);
        gap = Math.min(gap, g);
        if (g < 0.7) close += (0.7 - g) ** 2 * 4 * SIM_DT;
      }
      // A slide that is held swings out once and back once: anything more is a wobble.
      swing += Math.abs(slip - slipBefore);
      slipBefore = slip;
      highest = Math.max(highest, slip);
      lowest = Math.min(lowest, slip);
      crawl += Math.max(0, 8 - state.speed) * SIM_DT;
      beyond += Math.max(0, Math.abs(slip) - 48 * DEG) * SIM_DT;
      for (let b = 0; b < job.bends.length; b++) {
        const bend = course.bends[job.bends[b]!]!;
        const x = mod(state.s - bend.start + length / 2, length) - length / 2;
        const inside = x > -20 && x < bend.end - bend.start + 20;
        const own = slides[b]!;
        const angleIn = -bend.side * slip;
        if (!inside) {
          own.now = 0;
          continue;
        }
        const turn = Math.abs(track.frameAt(state.s, frame).curvature) * state.speed * SIM_DT;
        if (x > 0) {
          own.turned += turn;
          own.share += turn * Math.min(1, Math.max(0, (angleIn / DEG - 8) / 27));
        }
        if (Number.isNaN(own.early) && x > 0.2 * (bend.end - bend.start)) own.early = angleIn;
        own.peak = Math.max(own.peak, angleIn);
        own.now = angleIn > 27 * DEG ? own.now + SIM_DT : 0;
        own.streak = Math.max(own.streak, own.now);
      }
    }
    events.length = 0;
    sim.drainEvents(events);
    if (gap < LEAST_GAP || events.some((e) => e.type === 'impact')) ok = false;

    let score = 0;
    const done = 1 - Math.max(0, left) / job.distance;
    for (const own of slides) {
      own.share /= Math.max(0.1, own.turned);
      // Sideways from the entry on, not only after the apex.
      score += 2 * Math.min(1, Math.max(0, own.early || 0) / (30 * DEG));
      score += 9 * own.share + 2.5 * Math.min(1, own.streak / 1.1) + 1.5 * Math.min(1, own.peak / (38 * DEG));
    }
    score -= 0.3 * time;
    const work = 0.4 * steerWork + 0.15 * feet + 120 * rough;
    score -= work + 2.2 * Math.max(0, swing - 2 * (highest - lowest) - 0.05) + 0.9 * crawl;
    score -= 6 * close + 7 * Math.max(0, 0.4 - gap) + 14 * beyond;
    if (ok) {
      // Leave the car so that the next bend can be driven.
      const at = Math.round(state.s / course.step) % course.n;
      if (!job.linked) score -= 0.35 * Math.max(0, Math.abs(state.d - driver.offset[at]!) - 0.5);
      // The lap ends as fast as it began.
      if (job.last) score -= 5 * Math.max(0, job.plan.seam.speed - 0.03 - state.speed);
      if (!job.linked) score -= 4 * Math.max(0, Math.abs(bodySlip(sim)) - 5 * DEG);
    } else score = -60 + 40 * done;
    const end = ok ? { sim: save(sim), driver: { ...driver.memory } } : null;
    if (ok && !this.survives(job, driver)) {
      ok = false;
      score -= 12;
    }
    return {
      id: job.id,
      score,
      ok,
      time,
      gap,
      work,
      slides: slides.map(({ streak, peak, share }) => ({ streak, peak: peak / DEG, share })),
      end,
    };
  }

  /** The next bend without a slide: a car that is too fast or too crooked for it touches a wall there. */
  private survives(job: Job, before: DemoDriver): boolean {
    const { track, sim, course, controls: c } = this;
    const slides = job.plan.slides.slice();
    slides[(job.bends[job.bends.length - 1]! + 1) % slides.length] = null;
    const driver = new DemoDriver(course, { ...job.plan, slides });
    Object.assign(driver.memory, before.memory);
    const { state } = sim;
    for (let left = job.beyond, i = 0; left > 0; i++) {
      driver.drive(state, c);
      sim.step(c);
      left -= Math.max(0.05, state.speed * SIM_DT);
      if (state.scrape > 0 || state.speed < 2.5 || Math.abs(bodySlip(sim)) > 1) return false;
      if (i % 12 === 0 && wallGap(track, sim) < 0.1) return false;
    }
    return true;
  }
}

const frame = {
  s: 0,
  position: [0, 0, 0],
  tangent: [0, 0, -1],
  right: [1, 0, 0],
  up: [0, 1, 0],
  halfWidth: 0,
  leftLimit: 0,
  rightLimit: 0,
  leftBarrier: 'none',
  rightBarrier: 'none',
  curvature: 0,
  grade: 0,
  bank: 0,
} as Parameters<Track['frameAt']>[1];

if (parentPort && workerData) {
  const trial = new Trial(...(workerData as [MapName, number]));
  parentPort.on('message', (job: Job) => parentPort!.postMessage(trial.run(job)));
}
