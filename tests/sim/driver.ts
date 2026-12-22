/**
 * Scripted drivers that press keys. `Pilot` follows a line with taps, the way
 * a careful human would; `corner` and `lap` measure time with it.
 */
import type { Assists, Controls, Track, TrackFrame, Vec3, VehicleSim } from '../../src/core/types.ts';
import { createVehicleSim } from '../../src/sim/index.ts';
import { arcs, type Piece } from './tracks.ts';
import { events, keys, slideAngle, yawRate } from './probe.ts';

const G = 9.81;
const STEP = 1 / 120;

/** Presses steer keys so that the car follows `line(s)`, the wanted lateral offset. */
export class Pilot {
  readonly c: Controls = keys();
  private readonly target: Vec3 = [0, 0, 0];

  constructor(
    readonly sim: VehicleSim,
    readonly track: Track,
    readonly line: (s: number) => number,
    readonly grip: number,
  ) {}

  steer(): void {
    const st = this.sim.state;
    const v = Math.max(3, Math.hypot(st.velocity[0], st.velocity[2]));
    const look = 3.5 + 0.3 * v;
    this.track.toWorld(st.s + look, this.line(st.s + look), this.target);
    const dx = this.target[0] - st.position[0];
    const dz = this.target[2] - st.position[2];
    const dist = Math.hypot(dx, dz);
    // sine of the angle from the direction of travel to the target, + = to the right
    const side = (st.velocity[0] * dz - st.velocity[2] * dx) / (v * dist);
    const curve = (2 * side) / dist;
    const most = (this.grip * 0.9 * G) / (v * v);
    const share = Math.max(-1.1, Math.min(1.1, curve / most));
    const slip = 0.125 * (0.65 * share + 0.35 * share ** 3);
    const want = slideAngle(this.sim) + 1.234 * curve + slip + 0.06 * (v * curve - yawRate(this.sim));
    const now = st.steeringWheelAngle / 16;
    const e = want - now;
    this.c.steer = e > 0.012 ? 1 : e < -0.012 ? -1 : 0;
  }
}

export interface CornerPlan {
  /** Metres before the corner's start where the brake key goes down. */
  brakeAt: number;
  /** Metres after the corner's start where it is let go; negative = before the corner. */
  release: number;
  /** Metres after the corner's start where the throttle goes down. */
  power: number;
  /** Handbrake tap: start (metres after the corner's start) and seconds. */
  pivotAt?: number;
  pivotFor?: number;
  /** Seconds of steering the other way just before turning in. */
  flick?: number;
  /** Where the line touches the inside, as a share of the corner. */
  apex?: number;
  /** Shift down by hand to second while braking and stay there. */
  second?: boolean;
}

export interface CornerResult {
  time: number;
  exit: number;
  slide: number;
  hits: number;
  minSpeed: number;
}

export function cornerTrack(radius: number, angle: number, grip: number): Track {
  const pieces: Piece[] = [
    [220, 0],
    [radius * angle, 1 / radius],
    [260, 0],
  ];
  return arcs(pieces, { grip, wall: 5.5 });
}

/** Time from 100 m before the corner to 100 m after it. */
export function corner(
  track: Track,
  radius: number,
  angle: number,
  kmh: number,
  grip: number,
  plan: CornerPlan,
  assists?: Partial<Assists>,
): CornerResult {
  const start = 220;
  const length = radius * angle;
  const sim = createVehicleSim(track, { assists });
  const w = 3.7;
  const apex = start + length * (plan.apex ?? 0.55);
  const reach = length * 0.5 + 14;
  const line = (s: number) => {
    const x = (s - apex) / reach;
    return x < -1 || x > 1 ? -w : -w + w * (1 + Math.cos(Math.PI * x));
  };
  sim.reset({ s: start - 110, d: -w, speed: kmh / 3.6 });
  const pilot = new Pilot(sim, track, line, grip);
  const c = pilot.c;
  const st = sim.state;
  const turnIn = apex - reach;
  let t = 0;
  let t0 = NaN;
  let slide = 0;
  let hits = 0;
  let minSpeed = Infinity;
  let pull = 0;
  for (let i = 0; i < 120 * 30; i++) {
    const s = st.s;
    pilot.steer();
    if (plan.flick && s > turnIn - (plan.flick * st.speed) && s < turnIn) c.steer = -1;
    const braking = s > start - plan.brakeAt && s < start + plan.release;
    c.brake = braking ? 1 : 0;
    c.throttle = s < start - plan.brakeAt || s > start + plan.power ? 1 : 0;
    if (plan.pivotFor && s > start + plan.pivotAt! && pull < plan.pivotFor) {
      c.handbrake = 1;
      c.throttle = 0;
      pull += STEP;
    } else c.handbrake = 0;
    sim.step(c);
    t += STEP;
    if (Number.isNaN(t0) && st.s >= start - 100) t0 = t;
    slide = Math.max(slide, Math.abs(slideAngle(sim)));
    minSpeed = Math.min(minSpeed, st.speed);
    for (const e of events(sim)) if (e.type === 'impact') hits++;
    if (st.scrape > 0) hits++;
    if (slide > 1.4 || hits > 0) break;
    if (st.s >= start + length + 100) {
      return { time: t - t0, exit: st.speed * 3.6, slide: (slide * 180) / Math.PI, hits, minSpeed: minSpeed * 3.6 };
    }
  }
  return { time: Infinity, exit: 0, slide: (slide * 180) / Math.PI, hits, minSpeed: minSpeed * 3.6 };
}

export interface Found {
  plan: CornerPlan;
  result: CornerResult;
}

/**
 * Try every plan of a coarse grid, then climb from the three best. Both styles
 * get the same search, so neither wins by being better optimised.
 */
export function search(
  run: (p: CornerPlan) => CornerResult,
  grid: CornerPlan[],
  allowed: (p: CornerPlan) => boolean,
  length: number,
): Found {
  const seen = new Map<string, CornerResult>();
  const go = (p: CornerPlan) => {
    const k = JSON.stringify(p);
    let r = seen.get(k);
    if (!r) seen.set(k, (r = run(p)));
    return r;
  };
  const ok = (p: CornerPlan) => allowed(p) && p.release > 3 - p.brakeAt && p.apex! >= 0.4 && p.apex! <= 0.75;
  const starts = grid
    .filter(ok)
    .map((plan) => ({ plan, result: go(plan) }))
    .sort((a, b) => a.result.time - b.result.time)
    .slice(0, 3);
  let top = starts[0]!;
  for (let { plan, result } of starts) {
    for (let moved = true, guard = 0; moved && guard < 12; guard++) {
      moved = false;
      for (const [key, step] of [
        ['brakeAt', 2],
        ['release', 2],
        ['power', 0.06 * length],
        ['apex', 0.04],
        ['pivotAt', plan.pivotFor ? 3 : 0],
      ] as const) {
        if (step === 0) continue;
        for (const sign of [1, -1]) {
          const next = { ...plan, [key]: Math.round((plan[key]! + sign * step) * 100) / 100 };
          if (!ok(next)) continue;
          const r = go(next);
          if (r.time < result.time) {
            plan = next;
            result = r;
            moved = true;
            break;
          }
        }
      }
    }
    if (result.time < top.result.time) top = { plan, result };
  }
  return top;
}

export interface EntryCase {
  name: string;
  tidy: Found;
  rotated: Found;
  pivot: Found;
  /** The tidy plan with only its braking moved later: same line, throttle point and braking length. */
  later: Found;
  /** The rotated plan with only its braking moved earlier, off before the turn. */
  earlier: Found;
}

/** Where the line leaves the outside of the road, metres after the corner's start. */
function turnIn(p: CornerPlan, length: number): number {
  return (p.apex ?? 0.55) * length - (length * 0.5 + 14);
}

export const CORNERS = [
  { name: '20 m hairpin from 100 km/h', radius: 20, angle: Math.PI, kmh: 100 },
  { name: '30 m right-angle bend from 110 km/h', radius: 30, angle: Math.PI / 2, kmh: 110 },
];

/**
 * The best lap a driver can do through a corner in each style.
 * Tidy: the brake is fully off before turning in. Rotated: still braking
 * while turning in. Pivot: rotated with a handbrake tap.
 */
export function compareEntries(cases = CORNERS, grip = 0.78, pivot = true, assists?: Partial<Assists>): EntryCase[] {
  return cases.map(({ name, radius, angle, kmh }) => {
    const track = cornerTrack(radius, angle, grip);
    const length = radius * angle;
    const run = (p: CornerPlan) => corner(track, radius, angle, kmh, grip, p, assists);
    const off = 4; // metres covered while the brake key's pressure fades
    const tidyOnly = (p: CornerPlan) => p.release <= turnIn(p, length) - off;
    const plans = (offsets: number[], extra: Partial<CornerPlan> = {}): CornerPlan[] => {
      const out: CornerPlan[] = [];
      for (const brakeAt of [76, 68, 60, 52, 44, 36]) {
        for (const o of offsets) {
          for (const share of [0.3, 0.45, 0.6]) {
            for (const apex of [0.5, 0.6]) {
              const release = Math.round(turnIn({ apex } as CornerPlan, length) - off + o);
              out.push({ brakeAt, release, power: Math.round(share * length), apex, ...extra });
            }
          }
        }
      }
      return out;
    };
    const tidy = search(run, plans([-1, -7]), tidyOnly, length);
    let later: Found = { plan: tidy.plan, result: { time: Infinity, exit: 0, slide: 0, hits: 0, minSpeed: 0 } };
    for (let k = 2; k <= 16; k += 1) {
      const p = { ...tidy.plan, brakeAt: tidy.plan.brakeAt - k, release: tidy.plan.release + k };
      if (tidyOnly(p)) continue;
      const result = run(p);
      if (result.time < later.result.time) later = { plan: p, result };
    }
    const rotated = search(run, plans([5, 11, 17]), (p) => !tidyOnly(p), length);
    const none: Found = { plan: tidy.plan, result: { time: Infinity, exit: 0, slide: 0, hits: 0, minSpeed: 0 } };
    let earlier: Found = { plan: rotated.plan, result: { time: Infinity, exit: 0, slide: 0, hits: 0, minSpeed: 0 } };
    for (let k = 1; k <= 30; k += 1) {
      const p = { ...rotated.plan, brakeAt: rotated.plan.brakeAt + k, release: rotated.plan.release - k };
      if (!tidyOnly(p)) continue;
      const result = run(p);
      if (result.time < earlier.result.time) earlier = { plan: p, result };
    }
    return {
      name,
      tidy,
      rotated,
      later,
      earlier,
      pivot: pivot ? search(run, plans([-1, 5, 11], { pivotAt: 3, pivotFor: 0.25 }), () => true, length) : none,
    };
  });
}
