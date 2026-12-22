/**
 * Finds the most sideways clean lap: bend after bend, many tries each from the best few states the
 * bend before it ended in. Every random number comes from a seed, so the same car and track give
 * the same lap again.
 */
import { Worker } from 'node:worker_threads';
import type { Bend, DemoPlan, SlidePlan } from '../../src/game/demo-driver';
import { DEG } from './rig';
import { Trial, type CarState, type Job, type MapName, type Result } from './trial';

const G = 9.81;

export function newRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Pool {
  private readonly workers: Worker[] = [];

  constructor(map: MapName, power: number, size: number) {
    // A worker thread does not inherit tsx, so it is set up again before the TypeScript is loaded.
    const code = `import('tsx/esm/api').then(({ register }) => { register(); return import(${JSON.stringify(new URL('./trial.ts', import.meta.url).href)}); })`;
    for (let i = 0; i < size; i++) this.workers.push(new Worker(code, { eval: true, workerData: [map, power] }));
  }

  /** Results in the order of the jobs, whichever worker did them. */
  run(jobs: Omit<Job, 'id'>[]): Promise<Result[]> {
    const results = new Array<Result>(jobs.length);
    let next = 0;
    let open = jobs.length;
    if (open === 0) return Promise.resolve([]);
    return new Promise((resolve, reject) => {
      for (const worker of this.workers) {
        const give = () => {
          if (next < jobs.length) worker.postMessage({ ...jobs[next]!, id: next++ });
        };
        worker.removeAllListeners();
        worker.on('error', reject);
        worker.on('message', (r: Result) => {
          results[r.id] = r;
          if (--open === 0) resolve(results);
          else give();
        });
        give();
      }
    });
  }

  async close(): Promise<void> {
    await Promise.all(this.workers.map((w) => w.terminate()));
  }
}

const KEYS = ['at', 'speed', 'angle', 'ramp', 'out', 'fall', 'hand', 'tap', 'flick', 'power', 'gear', 'inside'] as const;
type Key = (typeof KEYS)[number];
type Range = Record<Key, [low: number, high: number]>;

/** Fastest speed a bend can be driven at on this road, about. */
const limitOf = (bend: Bend) => Math.sqrt(0.7 * G * bend.radius);

function rangeOf(bend: Bend): Range {
  const v = limitOf(bend);
  const tight = bend.radius < 28;
  const fast = bend.radius > 90;
  const length = bend.end - bend.start;
  return {
    at: tight ? [-24, 2] : fast ? [-30, Math.max(10, 0.3 * length)] : [-34, 6],
    speed: tight ? [0.75 * v, 1.6 * v] : fast ? [0.62 * v, 1.06 * v] : [0.75 * v, 1.25 * v],
    angle: tight ? [26 * DEG, 46 * DEG] : fast ? [18 * DEG, 40 * DEG] : [24 * DEG, 46 * DEG],
    ramp: tight ? [3, 14] : [4, 28],
    out: tight ? [-18, 10] : fast ? [Math.min(-30, 60 - length), 10] : [-26, 12],
    fall: [6, 26],
    hand: [-0.1, 0.9],
    tap: [-0.15, 0.4],
    flick: [-0.1, 0.3],
    power: [0.35, 1.3],
    gear: tight ? [0.6, 2.4] : fast ? [2, 3.4] : [1.6, 3],
    inside: [-1, 1],
  };
}

/** Numbers of a search point turned into a plan: below zero means not used, gears are whole. */
function toPlan(x: number[]): SlidePlan {
  const p = Object.fromEntries(KEYS.map((k, i) => [k, x[i]!])) as Record<Key, number>;
  return {
    ...p,
    hand: Math.max(0, p.hand),
    tap: Math.max(0, p.tap),
    flick: Math.max(0, p.flick),
    power: Math.min(1, p.power),
    gear: Math.max(1, Math.round(p.gear)),
  };
}

/** What a bend not searched yet is assumed to be, so that the car brakes for it in time. */
function guess(bend: Bend): SlidePlan {
  const r = rangeOf(bend);
  const mid = (k: Key, f: number) => r[k][0] + (r[k][1] - r[k][0]) * f;
  return toPlan(KEYS.map((k) => (k === 'speed' || k === 'at' ? mid(k, 0.4) : k === 'flick' || k === 'tap' ? 0 : mid(k, 0.5))));
}

/** Small errors a plan has to live with, metres and m/s. */
const NUDGES: Job['nudge'][] = [
  { right: 0.12, faster: 0.3 },
  { right: -0.12, faster: 0.3 },
  { right: 0.12, faster: -0.3 },
  { right: -0.12, faster: -0.3 },
  { right: 0.01, faster: 0.02 },
];

export interface Settings {
  seed: number;
  /** Engine torque against the player's car. */
  power: number;
  workers: number;
  /** Tries per bend: first at random, then this many rounds around the best. */
  first: number;
  rounds: number;
  each: number;
  keep: number;
  /** Do not aim for the speed the lap began with at its end: to find out which speed comes naturally. */
  free?: boolean;
}

/** A stretch of the lap and the plan it is driven with: bends further on were still unknown then. */
export interface Stage {
  plan: DemoPlan;
  distance: number;
}

export interface Found {
  stages: Stage[];
  results: Result[];
  score: number;
}

/** The gear the simulation picks for a car put down at this speed. */
function gearAt({ sim }: Trial, pose: { s: number; speed: number }): number {
  sim.reset({ ...pose, d: 0 });
  return sim.state.gear;
}

interface Branch {
  state: CarState;
  stages: Stage[];
  slides: (SlidePlan | null)[];
  results: Result[];
  score: number;
}

export async function search(map: MapName, start: { s: number; speed: number }, o: Settings, log = console.log): Promise<Found> {
  const trial = new Trial(map, o.power);
  const { bends } = trial.course;
  const { length } = trial.track;
  const pool = new Pool(map, o.power, o.workers);
  const random = newRandom(o.seed);
  const normal = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  const pace = 0.86;
  const seam = { s: start.s, speed: start.speed, free: o.free, gear: gearAt(trial, start) };

  // The road is cut a little way into each straight, early enough to brake for the next bend.
  const order = bends.map((_, i) => i).sort((a, b) => along(bends[a]!) - along(bends[b]!));
  function along(b: Bend): number {
    return (b.start - start.s + 2 * length) % length;
  }
  const gapAfter = (i: number): number => {
    const [a, b] = [bends[order[i]!]!, bends[order[i + 1] ?? -1]];
    return b ? along(b) - along(a) - (a.end - a.start) : Infinity;
  };
  const isLinked = (i: number) => gapAfter(i) < 40;
  const cuts = order.map((b, i) => {
    const end = along(bends[b]!) + bends[b]!.end - bends[b]!.start;
    if (i === order.length - 1) return length;
    const gap = gapAfter(i);
    // Bends that follow each other at once: the second one's plan begins while the first still turns.
    return isLinked(i) ? end - 12 : end + Math.min(0.42 * gap, 45);
  });

  const slides0: (SlidePlan | null)[] = bends.map((b) => ({ ...guess(b), idle: true }));
  let branches: Branch[] = [
    { state: trial.start({ bends, slides: slides0, pace, seam }), slides: slides0, stages: [], results: [], score: 0 },
  ];

  for (let i = 0; i < order.length; i++) {
    const b = order[i]!;
    const bend = bends[b]!;
    const range = rangeOf(bend);
    const from = i === 0 ? 0 : cuts[i - 1]!;
    const lo = KEYS.map((k) => range[k][0]);
    const hi = KEYS.map((k) => range[k][1]);
    const beyond = i + 1 < order.length ? Math.min(160, cuts[i + 1]! - cuts[i]!) : 0;
    interface Try {
      x: number[] | null;
      parent: Branch;
      result: Result;
      total: number;
      safe?: boolean;
    }
    let all: Try[] = [];
    const drive = (points: { x: number[] | null; parent: Branch }[], nudge?: Job['nudge']) =>
      pool.run(
        points.map(({ x, parent }) => {
          const slides = parent.slides.slice();
          slides[b] = x && toPlan(x);
          return { from: parent.state, plan: { bends, slides, pace, seam }, bends: [b], distance: cuts[i]! - from, beyond, linked: isLinked(i), last: i === order.length - 1 && !o.free, nudge };
        }),
      );
    const evaluate = async (points: { x: number[] | null; parent: Branch }[]) => {
      const results = await drive(points);
      results.forEach((result, j) => all.push({ ...points[j]!, result, total: points[j]!.parent.score + result.score }));
      all.sort((p, q) => q.total - p.total);
      all = all.slice(0, 400);
    };

    await evaluate([
      ...branches.map((parent) => ({ x: null, parent })),
      ...Array.from({ length: o.first }, (_, j) => ({
        x: lo.map((l, k) => l + (hi[k]! - l) * random()),
        parent: branches[j % branches.length]!,
      })),
    ]);
    // Around the best ones: each new try starts from one of them and moves by their spread.
    for (let round = 0; round < o.rounds; round++) {
      const elite = all.filter((t) => t.x).slice(0, 14);
      const spread = lo.map((l, k) => {
        const v = elite.map((t) => t.x![k]!);
        const mean = v.reduce((p, q) => p + q, 0) / v.length;
        const sd = Math.sqrt(v.reduce((p, q) => p + (q - mean) ** 2, 0) / v.length);
        return Math.max(sd, 0.03 * (hi[k]! - l) * (1 - round / o.rounds) + 0.004 * (hi[k]! - l));
      });
      await evaluate(
        Array.from({ length: o.each }, () => {
          const base = elite[Math.floor(random() ** 1.6 * elite.length)]!;
          const wide = random() < 0.3 ? 1 : 0.45;
          return {
            x: base.x!.map((v, k) => {
              if (random() < 0.25) return v;
              return Math.min(hi[k]!, Math.max(lo[k]!, v + normal() * spread[k]! * wide));
            }),
            parent: random() < 0.75 ? base.parent : branches[Math.floor(random() * branches.length)]!,
          };
        }),
      );
    }
    // A way through that only works to the centimetre is no good: the best are tried again, disturbed.
    const best = all.filter((t) => t.result.ok).slice(0, 40);
    const shaken: Result[][] = [];
    for (const nudge of NUDGES) shaken.push(await drive(best, nudge));
    best.forEach((t, j) => {
      const marks = shaken.map((row) => (row[j]!.ok ? row[j]!.score : t.result.score - 15));
      t.total += (0.5 * marks.reduce((p, q) => p + q, 0)) / marks.length - 0.5 * t.result.score;
      t.safe = shaken.every((row) => row[j]!.ok);
    });
    all = best.sort((p, q) => Number(q.safe) - Number(p.safe) || q.total - p.total);

    // Carry on from the best few that are not all the same.
    const next: Branch[] = [];
    for (const t of all) {
      if (!t.result.ok || !t.result.end) continue;
      const twin = next.some((n) => Math.abs(n.score - t.total) < 0.02);
      if (twin) continue;
      const slides = t.parent.slides.slice();
      slides[b] = t.x && toPlan(t.x);
      const stages = [...t.parent.stages, { plan: { bends, slides, pace, seam }, distance: cuts[i]! - from }];
      next.push({ state: t.result.end, slides, stages, results: [...t.parent.results, t.result], score: t.total });
      if (next.length === o.keep) break;
    }
    if (next.length === 0) throw new Error(`No clean way found through the bend at s ${bend.start}`);
    branches = next;
    const top = branches[0]!;
    const r = top.results[i]!;
    const p = top.slides[b];
    log(
      `${String(bend.start).padStart(5)} R ${bend.radius.toFixed(0).padStart(3)} ${bend.side > 0 ? 'right' : 'left '} ${(bend.turn / DEG).toFixed(0).padStart(3)} deg: ` +
        `score ${r.score.toFixed(2)}, peak ${r.slides[0]!.peak.toFixed(0)} deg, ${r.slides[0]!.streak.toFixed(2)} s over 27, ${(100 * r.slides[0]!.share).toFixed(0)} % sideways, gap ${r.gap.toFixed(2)} m, work ${r.work.toFixed(2)}, ${r.time.toFixed(1)} s${all.find((t) => t.result === r)?.safe ? '' : ' FRAGILE'}  ` +
        (p ? KEYS.map((k) => `${k} ${(k === 'angle' || k === 'flick' ? p[k] / DEG : p[k]).toFixed(k === 'gear' ? 0 : 2)}`).join(' ') : 'no slide'),
    );
  }
  await pool.close();
  const best = branches[0]!;
  return { stages: best.stages, results: best.results, score: best.score };
}
