/** Learning a bend, and the targets that are measured in real bends: 6, 7, 8 and 11. */
import type { VehicleSim } from '../../../src/core/types.ts';
import type { Lab, MapName } from './load.ts';
import { quantile } from './learn.ts';
import { clamp, random, type Skill } from './players.ts';
import { ALL_KNOBS, planOf, roadsOf, stretchOf, through, TIDY_KNOBS, type RunOptions, type Stretch, type Through } from './roads.ts';

export interface BendWho {
  hands: Skill;
  stick: boolean;
}
/** What the player tries to do. `walls`: the same as `tidy` or `slide`, but he uses a wall, to see whether that pays. */
export type Aim = 'tidy' | 'slide' | 'tidyWall' | 'slideWall' | 'score' | 'clean';

/** A run through a bend that shows a held slide: sideways for half of the turning, no wall, not round. */
export const shown = (o: Through): boolean => o.done && !o.touched && !o.spun && o.share >= 0.5;
/** Well held, for the comparison of times: at 20 degrees or more for most of the bend. */
export const wellHeld = (o: Through): boolean => o.done && !o.touched && !o.spun && o.deep >= 0.6;

/** What one run costs him, in seconds; he looks for the way with the least. */
function cost(o: Through, aim: Aim): number {
  const spin = o.spun || !o.done ? 6 : 0;
  switch (aim) {
    case 'tidy':
      return o.time + spin + (o.touched ? 1.5 : 0) + 6 * Math.max(0, o.share - 0.2);
    case 'slide':
      return o.time + spin + (o.touched ? 1.5 : 0) + 6 * Math.max(0, 0.65 - o.deep);
    case 'tidyWall':
      return o.time + (o.touched ? 0 : 3) + spin;
    case 'slideWall':
      return o.time + (o.touched ? 0 : 3) + spin + 6 * Math.max(0, 0.65 - o.deep);
    case 'score':
      return -o.score + 0.02 * o.time + (o.done ? 0 : 1);
    case 'clean':
      return shown(o) ? -1 - 0.3 * o.share : (o.spun ? 1 : 0) + (o.touched ? 1 - 0.5 * clamp(o.touchAt, 0, 1) : 0) - Math.min(0.5, o.share);
  }
}

export interface Learned {
  z: number[];
  cost: number;
  /** Share of the first, random ways that showed a held slide. */
  any: number;
  tried: number;
}

/**
 * Practice: random ways first, then ways like the best of them, each judged on a few uneven runs. The best quarter
 * makes the next round. `seed`: another person, who may end up with another way.
 */
export function practise(car: VehicleSim, x: Stretch, aim: Aim, who: BendWho, o: { first: number; rounds: number; kids: number; reps: number; seed: number }): Learned {
  const slide = aim !== 'tidy' && aim !== 'tidyWall';
  const usesWall = aim === 'tidyWall' || aim === 'slideWall';
  const n = slide ? ALL_KNOBS : TIDY_KNOBS;
  const r = random(o.seed * 104729 + 7);
  const gauss = (): number => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
  let run = o.seed * 1000;
  let tried = 0;
  let good = 0;
  const judge = (z: number[], first: boolean): number => {
    const plan = planOf(z);
    let c = 0;
    for (let i = 0; i < o.reps; i++) {
      const t = through(car, x, plan, who.hands, who.stick, run++, { slide, stopAtWall: !usesWall });
      if (first && i === 0 && shown(t)) good++;
      c += cost(t, aim);
      tried++;
    }
    return c / o.reps;
  };
  let mean = new Array<number>(n).fill(0.5);
  let sd = new Array<number>(n).fill(0.3);
  // He can drive the bend before he slides through it: a short practice of the tidy line comes first.
  const known = slide ? practise(car, x, 'tidy', who, { first: 24, rounds: 3, kids: 12, reps: 1, seed: o.seed }) : null;
  if (known) tried += known.tried;
  let best: { z: number[]; c: number }[] = [];
  for (let round = 0; round <= o.rounds; round++) {
    const list = best.slice(0, 2).map((b) => ({ z: b.z, c: 0.5 * (b.c + judge(b.z, false)) }));
    const kids = round === 0 ? o.first : o.kids;
    for (let q = 0; q < kids; q++) {
      const z = mean.map((m, k) => clamp(round > 0 ? m + sd[k]! * gauss() : known && k < TIDY_KNOBS ? known.z[k]! + 0.15 * gauss() : r(), 0, 1));
      list.push({ z, c: judge(z, round === 0) });
    }
    list.sort((a, b) => a.c - b.c);
    const top = list.slice(0, Math.max(5, Math.round(kids * (round === 0 ? 0.1 : 0.25))));
    mean = mean.map((_, k) => top.reduce((s, t) => s + t.z[k]!, 0) / top.length);
    sd = sd.map((was, k) => Math.max(0.02, 0.35 * was + 0.65 * Math.sqrt(top.reduce((s, t) => s + (t.z[k]! - mean[k]!) ** 2, 0) / top.length)));
    best = list;
  }
  // The best few once more on the same fresh runs, so that a lucky one does not win.
  let win = best[0]!;
  let least = Infinity;
  for (const b of [...best.slice(0, 4), { z: mean, c: 0 }]) {
    let c = 0;
    const plan = planOf(b.z);
    const again = who.hands === 'perfect' ? 1 : 10;
    for (let i = 0; i < again; i++) c += cost(through(car, x, plan, who.hands, who.stick, 700000 + i, { slide, stopAtWall: !usesWall }), aim);
    if (c / again < least) {
      least = c / again;
      win = b;
    }
  }
  return { z: win.z, cost: least, any: good / o.first, tried };
}

export interface BendCell {
  bend: string;
  map: string;
  radius: number;
  aim: Aim;
  who: BendWho;
  runs: number;
  ways: number;
  /** Over all exam runs of all learned ways: shares. */
  shown: number;
  /** The same for each way that was learned. */
  each: number[];
  any: number;
  touched: number;
  round: number;
  slid: number;
  /** Mean seconds of all runs, of all and of the clean ones of the best way; median of the well held ones of any way. */
  time: number;
  best: number;
  clean: number;
  held: number;
  heldRuns: number;
  /** Of the best way: mean of the stand-in score. */
  score: number;
  scoreEach: number[];
  angle: number;
  most: number;
  touchTime: number;
  /** Aim `clean`, best way: the hands leave everything (or all but the throttle) once the slide is there. How many still get round the bend, of how many that let go with two thirds of it ahead. */
  aloneNothing: [number, number];
  aloneThrottle: [number, number];
}

export interface Work {
  first: number;
  rounds: number;
  kids: number;
  reps: number;
  /** Independent learners, and the fresh runs each is judged on. */
  people: number;
  exam: number;
}

export async function findStretch(lab: Lab, map: MapName, start: number): Promise<Stretch> {
  for (const road of await roadsOf(lab, map)) {
    const b = road.bends.find((q) => Math.abs(q.start - start) < 12 && (map !== 'yard' || road.name.length > 0));
    if (b && (map !== 'yard' || road.bends.indexOf(b) >= 0)) return stretchOf(road, b);
  }
  throw new Error(`no bend at ${start} of ${map}`);
}
export async function yardStretch(lab: Lab, id: string): Promise<Stretch> {
  const road = (await roadsOf(lab, 'yard')).find((q) => q.name === `yard ${id}`)!;
  return stretchOf(road, road.bends[0]!);
}

const avg = (l: number[]): number => (l.length ? l.reduce((a, b) => a + b, 0) / l.length : NaN);

/** Learn the bend and be examined in it. */
export function bendCell(car: VehicleSim, x: Stretch, aim: Aim, who: BendWho, w: Work, map: string): BendCell & { plans: number[][] } {
  const slide = aim !== 'tidy' && aim !== 'tidyWall';
  const people = Array.from({ length: w.people }, (_, i) => practise(car, x, aim, who, { ...w, seed: i + 1 }));
  people.sort((a, b) => a.cost - b.cost);
  const n = who.hands === 'perfect' ? 1 : w.exam;
  const exams = people.map((p) => Array.from({ length: n }, (_, i) => through(car, x, planOf(p.z), who.hands, who.stick, 900000 + i, { slide })));
  const all = exams.flat();
  const share = (l: Through[], f: (o: Through) => boolean): number => l.filter(f).length / l.length;
  const bestClean = exams[0]!.filter((o) => o.done && !o.touched && !o.spun);
  const held = all.filter(wellHeld);
  // Only runs in which most of the bend was still ahead when he let go.
  const alone = (handsOff: 'nothing' | 'throttle'): [number, number] => {
    if (aim !== 'clean') return [NaN, 0];
    const l = Array.from({ length: 20 }, (_, i) => through(car, x, planOf(people[0]!.z), who.hands, who.stick, 800000 + i, { slide, handsOff, stopAtWall: true })).filter((o) => o.began < 0.35);
    return [l.filter((o) => o.got > 1).length, l.length];
  };
  const slid = all.filter((o) => o.share > 0.05 || o.most > 15);
  return {
    bend: x.bend.name, map, radius: x.bend.radius, aim, who, runs: all.length, ways: people.length,
    shown: share(all, shown), each: exams.map((l) => share(l, shown)), any: avg(people.map((p) => p.any)),
    touched: share(all, (o) => o.touched), round: slid.length ? share(slid, (o) => o.spun) : 0, slid: slid.length,
    time: avg(all.map((o) => o.time)), best: avg(exams[0]!.map((o) => o.time)), clean: avg(bestClean.map((o) => o.time)), held: quantile(held.map((o) => o.time), 0.5), heldRuns: held.length,
    score: avg(exams[0]!.map((o) => o.score)), scoreEach: exams.map((l) => avg(l.map((o) => o.score))),
    angle: avg(all.filter(shown).map((o) => o.angle)), most: quantile(all.map((o) => o.most), 0.5), touchTime: avg(all.filter((o) => o.touched && o.done).map((o) => o.time)),
    aloneNothing: alone('nothing'), aloneThrottle: alone('throttle'),
    plans: people.map((p) => p.z.map((v) => Math.round(v * 1000) / 1000)),
  };
}

export type { RunOptions };

export interface OnRails {
  map: string;
  runs: number;
  /** Shares of the runs that got round the bend with no key touched at all; with the throttle held; with throttle and bend-side key held. */
  nothing: number;
  throttle: number;
  both: number;
  /** Where the car got round by itself. */
  where: string[];
}
/** Target 7. The car arrives at a bend and nobody drives. */
export async function onRails(lab: Lab, map: MapName, stick: boolean): Promise<OnRails> {
  const out: OnRails = { map, runs: 0, nothing: 0, throttle: 0, both: 0, where: [] };
  const plan = planOf(new Array<number>(ALL_KNOBS).fill(0.5));
  for (const road of await roadsOf(lab, map)) {
    const car = lab.car(road.track);
    for (const b of road.bends) {
      if (b.turn < 1) continue;
      const x: Stretch = { ...stretchOf(road, b), from: b.start - 12, to: b.end + 5 };
      for (const pace of [0.7, 0.9, 1.1]) {
        for (const d of [-1.2, 0, 1.2]) {
          out.runs++;
          for (const [what, throttle, steer] of [['nothing', 0, 0], ['throttle', 1, 0], ['both', 1, 1]] as const) {
            const o = through(car, x, plan, 'perfect', stick, 1, { slide: false, fixed: { throttle, steer }, speed: (pace * Math.sqrt(0.72 * 9.81 * b.radius)) / x.speed, d, stopAtWall: true });
            if (o.got > 1) {
              out[what]++;
              if (what !== 'both') out.where.push(`${b.name} ${what} at ${pace}`);
            }
          }
        }
      }
    }
  }
  return out;
}
