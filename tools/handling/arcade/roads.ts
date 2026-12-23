/**
 * Real bends, and a player who drives through them, tidily or sideways. One driver for both: the plan says how fast,
 * which line, and whether and how he makes the car slide. He sees the road ahead and judges where the car will be in a
 * moment from the way it is moving now; that is all he knows about it.
 */
import type { Controls, SimEvent, Track, VehicleSim, VehicleState } from '../../../src/core/types.ts';
import { newFrame } from './calm.ts';
import type { Lab, MapName } from './load.ts';
import { bell, clamp, DEG, DT, G, HANDS, Player, random, ride, slideOf, type Ride, type Skill } from './players.ts';
import { ROUND, SLIDE } from './slide.ts';

export interface RoadBend {
  name: string;
  start: number;
  end: number;
  /** Tightest radius, metres; +1 right; change of direction, radians. */
  radius: number;
  side: 1 | -1;
  turn: number;
  /** Room to the bends before and after, metres. */
  before: number;
  after: number;
}

interface Spot {
  x: number;
  z: number;
  tx: number;
  tz: number;
  k: number;
  left: number;
  right: number;
}

/** The middle of a road in half-metre steps, with its solid limits. Places along it may run past the end of a lap. */
export class Road {
  readonly bends: RoadBend[] = [];
  private readonly spot: Spot = { x: 0, z: 0, tx: 0, tz: 0, k: 0, left: 0, right: 0 };
  /** Result of the last `find`. */
  u = 0;
  d = 0;
  constructor(readonly name: string, readonly track: Track, private readonly rows: Spot[], readonly from: number, readonly closed: boolean) {
    this.findBends();
  }
  get length(): number {
    return (this.rows.length - (this.closed ? 0 : 1)) / 2;
  }
  at(u: number): Spot {
    const { rows, spot, closed } = this;
    const n = rows.length;
    let q = (u - this.from) * 2;
    q = closed ? ((q % n) + n) % n : clamp(q, 0, n - 1.001);
    const i = Math.floor(q);
    const f = q - i;
    const a = rows[i]!;
    const b = rows[(i + 1) % n]!;
    spot.x = a.x + (b.x - a.x) * f;
    spot.z = a.z + (b.z - a.z) * f;
    spot.tx = a.tx + (b.tx - a.tx) * f;
    spot.tz = a.tz + (b.tz - a.tz) * f;
    spot.k = a.k + (b.k - a.k) * f;
    spot.left = a.left + (b.left - a.left) * f;
    spot.right = a.right + (b.right - a.right) * f;
    return spot;
  }
  /** Nearest place on the road to (x, z), looking around `u`; into `this.u` and `this.d`. */
  find(x: number, z: number, u: number): this {
    let d = 0;
    for (let i = 0; i < 4; i++) {
      const p = this.at(u);
      const ex = x - p.x;
      const ez = z - p.z;
      d = ez * p.tx - ex * p.tz;
      const along = (ex * p.tx + ez * p.tz) / Math.max(0.3, 1 - p.k * d);
      u += clamp(along, -15, 15);
      if (Math.abs(along) < 0.02) break;
    }
    this.u = u;
    this.d = d;
    return this;
  }
  private findBends(): void {
    const least = 1 / 260;
    const { from, length, closed } = this;
    let u0 = from;
    if (closed) while (Math.abs(this.at(u0).k) > least / 2) u0++;
    for (let u = u0; u < u0 + length; u++) {
      const k = this.at(u).k;
      if (Math.abs(k) < least) continue;
      const side = k > 0 ? 1 : -1;
      let start = u;
      while (this.at(start - 1).k * side >= least / 2 && start > from - 100) start--;
      let end = u;
      let turn = 0;
      let most = 0;
      while (this.at(end).k * side >= least / 2 && end < u0 + length + 300) {
        const now = Math.abs(this.at(end).k);
        turn += now;
        most = Math.max(most, now);
        end++;
      }
      this.bends.push({ name: `${this.name} ${Math.round(start)} R${Math.round(1 / most)} ${Math.round(turn * DEG)}deg`, start, end, radius: 1 / most, side, turn, before: 200, after: 200 });
      u = end;
    }
    const n = this.bends.length;
    this.bends.forEach((b, i) => {
      if (closed || i > 0) b.before = b.start - (this.bends[(i - 1 + n) % n]!.end - (i === 0 ? length : 0));
      if (closed || i < n - 1) b.after = this.bends[(i + 1) % n]!.start + (i === n - 1 ? length : 0) - b.end;
    });
  }
}

export function roadOf(track: Track, name = track.id === 'city' ? 'city' : 'mountain'): Road {
  const f = newFrame();
  const rows: Spot[] = [];
  const n = Math.round(track.length * 2);
  for (let i = 0; i < n; i++) {
    track.frameAt((i * track.length) / n, f);
    const l = Math.hypot(f.tangent[0], f.tangent[2]);
    rows.push({ x: f.position[0], z: f.position[2], tx: f.tangent[0] / l, tz: f.tangent[2] / l, k: f.curvature, left: f.leftLimit, right: f.rightLimit });
  }
  return new Road(name, track, rows, 0, true);
}

/** What this file uses of a bend of the practice yard: public to the game, not in the shared types. */
interface YardLane {
  readonly length: number;
  readonly from: number;
  readonly to: number;
  readonly plan: { id: string; kmh: number };
  frameAt(u: number, out: { x: number; z: number; tx: number; tz: number; curvature: number }): { x: number; z: number; tx: number; tz: number; curvature: number };
  wall(side: -1 | 1, u: number): number;
}
interface Yard extends Track {
  yard: { bends: readonly YardLane[]; poseOf(p: { x: number; z: number; heading: number; speed: number }): { s: number; d: number; speed?: number }; facing(heading: number, run: () => void): void };
}

/** The three lanes of the yard. Their walls are paint: running over it counts as touching one. */
export function yardRoads(track: Track): Road[] {
  return (track as Yard).yard.bends.map((lane) => {
    const rows: Spot[] = [];
    for (let u = lane.from; u <= lane.to; u += 0.5) {
      const f = lane.frameAt(u, { x: 0, z: 0, tx: 0, tz: 0, curvature: 0 });
      rows.push({ x: f.x, z: f.z, tx: f.tx, tz: f.tz, k: f.curvature, left: -lane.wall(-1, u), right: lane.wall(1, u) });
    }
    return new Road(`yard ${lane.plan.id}`, track, rows, lane.from, false);
  });
}

const roads = new Map<MapName, Road[]>();
export async function roadsOf(lab: Lab, map: MapName): Promise<Road[]> {
  let l = roads.get(map);
  if (!l) roads.set(map, (l = map === 'yard' ? yardRoads(await lab.track('yard')) : [roadOf(await lab.track(map), map)]));
  return l;
}

/** Put the car on the road at u, d from the middle, going along it. */
export function place(car: VehicleSim, road: Road, u: number, d: number, speed: number): void {
  if (road.closed) {
    const L = road.track.length;
    car.reset({ s: ((u % L) + L) % L, d, speed });
    return;
  }
  const { yard } = road.track as Yard;
  const p = road.at(u);
  const heading = Math.atan2(-p.tx, -p.tz);
  yard.facing(heading, () => car.reset(yard.poseOf({ x: p.x - d * p.tz, z: p.z + d * p.tx, heading, speed })));
}

// ---------------------------------------------------------------------------
// The plan
// ---------------------------------------------------------------------------

/** [name, least, most]. Every plan is one number 0..1 for each. */
const KNOBS = [
  // Tidy driving: speed in the bend (share of what the grip allows on the middle line), braking distance (share),
  // when the throttle comes back (s after the bend's start), line before, in and after the bend (m to the inside),
  ['pace', 0.75, 1.5], ['brake', 0.6, 1.8], ['power', -0.8, 1.8], ['lineIn', -2.4, 0.8], ['lineMid', -0.6, 2.4], ['lineOut', -2.4, 1],
  // how far ahead he looks (s), what error he lets pass (share of the hardest turning), how strongly a stick answers,
  // and how much tighter than the road allows he has to turn before he lifts.
  ['look', 0.25, 1], ['slack', 0.05, 0.5], ['answer', 0.4, 1.4], ['ease', 0.7, 1.6],
  // Slide: how it is started (handbrake, handbrake, lift, power), when (s after the bend's start), pull after turning in, its length,
  ['how', 0, 4], ['at', -1.2, 0.7], ['wait', 0, 0.4], ['pull', 0.1, 0.5],
  // the angle wanted, what error he lets pass, how far he looks ahead, how many degrees more to turn as hard again,
  ['goal', 24, 48], ['band', 2, 9], ['lead', 0, 0.3], ['more', 0, 80],
  // how much too little it turns when he lifts, when he ends it (s before the bend's end), how (let go, other key,
  // both), and whether he lifts for an angle that is too large.
  ['wide', 0.05, 0.7], ['out', -0.4, 1.2], ['close', 0, 3], ['lifts', 0, 2],
  // and where a stick rests and how much it moves.
  ['bias', 0, 0.8], ['gain', 0.5, 3],
] as const;
export const TIDY_KNOBS = 10;
export const ALL_KNOBS = KNOBS.length;
export type Plan = Record<(typeof KNOBS)[number][0], number>;
export const planOf = (z: number[]): Plan => Object.fromEntries(KNOBS.map(([k, lo, hi], i) => [k, lo + (hi - lo) * clamp(z[i] ?? 0.5, 0, 0.9999)])) as Plan;
export const MID: number[] = KNOBS.map(() => 0.5);

/** Hardest turning of the path on these roads: this over the speed, rad/s. */
const GRIP_TURN = 0.75 * 0.9 * G;

const smooth = (u: number): number => {
  const q = clamp(u, 0, 1);
  return q * q * (3 - 2 * q);
};
/** Tightest speed the middle line of a bend allows, m/s. */
export const limitOf = (b: RoadBend): number => Math.sqrt(0.72 * G * b.radius);

/** Drives a road. Bends are taken in order; the slide, if there is one, is made in the bend `main`. */
export class Driver {
  private i = 0;
  private braked = false;
  private braking = false;
  private phase: 'tidy' | 'in' | 'ride' | 'leave' | 'done' = 'tidy';
  private began = 0;
  private slips: number[] = [];
  /** From the moment the slide is there: nothing pressed but the throttle (or nothing at all). */
  handsOff: '' | 'throttle' | 'nothing' = '';
  /** Whole seconds and where the slide was there, for the record. */
  rode = -1;

  constructor(private readonly p: Player, private readonly road: Road, private readonly bends: readonly RoadBend[], private readonly plan: Plan, private readonly main: number) {
    this.slips = Array.from({ length: 8 }, () => p.slip());
  }

  /** `u`: where the car is along the road (he sees that all the time; what he sees late is how it moves). */
  drive(u: number): void {
    const { p, plan, road, bends } = this;
    const v = p.view();
    const speed = Math.max(3, v.speed);
    while (this.i + 1 < bends.length && u > bends[this.i]!.end + Math.min(20, 0.5 * (bends[this.i + 1]!.start - bends[this.i]!.end))) {
      this.i++;
      this.braked = this.braking = false;
      if (this.phase !== 'tidy') this.phase = 'done';
    }
    const b = bends[this.i]!;
    const toStart = (b.start - u) / speed;
    const toEnd = (b.end - u) / speed;
    const vb = plan.pace * limitOf(b);
    const sliding = this.i === this.main;
    const angle = -b.side * v.angle;

    if (this.handsOff && this.rode >= 0) {
      p.act('handbrake', 0);
      p.steer(0, true);
      p.brake(0, true);
      p.throttle(this.handsOff === 'throttle' ? 1 : 0, true);
      return;
    }

    // --- the slide
    if (sliding && this.phase === 'tidy' && toStart < -(plan.at + this.slips[0]!) && toEnd > 0.4 && speed < vb + 3) {
      this.phase = 'in';
      this.began = p.t;
      p.brake(0, true);
    }
    if (this.phase === 'in') {
      const t = p.t - this.began;
      const how = plan.how < 2 ? 'handbrake' : plan.how < 3 ? 'lift' : 'power';
      p.steer(b.side, true);
      if (how === 'handbrake') {
        const a = Math.max(0, plan.wait + this.slips[1]!);
        const z = a + Math.max(0.04, plan.pull + 0.5 * this.slips[2]!);
        p.act('handbrake', t >= a && t < z ? 1 : 0);
        p.throttle(1, true);
        if (t >= z && angle > 10) this.phase = 'ride';
      } else {
        p.throttle(how === 'lift' && t < 2.5 * plan.pull + this.slips[1]! && angle < 10 ? 0 : 1, true);
        if (angle > 10) this.phase = 'ride';
      }
      if (this.phase === 'ride' && this.rode < 0) this.rode = p.t;
      if (t > 2 || toEnd < 0.2) this.phase = 'leave';
      return;
    }
    if (this.phase === 'ride') {
      p.act('handbrake', 0);
      // On a road the angle serves the line: the path has to turn this much tighter (+) or less (-) to get to the point
      // he looks at, as a share of the hardest turning. He opens the slide for more, closes it for less.
      this.guess(false);
      const tighter = (b.side * (this.needed(u, speed) - this.now.turn) * speed) / GRIP_TURN;
      const w: Ride = { goal: plan.goal, band: plan.band, lead: plan.lead, lifts: plan.lifts >= 1, opens: true, bias: plan.bias, gain: plan.gain };
      ride(p, b.side, w, clamp(plan.goal + plan.more * tighter, 16, 65));
      if (tighter > plan.wide) p.throttle(0);
      if (toEnd < plan.out + this.slips[3]!) {
        this.phase = 'leave';
        this.began = p.t;
      }
      return;
    }
    if (this.phase === 'leave') {
      p.act('handbrake', 0);
      if (Math.abs(angle) < 8 || p.t - this.began > 2.5) this.phase = 'done';
      else {
        p.steer(plan.close >= 1 && Math.abs(angle) > 12 ? Math.sign(v.angle) : 0);
        p.throttle(plan.close >= 1 && plan.close < 2 ? 1 : 0);
        return;
      }
    }

    // --- pedals
    const far0 = (Math.max(0, speed * speed - vb * vb) / (2 * 6.2)) * plan.brake + 0.5 * this.slips[4]! * speed;
    const room = b.start - u + (sliding && this.phase === 'tidy' && this.main >= 0 ? Math.min(0, plan.at) * vb : 0);
    if (toEnd > 0) {
      if (!this.braked && speed > vb + 0.5 && room < far0) this.braking = true;
      if (this.braking && speed <= vb) {
        this.braking = false;
        this.braked = true;
      }
      if (toStart < -0.5 * (toEnd - toStart)) {
        this.braking = false;
        this.braked = true;
      }
    } else this.braking = false;
    p.brake(this.braking ? 1 : 0, true);
    const go = !this.braking && (!this.braked || toStart < -(plan.power + this.slips[5]!) || speed < 0.9 * vb);
    p.throttle(go ? 1 : 0, true);

    // --- the line: he looks at a point of it some way ahead and steers for that point
    this.guess(true);
    const { turn } = this.now;
    const need = this.needed(u, speed);
    const most = GRIP_TURN / speed;
    // Not going to make it like this: he lifts until he is.
    if (go && Math.abs(need) > plan.ease * most) p.throttle(0);
    if (p.stick) {
      p.steer(clamp((plan.answer * (need + 0.4 * (need - turn))) / most, -1, 1));
      return;
    }
    const more = need - turn;
    const slack = plan.slack * most;
    const k = p.wanted('steer');
    if (more > slack) p.answer('steer', 1);
    else if (more < -slack) p.answer('steer', -1);
    else if (k * more < 0.2 * slack) p.answer('steer', 0);
  }

  /** How fast his path has to turn to get to the point of his line that he looks at, rad/s, + right. */
  private needed(u: number, speed: number): number {
    const { road, plan, p } = this;
    const { x, z, course } = this.now;
    // On a straight people look further ahead.
    const reach = 4 + speed * plan.look * (Math.abs(road.at(u + 5 + 0.6 * speed).k) < 1 / 250 && Math.abs(road.at(u).k) < 1 / 250 ? 1.8 : 1);
    const to = u + reach;
    const d = this.line(to) - p.misplaced;
    const spot = road.at(to);
    const ex = spot.x - d * spot.tz - x;
    const ez = spot.z + d * spot.tx - z;
    const far = Math.hypot(ex, ez);
    // Sine of the angle between the way he goes and the way to the point, + to the right.
    return (2 * speed * (Math.sin(course) * ez + Math.cos(course) * ex)) / (far * far);
  }

  /** Where he is, which way he goes and how fast that turns, by now. What he sees is a moment old; what he has been
   * doing with the steering since then he knows, and roughly what that does: held over, the car comes round to turning
   * as hard as the road allows in about a quarter of a second. In a slide he only takes it that things go on as they are. */
  private readonly now = { x: 0, z: 0, course: 0, turn: 0 };
  private readonly hand = new Float32Array(64);
  private n = 0;
  private guess(gripping: boolean): void {
    const v = this.p.view();
    const { now } = this;
    this.hand[this.n++ % 64] = this.p.c.steer;
    now.x = v.x;
    now.z = v.z;
    now.course = v.course;
    now.turn = v.turn;
    const most = GRIP_TURN / Math.max(4, v.speed);
    for (let i = Math.min(this.n, Math.round(this.p.age / DT)); i > 0; i--) {
      if (gripping) now.turn += ((this.hand[(this.n - i + 64) % 64]! * most - now.turn) * DT) / 0.25;
      now.course += now.turn * DT;
      now.x += Math.sin(now.course) * v.speed * DT;
      now.z -= Math.cos(now.course) * v.speed * DT;
    }
  }

  private line(u: number): number {
    const { plan, bends } = this;
    let b = bends[this.i]!;
    if (this.i + 1 < bends.length && u > 0.5 * (b.end + bends[this.i + 1]!.start)) b = bends[this.i + 1]!;
    const q = (u - b.start) / (b.end - b.start);
    const to = q < 0.5 ? plan.lineIn + (plan.lineMid - plan.lineIn) * smooth((q + 0.6) / 1.1) : plan.lineMid + (plan.lineOut - plan.lineMid) * smooth((q - 0.5) / 0.8);
    return b.side * to;
  }
}

// ---------------------------------------------------------------------------
// One run through one bend
// ---------------------------------------------------------------------------

export interface Stretch {
  road: Road;
  bend: RoadBend;
  /** Start and finish of the clock, and the speed at the start. */
  from: number;
  to: number;
  speed: number;
  bends: RoadBend[];
  main: number;
}

/**
 * The clock runs from up to 100 m before the bend to 100 m after it, or if another bend comes sooner, past that one
 * too: a slide has to pay for the speed it lost.
 */
export function stretchOf(road: Road, bend: RoadBend): Stretch {
  const L = road.closed ? road.length : 0;
  const lead = clamp(bend.before - 3, 45, 100);
  const speed = Math.min(lead < 80 ? 1.12 * limitOf(bend) : 1.35 * limitOf(bend) + 3, 33);
  const bends = [bend];
  let last = bend;
  while (last.after < 50 && road.closed && bends.length < 3) {
    const i = road.bends.findIndex((b) => b.name === last.name);
    const next = road.bends[(i + 1) % road.bends.length]!;
    const wrap = next.start < last.start ? L : 0;
    last = { ...next, start: next.start + wrap, end: next.end + wrap };
    bends.push(last);
  }
  const room = road.closed ? Math.min(100, last.after - 5) : Math.min(50, road.from + road.length - last.end - 2);
  return { road, bend, from: road.closed ? bend.start - lead : Math.max(road.from + 2, bend.start - lead), to: last.end + room, speed, bends, main: 0 };
}

export interface Through {
  /** Seconds from start to finish; a run that ends in a spin is finished at walking pace. */
  time: number;
  /** Got to the finish. */
  done: boolean;
  /** Touched a wall: where along the bend first (0 start, 1 end), how hard at worst (m/s), to which side. */
  touched: boolean;
  touchAt: number;
  hit: number;
  spun: boolean;
  /** Share of the bend's turning done at 15, and at 20 degrees or more; largest angle; mean angle over 15. */
  share: number;
  deep: number;
  most: number;
  angle: number;
  /** Stand-in score: degrees times metres while sliding, in hundreds; a slide that ends on a wall or in a spin is lost. */
  score: number;
  lost: number;
  exit: number;
  /** How far along the bend the car got before it touched something, went round or stopped (0 start, 1 end). */
  got: number;
  /** How far along the bend the slide was there (first seen by the player); NaN if it never was. */
  began: number;
}

export interface RunOptions {
  slide: boolean;
  /** Speed at the start, share, and place across the road, for the hands-off test. */
  speed?: number;
  d?: number;
  /** Somebody who holds the same keys all the time instead of driving. */
  fixed?: { throttle: number; steer: number };
  handsOff?: '' | 'throttle' | 'nothing';
  stopAtWall?: boolean;
  trace?: (t: number, s: VehicleState, c: Controls, u: number, d: number) => void;
}

const HALF_WIDTH = 0.82;
const HALF_LENGTH = 2.1;

export function through(car: VehicleSim, x: Stretch, plan: Plan, skill: Skill, stick: boolean, seed: number, o: RunOptions): Through {
  const { road, bend } = x;
  const r = random(seed * 7919 + 13);
  const hands = HANDS[skill];
  const p = new Player(hands, stick, r);
  const off = hands.place;
  place(car, road, x.from, o.d ?? off * bell(r), x.speed * (o.speed ?? 1) * (1 + hands.pace * bell(r) * 0.7));
  const events: SimEvent[] = [];
  car.drainEvents(events);
  const driver = new Driver(p, road, x.bends, plan, o.slide ? x.main : -1);
  driver.handsOff = o.handsOff ?? '';
  if (o.fixed) {
    p.act('throttle', o.fixed.throttle);
    p.act('steer', o.fixed.steer * bend.side);
    if (stick) {
      p.throttle(o.fixed.throttle);
      p.steer(o.fixed.steer * bend.side);
    }
  }
  const out: Through = { time: 0, done: false, touched: false, touchAt: NaN, hit: 0, spun: false, share: 0, deep: 0, most: 0, angle: 0, score: 0, lost: 0, exit: 0, got: -9, began: NaN };
  let u = x.from;
  let turning = 0;
  let side15 = 0;
  let side20 = 0;
  let sum = 0;
  let n15 = 0;
  let points = 0;
  let rest = 0;
  let spoilt = 0;
  const limit = 35 / DT;
  for (let i = 0; i < limit; i++) {
    p.look(car.state);
    if (!o.fixed) driver.drive(u);
    p.step();
    car.step(p.c);
    const s = car.state;
    const before = u;
    road.find(s.position[0], s.position[2], u + s.speed * DT);
    u = road.u;
    const d = road.d;
    const spot = road.at(u);
    const v = Math.hypot(s.velocity[0], s.velocity[2]);
    const a = Math.abs(slideOf(s));
    o.trace?.(i * DT, s, p.c, u, d);
    // --- walls
    let touch = s.scrape > 0;
    events.length = 0;
    car.drainEvents(events);
    for (const e of events) {
      if (e.type !== 'impact') continue;
      touch = true;
      out.hit = Math.max(out.hit, e.speed);
    }
    if (!road.closed) {
      // The lane's walls are painted: how far the car's corners reach at this angle.
      const reach = HALF_WIDTH * Math.cos(a / DEG) + HALF_LENGTH * Math.sin(a / DEG);
      touch = d - reach < spot.left || d + reach > spot.right;
    }
    const along = (u - bend.start) / (bend.end - bend.start);
    if (touch && !out.touched) {
      out.touched = true;
      out.touchAt = along;
    }
    if (!out.touched && a < ROUND) out.got = along;
    if (driver.rode >= 0 && Number.isNaN(out.began)) out.began = along;
    // --- the slide
    out.most = Math.max(out.most, a);
    if (u > bend.start && u < bend.end) {
      const k = Math.abs(spot.k) * Math.max(0, u - before);
      turning += k;
      if (a >= SLIDE) side15 += k;
      if (a >= 20) side20 += k;
    }
    if (a >= SLIDE) {
      sum += a;
      n15++;
    }
    const spun = a > ROUND && v > 2;
    if (touch || spun) {
      out.lost += points;
      points = 0;
      spoilt = 0.5;
    }
    spoilt -= DT;
    if (a >= 10 && spoilt <= 0) {
      points += (a * v * DT) / 100;
      rest = 0;
    } else if (a < 6) {
      rest += DT;
      if (rest > 0.3) {
        out.score += points;
        points = 0;
      }
    }
    // Practice: a run that has failed is not worth driving to its end.
    const failed = o.stopAtWall === true && out.touched;
    if (spun || failed || (v < 1.5 && i > 60)) {
      out.spun = spun;
      out.time = i * DT + (failed ? 1 : 3) + (x.to - u) / 12;
      break;
    }
    if (u >= x.to) {
      out.done = true;
      out.time = (i + 1) * DT - (u - x.to) / Math.max(3, v);
      out.score += points;
      break;
    }
  }
  if (out.time === 0) out.time = 40;
  out.share = side15 / Math.max(0.05, turning);
  out.deep = side20 / Math.max(0.05, turning);
  out.angle = n15 ? sum / n15 : 0;
  const s = car.state;
  out.exit = Math.hypot(s.velocity[0], s.velocity[2]) * 3.6;
  return out;
}

/** Somebody who drives round and round, carefully, for the recorded laps of `unchanged.ts`. */
export function lapDriver(track: Track, stick: boolean): (s: VehicleState) => Controls {
  const road = roadOf(track);
  const L = road.length;
  const more = [0, 1, 2].flatMap((k) => road.bends.map((b) => ({ ...b, start: b.start + k * L, end: b.end + k * L }))).filter((b) => b.end > track.gridS);
  const plan = { ...planOf(MID), pace: 0.92, brake: 1.4, lineIn: -1, lineMid: 0.8, lineOut: -1, look: 0.5, slack: 0.15, answer: 0.8, ease: 1 };
  const p = new Player(HANDS.practised, stick, random(4));
  const driver = new Driver(p, road, more, plan, -1);
  let u = track.gridS;
  return (s) => {
    u = road.find(s.position[0], s.position[2], u).u;
    p.look(s);
    driver.drive(u);
    p.step();
    return p.c;
  };
}
