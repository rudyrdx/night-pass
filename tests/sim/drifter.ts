/**
 * A clumsy drifter on on/off keys: turns in, pulls the handbrake, keeps the throttle flat, sees the slide late,
 * then holds the opposite key far too long. Used on an open pad and in the bends of the real maps.
 */
import type { Assists, Controls, SimEvent, Track, Vec3, VehicleSim } from '../../src/core/types.ts';
import { AIDS } from '../../src/game/car.ts';
import { createVehicleSim, type SimOptions } from '../../src/sim/index.ts';
import { slideAngle, keys, yawRate } from './probe.ts';
import { straight } from './tracks.ts';
import { DAMP, DEG, random } from './measure.ts';

const DT = 1 / 120;

export interface Habit {
  /** Seconds from turning in to the handbrake, and how long it is pulled. */
  wait: number;
  pull: number;
  /** Seconds behind the car. */
  late: number;
  /** Counter-steers from this angle on, and lets go below that one, radians. */
  see: number;
  enough: number;
}

export function habitOf(r: () => number): Habit {
  return {
    wait: 0.15 + r() * 0.25,
    pull: 0.25 + r() * 0.35,
    late: 0.18 + r() * 0.17,
    see: (15 + r() * 15) / DEG,
    enough: (2 + r() * 10) / DEG,
  };
}

/** Which keys the driver holds. With `c.analog` set it is a stick thrown to its stops. */
export class Drifter {
  readonly c: Controls = keys();
  private readonly seen: number[] = [];
  private t = 0;
  private catching = 0;
  constructor(
    private readonly habit: Habit,
    /** The way the bend goes. */
    private readonly turn: 1 | -1,
  ) {}

  /** `road`: the key that would follow the road, used when there is no slide to catch. `quick`: too fast for it. */
  press(sim: VehicleSim, road: number, quick = false, wide = road === this.turn): Controls {
    const { c, habit } = this;
    this.seen.push(slideAngle(sim));
    const slide = this.seen[Math.max(0, this.seen.length - 1 - Math.round(habit.late / DT))]!;
    c.throttle = quick && this.catching === 0 && this.t > habit.wait + habit.pull + 0.2 ? 0 : 1;
    c.handbrake = this.t > habit.wait && this.t < habit.wait + habit.pull ? 1 : 0;
    // The car moves to the right of its nose: the opposite key is the right one.
    if (this.catching === 0 && Math.abs(slide) > habit.see) this.catching = Math.sign(slide);
    // In a bend he lets go sooner: when he sees that the car runs wide.
    const enough = wide ? Math.max(habit.enough, habit.see) : habit.enough;
    if (this.catching !== 0 && slide * this.catching < enough) this.catching = 0;
    c.steer = this.catching !== 0 ? this.catching : this.t < habit.wait + habit.pull + 0.2 ? this.turn : road;
    this.t += DT;
    return c;
  }
}

export interface Outcome {
  /** Largest slide, degrees. */
  slide: number;
  /** The car went round: more than 80 degrees. */
  spun: boolean;
  /** Seconds over 12 degrees. */
  sideways: number;
  hit: boolean;
  /** Where it ended: metres along the course, and to the right of the middle. */
  s: number;
  d: number;
}

/** On an open pad: with no slide to catch, short presses of the turning key start the next one. */
export function onPad(mode: Partial<Assists>, kmh: number, seed: number, opts: SimOptions = {}, stick = false): Outcome {
  const r = random(seed * 131 + kmh);
  const sim = createVehicleSim(straight({ grip: DAMP }), { ...opts, assists: mode });
  sim.reset({ s: 0, d: 0, speed: kmh / 3.6 });
  const turn = r() < 0.5 ? 1 : -1;
  const driver = new Drifter(habitOf(r), turn);
  driver.c.analog = stick;
  return watch(sim, 6, (i) => driver.press(sim, i % 60 < 24 ? turn : 0, false, false));
}

const target: Vec3 = [0, 0, 0];

/** Into a bend of a real map from half a second ahead of it, until 15 metres behind it. */
export function inBend(
  track: Track,
  bend: { start: number; end: number; side: 1 | -1 },
  mode: Partial<Assists>,
  speed: number,
  seed: number,
  opts: SimOptions = {},
  stick = false,
): Outcome {
  const r = random(seed * 977 + Math.round(bend.start));
  const sim = createVehicleSim(track, { ...opts, assists: mode });
  const wrap = (s: number) => ((s % track.length) + track.length) % track.length;
  const from = bend.start - 0.5 * speed;
  sim.reset({ s: wrap(from), d: -bend.side * 1.5, speed });
  const driver = new Drifter(habitOf(r), bend.side);
  driver.c.analog = stick;
  let gone = 0;
  let last = sim.state.s;
  let road = 0;
  return watch(sim, 14, (i) => {
    const v = sim.state;
    let ds = v.s - last;
    if (ds < -track.length / 2) ds += track.length;
    else if (ds > track.length / 2) ds -= track.length;
    last = v.s;
    gone += ds;
    if (gone > bend.end - from + 15) return null;
    // Follows the middle of the road with taps of a tenth of a second.
    if (i % 12 === 0) {
      const pace = Math.max(3, Math.hypot(v.velocity[0], v.velocity[2]));
      track.toWorld(wrap(v.s + 5 + 0.5 * pace), 0, target);
      const dx = target[0] - v.position[0];
      const dz = target[2] - v.position[2];
      const far = Math.hypot(dx, dz);
      const side = (v.velocity[0] * dz - v.velocity[2] * dx) / (pace * far);
      const more = ((2 * side) / far) * pace - yawRate(sim);
      road = more > 0.08 ? 1 : more < -0.08 ? -1 : 0;
    }
    return driver.press(sim, road, Math.hypot(v.velocity[0], v.velocity[2]) > speed);
  });
}

function watch(sim: VehicleSim, seconds: number, press: (step: number) => Controls | null): Outcome {
  const out: Outcome = { slide: 0, spun: false, sideways: 0, hit: false, s: 0, d: 0 };
  const events: SimEvent[] = [];
  for (let i = 0; i < seconds / DT; i++) {
    const c = press(i);
    if (!c) break;
    sim.step(c);
    events.length = 0;
    sim.drainEvents(events);
    // Against a wall it is no longer a matter of driving.
    if (events.some((e) => e.type === 'impact')) {
      out.hit = true;
      break;
    }
    const slide = Math.abs(slideAngle(sim)) * DEG;
    out.slide = Math.max(out.slide, slide);
    if (slide > 12) out.sideways += DT;
    if (slide > 80) {
      out.spun = true;
      break;
    }
  }
  out.s = sim.state.s;
  out.d = sim.state.d;
  return out;
}
