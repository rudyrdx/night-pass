/**
 * What a person noticed and the first version of this yardstick did not see: a slide that comes back when the steering
 * is not quite straight again, and a car that swings about while it slides or steers.
 */
import type { Lab } from './load.ts';
import { quantile } from './learn.ts';
import { DT, random, type Ride } from './players.ts';
import { along, drive, enter, padCar, riding, SLIDE, still, type MakePart, type Run } from './slide.ts';
import { placeFor, type Who } from './onpad.ts';

const steps = (seconds: number): number => Math.round(seconds / DT);

/**
 * How often a line turns back on itself by `least` or more, per second. Slow changes count once, a car that swings to
 * and fro twice for every swing.
 */
export function swings(line: Float32Array, from: number, to: number, least: number): number {
  let way = 0;
  let extreme = line[from] ?? 0;
  let n = 0;
  for (let i = from; i < to; i++) {
    const v = line[i]!;
    if (way >= 0 && v < extreme - least) {
      if (way > 0) n++;
      way = -1;
      extreme = v;
    } else if (way <= 0 && v > extreme + least) {
      if (way < 0) n++;
      way = 1;
      extreme = v;
    }
    if (way > 0) extreme = Math.max(extreme, v);
    else if (way < 0) extreme = Math.min(extreme, v);
  }
  return to > from ? n / ((to - from) * DT) : NaN;
}
/** What is left of a line when its half-second mean is taken off, root mean square. */
export function shake(line: Float32Array, from: number, to: number): number {
  const half = steps(0.25);
  let sq = 0;
  let n = 0;
  let sum = 0;
  let a = from;
  let b = from;
  for (let i = from + half; i < to - half; i++) {
    while (b <= i + half) sum += line[b++]!;
    while (a < i - half) sum -= line[a++]!;
    sq += (line[i]! - sum / (b - a)) ** 2;
    n++;
  }
  return n ? Math.sqrt(sq / n) : NaN;
}

export interface Recovery {
  kmh: number;
  runs: number;
  /** Runs in which the slide ended at all (under 8 degrees within 2.5 s of wanting it to). */
  ended: number;
  /** Of those: came back to 15 degrees within 2.5 s, on the same side; or went to 15 on the other. */
  again: number;
  other: number;
  /** The same leftover steering without a slide before it: how often that starts one. */
  fresh: number;
  /** Median seconds to end it. */
  time: number;
  /** `again` for each way of ending it: other key (thumb across) with the throttle down; throttle up only; both. */
  by: [number, number, number];
}

const HOLD: Ride = { goal: 35, band: 8, lead: 0.1, lifts: false, opens: false, bias: 0, gain: 0 };

/**
 * He wants the slide to end and is not careful about it: other key (or thumb across) with the throttle down, or the
 * throttle up, or both, until he sees that the car is nearly straight; and then the steering is not quite back.
 *   'clean'  it is: nothing is pressed any more, the throttle is down
 *   'bend'   keys: the bend-side key is touched once more for 0.08 to 0.35 s; stick: the thumb rests 10 to 45 % over
 *            towards the bend for up to a second and a half
 *   'late'   the other key (the thumb across) is let go 0.1 to 0.35 s too late
 */
export type Left = 'clean' | 'bend' | 'late';

export async function sloppy(lab: Lab, who: Who, left: Left, speeds: readonly number[], runs: number): Promise<Recovery[]> {
  const car = await padCar(lab);
  const rest = await placeFor(lab, who.stick);
  return speeds.map((kmh) => {
    let ended = 0;
    let again = 0;
    let other = 0;
    let fresh = 0;
    const times: number[] = [];
    const ways = [0, 0, 0];
    const backs = [0, 0, 0];
    for (let i = 0; i < runs; i++) {
      const r = random(i * 53 + kmh + 7);
      const how = i % 3;
      const enough = 4 + 10 * r();
      const across = 0.5 + 0.5 * r();
      const late = left === 'late' ? 0.1 + 0.25 * r() : 0;
      const wait = left === 'bend' ? 0.4 * r() : 0;
      const touch = left !== 'bend' ? 0 : who.stick ? 0.5 + r() : 0.08 + 0.27 * r();
      const over = who.stick ? 0.1 + 0.35 * r() : 1;
      const recover: MakePart = (p) => {
        let seen = -1;
        return (n) => {
          p.act('handbrake', 0);
          if (seen < 0 && n.angle < enough) seen = n.since;
          const done = seen >= 0 && n.since >= seen + late;
          p.steer(done || how === 1 ? 0 : -n.side * across, done || n.since === 0);
          p.throttle(done || how === 0 ? 1 : 0);
          return done || n.since > 3;
        };
      };
      const leftover: MakePart = (p) => (n) => {
        p.throttle(1);
        p.steer(n.since >= wait && n.since < wait + touch ? n.side * over : 0, true);
        return n.since > 9;
      };
      const pull = enter({ how: 'handbrake', wait: 0.2, hold: 0.2, foot: true, take: 10 }, 2);
      const run = drive(car, { kmh, ...who, seed: 9000 + i, seconds: 7.5 }, [along(0.3), pull, who.stick ? still(rest, true, 1.2) : riding(HOLD, 1.2), recover, leftover]);
      const from = run.marks[2];
      const speed = from === undefined ? kmh / 3.6 : run.speed[from]!;
      if (from !== undefined && run.angle[from]! >= SLIDE) {
        let at = -1;
        for (let q = from; q < Math.min(run.steps, from + steps(2.5)); q++) {
          if (Math.abs(run.angle[q]!) < 8) {
            at = q;
            break;
          }
        }
        if (at >= 0) {
          ended++;
          ways[how]!++;
          times.push((at - from) * DT);
          let back = false;
          let over2 = false;
          for (let q = at; q < Math.min(run.steps, at + steps(2.5)); q++) {
            if (run.angle[q]! >= SLIDE) back = true;
            if (run.angle[q]! <= -SLIDE) over2 = true;
          }
          if (back) {
            again++;
            backs[how]!++;
          }
          if (over2) other++;
        }
      }
      if (left === 'bend') {
        const plain = drive(car, { kmh: speed * 3.6, ...who, seed: 9000 + i, seconds: 3.2 }, [along(0.3), leftover]);
        if (plain.angle.subarray(0, plain.steps).some((a) => Math.abs(a) >= SLIDE)) fresh++;
      }
    }
    return { kmh, runs, ended: ended / runs, again: again / Math.max(1, ended), other: other / Math.max(1, ended), fresh: fresh / runs, time: quantile(times, 0.5), by: [0, 1, 2].map((k) => backs[k]! / Math.max(1, ways[k]!)) as [number, number, number] };
  });
}

export interface Nerves {
  kmh: number;
  press: number;
  /** Largest slide angle, degrees; turning the other way after the press against the turning during it (share); seconds until the turning is under 3 degrees a second for good. */
  slide: number;
  back: number;
  calm: number;
}
/** One press of the steering while driving straight, and how the car settles after it. */
export async function nerves(lab: Lab, stick: boolean): Promise<Nerves[]> {
  const car = await padCar(lab);
  const out: Nerves[] = [];
  for (const kmh of [50, 80, 110]) {
    for (const press of [0.15, 0.4]) {
      const one: MakePart = (p) => (n) => {
        p.throttle(1, true);
        p.steer(n.since < press ? n.side * (stick ? 0.7 : 1) : 0, true);
        return n.since > 9;
      };
      const run: Run = drive(car, { kmh, hands: 'perfect', stick, seed: 1, seconds: 4 }, [along(0.3), one]);
      const from = run.marks[0]!;
      const to = run.steps;
      let there = 0;
      let back = 0;
      let calm = 0;
      for (let i = from; i < to; i++) {
        there = Math.max(there, run.yaw[i]!);
        if (i > from + steps(press)) back = Math.max(back, -run.yaw[i]!);
        if (Math.abs(run.yaw[i]!) > 3) calm = (i - from) * DT - press;
      }
      out.push({ kmh, press, slide: Math.max(...run.angle.subarray(from, to).map(Math.abs)), back: back / Math.max(1, there), calm });
    }
  }
  return out;
}

export interface Anew {
  kmh: number;
  runs: number;
  /** Share of tries that gave a new slide (15 degrees within 2 s of asking, for 0.6 s), and the median time to it. */
  rate: number;
  time: number;
}
/**
 * The other side of a slide that stays ended: he ends one cleanly and 0.2 to 1 s later asks for the next, to either
 * side, as at the next bend: by a tap of the handbrake with the steering over, or by the steering and the throttle alone.
 */
export async function anew(lab: Lab, who: Who, by: 'handbrake' | 'steering', speeds: readonly number[], runs: number): Promise<Anew[]> {
  const car = await padCar(lab);
  const rest = await placeFor(lab, who.stick);
  return speeds.map((kmh) => {
    let tried = 0;
    const times: number[] = [];
    for (let i = 0; i < runs; i++) {
      const r = random(i * 71 + kmh + 3);
      const gap = 0.2 + 0.8 * r();
      const flip = r() < 0.5 ? 1 : -1;
      const over = who.stick ? 0.7 + 0.3 * r() : 1;
      const pull = 0.12 + 0.2 * r();
      const end: MakePart = (p) => (n) => {
        p.act('handbrake', 0);
        p.steer(0);
        p.throttle(0);
        return n.angle < 8 || n.since > 3;
      };
      const pause: MakePart = (p) => (n) => {
        p.throttle(1);
        p.steer(0, true);
        return n.since >= gap;
      };
      const ask: MakePart = (p) => {
        let first = true;
        return (n) => {
          if (first) {
            first = false;
            n.side *= flip;
          }
          p.throttle(1, true);
          p.steer(n.side * over, true);
          p.act('handbrake', by === 'handbrake' && n.since > 0.15 && n.since < 0.15 + pull ? 1 : 0);
          return n.since > 2.7;
        };
      };
      const first = enter({ how: 'handbrake', wait: 0.2, hold: 0.2, foot: true, take: 10 }, 2);
      const run = drive(car, { kmh, ...who, seed: 12000 + i, seconds: 10 }, [along(0.3), first, who.stick ? still(rest, true, 1) : riding(HOLD, 1), end, pause, ask]);
      const from = run.marks[4];
      if (from === undefined || Math.abs(run.angle[from]!) >= 10) continue;
      tried++;
      for (let q = from; q < Math.min(run.steps, from + steps(2)); q++) {
        if (run.angle[q]! * flip < SLIDE) continue;
        let lasts = true;
        for (let k = q; k < q + steps(0.6); k++) if (!(k < run.steps && run.angle[k]! * flip >= 10)) lasts = false;
        if (lasts) times.push((q - from) * DT);
        break;
      }
    }
    return { kmh, runs: tried, rate: times.length / Math.max(1, tried), time: quantile(times, 0.5) };
  });
}
