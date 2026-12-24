import type { CarParams } from './params.ts';
import type { VehicleTransfer } from './checkpoint.ts';

const RPM = 60 / (2 * Math.PI);
/** Torque table spacing, rpm. */
const TABLE_STEP = 100;

/** Automatic: after a shift key the gear is the driver's for this long, seconds. */
const KEY_HOLD = 3;
/** Manual: full throttle for this long without moving, and the car is put into first. */
const STUCK = 1.5;

/** The automatic of the Arcade car. Engine speeds in rpm. */
const ARCADE = {
  /** A slide: the nose this far off the path, radians. */
  slide: 0.16,
  /** It counts for this long after that, so that swinging from one side to the other is one slide. */
  after: 0.5,
  /** Up from here with the throttle barely open; at full throttle from `autoUpRpm`. */
  upLight: 5600,
  /** Down when the engine turns slower than `weak`, has less than `pull` newtons for the wheels and would turn no faster than `room` in the lower gear. */
  weak: 4000,
  pull: 3000,
  room: 5000,
  /** Down in any case. First gear is short, so second goes lower before. */
  labour: 2600,
  labourSecond: 1700,
};

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Engine, automatic clutch, gearbox and limited-slip differential.
 * `control` runs once per 120 Hz step, `substep` at 480 Hz.
 */
export class Drivetrain {
  // engine
  omega = 0;
  torque = 0;
  throttle = 0;
  load = 0;
  limiter = false;
  /** Angular acceleration of the crank, for the body's rocking reaction. */
  crankAccel = 0;

  // gearbox
  gear = 1;
  shifting = false;
  /** 0..1 as reported to other modules. */
  clutch = 0;

  // rear wheel speeds, read and written by the vehicle
  omegaL = 0;
  omegaR = 0;

  private readonly p: CarParams;
  /** Full-throttle torque of the standard engine, and of this one. */
  private readonly standard: Float64Array;
  private readonly wot: Float64Array;
  /** Engine power against the standard car's. */
  private power = 1;
  private target = 1;
  private shiftT = 0;
  private shiftLen = 0.3;
  private shiftFrom = 1;
  private engage = 1;
  private lock = 0;
  private sinceShift = 10;
  /** Automatic: seconds for which a gear picked with a shift key is still left alone. */
  private hold = 0;
  /** Manual: reverse was picked with the shift key, so it drives like any other gear. */
  private picked = false;
  /** Seconds at full throttle without moving, and since the last slide. */
  private stuck = 0;
  private sinceSlide = 9;
  private wasMoving = false;
  /** Throttle as the automatic sees it: follows a lift only slowly. */
  private eased = 1;
  private pendingDown = 0;
  /** Set for one control step when a shift starts. */
  shiftStarted = false;
  shiftEventFrom = 0;
  shiftEventTo = 0;

  constructor(p: CarParams) {
    this.p = p;
    const n = Math.ceil(p.torqueRpm[p.torqueRpm.length - 1]! / TABLE_STEP) + 1;
    this.standard = new Float64Array(n);
    let k = 0;
    for (let i = 0; i < n; i++) {
      const rpm = i * TABLE_STEP;
      while (k < p.torqueRpm.length - 2 && rpm > p.torqueRpm[k + 1]!) k++;
      const x0 = p.torqueRpm[k]!;
      const x1 = p.torqueRpm[k + 1]!;
      const f = clamp((rpm - x0) / (x1 - x0), 0, 1);
      this.standard[i] = p.torqueNm[k]! + (p.torqueNm[k + 1]! - p.torqueNm[k]!) * f;
    }
    this.wot = this.standard.slice();
  }

  /** Times the standard torque at every speed. The clutch grows with it, or it would only slip. */
  setPower(times: number): void {
    this.power = times;
    for (let i = 0; i < this.wot.length; i++) this.wot[i] = this.standard[i]! * times;
  }

  checkpoint(io: VehicleTransfer): void {
    io.drive(this, k => this[k]);
    if (io.restoring) this.setPower(this.power);
  }

  get rpm(): number {
    return this.omega * RPM;
  }

  /** Overall ratio engine : wheel. Negative in reverse, 0 in neutral. */
  ratio(gear: number): number {
    if (gear > 0) return this.p.gearRatios[gear - 1]! * this.p.finalDrive;
    if (gear < 0) return -this.p.reverseRatio * this.p.finalDrive;
    return 0;
  }

  wotTorque(rpm: number): number {
    const x = clamp(rpm / TABLE_STEP, 0, this.wot.length - 1.001);
    const i = x | 0;
    const a = this.wot[i]!;
    return a + (this.wot[i + 1]! - a) * (x - i);
  }

  /** Throttle that puts `force` newtons through the rear wheels in this gear. */
  throttleFor(force: number): number {
    const p = this.p;
    const g = Math.abs(this.ratio(this.gear));
    if (g === 0) return 1;
    const rpm = this.rpm;
    const fric = p.frictionBase + p.frictionPerRpm * rpm;
    return ((force * p.wheelRadius) / (g * p.driveEfficiency) + fric) / (this.wotTorque(rpm) + fric);
  }

  /**
   * What the engine would push the car with at this road speed at full throttle if no wheel were spinning, newtons.
   * `best`: in the gear that suits it best, which is what an automatic would have; otherwise in the one that is in.
   */
  pull(speed: number, best: boolean): number {
    const p = this.p;
    let most = 0;
    for (let gear = best ? 1 : this.gear; gear <= (best ? p.gearRatios.length : this.gear); gear++) {
      const g = this.ratio(gear);
      const rpm = Math.max(1500, (speed / p.wheelRadius) * g * RPM);
      if (g <= 0 || rpm > p.limiterRpm) continue;
      most = Math.max(most, (this.wotTorque(rpm) * g * p.driveEfficiency) / p.wheelRadius);
    }
    return most;
  }

  reset(speed: number): void {
    const p = this.p;
    const w = speed / p.wheelRadius;
    let gear = 1;
    if (speed > 0) {
      while (gear < p.gearRatios.length && w * this.ratio(gear) * RPM > 0.8 * p.limiterRpm) gear++;
    }
    this.gear = this.target = this.shiftFrom = gear;
    this.omega = Math.max(p.idleRpm / RPM, w * this.ratio(gear));
    this.omegaL = this.omegaR = w;
    this.torque = this.throttle = this.load = this.crankAccel = 0;
    this.limiter = this.shifting = this.shiftStarted = false;
    this.shiftT = 0;
    this.engage = 1;
    this.lock = w * this.ratio(gear) * RPM > p.idleRpm + 300 ? 1 : 0;
    this.clutch = this.lock;
    this.sinceShift = 10;
    this.picked = this.wasMoving = false;
    this.eased = 1;
    this.pendingDown = this.hold = this.stuck = 0;
    this.sinceSlide = 9;
  }

  private begin(to: number): void {
    if (to === this.gear || this.shifting) return;
    this.shiftFrom = this.gear;
    this.target = to;
    this.shifting = true;
    this.shiftT = 0;
    this.shiftLen = this.p.shiftTime;
    this.sinceShift = 0;
    this.shiftStarted = true;
    this.shiftEventFrom = this.gear;
    this.shiftEventTo = to;
  }

  /** Reverse reached with the brake pedal: brake drives backwards, throttle slows down and goes back to first. */
  get pedalsSwapped(): boolean {
    return this.gear < 0 && !this.picked;
  }

  /** Engage reverse or first from standstill. */
  selectStandstill(gear: number): void {
    if (this.target !== gear) this.begin(gear);
  }

  /**
   * Decide shifts and clutch for this step.
   * `speed` is the signed forward speed of the car. `slide`: Arcade only, the
   * angle between nose and path in radians; null for the Realistic car.
   */
  control(
    dt: number,
    speed: number,
    throttle: number,
    handbrake: number,
    up: boolean,
    down: boolean,
    auto: boolean,
    steering: boolean,
    ground: number,
    sliding: boolean,
    slide: number | null = null,
  ): void {
    const p = this.p;
    const top = p.gearRatios.length;
    this.shiftStarted = false;
    this.sinceShift += dt;
    if (this.pendingDown > 0) this.pendingDown -= dt;
    // Revs the engine would turn at this road speed, whatever the wheels are doing.
    // A car sliding sideways is not standing still: judge by its speed over the ground.
    const moving = Math.max(Math.abs(speed), ground);
    const wheelRpm = (moving / p.wheelRadius) * RPM;

    if (slide !== null) this.sinceSlide = Math.abs(slide) > ARCADE.slide ? 0 : this.sinceSlide + dt;
    const inSlide = slide !== null && this.sinceSlide < ARCADE.after;
    if (auto) this.picked = false;
    // In a slide the automatic waits until it is over before it takes back a gear picked by hand.
    if (this.hold > 0 && !inSlide) this.hold -= dt;

    // Shift keys always win. A downshift that would over-rev waits a moment
    // for the revs to fall and is refused if they do not.
    if (up) {
      this.pendingDown = 0;
      if (this.gear <= 0) {
        if (moving < 1.5 || !auto) this.begin(1);
      } else if (this.target < top) {
        this.finishShift();
        this.begin(this.target + 1);
      }
    }
    if (down) this.pendingDown = 0.4;
    if (this.pendingDown > 0 && (!this.shifting || this.shiftT > this.shiftLen * 0.5)) {
      if (this.target > 1) {
        if (wheelRpm * this.ratio(this.target - 1) < p.limiterRpm - 100) {
          this.finishShift();
          this.begin(this.target - 1);
          this.pendingDown = 0;
        }
      } else if (this.target === 1) {
        if (moving < 1.2) {
          this.begin(-1);
          this.picked = !auto;
          this.pendingDown = 0;
        }
      } else {
        this.pendingDown = 0;
      }
    }
    // Only a change that was made counts, not a key that was refused.
    if (this.shiftStarted) this.hold = KEY_HOLD;

    // Lifting off must not change up: the engine braking is what turns the car.
    this.eased = Math.max(throttle, this.eased - dt * 0.6);
    // The automatic knows revs and throttle. It only holds back the kickdown
    // while the wheel is turned: a surprise first or second gear spins the car.
    const free = auto && this.hold <= 0 && !this.shifting && this.gear >= 1 && speed > 0.5;
    if (free && slide !== null) {
      this.arcadeShift(speed, throttle, handbrake, inSlide);
    } else if (free && handbrake < 0.1) {
      const now = wheelRpm * this.ratio(this.gear);
      if (this.sinceShift > 0.5 && this.gear < top && throttle > 0.05) {
        const upAt = 3000 + (p.autoUpRpm - 3000) * this.eased;
        // Revs count even when some of them are wheelspin, or a wet start ends on the limiter.
        if (Math.min(now * 1.2, this.rpm) > upAt) this.begin(this.gear + 1);
      }
      // Never down in a slide, where a lower gear only feeds it.
      if (!this.shifting && this.gear > 1 && this.sinceShift > 0.4 && !sliding) {
        const lower = wheelRpm * this.ratio(this.gear - 1);
        const low = this.gear === 2 ? p.autoDownRpm * 0.65 : p.autoDownRpm;
        if (now < low || (!steering && throttle > 0.85 && now < 3700 && lower < 0.85 * p.limiterRpm && this.gear > 2)) this.begin(this.gear - 1);
      }
    }
    // The automatic comes to rest in first, so nobody is left in fourth at a standstill.
    if (moving > 3) this.wasMoving = true;
    if (this.wasMoving && moving < 1 && !this.shifting && handbrake < 0.1) {
      this.wasMoving = false;
      if (auto && this.gear > 1) {
        this.hold = 0;
        this.begin(1);
      }
    }
    // By hand the gear stays. Only a car that cannot pull away in it, a weak engine
    // in fifth on a hill, gets first gear, or it would stand there for good.
    this.stuck = !auto && this.gear > 1 && throttle > 0.5 && speed < 0.3 && handbrake < 0.1 ? this.stuck + dt : 0;
    if (this.stuck > STUCK) this.begin(1);

    // Shift timeline: open, swap, match revs, close.
    if (this.shifting) {
      this.shiftT += dt;
      const f = this.shiftT / this.shiftLen;
      if (f >= 0.3 && this.gear !== this.target) this.gear = this.target;
      this.engage = f < 0.3 ? 1 - f / 0.2 : f < 0.65 ? 0 : (f - 0.65) / 0.35;
      this.engage = clamp(this.engage, 0, 1);
      if (f >= 1) this.finishShift();
    } else {
      this.engage = Math.min(1, this.engage + dt * 8);
    }
    // Handbrake: the clutch goes in so the engine survives locked rear wheels.
    if (handbrake > 0.3) this.engage = Math.max(0, this.engage - dt * 24);
  }

  /**
   * The Arcade car's automatic keeps the engine where it pulls, so that a slide
   * finds the wheels already driven. In a slide it never changes up. Down it
   * goes there too, past several gears at once if need be, also behind the
   * handbrake, when the clutch is open anyway.
   */
  private arcadeShift(speed: number, throttle: number, handbrake: number, inSlide: boolean): void {
    const p = this.p;
    /** How fast the wheels turn as the car rolls, and as the engine drives them. */
    const roll = speed / p.wheelRadius;
    const wheels = Math.max(roll, 0.5 * (this.omegaL + this.omegaR));
    const now = (gear: number) => wheels * this.ratio(gear) * RPM;
    const tooHigh = (gear: number): boolean => {
      const pull = (this.wotTorque(now(gear)) * this.ratio(gear) * p.driveEfficiency) / p.wheelRadius;
      const better = gear > 2 && now(gear) < ARCADE.weak && pull < ARCADE.pull && roll * this.ratio(gear - 1) * RPM < ARCADE.room;
      return better || now(gear) < (gear > 2 ? ARCADE.labour : ARCADE.labourSecond);
    };
    let to = this.gear;
    if (this.sinceShift > 0.4) while (to > 1 && tooHigh(to)) to--;
    if (to < this.gear) {
      this.begin(to);
      return;
    }
    if (inSlide || handbrake > 0.1 || throttle < 0.05 || to === p.gearRatios.length || this.sinceShift < 0.5) return;
    // Mostly the speed of the car: wheels spinning in place are no reason to change up.
    const upAt = ARCADE.upLight + (p.autoUpRpm - ARCADE.upLight) * this.eased;
    if (Math.min(roll * this.ratio(to) * RPM * 1.2, this.rpm) > upAt) this.begin(to + 1);
  }

  private finishShift(): void {
    if (!this.shifting) return;
    this.gear = this.target;
    this.shifting = false;
  }

  /**
   * Advance crank and rear wheels. `tl`, `tr`: tyre reaction torque on each
   * rear wheel. `throttle`: driver's demand after traction control.
   */
  substep(dt: number, throttle: number, tl: number, tr: number): void {
    const p = this.p;
    const Ie = p.engineInertia;
    const Iw = p.wheelInertia;
    const rpm = this.omega * RPM;
    const G = this.ratio(this.gear);
    const omegaIn = G * 0.5 * (this.omegaL + this.omegaR);

    // --- throttle: driver, shift cut, rev-match blip, idle governor, limiter
    let th = throttle;
    let drag = 0;
    if (this.shifting && this.gear !== 0) {
      const g = this.ratio(this.target);
      const want = Math.max(p.idleRpm / RPM, g * 0.5 * (this.omegaL + this.omegaR));
      if (this.engage < 0.99) {
        const err = want - this.omega;
        th = clamp(err * 0.02, 0, 1);
        if (err < 0) drag = Math.min(70, -err * 2);
      }
    }
    if (rpm > p.limiterRpm) this.limiter = true;
    else if (rpm < p.limiterResumeRpm) this.limiter = false;
    if (this.limiter) th = 0;

    const wot = this.wotTorque(rpm);
    const fric = p.frictionBase + p.frictionPerRpm * rpm;
    const idle = clamp(fric / (wot + fric) + (p.idleRpm - rpm) * 0.0015, 0, 0.45);
    if (idle > th) th = idle;
    const t = th * (wot + fric) - fric - drag;

    // --- clutch: capacity from the shift state and, near idle, from slip-in
    let cap = 0;
    let tc = 0;
    if (G !== 0) {
      const inRpm = omegaIn * RPM;
      if (inRpm > p.idleRpm + 200 && Math.abs(this.omega - omegaIn) < 25) this.lock = Math.min(1, this.lock + dt * 10);
      else if (inRpm < p.idleRpm + 130) this.lock = Math.max(0, this.lock - dt * 12);
      const slipIn = clamp((rpm - p.idleRpm - 280) / 3300, 0, 1);
      const bite = Math.max(this.lock, slipIn);
      cap = p.clutchTorque * Math.max(1, this.power) * bite * this.engage;
      this.clutch = bite * this.engage;
      const eff = p.driveEfficiency;
      tc =
        ((this.omega - omegaIn) / dt + t / Ie - (0.5 * G * (tl + tr)) / Iw) /
        (1 / Ie + (0.5 * G * G * eff) / Iw);
      tc = clamp(tc, -cap, cap);
      const drive = 0.5 * G * tc * eff;
      this.omegaL += (dt * (tl + drive)) / Iw;
      this.omegaR += (dt * (tr + drive)) / Iw;
    } else {
      this.clutch = 0;
      this.omegaL += (dt * tl) / Iw;
      this.omegaR += (dt * tr) / Iw;
    }
    const before = this.omega;
    this.omega += (dt * (t - tc)) / Ie;
    if (this.omega < 20) this.omega = 20;
    this.crankAccel = (this.omega - before) / dt;

    // --- limited-slip differential: friction that resists a speed difference
    const diff = this.omegaL - this.omegaR;
    const axle = G * tc;
    const lsdCap = p.lsdPreload + (axle > 0 === G > 0 ? p.lsdPower : p.lsdCoast) * Math.abs(axle);
    const lt = clamp((diff * Iw) / (2 * dt), -lsdCap, lsdCap);
    this.omegaL -= (dt * lt) / Iw;
    this.omegaR += (dt * lt) / Iw;

    this.torque = t;
    this.throttle = th;
    this.load = t >= 0 ? clamp(t / wot, 0, 1) : clamp(t / fric, -1, 0);
  }
}
