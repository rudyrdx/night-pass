/** Targets 1 to 5 on the open pad: getting in, holding, angle, ending, changing direction. */
import type { Lab } from './load.ts';
import { learn, mix, quantile, type Cell, type Try } from './learn.ts';
import { DT, random, type Ride, type Skill } from './players.ts';
import { shake, swings } from './recover.ts';
import { along, change, drive, enter, letGo, padCar, push, rescue, riding, SLIDE, still, type Entry, type How, type MakePart, type Run, type Setup, type Swap } from './slide.ts';

export interface Who {
  hands: Skill;
  stick: boolean;
}
export interface Effort {
  first: number;
  exam: number;
}

const steps = (seconds: number): number => Math.round(seconds / DT);

/** First step from `from` on in which `f` holds, or -1. */
function first(run: Run, from: number, f: (i: number) => boolean): number {
  for (let i = Math.max(0, from); i < run.steps; i++) if (f(i)) return i;
  return -1;
}
/** The angle stays within these bounds for `seconds` from step `from` on. `s`: which side. */
function stays(run: Run, from: number, seconds: number, low: number, high: number, s = 1): boolean {
  const to = from + steps(seconds);
  if (from < 0 || to > run.steps) return false;
  for (let i = from; i < to; i++) if (!(run.angle[i]! * s >= low && run.angle[i]! * s <= high)) return false;
  return true;
}
const meanOf = (a: Float32Array, from: number, to: number): number => {
  let s = 0;
  for (let i = from; i < to; i++) s += a[i]!;
  return s / Math.max(1, to - from);
};

const CATCH: Ride[] = [
  { goal: 35, band: 8, lead: 0.1, lifts: true, opens: false, bias: 0.4, gain: 1.5 },
  { goal: 35, band: 8, lead: 0.1, lifts: true, opens: true, bias: 0, gain: 1.5 },
  { goal: 27, band: 4, lead: 0.2, lifts: true, opens: false, bias: 0.8, gain: 1.5 },
];
/** For a stick that has to be held into the bend to keep the slide. */
const PUSH: Ride = { goal: 35, band: 8, lead: 0.1, lifts: true, opens: true, bias: -0.45, gain: 1.5 };
const catches = (stick: boolean): Ride[] => (stick ? [...CATCH, PUSH] : CATCH);
/** Half of a family, every other way, for the short run. */
const half = <T>(l: T[], quick: boolean): T[] => (quick ? l.filter((_, i) => (i * 7 + (i >> 2)) % 2 === 0) : l);

function entries(how: How, stick: boolean): Entry[] {
  if (stick) return entries(how, false).flatMap((e) => [0.75, 1].map((over) => ({ ...e, over })));
  if (how === 'handbrake') return mix({ how: ['handbrake'], wait: [0.1, 0.3, 0.5], hold: [0.15, 0.3, 0.5], foot: [true, false], take: [10] } as const).map((e) => ({ ...e }));
  if (how === 'lift') return mix({ how: ['lift'], wait: [0, 0.25], hold: [0.3, 0.7, 1.2], foot: [true], take: [10] } as const).map((e) => ({ ...e }));
  return mix({ how: ['power'], wait: [0.6, 1.2, 2], hold: [0], foot: [true, false], take: [10] } as const).map((e) => ({ ...e }));
}

/** Target 1. From the moment of turning in (of the throttle going down, for `power`) to a slide that lasts a second. */
export async function gettingIn(lab: Lab, who: Who, how: How, kmh: number, effort: Effort, quick: boolean, hp?: number): Promise<Cell> {
  const car = await padCar(lab, hp);
  const ways = half(entries(how, who.stick).flatMap((e) => catches(who.stick).map((w) => ({ e, w }))), quick);
  return learn(ways, ({ e, w }, seed): Try => {
    const run = drive(car, { kmh, ...who, seed, seconds: 0.3 + 2.6 + 2.5 + (how === 'power' ? e.wait : 0) }, [along(0.3), enter(e, 2.6), riding(w, 9)]);
    const from = run.marks[0]! + (how === 'power' ? steps(e.wait) : 0);
    const at = first(run, from, (i) => run.angle[i]! >= SLIDE);
    const time = at < 0 ? Infinity : (at - from) * DT;
    const lasts = stays(run, at, 1, 10, 90);
    // Sideways before the throttle went down: that slide was started by something else.
    const own = how !== 'power' || (from < run.steps && run.angle[from]! < SLIDE);
    return { ok: time <= (how === 'power' ? 2.5 : 2) && lasts && own && run.round < 0, worth: 1 - Math.min(1, time / 3), round: run.round >= 0, more: { time, most: Math.max(...run.angle.subarray(0, run.steps)) } };
  }, effort);
}

interface Holding {
  pull: number;
  w: Ride;
}
function holdings(stick: boolean, goals: readonly number[], pulls: readonly number[] = [0.15, 0.3, 0.5]): Holding[] {
  return stick
    ? mix({ pull: pulls.slice(0, 2), goal: goals, band: [6], lead: [0, 0.15], lifts: [true, false], opens: [true], bias: [-0.9, -0.45, 0, 0.4, 0.8], gain: [0.7, 1.5, 3] } as const).map(({ pull, ...w }) => ({ pull, w }))
    : mix({ pull: pulls, goal: goals, band: [4, 10], lead: [0, 0.15], lifts: [true, false], opens: [true, false], bias: [0], gain: [0] } as const).map(({ pull, ...w }) => ({ pull, w }));
}
const pullIn = (pull: number): MakePart => enter({ how: 'handbrake', wait: 0.2, hold: pull, foot: true, take: 10 }, 2);

/** Target 2. The clock starts at 15 degrees; the slide has to stay between 12 and 75 for four seconds. */
export async function holding(lab: Lab, who: Who, kmh: number, effort: Effort, quick: boolean, hp?: number): Promise<Cell> {
  const car = await padCar(lab, hp);
  return learn(half(holdings(who.stick, [30, 40]), quick), ({ pull, w }, seed): Try => {
    const run = drive(car, { kmh, ...who, seed, seconds: 0.3 + 1.5 + 4.2 }, [along(0.3), pullIn(pull), riding(w, 9)]);
    const at = first(run, run.marks[0]!, (i) => run.angle[i]! >= SLIDE);
    const ok = stays(run, at, 4, 12, 75);
    const over = at < 0 ? -1 : first(run, at, (i) => run.angle[i]! < 12 || run.angle[i]! > 75);
    const time = at < 0 ? 0 : ((over < 0 ? run.steps : over) - at) * DT;
    const to = at + steps(4);
    const angle = ok ? meanOf(run.angle, at + steps(1), to) : NaN;
    let sq = 0;
    if (ok) for (let i = at + steps(1); i < to; i++) sq += (run.angle[i]! - angle) ** 2;
    return {
      ok, worth: Math.min(1, time / 4), round: run.round >= 0,
      more: { angle, wobble: Math.sqrt(sq / steps(3)), swings: ok ? swings(run.angle, at + steps(0.5), to, 4) : NaN, shake: ok ? shake(run.yaw, at + steps(0.5), to) : NaN, 'speed kept': ok ? run.speed[to - 1]! / run.speed[run.marks[0]!]! : NaN, 'presses/s': run.presses / (run.steps * DT), 'upshifts': run.ups },
    };
  }, effort);
}

/** Target 3, first half: how large an angle can be asked for and got, for three seconds, give or take 8 degrees. */
export async function asking(lab: Lab, who: Who, kmh: number, goal: number, effort: Effort, quick: boolean): Promise<Cell> {
  const car = await padCar(lab);
  return learn(half(holdings(who.stick, [goal], [0.2, 0.4]), quick), ({ pull, w }, seed): Try => {
    const run = drive(car, { kmh, ...who, seed, seconds: 6.3 }, [along(0.3), pullIn(pull), riding(w, 9)]);
    const at = first(run, run.marks[0]!, (i) => run.angle[i]! >= goal - 10);
    const from = at + steps(0.5);
    const to = from + steps(3);
    if (at < 0 || to > run.steps) return { ok: false, worth: 0, round: run.round >= 0 };
    const angle = meanOf(run.angle, from, to);
    return { ok: Math.abs(angle - goal) <= 8 && stays(run, from, 3, goal - 20, 88), worth: 1 - Math.min(1, Math.abs(angle - goal) / 30), round: run.round >= 0, more: { angle } };
  }, effort);
}

const WISE: Ride = { goal: 35, band: 4, lead: 0.1, lifts: true, opens: true, bias: 0.4, gain: 2 };
const SPEEDS = [45, 55, 65, 75, 85, 95];

/** Target 3, second half: pushed on purpose to an angle and then saved, or not. */
export async function edge(lab: Lab, who: Who, seeds: number): Promise<{ angle: number; reached: number; saved: number; runs: number }[]> {
  const car = await padCar(lab);
  return [45, 50, 55, 60, 65, 70, 75, 80, 85].map((angle) => {
    let best = { angle, reached: 0, saved: 0, runs: 0 };
    for (const lifts of [true, false]) {
      const now = { angle, reached: 0, saved: 0, runs: 0 };
      for (const kmh of SPEEDS) {
        for (let seed = 1; seed <= seeds; seed++) {
          const run = drive(car, { kmh, ...who, seed, seconds: 9 }, [along(0.3), pullIn(0.2), push(1, true, 3, angle), rescue(lifts, 30, 3), riding(WISE, 1)]);
          now.runs++;
          const there = Math.max(...run.angle.subarray(0, run.steps)) >= angle - 0.5;
          if (!there) continue;
          now.reached++;
          const pushed = first(run, run.marks[0]!, (i) => run.angle[i]! >= angle - 0.5);
          if (run.round < 0 && first(run, pushed, (i) => run.angle[i]! < 40) >= 0) now.saved++;
        }
      }
      if (now.saved * Math.max(1, best.reached) >= best.saved * Math.max(1, now.reached)) best = now;
    }
    return best;
  });
}

/** Bend-side key and throttle held for four seconds: where that ends. */
export async function flatOut(lab: Lab, stick: boolean): Promise<{ kmh: number; most: number; round: boolean }[]> {
  const car = await padCar(lab);
  return SPEEDS.map((kmh) => {
    const run = drive(car, { kmh, hands: 'perfect', stick, seed: 1, seconds: 6 }, [along(0.3), pullIn(0.2), push(1, true, 4)]);
    return { kmh, most: Math.max(...run.angle.subarray(0, run.steps)), round: run.round >= 0 };
  });
}

export interface Resting {
  /** Thumb, -1..1, + into the bend; per speed the mean angle from 3 to 6 s, how far it moves, and whether the car went round. */
  over: number;
  at: { kmh: number; angle: number; range: number; round: boolean }[];
}
/** Stick kept still and throttle down after the start of a slide: which angle belongs to which place of the thumb. */
export async function resting(lab: Lab): Promise<Resting[]> {
  const car = await padCar(lab);
  return Array.from({ length: 17 }, (_, i) => (i - 6) / 10).map((over) => ({
    over,
    at: [50, 70, 90].map((kmh) => {
      const run = drive(car, { kmh, hands: 'perfect', stick: true, seed: 1, seconds: 8 }, [along(0.3), pullIn(0.2), still(over, true, 9)]);
      const t0 = run.marks[1] ?? run.steps;
      const l = run.angle.subarray(Math.min(run.steps, t0 + steps(3)), Math.min(run.steps, t0 + steps(6)));
      return { kmh, angle: l.length ? meanOf(l, 0, l.length) : NaN, range: l.length ? Math.max(...l) - Math.min(...l) : NaN, round: run.round >= 0 };
    }),
  }));
}
/** The place of the thumb whose slide is nearest to 35 degrees; the middle if none is steady. */
export function placeOf(list: Resting[]): number {
  let best = 0;
  let miss = 10;
  for (const { over, at } of list) {
    if (at.some((q) => q.round || !(q.range <= 10))) continue;
    const off = Math.abs(at.reduce((s, q) => s + q.angle, 0) / at.length - 35) + 0.1 * Math.abs(over);
    if (off < miss) {
      miss = off;
      best = over;
    }
  }
  return best;
}
const places = new Map<string, number>();
export async function placeFor(lab: Lab, stick: boolean): Promise<number> {
  if (!stick) return 0;
  let p = places.get(lab.mode);
  if (p === undefined) places.set(lab.mode, (p = placeOf(await resting(lab))));
  return p;
}

export interface Settled {
  kmh: number;
  pull: number;
  /** Slide angle 1, 2 .. 6 s after the hands left the steering. */
  at: number[];
  /** Mean and spread (largest less smallest) from 3 s on. */
  angle: number;
  range: number;
  /** Speed after 6 s against the one at turning in, and the radius of the circle, metres. */
  kept: number;
  /** The same for driving straight on instead. */
  straight: number;
  radius: number;
  round: boolean;
  /** Change of the angle by 0.8 s of the bend-side key, of the other key, and of the lifted throttle, against doing nothing; and of the path's turning, share. */
  bendKey: number;
  otherKey: number;
  lift: number;
  tighter: number;
}
/**
 * Target 2, the first two sentences: throttle down and no steering (on a stick: the thumb still where the slide rests at
 * 35 degrees); then one thing changed for 0.8 s: more into the bend, less, or the throttle up.
 */
export async function settling(lab: Lab, stick: boolean): Promise<Settled[]> {
  const car = await padCar(lab);
  const rest = await placeFor(lab, stick);
  const more = stick ? Math.min(1, rest + 0.5) : 1;
  const less = stick ? Math.max(-1, rest - 0.5) : -1;
  const out: Settled[] = [];
  for (const kmh of [50, 70, 90]) {
    for (const pull of [0.15, 0.3]) {
      const o: Setup = { kmh, hands: 'perfect', stick, seed: 1, seconds: 9 };
      const start = [along(0.3), pullIn(pull)];
      const run = drive(car, o, [...start, still(rest, true, 9)]);
      const t0 = run.marks[1] ?? run.steps;
      const at = [1, 2, 3, 4, 5, 6].map((s) => (t0 + steps(s) < run.steps ? run.angle[t0 + steps(s)]! : NaN));
      const from = t0 + steps(3);
      const to = Math.min(run.steps, t0 + steps(6));
      const on = drive(car, o, [along(20)]);
      const span = to > from ? run.angle.subarray(from, to) : new Float32Array([NaN]);
      const turning = to > from ? ((run.course[to - 1]! - run.course[from]!) / 57.2958 / ((to - from) * DT)) : NaN;
      const other = (part: MakePart): Run => drive(car, o, [...start, still(rest, true, 2), part, still(rest, true, 9)]);
      const m = t0 + steps(2);
      const e = m + steps(0.8);
      const [a, b, c] = [other(still(more, true, 0.8)), other(still(less, true, 0.8)), other(still(rest, false, 0.8))];
      const turn = (r: Run): number => (r.steps > e ? (r.course[e]! - r.course[m]!) / meanOf(r.speed, m, e) : NaN);
      const by = (r: Run): number => (r.steps > e && run.steps > e ? r.angle[e]! - run.angle[e]! : r.round >= 0 ? Infinity : NaN);
      out.push({
        kmh, pull, at, angle: meanOf(span as Float32Array, 0, span.length), range: Math.max(...span) - Math.min(...span),
        kept: to > from ? run.speed[to - 1]! / run.speed[run.marks[0]!]! : NaN, straight: to > from ? on.speed[to - 1]! / run.speed[run.marks[0]!]! : NaN, radius: to > from ? meanOf(run.speed, from, to) / Math.abs(turning) : NaN, round: run.round >= 0,
        bendKey: by(a), otherKey: by(b), lift: by(c), tighter: turn(c) / turn(run) - 1,
      });
    }
  }
  return out;
}

export interface Ended {
  from: number;
  kmh: number;
  /** Seconds until the car is within 5 degrees and stays there; largest angle the other way; turning of the path in the second after that, degrees. */
  time: number;
  other: number;
  bends: number;
}
/** Target 4. A slide of about 35 degrees, and one of 50, then nothing pressed at all. */
export async function ending(lab: Lab, stick: boolean, hp?: number): Promise<Ended[]> {
  const car = await padCar(lab, hp);
  const rest = await placeFor(lab, stick);
  const out: Ended[] = [];
  for (const kmh of [50, 70, 90]) {
    for (const deep of [false, true]) {
      for (const after of [0.8, 1.1, 1.4]) {
        const run = drive(car, { kmh, hands: 'perfect', stick, seed: 1, seconds: 7.5 }, [along(0.3), pullIn(0.2), stick ? still(rest, true, after) : riding(WISE, after), ...(deep ? [push(1, true, 1.5, 50)] : []), letGo(9, false)]);
        const t0 = run.marks[deep ? 3 : 2] ?? run.steps - 1;
        const from = run.angle[t0]!;
        if (run.round >= 0 || !(from > SLIDE)) {
          out.push({ from, kmh, time: run.round >= 0 ? Infinity : NaN, other: run.round >= 0 ? 90 : NaN, bends: NaN });
          continue;
        }
        let lastOut = t0;
        let other = 0;
        for (let i = t0; i < run.steps; i++) {
          if (Math.abs(run.angle[i]!) > 5) lastOut = i;
          other = Math.max(other, -run.angle[i]!);
        }
        const next = Math.min(run.steps - 1, lastOut + steps(1));
        out.push({ from, kmh, time: lastOut >= run.steps - 2 ? Infinity : (lastOut - t0) * DT, other, bends: Math.abs(run.course[next]! - run.course[lastOut]!) });
      }
    }
  }
  return out;
}

/** Target 5. Clock from the press of the other key to 15 degrees on the other side. */
export async function changing(lab: Lab, who: Who, kmh: number, effort: Effort, quick: boolean): Promise<Cell> {
  const car = await padCar(lab);
  const ways = half(mix({ pull: [0.15, 0.3], lift: [0, 0.15, 0.3, 0.5], until: [-12, 3, 14, 25], w: catches(who.stick) } as const), quick);
  return learn(ways, ({ pull, lift, until, w }, seed): Try => {
    const swap: Swap = { lift, until };
    const once = (s: number): Run => drive(car, { kmh, ...who, seed: s, seconds: 6.6 }, [along(0.3), pullIn(pull), riding(w, 1.2), change(swap), riding(w, 9)]);
    let run = once(seed);
    // Nobody changes direction out of a slide that is not there: such a run is tried again, three times at most.
    for (let q = 1; q <= 3 && (run.marks.length < 3 || run.angle[run.marks[2]!]! < SLIDE); q++) run = once(seed + 100000 * q);
    const from = run.marks[2];
    if (from === undefined || run.angle[from]! < SLIDE) return { ok: false, worth: 0, round: run.round >= 0 };
    const at = first(run, from, (i) => run.angle[i]! <= -SLIDE);
    const time = at < 0 ? Infinity : (at - from) * DT;
    let left = from;
    for (let i = from; i < at; i++) if (run.angle[i]! >= SLIDE) left = i;
    return { ok: time <= 1.6 && stays(run, at, 0.7, 10, 90, -1) && run.round < 0, worth: 1 - Math.min(1, time / 2), round: run.round >= 0, more: { time, swing: (at - left) * DT } };
  }, effort);
}

export interface FirstTry {
  kmh: number;
  runs: number;
  /** Share that got sideways (15 degrees within 2.5 s, for a second, not round); seconds that took, median. */
  rate: number;
  time: number;
  /** Mean seconds at 15 degrees or more in the 4 s after turning in; median of the largest angle; share gone round. */
  sideways: number;
  most: number;
  round: number;
  /** While sideways: how often the angle turns back on itself by 4 degrees or more, a second; and the shake of the car's turning, degrees a second. */
  swings: number;
  shake: number;
}
/**
 * Somebody who has just picked up the controller: nothing is practised and nothing is chosen for being good. Every try
 * is another plain way: thumb 60 to 100 % over, trigger 70 to 100 %, a tap of the handbrake of 0.1 to 0.4 s or none,
 * or the foot off for a moment first; and then one of several ways of keeping a slide.
 */
export async function firstTries(lab: Lab, who: Who, how: 'handbrake' | 'lift' | 'stick', speeds: readonly number[], runs: number): Promise<FirstTry[]> {
  const car = await padCar(lab);
  return speeds.map((kmh) => {
    const times: number[] = [];
    const most: number[] = [];
    const swing: number[] = [];
    const shook: number[] = [];
    let sideways = 0;
    let round = 0;
    for (let i = 0; i < runs; i++) {
      const r = random(i * 31 + kmh);
      const over = who.stick ? 0.6 + 0.4 * r() : 1;
      const gas = who.stick ? 0.7 + 0.3 * r() : 1;
      const e: Entry =
        how === 'handbrake' ? { how: 'handbrake', wait: 0.5 * r(), hold: 0.1 + 0.3 * r(), foot: r() < 0.7, take: 12, over, gas }
        : how === 'lift' ? { how: 'lift', wait: 0.3 * r(), hold: 0.2 + 0.6 * r(), foot: true, take: 12, over, gas }
        : { how: 'lift', wait: 0, hold: -1, foot: true, take: 12, over, gas };
      const w: Ride = { goal: 25 + 20 * r(), band: 4 + 6 * r(), lead: 0.2 * r(), lifts: r() < 0.5, opens: r() < 0.5, bias: 1.4 * r() - 0.6, gain: 0.5 + 2 * r() };
      const run = drive(car, { kmh, ...who, seed: 5000 + i, seconds: 4.8 }, [along(0.3), enter(e, 3), riding(w, 9)]);
      const from = run.marks[0]!;
      const at = first(run, from, (q) => run.angle[q]! >= SLIDE);
      const time = at < 0 ? Infinity : (at - from) * DT;
      if (time <= 2.5 && stays(run, at, 1, 10, 90)) times.push(time);
      const to = Math.min(run.steps, from + steps(4));
      for (let q = from; q < to; q++) if (run.angle[q]! >= SLIDE) sideways += DT;
      most.push(Math.max(...run.angle.subarray(from, to)));
      if (run.round >= 0) round++;
      // From the first top of the slide on, as long as it lasts.
      if (at >= 0) {
        let end = at;
        while (end < run.steps && run.angle[end]! >= 10) end++;
        const start = at + steps(0.4);
        if (end - start > steps(1)) {
          swing.push(swings(run.angle, start, end, 4));
          shook.push(shake(run.yaw, start, end));
        }
      }
    }
    return { kmh, runs, rate: times.length / runs, time: quantile(times, 0.5), sideways: sideways / runs, most: quantile(most, 0.5), round: round / runs, swings: mean(swing), shake: mean(shook) };
  });
}

const mean = (l: number[]): number => (l.length ? l.reduce((a, b) => a + b, 0) / l.length : NaN);

export interface Alike {
  what: string;
  kmh: number;
  /** Largest angle, seconds at 15 degrees or more within 4 s, speed left after 4 s (share). */
  most: number;
  sideways: number;
  kept: number;
}
/** The same movements of thumb and finger, whatever the car does: how much of what a player notices is the car's. */
export async function alike(lab: Lab, stick: boolean): Promise<Alike[]> {
  const car = await padCar(lab);
  const out: Alike[] = [];
  for (const kmh of [50, 70, 90]) {
    for (const over of [0.75, 1]) {
      for (const what of ['stick and throttle', 'handbrake tap', 'foot off, then on'] as const) {
        const blind: MakePart = (p) => (n) => {
          const t = n.since;
          p.steer(t < 1.2 ? n.side * over : t < 3 ? n.side * over * 0.4 : 0, true);
          p.throttle(what === 'foot off, then on' && t < 0.5 ? 0 : 1, true);
          p.act('handbrake', what === 'handbrake tap' && t > 0.25 && t < 0.5 ? 1 : 0);
          return t > 4;
        };
        const run = drive(car, { kmh, hands: 'perfect', stick, seed: 1, seconds: 4.5 }, [along(0.3), blind]);
        const from = run.marks[0]!;
        let sideways = 0;
        for (let q = from; q < run.steps; q++) if (run.angle[q]! >= SLIDE) sideways += DT;
        out.push({ what, kmh, most: Math.max(...run.angle.subarray(from, run.steps)), sideways, kept: run.speed[run.steps - 1]! / run.speed[from]! });
      }
    }
  }
  return out;
}

