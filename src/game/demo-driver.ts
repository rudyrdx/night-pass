/**
 * Drives the demo lap: sideways through the bends, straight and fast between them.
 *
 * The game does not run this. `tools/demo-driver/make.ts` drives thousands of tries with it,
 * keeps the best lap and stores its controls in `src/game/demo-laps`, which the game plays back.
 *
 * It uses the same `Controls` a player has, as a stick and analog pedals, with the driving aids
 * off (`DEMO_ASSISTS`). Between bends it follows the smoothest line like the autopilot. In a bend
 * with a slide it works like a drifting driver: the steering holds the angle between nose and
 * path, the throttle holds the path. The slide is started with a pull on the handbrake, a brake
 * tap, a flick the other way first, or a mix; which, where, how fast and how far is the plan.
 */
import { clamp, headingOf, smoothstep } from '../core/math';
import { SIM_DT, type Assists, type Controls, type Track, type Vec3, type VehicleInfo, type VehicleState } from '../core/types';
import { CAR, type CarParams } from '../sim/params';
import { newSurfaceSample, planLine } from './autopilot';
import { mod, newTrackFrame } from './maths';

const G = 9.81;
const RPM = 60 / (2 * Math.PI);
const DEG = Math.PI / 180;

/** Everything that would catch the slide for the driver is off; gears are changed by hand. */
export const DEMO_ASSISTS: Assists = {
  abs: false,
  tractionControl: false,
  stability: false,
  autoShift: false,
  autoClutch: true,
  steeringHelp: 0,
};

/**
 * The car of the demo lap: the player's, with this many times its engine torque, and a clutch that
 * can take it. Nothing else is changed. 1 is the player's car.
 */
export function demoCar(power: number): Partial<CarParams> {
  if (power === 1) return {};
  return { torqueNm: CAR.torqueNm.map((t) => t * power), clutchTorque: CAR.clutchTorque * power };
}

/** A bend of the course, found from its curvature. */
export interface Bend {
  /** Distance along the course where it begins, is tightest, and ends. `end` may exceed the length. */
  start: number;
  apex: number;
  end: number;
  /** Tightest radius, metres. */
  radius: number;
  /** +1 right, -1 left. */
  side: 1 | -1;
  /** Total change of direction, radians. */
  turn: number;
}

/** How one bend is driven. Distances in metres, angles in radians, speeds in m/s. */
export interface SlidePlan {
  /** Where the slide is started, from the bend's start: negative is before it. */
  at: number;
  /** Speed there. */
  speed: number;
  /** Angle between nose and path that is held. */
  angle: number;
  /** Distance over which it is built up. */
  ramp: number;
  /** Where it is wound up again, from the bend's end, and over which distance. */
  out: number;
  fall: number;
  /** Seconds on the handbrake, 0 = not used. */
  hand: number;
  /** Brake pedal kept on while turning in, 0..1. */
  tap: number;
  /** Angle the other way just before, 0 = no flick. */
  flick: number;
  /** Throttle that carries the slide. */
  power: number;
  gear: number;
  /** Line moved towards the inside in the middle of the bend, metres. */
  inside: number;
  /** Only slow down for it: how it is driven is not known yet. */
  idle?: boolean;
}

export interface DemoPlan {
  bends: Bend[];
  /** One per bend; null: driven without a slide. */
  slides: (SlidePlan | null)[];
  /** Share of the grip used where there is no slide. */
  pace: number;
  /**
   * Where the lap begins and ends: the car comes round to it straight, in the middle, in this gear
   * and, unless `free`, at this speed.
   */
  seam: { s: number; speed: number; gear: number; free?: boolean };
}

export function findBends(track: Track, minCurvature = 1 / 260): Bend[] {
  const n = Math.floor(track.length);
  const f = newTrackFrame();
  const k = new Float64Array(n);
  for (let i = 0; i < n; i++) k[i] = track.frameAt(i, f).curvature;
  const bends: Bend[] = [];
  // Start on a straight, so that no bend is cut in two.
  let first = 0;
  while (Math.abs(k[first]!) > minCurvature / 2) first++;
  for (let i = first; i < first + n; i++) {
    if (Math.abs(k[mod(i, n)]!) < minCurvature) continue;
    const side = k[mod(i, n)]! > 0 ? 1 : -1;
    let end = i;
    let apex = i;
    let turn = 0;
    while (k[mod(end, n)]! * side >= minCurvature / 2) {
      if (Math.abs(k[mod(end, n)]!) > Math.abs(k[mod(apex, n)]!) + 1e-6) apex = end;
      turn += Math.abs(k[mod(end, n)]!);
      end++;
    }
    let start = i;
    while (k[mod(start - 1, n)]! * side >= minCurvature / 2) start--;
    const radius = 1 / Math.abs(k[mod(apex, n)]!);
    // The middle of the part that is about as tight as it gets.
    let from = -1;
    let to = -1;
    for (let j = start; j < end; j++) {
      if (Math.abs(k[mod(j, n)]!) < 0.9 / radius) continue;
      if (from < 0) from = j;
      to = j;
    }
    bends.push({ start, apex: (from + to) / 2, end, radius, side, turn });
    i = end;
  }
  return bends;
}

/** Slip over peak slip at which a front tyre gives this share of its grip: the sim's curve turned round. */
const slipFor = (() => {
  const b = CAR.stiffnessFront / CAR.shapeLat;
  const peak = Math.tan(Math.PI / (2 * CAR.shapeLat));
  const e = (b - peak) / (b - Math.atan(b));
  const at = (m: number) => Math.sin(CAR.shapeLat * Math.atan(b * m - e * (b * m - Math.atan(b * m))));
  const table = new Float64Array(101);
  for (let i = 0, m = 0; i <= 100; i++) {
    while (m < 1 && at(m) < i / 100) m += 0.001;
    table[i] = m;
  }
  return (share: number): number => {
    const x = clamp(Math.abs(share), 0, 0.999) * 100;
    const i = Math.floor(x);
    return Math.sign(share) * (table[i]! + (table[i + 1]! - table[i]!) * (x - i));
  };
})();

function torqueAt(car: CarParams, rpm: number): number {
  const { torqueRpm: x, torqueNm: y } = car;
  let i = 0;
  while (i < x.length - 2 && rpm > x[i + 1]!) i++;
  return y[i]! + (y[i + 1]! - y[i]!) * clamp((rpm - x[i]!) / (x[i + 1]! - x[i]!), 0, 1);
}

/** Lines and limits of a course that do not depend on the plan. */
export class DemoCourse {
  readonly car: CarParams;
  readonly n: number;
  readonly step: number;
  readonly bends: Bend[];
  /** Per metre or so: the smoothest line, the road's grip there and its slope. */
  readonly offset: Float64Array;
  readonly grip: Float64Array;
  readonly grade: Float64Array;
  /** Curvature of the centreline and the free half width. */
  readonly curvature: Float64Array;

  constructor(
    readonly track: Track,
    readonly info: VehicleInfo,
    /** Changes to the standard car, as given to the simulation. */
    change: Partial<CarParams> = {},
  ) {
    this.car = { ...CAR, ...change };
    this.n = Math.round(track.length);
    this.step = track.length / this.n;
    this.bends = findBends(track);
    const line = planLine(track, info, 0.85);
    const raw = new Float64Array(this.n);
    this.grip = new Float64Array(this.n);
    this.grade = new Float64Array(this.n);
    this.curvature = new Float64Array(this.n);
    const f = newTrackFrame();
    const p: Vec3 = [0, 0, 0];
    const surface = newSurfaceSample();
    // A car that slides points its nose at the inside of the bend: its middle has to stay out of there.
    const bendAt = new Float64Array(this.n);
    for (const { start, end, side } of this.bends) {
      for (let s = start - 12; s < end + 12; s++) bendAt[mod(Math.round(s / this.step), this.n)] = side;
    }
    for (let i = 0; i < this.n; i++) {
      const s = i * this.step;
      const at = s / line.step;
      const j = Math.floor(at);
      const a = line.offset[mod(j, line.count)]!;
      raw[i] = 0.85 * (a + (line.offset[mod(j + 1, line.count)]! - a) * (at - j));
      if (raw[i]! * bendAt[i]! > 0) raw[i]! *= 0.25;
      track.frameAt(s, f);
      this.grade[i] = f.grade;
      this.curvature[i] = f.curvature;
      let grip = Infinity;
      for (const side of [-0.7, 0.7]) {
        track.toWorld(s, raw[i]! + side, p);
        grip = Math.min(grip, track.sampleSurface(p[0], p[2], surface, s).grip);
      }
      this.grip[i] = grip;
    }
    this.offset = blur(raw, 9);
    this.grip = blur(this.grip, 4);
  }
}

function blur(v: Float64Array, reach: number): Float64Array {
  const n = v.length;
  return v.map((_, i) => {
    let sum = 0;
    let weight = 0;
    for (let j = -reach; j <= reach; j++) {
      const w = 1 - Math.abs(j) / (reach + 1);
      sum += w * v[mod(i + j, n)]!;
      weight += w;
    }
    return sum / weight;
  });
}

/** Slowing down before a bend, m/s² on the level. The aids are off: harder and a front wheel locks. */
const DECEL = 4.7;
/** Full brake pedal, m/s², if nothing locks. */
const FULL_BRAKE = 12.9;
/** Quickest the road wheels are turned, rad/s: about two turns of the steering wheel a second. */
const HANDS = 0.9;
/** The controls change every second step, 60 times a second. */
const HOLD = 2;

export class DemoDriver {
  /** Line for this plan, metres right of the centreline, and its slope and curvature. */
  readonly offset: Float64Array;
  private readonly slope: Float64Array;
  private readonly bendOf: Float64Array;
  /** Fastest speed worth driving at each point outside the slides. */
  readonly speed: Float64Array;

  private readonly frame = newTrackFrame();
  private readonly surface = newSurfaceSample();
  /** Everything the driver remembers from one step to the next: numbers only, so it can be copied. */
  readonly memory = {
    tick: 0,
    /** Road-wheel angle asked for, and the stick position that gives it. */
    angle: 0,
    steer: 0,
    /** The lap begins in the middle of a straight at full throttle. */
    throttle: 1,
    brake: 0,
    hand: 0,
    /** 0 holding the line .. 1 holding a slide. */
    sliding: 0,
    course: NaN,
    courseRate: 0,
    /** Share of the front tyres' grip that is wanted: + to turn the nose into the bend, - to stop the tail. */
    nose: 0.5,
    /** Seconds the handbrake is still held, and the bend it was pulled for. */
    handLeft: 0,
    handled: -1,
    sinceShift: 9,
    wantShift: 0,
  };

  constructor(
    private readonly course: DemoCourse,
    private readonly plan: DemoPlan,
  ) {
    const { n, step, bends, curvature, grip, grade } = course;
    this.offset = course.offset.map((d, i) => d * smoothstep(15, 100, Math.abs(this.past(i * step, plan.seam.s))));
    plan.slides.forEach((slide, b) => {
      if (!slide || slide.inside === 0) return;
      const { start, end, side } = bends[b]!;
      const reach = Math.max(12, (end - start) / 2 + 6);
      const middle = (start + end) / 2;
      for (let s = Math.ceil(middle - reach); s < middle + reach; s++) {
        const w = Math.cos((Math.PI / 2) * ((s - middle) / reach)) ** 2;
        this.offset[mod(Math.round(s / step), n)]! += side * slide.inside * w;
      }
    });
    this.slope = new Float64Array(n);
    this.bendOf = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      this.slope[i] = (this.offset[mod(i + 2, n)]! - this.offset[mod(i - 2, n)]!) / (4 * step);
    }
    for (let i = 0; i < n; i++) {
      const k = curvature[i]!;
      this.bendOf[i] =
        k / (1 - k * this.offset[i]!) + (this.slope[mod(i + 2, n)]! - this.slope[mod(i - 2, n)]!) / (4 * step);
    }
    const speed = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const k = Math.abs(this.bendOf[i]!);
      speed[i] = Math.min(60, Math.sqrt((plan.pace * 0.92 * grip[i]! * G) / Math.max(k, 1e-5)));
    }
    plan.slides.forEach((slide, b) => {
      if (!slide) return;
      const { start, end } = bends[b]!;
      const from = Math.round((start + slide.at) / step);
      const to = Math.round((end + slide.out + slide.fall) / step);
      for (let i = from; i <= to; i++) speed[mod(i, n)] = 60;
      speed[mod(from, n)] = slide.speed;
    });
    for (let i = 2 * n; i-- > 0; ) {
      const next = speed[mod(i + 1, n)]!;
      const slow = Math.max(1, DECEL * Math.min(1, grip[mod(i, n)]! / 0.72) + G * grade[mod(i, n)]!);
      speed[mod(i, n)] = Math.min(speed[mod(i, n)]!, Math.sqrt(next * next + 2 * slow * step));
    }
    this.speed = speed;
  }

  private at(values: Float64Array, s: number): number {
    const p = s / this.course.step;
    const i = Math.floor(p);
    const a = values[mod(i, values.length)]!;
    return a + (values[mod(i + 1, values.length)]! - a) * (p - i);
  }

  /** How far `s` is past a point, by the shorter way round the course: negative is before it. */
  private past(s: number, point: number): number {
    const { length } = this.course.track;
    return mod(s - point + length / 2, length) - length / 2;
  }

  /** The same from the start of a bend, counted from its middle so that long bends work too. */
  private from(s: number, bend: Bend): number {
    const middle = (bend.end - bend.start) / 2;
    return this.past(s, bend.start + middle) + middle;
  }

  /** Call once per simulation step, with the state the last one ended in. */
  drive(v: VehicleState, out: Controls): Controls {
    const m = this.memory;
    out.shiftUp = out.shiftDown = false;
    out.analog = true;
    m.sinceShift += SIM_DT;
    if (m.tick++ % HOLD === 0) this.decide(v, HOLD * SIM_DT);
    out.steer = m.steer;
    out.throttle = round(m.throttle);
    out.brake = round(m.brake);
    out.handbrake = m.hand;
    if (m.wantShift !== 0) {
      if (m.wantShift > 0) out.shiftUp = true;
      else out.shiftDown = true;
      m.wantShift = 0;
      m.sinceShift = 0;
    }
    return out;
  }

  private decide(v: VehicleState, dt: number): void {
    const m = this.memory;
    const { track, bends, car } = this.course;
    const { slides } = this.plan;
    const { s } = v;
    const f = track.frameAt(s, this.frame);
    const [vx, , vz] = v.velocity;
    const pace = Math.hypot(vx, vz);
    const road = Math.atan2(f.tangent[0], -f.tangent[2]);
    const nose = -headingOf(v.orientation);
    const course = pace > 1 ? Math.atan2(vx, -vz) : nose;
    /** Angle of travel seen from the nose, + = the car moves to the right of where it points. */
    const drift = wrap(course - nose);
    const yaw = -v.angularVelocity[1];
    if (!Number.isNaN(m.course)) {
      m.courseRate += (wrap(course - m.course) / dt - m.courseRate) * Math.min(1, dt / 0.05);
    }
    m.course = course;

    // --- which slide, and how far into it
    let wanted = 0;
    let active = -1;
    let depth = 0;
    let into = 0;
    for (let b = 0; b < bends.length; b++) {
      const slide = slides[b];
      if (!slide || slide.idle) continue;
      const bend = bends[b]!;
      const x = this.from(s, bend) - slide.at;
      const last = bend.end - bend.start + slide.out - slide.at;
      const before = 0.55 * slide.speed;
      if (x < -before || x > last + slide.fall) continue;
      if (x < 0) {
        if (slide.flick > 0) {
          wanted += bend.side * slide.flick * Math.sin((Math.PI * (x + before)) / before);
          if (active < 0) depth = Math.max(depth, 0.5);
        }
        continue;
      }
      const rise = smoothstep(0, slide.ramp, x);
      const hold = 1 - smoothstep(last, last + slide.fall, x);
      wanted -= bend.side * slide.angle * Math.max(0.25, rise) * hold;
      active = b;
      depth = hold;
      into = x;
      if (m.handled !== b) {
        m.handled = b;
        m.handLeft = slide.hand;
      }
    }

    // --- where the line wants to go
    const slope = this.at(this.slope, s) / (1 - f.curvature * v.d);
    const error = v.d - this.at(this.offset, s);
    const aside = wrap(course - road) - Math.atan(slope);
    const reach = Math.max(7, 0.65 * pace);
    const bendWanted =
      this.at(this.bendOf, s + 0.1 * pace) - clamp(error, -3, 3) / (reach * reach) - (1.8 * Math.sin(aside)) / reach;

    // --- hands
    const { cgToFront: a, cgToRear: b, inertiaYaw } = car;
    const wheelbase = a + b;
    const forward = Math.max(v.speed, 4);
    const side = v.localVelocity[0];
    const front = Math.atan2(side + a * yaw, forward);
    const rear = Math.atan2(side - b * yaw, forward);
    const w = v.wheels;
    let grip = 0;
    let hold = 0;
    for (let i = 0; i < 4; i++) {
      const g = track.sampleSurface(w[i]!.contact[0], w[i]!.contact[2], this.surface, s).grip;
      if (i < 2) {
        grip += g / 2;
        hold += g * w[i]!.load * clamp(1 - car.loadSensitivity * (w[i]!.load / car.refLoad - 1), 0.75, 1.15) * car.muY;
      }
    }
    const peak = car.peakSlipAngle * (car.peakSlipFloor + (1 - car.peakSlipFloor) * Math.min(grip, 1.1));

    const line = Math.atan(wheelbase * bendWanted) + 0.0016 * pace * pace * bendWanted + 0.12 * (pace * bendWanted - yaw);
    const careful = clamp(line, front - 0.95 * peak, front + 0.95 * peak);

    const inSlide = (depth > 0.02 && (active >= 0 || wanted !== 0)) || Math.abs(drift) > 6 * DEG;
    m.sliding = clamp(m.sliding + (inSlide ? dt / 0.12 : -dt / 0.3), 0, 1);
    let want = careful;
    m.nose = 0.5;
    if (m.sliding > 0) {
      const bend = active >= 0 ? bends[active]! : null;
      if (bend) {
        // Too wide: a little more angle turns the thrust inwards.
        const wide = -bend.side * (error + 0.4 * pace * Math.sin(aside));
        wanted -= bend.side * clamp(0.05 * wide, -0.1, 0.1) * depth;
      }
      // Turn as the path turns, and close the gap to the wanted angle on top of that.
      const rate = m.courseRate + 2.6 * clamp(drift - wanted, -0.5, 0.5);
      const spin = 5.5 * (rate - yaw);
      const need =
        (inertiaYaw * spin + b * (w[2].fy + w[3].fy) - (w[2].fx - w[3].fx) * car.trackRear * 0.5) /
        (a * Math.cos(m.angle));
      if (bend) m.nose = clamp((bend.side * need) / Math.max(hold, 500), -3, 3);
      const slide = front + peak * slipFor(need / Math.max(hold, 500));
      want = careful + (slide - careful) * m.sliding;
    }
    want = clamp(want, -car.maxRoadAngle, car.maxRoadAngle);
    const quick = HANDS * dt * (1 + 0.3 * m.sliding);
    m.angle += clamp((want - m.angle) * Math.min(1, dt / 0.035), -quick, quick);

    // --- feet
    const rpm = v.engine.rpm;
    const slide = active >= 0 ? slides[active]! : null;
    const target = this.at(this.speed, s + 0.1 * pace);
    const ahead = this.at(this.speed, s + 0.1 * pace + 3);
    let throttle: number;
    let brake = 0;
    m.hand = 0;
    if (slide) {
      const bend = bends[active]!;
      const angle = -bend.side * drift;
      const wide = -bend.side * (error + 0.45 * pace * Math.sin(aside));
      // Sideways, all four tyres slide and the pull towards the inside hardly depends on the pedals.
      // They set the speed, and the speed sets how tight the path is.
      const right = Math.sqrt((0.62 * grip * G) / Math.max(bendWanted * bend.side, 1 / 260));
      throttle = slide.power + 0.13 * clamp(right - pace, -6, 6) + 0.9 * (slide.angle * depth - angle);
      // Hands and feet together: when the front tyres are nearly spent turning the nose in, spin the
      // rear ones up; when they are needed to stop the tail, give the rear ones their grip back.
      throttle += 0.8 * (clamp(m.nose, -1.2, 1.4) - 0.5);
      // Coming out: feed in what the tyres take while the car straightens.
      throttle += (1 - depth) * (1 - slide.power) * clamp(1.3 - angle / 0.35, 0, 1);
      throttle *= clamp(1 - (angle - slide.angle - 0.14) / 0.2, 0, 1);
      if (into < slide.ramp) {
        const early = 1 - into / slide.ramp;
        brake = slide.tap * smoothstep(0, 0.6, early);
        if (slide.tap > 0.03) throttle *= 1 - smoothstep(0, 0.5, early);
      }
      if (wide > 1.4) brake = Math.max(brake, clamp(0.16 * (wide - 1.4), 0, 0.3));
      // The next bend may be close.
      const over = pace - target;
      if (over > 0 && depth < 1) {
        throttle *= clamp(1 - 0.6 * over, 0, 1);
        brake = Math.max(brake, clamp(0.09 * over, 0, 0.4) * (1 - depth));
      }
      if (m.handLeft > 0) {
        m.hand = 1;
        m.handLeft -= dt;
        brake = 0;
        throttle = m.handLeft < 0.18 ? 0.7 : 0;
      }
      throttle = clamp(throttle, 0, 1);
    } else {
      const over = pace - target;
      const slowing = (target * target - ahead * ahead) / 6;
      throttle = clamp(0.5 - 0.7 * over, 0, 1);
      if (slowing > 1.5 && over > -0.6) {
        throttle = 0;
        brake = clamp((slowing - 0.4) / FULL_BRAKE + 0.07 * over, 0, 0.55);
      } else if (over > 0.8) brake = clamp(0.06 * over, 0, 0.3);
      // No more drive than the rear tyres have left over from cornering.
      const holdRear = Math.max(500, (hold * (w[2].load + w[3].load)) / Math.max(1, w[0].load + w[1].load));
      const used = Math.min(0.98, Math.abs(w[2].fy + w[3].fy) / holdRear);
      const ratio = car.gearRatios[Math.max(0, v.gear - 1)]! * car.finalDrive * car.driveEfficiency;
      /** Throttle for this force at the road, newtons. */
      const pedal = (force: number) => {
        const drag = car.frictionBase + car.frictionPerRpm * rpm;
        return ((force * car.wheelRadius) / ratio + drag) / (torqueAt(car, rpm) + drag);
      };
      throttle = Math.min(throttle, Math.max(0.12, pedal(holdRear * Math.sqrt(1 - used * used) * 1.02)));
      // Over the last stretch of the lap, reach the speed the next one starts at.
      const togo = -this.past(s, this.plan.seam.s);
      if (togo > 0 && togo < 110 && !this.plan.seam.free) {
        const gain = (this.plan.seam.speed ** 2 - pace * pace) / (2 * Math.max(togo, 8));
        const air = 0.5 * car.airDensity * car.dragArea * pace * pace;
        throttle = clamp(pedal(car.mass * (gain + G * (f.grade + 0.013)) + air), 0, 1);
        brake = 0;
      }
    }
    const wheel = Math.max(w[2].angularVelocity, w[3].angularVelocity) * car.wheelRadius;
    const spin = wheel / Math.max(4, v.speed) - 1;
    // Held at 35 degrees, a slide needs the rear wheels to turn at nearly twice the speed of the road.
    if (m.hand === 0) throttle *= slide ? clamp(1 - 1.5 * (spin - 1.6), 0.2, 1) : clamp(1 - 2.2 * (spin - 0.12), 0.1, 1);
    // A wheel about to lock does not steer.
    const lock = Math.max(-w[0].slipRatio, -w[1].slipRatio, -0.8 * w[2].slipRatio, -0.8 * w[3].slipRatio);
    if (m.hand === 0) brake *= clamp(1 - 9 * (lock - 0.055), 0.25, 1);
    m.throttle += clamp(throttle - m.throttle, -9 * dt, 5 * dt);
    m.brake += clamp(brake - m.brake, -6 * dt, 4 * dt);
    if (m.throttle < 0.004) m.throttle = 0;
    if (m.brake < 0.004) m.brake = 0;

    // --- gears
    if (!v.shifting && m.sinceShift > 0.35 && m.hand === 0) {
      const next = this.nextGear(s, pace);
      const ratio = (g: number) => car.gearRatios[g - 1]! * car.finalDrive;
      const road = (g: number) => (pace / car.wheelRadius) * RPM * ratio(g);
      const seam = this.past(s, this.plan.seam.s);
      if (next !== null && v.gear > next && road(v.gear - 1) < 6250 && !(slide && depth > 0.3)) m.wantShift = -1;
      else if (
        v.gear < car.gearRatios.length &&
        next === null &&
        (slide ? road(v.gear) > 6350 : (rpm > 6150 && Math.abs(drift) < 9 * DEG) || (seam > -110 && seam < 0 && v.gear < this.plan.seam.gear))
      ) {
        m.wantShift = 1;
      }
    }

    // --- as a stick position: the sim limits the stick to a share of what is useful at this speed
    const fast = clamp((Math.abs(v.speed) - 11) / 20, 0, 1);
    const tight = (wheelbase * 0.9 * grip * G) / Math.max(v.speed * v.speed, 1);
    const base = Math.min(car.maxRoadAngle, tight + peak * (car.steerPeak + (car.steerPeakFast - car.steerPeak) * fast));
    const way = m.angle < 0 ? -1 : 1;
    const against = rear * way > 0 ? front * way + peak * car.steerPeak : 0;
    const limit = clamp(Math.max(base, against), 0.01, car.maxRoadAngle);
    m.steer = round(clamp(m.angle / limit, -1, 1));
    m.angle = clamp(m.angle, -limit, limit);
  }

  /** The gear of the coming slide once the car is slowing for it, or of the present one. */
  private nextGear(s: number, pace: number): number | null {
    const { bends } = this.course;
    for (let b = 0; b < bends.length; b++) {
      const slide = this.plan.slides[b];
      if (!slide) continue;
      const bend = bends[b]!;
      const x = this.from(s, bend) - slide.at;
      if (x > -Math.max(12, 0.9 * pace) && x < bend.end - bend.start + slide.out - slide.at) return slide.gear;
      if (x < 0 && x > -90 && pace > this.at(this.speed, s + 0.4 * pace) + 0.5) return slide.gear;
    }
    return null;
  }
}

/** Coarse enough to store in little space, finer than a hand on the wheel. */
const round = (v: number): number => Math.round(v * 256) / 256 + 0;

const wrap = (a: number): number => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
