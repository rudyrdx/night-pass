/**
 * A person on keys or a stick in one real bend: tidily, or sideways. He knows a plan for the bend (when to brake, turn
 * in, how to place the car) and corrects it by what he sees. Both ways of driving are learned with the same effort.
 */
import type { SimEvent, SurfaceSample, Track, TrackFrame, Vec3, VehicleSim } from '../../../src/core/types.ts';
import { DT, G, Player, clamp, noseOf, random, type Hands } from './hands.ts';

export interface BendAt { start: number; end: number; radius: number; side: 1 | -1; turn: number }
export interface Stretch { name: string; track: Track; bend: BendAt; next: BendAt | null; from: number; to: number; v0: number }

export const PARTS = {
  /** Speed to brake to, share of what a tidy car could do; length of braking, share of the needed. */
  pace: [0.7, 1.25],
  brake: [0.7, 1.6],
  /** Where the car should be, metres to the outside: before the bend, in its middle, after it. */
  before: [-0.5, 2.4],
  middle: [-2.6, 0.8],
  after: [-1.5, 2.2],
  /** Where the throttle goes down, share of the bend. */
  power: [-0.3, 1],
  look: [0.35, 1.1],
  // --- sideways only
  /** Start, seconds before the bend; handbrake, seconds. */
  start: [-0.4, 1.4],
  pull: [0.08, 0.4],
  /** The line he keeps in the slide, metres to the outside; how far ahead he judges it; how far off before he acts. */
  keep: [-2, 1.2],
  ahead: [0.4, 1.3],
  band: [0.2, 1.4],
  /** Lifts when this much too wide; most angle he allows; least. */
  lift: [0.8, 4],
  most: [38, 66],
  least: [12, 34],
  /** Ends it, seconds before the bend does; foot down meanwhile. */
  out: [-0.3, 1.5],
  foot: [0, 1],
} as const;
export type PlanKey = keyof typeof PARTS;
export type Plan = Record<PlanKey, number>;
export const KEYS = Object.keys(PARTS) as PlanKey[];

export interface Out {
  time: number;
  /** Touches: how hard the hardest was, m/s; and whether it was in the slide or before it. */
  hits: number;
  hard: number;
  spun: boolean;
  /** Seconds over 15 degrees; mean angle there; share of the bend's turning done so. */
  side: number;
  angle: number;
  share: number;
  points: number;
  leave: number;
  presses: number;
  slides: number;
  log: string;
}

const smooth = (u: number): number => { const q = clamp(u, 0, 1); return q * q * (3 - 2 * q); };
const sample = (): SurfaceSample => ({ height: 0, normal: [0, 1, 0], kind: 'asphalt', wetness: 0, grip: 1, rollingResistance: 0, roughness: 0, s: 0, d: 0, onRoad: true });
const frame = (): TrackFrame => ({ s: 0, position: [0, 0, 0], tangent: [0, 0, -1], right: [1, 0, 0], up: [0, 1, 0], halfWidth: 0, leftLimit: 0, rightLimit: 0, leftBarrier: 'none', rightBarrier: 'none', curvature: 0, grade: 0, bank: 0 });
const near = sample();
const fr = frame();
const to: Vec3 = [0, 0, 0];

const EASE = Number(process.argv.find((a) => a.startsWith('ease='))?.slice(5) ?? 7);
export type Style = 'tidy' | 'slide' | 'letgo' | 'footonly';

/** `style` letgo: like slide, but all keys are let go once it slides; footonly: only the throttle stays down. */
export function run(sim: VehicleSim, x: Stretch, plan: Plan, hands: Hands, stick: boolean, seed: number, style: Style, log = false): Out {
  const r = random(seed * 7919 + 13);
  const p = new Player(hands, stick, r);
  const L = x.track.length;
  const wrap = (s: number) => ((s % L) + L) % L;
  const b = x.bend;
  const side = b.side;
  const sloppy = hands.jitter / 0.05;
  const bell = () => (r() + r() + r() - 1.5) * 2;
  sim.reset({ s: wrap(x.from), d: -side * (plan.before * 0.6 + 0.2 * sloppy * bell()), speed: x.v0 * (1 + 0.015 * sloppy * bell()) });
  const out: Out = { time: 0, hits: 0, hard: 0, spun: false, side: 0, angle: 0, share: 0, points: 0, leave: 0, presses: 0, slides: 0, log: '' };
  const vT = plan.pace * Math.sqrt(0.75 * G * b.radius) * (1 + 0.02 * sloppy * bell());
  const slipStart = p.slip();
  const slipPull = p.slip();
  const slipOut = p.slip();
  let gone = 0;
  let last = sim.state.s;
  let phase = 0; // 0 before, 1 starting, 2 sliding, 3 ending, 4 tidy again
  let since = 0;
  let braking = false;
  let braked = false;
  let turnedAll = 0;
  let turnedSide = 0;
  let angles = 0;
  let sliding = false;
  let banked = 0;
  let acc = 0;
  let tap = 0;
  let tapLeft = 0;
  const ev: SimEvent[] = [];
  sim.drainEvents(ev);
  for (let i = 0; i < 40 / DT; i++) {
    const st = sim.state;
    let ds = st.s - last;
    if (ds < -L / 2) ds += L;
    else if (ds > L / 2) ds -= L;
    last = st.s;
    gone += ds;
    const at = x.from + gone;
    if (at >= x.to) {
      out.time = i * DT;
      out.leave = Math.hypot(st.velocity[0], st.velocity[2]) * 3.6;
      break;
    }
    p.look(st);
    const v = p.view();
    const speed = Math.max(3, v.speed);
    const seen = at - speed * p.age;
    const len = b.end - b.start;
    const nose = v.nose * side;
    const soon = nose + v.swing * side * (p.age + 0.05);
    // --- tidy steering toward a point ahead on his line
    const place = (s: number): number => {
      const u = (s - b.start) / len;
      const m = plan.middle;
      return u < 0.5 ? plan.before + (m - plan.before) * smooth((u + 0.35) / 0.85) : m + (plan.after - m) * smooth((u - 0.5) / 0.75);
    };
    const tidySteer = (): void => {
      const look = 3 + plan.look * speed;
      x.track.toWorld(wrap(seen + look), -side * place(seen + look) + p.misplaced, to);
      // From where he knows the car to be by now, not where he saw it.
      const px = v.x + Math.sin(v.course) * speed * p.age;
      const pz = v.z - Math.cos(v.course) * speed * p.age;
      const dx = to[0] - px;
      const dz = to[2] - pz;
      const far = Math.max(1, Math.hypot(dx, dz));
      const c = v.course + v.turn * p.age;
      const s1 = (Math.cos(c) * dx + Math.sin(c) * dz) / far;
      const want = (2 * s1 * speed) / far; // rad/s
      const most = (0.75 * 0.93 * G) / speed;
      const u = clamp((want + 0.35 * (want - v.turn)) / most, -1.2, 1.2);
      if (stick) {
        p.press('steer', clamp(Math.sign(u) * Math.abs(u) ** 1.2 * 0.95, -1, 1));
        return;
      }
      // On keys he taps: the more he needs, the longer the presses.
      // The tail comes round: he eases the key until it is back.
      if (Math.abs(v.nose) > EASE && Math.sign(v.nose) === Math.sign(u)) {
        p.press('steer', 0);
        tapLeft = acc = 0;
        return;
      }
      if (tapLeft <= 0) {
        acc = clamp(acc + u, -1.2, 1.2);
        tap = Math.abs(u) < 0.06 ? 0 : acc > 0.5 ? 1 : acc < -0.5 ? -1 : 0;
        acc -= tap;
        if (tap === 0) acc *= 0.9;
        tapLeft = 0.11 + 0.02 * sloppy * bell();
        p.press('steer', tap, true);
      }
      tapLeft -= DT;
    };
    const ahead = b.start - seen;
    const need = (Math.max(0, speed * speed - vT * vT) / (2 * 6)) * plan.brake;
    if (phase === 0) {
      const lead = style === 'tidy' ? 0 : Math.max(0, plan.start) * vT;
      if (!braked && speed > vT + 0.5 && ahead - lead < need) braking = true;
      if (braking && speed < vT + 0.2) {
        braking = false;
        braked = true;
      }
      p.press('brake', braking ? (stick ? 0.95 : 1) : 0);
      const on = (seen - b.start) / len > plan.power || (!braked && !braking) || speed < 0.88 * vT;
      p.press('throttle', braking ? 0 : on ? 1 : stick ? 0.25 : 0);
      tidySteer();
      if (style !== 'tidy' && ahead < (plan.start + slipStart) * speed && speed < vT + 3) {
        phase = 1;
        since = 0;
      }
    } else {
      since += DT;
      // Where the car will be if it goes on turning like this: metres to the outside of the line he wants.
      const T = plan.ahead;
      const c0 = v.course;
      const steps = 6;
      let px = v.x;
      let pz = v.z;
      let c = c0;
      const h = (T + p.age) / steps;
      for (let q = 0; q < steps; q++) {
        c += v.turn * h;
        px += Math.sin(c) * speed * h;
        pz -= Math.cos(c) * speed * h;
      }
      x.track.sampleSurface(px, pz, near, wrap(seen + speed * (T + p.age) * 0.9));
      const wide = -side * near.d - plan.keep + p.misplaced;
      const leaving = (b.end - seen) / speed < plan.out + slipOut;
      p.press('brake', 0);
      if (phase === 1) {
        p.press('steer', side, true);
        const pull = Math.max(0.05, plan.pull + slipPull);
        p.press('handbrake', since > 0.05 && since < 0.05 + pull ? 1 : 0, true);
        p.press('throttle', 1, true);
        if (since > 0.05 + pull && soon > 18) phase = 2;
        else if (since > 1.6) phase = 4;
      } else if (phase === 2) {
        p.press('handbrake', 0, true);
        if (style === 'letgo' || style === 'footonly') {
          p.press('steer', 0, true);
          p.press('throttle', style === 'letgo' ? 0 : 1, true);
        } else if (leaving) phase = 3;
        else {
          if (stick) {
            let u = clamp(wide / (plan.band * 2 + 0.6), -1, 1);
            if (soon > plan.most - 6) u = Math.min(u, (plan.most - soon) / 12);
            if (soon < plan.least) u = Math.max(u, 0.5);
            p.press('steer', side * u);
            p.press('throttle', wide > plan.lift ? 0 : 1);
          } else {
            const was = p.wanted('steer') * side;
            let k = wide > plan.band ? 1 : wide < -plan.band ? -1 : (was > 0 && wide < 0) || (was < 0 && wide > 0) ? 0 : was;
            if (soon > plan.most && k > 0) k = 0;
            if (soon > plan.most + 10) k = -1;
            if (soon < plan.least) k = 1;
            p.press('steer', side * k);
            p.press('throttle', wide > plan.lift ? 0 : 1);
          }
          if (soon < 6) phase = seen < b.start + 0.6 * len ? 1 : 4;
          if (phase === 1) since = 0.3;
        }
      } else if (phase === 3) {
        p.press('throttle', plan.foot > 0.5 ? 1 : 0);
        p.press('steer', soon > 14 ? -side : 0);
        if (soon < 9) phase = 4;
      } else {
        p.press('throttle', 1);
        p.press('handbrake', 0, true);
        tidySteer();
      }
    }
    sim.step(p.step());
    ev.length = 0;
    sim.drainEvents(ev);
    let touched = sim.state.scrape > 0.01;
    for (const e of ev) if (e.type === 'impact') {
      out.hits++;
      out.hard = Math.max(out.hard, e.speed);
      touched = true;
    }
    if (touched && out.hits === 0) out.hits = 1;
    const a = Math.abs(noseOf(sim.state));
    const now = Math.hypot(sim.state.velocity[0], sim.state.velocity[2]);
    x.track.frameAt(sim.state.s, fr);
    if (at > b.start && at < b.end) {
      const k = Math.abs(fr.curvature) * now * DT;
      turnedAll += k;
      if (a > 15) turnedSide += k;
    }
    if (a > 15) {
      if (!sliding) out.slides++;
      sliding = true;
      out.side += DT;
      angles += a * DT;
    } else if (a < 8) {
      sliding = false;
      out.points += banked;
      banked = 0;
    }
    if (a > 10 && now > 5) banked += now * DT * 10 * clamp((a - 10) / 30, 0, 1.5) * Math.min(2, now / 16.67);
    if (touched) banked = 0;
    if (a > 95) {
      out.spun = true;
      out.time = i * DT + (x.to - at) / 12 + 3;
      break;
    }
    if (now < 1.5 && i > 240 && phase > 0) {
      out.time = i * DT + (x.to - at) / 10 + 3;
      break;
    }
    if (log && i % 24 === 0) out.log += `${(i * DT).toFixed(1)} ${phase} ${'<.>'[p.c.steer < -0.3 ? 0 : p.c.steer > 0.3 ? 2 : 1]}${p.c.throttle > 0.5 ? 'w' : p.c.brake > 0.5 ? 's' : '-'}${p.c.handbrake ? 'H' : ''} a${(noseOf(sim.state) * side).toFixed(0)} o${(-side * sim.state.d).toFixed(1)} ${(now * 3.6).toFixed(0)}${touched ? '!' : ''} | `;
  }
  if (out.time === 0) out.time = 40;
  out.angle = out.side ? angles / out.side : 0;
  out.share = turnedAll ? turnedSide / turnedAll : 0;
  out.presses = p.presses;
  return out;
}

export type Goal = 'time' | 'score' | 'neat';
/** What a run is worth to somebody who wants the time, the points, or a clean slide right through the bend with little time lost. */
export function worth(o: Out, goal: Goal): number {
  const bad = (o.spun ? 5 : 0) + (o.hits ? 0.6 + 0.3 * Math.min(5, o.hard) : 0);
  const time = o.time - 0.03 * (o.leave / 3.6 - 20);
  if (goal === 'score') return -(o.hits || o.spun ? 0 : o.points) / 100 + 0.3 * time + bad;
  if (goal === 'neat') return time + bad + 4 * Math.max(0, 0.75 - o.share);
  return time + bad;
}

export function learn(sim: VehicleSim, x: Stretch, hands: Hands, stick: boolean, style: Style, goal: Goal, o: { rounds: number; kids: number; reps: number; seed: number }): Plan {
  const r = random(o.seed * 104729 + 1);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
  const n = KEYS.length;
  const plan = (z: number[]): Plan => Object.fromEntries(KEYS.map((k, i) => [k, PARTS[k][0] + (PARTS[k][1] - PARTS[k][0]) * clamp(z[i]!, 0, 1)])) as Plan;
  let mean = Array<number>(n).fill(0.5);
  let sd = Array<number>(n).fill(0.3);
  let best: number[] = mean;
  const cost = (z: number[], base: number, reps: number): number => {
    let c = 0;
    for (let q = 0; q < reps; q++) c += worth(run(sim, x, plan(z), hands, stick, base + q, style), goal);
    return c / reps;
  };
  for (let round = 0; round < o.rounds; round++) {
    const kids = Array.from({ length: round === 0 ? o.kids * 4 : o.kids }, () => {
      const z = mean.map((m, i) => clamp(round === 0 ? r() : m + sd[i]! * gauss(), 0, 1));
      return { z, c: cost(z, 1000 * (round + 1), o.reps) };
    });
    kids.sort((a, b) => a.c - b.c);
    const top = kids.slice(0, Math.max(4, Math.round(o.kids / 4)));
    mean = mean.map((_, i) => top.reduce((s, t) => s + t.z[i]!, 0) / top.length);
    sd = sd.map((s0, i) => Math.max(0.02, 0.4 * s0 + 0.6 * Math.sqrt(top.reduce((s, t) => s + (t.z[i]! - mean[i]!) ** 2, 0) / top.length)));
    best = top[0]!.z;
  }
  return plan(cost(mean, 500000, 12) <= cost(best, 500000, 12) ? mean : best);
}

export interface Sum { time: number; all: number; clean: number; touch: number; spin: number; side: number; angle: number; share: number; points: number; leave: number; touchTime: number; best: number; bestTouch: number }
export function judge(sim: VehicleSim, x: Stretch, plan: Plan, hands: Hands, stick: boolean, style: Style, n = 40): Sum {
  const l = Array.from({ length: n }, (_, i) => run(sim, x, plan, hands, stick, 900000 + i, style));
  const av = (a: Out[], f: (o: Out) => number) => (a.length ? a.reduce((s, o) => s + f(o), 0) / a.length : NaN);
  const ok = l.filter((o) => !o.hits && !o.spun);
  const hit = l.filter((o) => o.hits && !o.spun);
  return {
    time: av(ok, (o) => o.time), all: av(l, (o) => o.time), clean: ok.length / n, touch: hit.length / n, spin: l.filter((o) => o.spun).length / n,
    side: av(ok, (o) => o.side), angle: av(ok, (o) => o.angle), share: av(ok, (o) => o.share), points: av(l, (o) => (o.hits || o.spun ? 0 : o.points)),
    leave: av(ok, (o) => o.leave), touchTime: av(hit, (o) => o.time), best: Math.min(...ok.map((o) => o.time)), bestTouch: Math.min(...hit.map((o) => o.time)),
  };
}
