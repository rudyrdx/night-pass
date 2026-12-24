import {
  SIM_DT,
  type Assists,
  type BarrierKind,
  type Controls,
  type SimEvent,
  type StartPose,
  type SurfaceSample,
  type Track,
  type TrackFrame,
  type Vec3,
  type VehicleInfo,
  type VehicleSim,
  type VehicleState,
  type WheelState,
} from '../core/types.ts';
import { Slide, SLIDE, type SlideInput } from './arcade.ts';
import type { VehicleTransfer } from './checkpoint.ts';
import { CAR, type CarParams } from './params.ts';
import { clamp, Drivetrain } from './drivetrain.ts';
import { DriverShaper } from './steering.ts';

const GRAVITY = 9.81;
const SUBSTEPS = 4;
const H = SIM_DT / SUBSTEPS;
/** Slip is limited to this many times the peak slip; the grip curve is flat beyond it. */
const MAX_SLIP = 4;
const CORNERS = 6;
const EVENT_CAP = 64;
/** Reported acceleration is clipped here (about 30 g) so a crash cannot throw the camera to infinity. */
const MAX_REPORTED_ACCEL = 300;

export interface SimOptions {
  assists?: Partial<Assists>;
  /** Override any physical constant. */
  car?: Partial<CarParams>;
  /** Engine power, horsepower. */
  power?: number;
}

/** Power of the engine in `params.ts`, horsepower. */
export const STANDARD_POWER = 130;

export const DEFAULT_ASSISTS: Assists = {
  abs: true,
  tractionControl: true,
  stability: false,
  autoShift: true,
  autoClutch: true,
  steeringHelp: 0.6,
  driftAssist: false,
};

function makeSample(): SurfaceSample {
  return {
    height: 0,
    normal: [0, 1, 0],
    kind: 'asphalt',
    wetness: 0,
    grip: 1,
    rollingResistance: 0.012,
    roughness: 0,
    s: 0,
    d: 0,
    onRoad: true,
  };
}

function makeFrame(): TrackFrame {
  return {
    s: 0,
    position: [0, 0, 0],
    tangent: [0, 0, -1],
    right: [1, 0, 0],
    up: [0, 1, 0],
    halfWidth: 0,
    leftLimit: 0,
    rightLimit: 0,
    leftBarrier: 'none',
    rightBarrier: 'none',
    curvature: 0,
    grade: 0,
    bank: 0,
  };
}

function hash(i: number): number {
  i = Math.imul(i ^ (i >>> 15), 0x2c1b3c6d);
  i = Math.imul(i ^ (i >>> 12), 0x297a2d39);
  return ((i ^ (i >>> 15)) >>> 0) / 2147483648 - 1;
}

/** Smooth repeatable noise in -1..1. */
function noise(x: number): number {
  const i = Math.floor(x);
  const f = x - i;
  const a = hash(i);
  return a + (hash(i + 1) - a) * f * f * (3 - 2 * f);
}

const CURVE_STEPS = 64;

/**
 * Magic Formula in normalised form: 1 at slip 1, initial slope `slope`,
 * falling to sin(shape * 90 deg) far beyond the peak. Tabulated.
 */
function gripCurve(slope: number, shape: number): Float64Array {
  const b = slope / shape;
  const peak = Math.tan(Math.PI / (2 * shape));
  const e = (b - peak) / (b - Math.atan(b));
  const t = new Float64Array(MAX_SLIP * CURVE_STEPS + 2);
  for (let i = 0; i < t.length; i++) {
    const x = (b * i) / CURVE_STEPS;
    t[i] = Math.sin(shape * Math.atan(x - e * (x - Math.atan(x))));
  }
  return t;
}

function look(t: Float64Array, s: number): number {
  const x = s * CURVE_STEPS;
  const i = x | 0;
  const a = t[i]!;
  return a + (t[i + 1]! - a) * (x - i);
}

class Wheel {
  readonly index: number;
  readonly front: boolean;
  /** Position of the wheel centre at rest, body frame. */
  readonly px: number;
  readonly py: number;
  readonly pz: number;
  readonly spring: number;
  readonly arb: number;
  readonly bump: number;
  readonly rebound: number;
  /** Spring force at rest. */
  readonly preload: number;
  readonly trackWidth: number;
  readonly rollCentre: number;
  readonly anti: number;
  readonly mu: number;
  readonly sample = makeSample();

  /** Travel along body up from the rest position, + compressed. */
  travel = 0;
  travelRate = 0;
  /** Speed of the wheel assembly along body up, world. */
  hubSpeed = 0;
  omega = 0;
  rotation = 0;
  /** Tyre deflection, metres: the slip state behind relaxation and stiction. */
  zx = 0;
  zy = 0;
  steer = 0;
  absMul = 1;
  absHit = false;
  /** Peak slip on the current surface relative to clean dry asphalt. */
  peak = 1;
  /** 0..1: how far standing water has lifted the tyre. */
  float = 0;
  /** Most force this tyre can give at this load, newtons. */
  grip = 0;
  /** Rolling resistance including water drag. */
  drag = 0.012;
  load = 0;
  fx = 0;
  fy = 0;
  slip = 0;
  slipRatio = 0;
  slipTan = 0;
  slideSpeed = 0;
  vx = 0;
  grounded = true;
  link = 0;
  // world offset of the hub from the centre of mass
  ox = 0;
  oy = 0;
  oz = 0;
  cx = 0;
  cy = 0;
  cz = 0;
  // tyre force, world
  wx = 0;
  wy = 0;
  wz = 0;
  onStop = false;
  stopHit = 0;

  constructor(i: number, p: CarParams) {
    this.index = i;
    this.front = i < 2;
    const side = i % 2 === 0 ? -1 : 1;
    this.trackWidth = this.front ? p.trackFront : p.trackRear;
    this.px = side * this.trackWidth * 0.5;
    const wb = p.cgToFront + p.cgToRear;
    const sprung = p.mass - 4 * p.unsprungMass;
    const share = (this.front ? p.cgToRear : p.cgToFront) / wb;
    this.preload = sprung * GRAVITY * share * 0.5;
    const deflection = (this.preload + p.unsprungMass * GRAVITY) / p.tyreRate;
    this.py = -(p.cgHeight - (p.wheelRadius - deflection));
    this.pz = this.front ? -p.cgToFront : p.cgToRear;
    this.spring = this.front ? p.springFront : p.springRear;
    this.arb = this.front ? p.arbFront : p.arbRear;
    this.bump = this.front ? p.bumpDampFront : p.bumpDampRear;
    this.rebound = this.front ? p.reboundDampFront : p.reboundDampRear;
    this.rollCentre = this.front ? p.rollCentreFront : p.rollCentreRear;
    this.anti = this.front ? -p.antiDive : p.antiSquat;
    this.mu = this.front ? 1 : p.muRearScale;
  }
}

function makeWheelState(): WheelState {
  return {
    position: [0, 0, 0],
    contact: [0, 0, 0],
    grounded: true,
    compression: 0,
    compressionRate: 0,
    angularVelocity: 0,
    rotation: 0,
    steerAngle: 0,
    slipRatio: 0,
    slipAngle: 0,
    load: 0,
    fx: 0,
    fy: 0,
    slide: 0,
    slideSpeed: 0,
    surface: 'asphalt',
    roughness: 0,
    wetness: 0,
  };
}

const EV_SHIFT = 0;
const EV_IMPACT = 1;
const EV_BOTTOM = 2;
const EV_LANDING = 3;

export class Vehicle implements VehicleSim {
  readonly info: VehicleInfo;
  readonly state: VehicleState;

  private readonly p: CarParams;
  /** Grip against slip, both relative to the peak: front sideways, rear sideways, lengthways. */
  private readonly curveF: Float64Array;
  private readonly curveR: Float64Array;
  private readonly curveL: Float64Array;
  private readonly track: Track;
  private readonly assists: Assists;
  private readonly drive: Drivetrain;
  private readonly driver: DriverShaper;
  private readonly w: [Wheel, Wheel, Wheel, Wheel];
  /** Arcade only: the slide the player steers, what it is told, and the forces it asks for in this step. */
  private readonly slide = new Slide();
  private readonly told: SlideInput = {
    speed: 0, nose: 0, yaw: 0, grip: 0, use: 0, pull: 0, climb: 0, hill: 0, front: 0, throttle: 0, brake: 0, handbrake: 0, touching: false,
  };
  /** Share of the forces on the car that is the slide's. Always 0 in the realistic car. */
  private sliding = 0;
  /** Arcade only: what the brake takes back from a downhill road, as a share of the car's weight. 0 on a level road and uphill. */
  private hill = 0;

  // rigid body (world frame)
  private x = 0;
  private y = 0;
  private z = 0;
  private qx = 0;
  private qy = 0;
  private qz = 0;
  private qw = 1;
  private vx = 0;
  private vy = 0;
  private vz = 0;
  private wx = 0;
  private wy = 0;
  private wz = 0;
  // rotation matrix columns: right, up, back
  private rx = 1;
  private ry = 0;
  private rz = 0;
  private ux = 0;
  private uy = 1;
  private uz = 0;
  private bx = 0;
  private by = 0;
  private bz = 1;

  private time = 0;
  private tc = 1;
  /** Most throttle the rear tyres can use right now, by traction control's estimate. */
  private trim = 1;
  private stability = 0;
  private reverseHold = 0;
  private absActive = false;
  private airTime = 0;
  private fall = 0;
  /** Throttle after the intake's lag. */
  private air0 = 0;
  private brakeOut = 0;

  // walls
  private readonly body = makeSample();
  private readonly frame = makeFrame();
  private readonly cornerSample = makeSample();
  private readonly cornerFrame = makeFrame();
  private readonly cs = new Float64Array(CORNERS * 8);
  private readonly cornerS = new Float64Array(CORNERS);
  /** Speed away from the wall each corner should be left with. */
  private readonly aim = new Float64Array(CORNERS);
  private nearWall = false;
  /** A front corner is touching a barrier. */
  private frontTouch = false;
  /** Seconds spent pushing against a barrier, and since a front corner last touched one. */
  private pinned = 0;
  private sinceTouch = 9;
  /** -1..1: turn the pinned car this way, + right. */
  private pivot = 0;
  private scrape = 0;
  private scrapeNow = 0;
  private scrapeKind: BarrierKind = 'none';
  private hitSpeed = 0;
  private hitX = 0;
  private hitY = 0;
  private hitZ = 0;
  private hitNx = 0;
  private hitNz = 0;
  private hitKind: BarrierKind = 'none';
  private hitQuiet = 0;

  // events are stored as numbers and only become objects when drained
  private readonly ev = new Float64Array(EVENT_CAP * 8);
  private readonly evKind: BarrierKind[] = new Array<BarrierKind>(EVENT_CAP).fill('none');
  private evCount = 0;

  constructor(track: Track, opts: SimOptions = {}) {
    const p: CarParams = { ...CAR, ...opts.car };
    this.p = p;
    this.curveF = gripCurve(p.stiffnessFront, p.shapeLat);
    this.curveR = gripCurve(p.stiffnessRear, p.shapeLatRear);
    this.curveL = gripCurve(p.stiffnessLong, p.shapeLong);
    this.track = track;
    this.assists = { ...DEFAULT_ASSISTS, ...opts.assists };
    this.drive = new Drivetrain(p);
    this.setPower(opts.power ?? STANDARD_POWER);
    this.driver = new DriverShaper(p);
    this.w = [new Wheel(0, p), new Wheel(1, p), new Wheel(2, p), new Wheel(3, p)];
    const at = (i: 0 | 1 | 2 | 3): Vec3 => [this.w[i].px, this.w[i].py, this.w[i].pz];
    this.info = {
      name: 'Saloon 1.8',
      mass: p.mass,
      wheelbase: p.cgToFront + p.cgToRear,
      trackFront: p.trackFront,
      trackRear: p.trackRear,
      wheelRadius: p.wheelRadius,
      wheelPositions: [at(0), at(1), at(2), at(3)],
      bodyHalfExtents: [p.halfWidth, p.halfHeight, p.halfLength],
      cylinders: 4,
      idleRpm: p.idleRpm,
      peakTorqueRpm: p.peakTorqueRpm,
      peakPowerRpm: p.peakPowerRpm,
      limiterRpm: p.limiterRpm,
      gearRatios: p.gearRatios.slice(),
      reverseRatio: p.reverseRatio,
      finalDrive: p.finalDrive,
      maxSteeringWheelAngle: p.maxRoadAngle * p.steeringRatio,
    };
    this.state = {
      time: 0,
      position: [0, 0, 0],
      orientation: [0, 0, 0, 1],
      velocity: [0, 0, 0],
      angularVelocity: [0, 0, 0],
      localVelocity: [0, 0, 0],
      speed: 0,
      localAcceleration: [0, 0, 0],
      engine: { rpm: p.idleRpm, throttle: 0, load: 0, torque: 0, limiter: false, running: true },
      gear: 1,
      shifting: false,
      clutch: 0,
      steeringWheelAngle: 0,
      steerInput: 0,
      brake: 0,
      handbrake: 0,
      absActive: false,
      tcActive: false,
      wheels: [makeWheelState(), makeWheelState(), makeWheelState(), makeWheelState()],
      s: 0,
      d: 0,
      onRoad: true,
      scrape: 0,
      scrapeBarrier: 'none',
    };
    this.reset({ s: track.gridS, d: 0 });
  }

  getAssists(): Assists {
    return { ...this.assists };
  }

  setAssists(a: Partial<Assists>): void {
    Object.assign(this.assists, a);
  }

  setPower(hp: number): void {
    this.drive.setPower(hp / STANDARD_POWER);
  }

  /** @internal Tick boundary only. Keep the existing public state and wheel objects live. */
  checkpoint(io: VehicleTransfer): void {
    if (this.evCount !== 0) throw new Error('Drain vehicle events before checkpointing');
    const a = this.assists;
    const tangent = this.frame.tangent;
    const acc = this.state.localAcceleration;
    const extra = {
      mode: io.modes.indexOf(a.drive), drift: a.driftAssist ?? false,
      barrier: io.barriers.indexOf(this.scrapeKind), running: this.state.engine.running,
      // pivotOffWall uses the previous tick's road frame before prepareWalls refreshes it.
      tangentX: tangent[0], tangentZ: tangent[2], ax: acc[0], ay: acc[1], az: acc[2],
    };
    io.body(this, k => this[k]);
    io.road(this.body);
    io.settings(a);
    io.extra(extra);
    io.corners(this.cornerS);
    this.drive.checkpoint(io);
    this.driver.checkpoint(io);
    this.slide.checkpoint(io);
    for (const w of this.w) io.wheel(w.index, w, k => w[k], w.sample);
    if (io.restoring) {
      if (extra.mode === 0) delete a.drive;
      else a.drive = io.modes[extra.mode];
      a.driftAssist = extra.drift;
      this.scrapeKind = io.barriers[extra.barrier]!;
      this.state.engine.running = extra.running;
      tangent[0] = extra.tangentX;
      tangent[2] = extra.tangentZ;
      this.updateAxes();
      this.writeState(0, 0, 0);
      // These depend on the velocity before the tick, which is no longer available.
      acc[0] = extra.ax;
      acc[1] = extra.ay;
      acc[2] = extra.az;
    }
  }

  drainEvents(out: SimEvent[]): void {
    const e = this.ev;
    for (let i = 0; i < this.evCount; i++) {
      const o = i * 8;
      const type = e[o]!;
      if (type === EV_SHIFT) out.push({ type: 'shift', from: e[o + 1]!, to: e[o + 2]! });
      else if (type === EV_IMPACT) {
        out.push({
          type: 'impact',
          speed: e[o + 1]!,
          position: [e[o + 2]!, e[o + 3]!, e[o + 4]!],
          normal: [e[o + 5]!, e[o + 6]!, e[o + 7]!],
          barrier: this.evKind[i]!,
        });
      } else if (type === EV_BOTTOM) out.push({ type: 'bottomOut', wheel: e[o + 1]!, speed: e[o + 2]! });
      else out.push({ type: 'landing', speed: e[o + 1]! });
    }
    this.evCount = 0;
  }

  private event(type: number, a: number, b: number): number {
    if (this.evCount >= EVENT_CAP) return -1;
    const o = this.evCount++ * 8;
    this.ev[o] = type;
    this.ev[o + 1] = a;
    this.ev[o + 2] = b;
    return o;
  }

  reset(pose: StartPose): void {
    const p = this.p;
    const f = this.track.frameAt(pose.s, this.frame);
    const pos: Vec3 = [0, 0, 0];
    this.track.toWorld(pose.s, pose.d, pos);
    const s = this.track.sampleSurface(pos[0], pos[2], this.body, pose.s);
    const n = s.normal;
    // Body axes from the surface normal and the direction of travel.
    let fx = f.tangent[0];
    let fy = f.tangent[1];
    let fz = f.tangent[2];
    const dn = fx * n[0] + fy * n[1] + fz * n[2];
    fx -= dn * n[0];
    fy -= dn * n[1];
    fz -= dn * n[2];
    const fl = Math.hypot(fx, fy, fz) || 1;
    fx /= fl;
    fy /= fl;
    fz /= fl;
    const rx = fy * n[2] - fz * n[1];
    const ry = fz * n[0] - fx * n[2];
    const rz = fx * n[1] - fy * n[0];
    this.setAxes(rx, ry, rz, n[0], n[1], n[2], -fx, -fy, -fz);
    this.updateAxes();
    this.x = pos[0] + n[0] * p.cgHeight;
    this.y = s.height + n[1] * p.cgHeight;
    this.z = pos[2] + n[2] * p.cgHeight;
    this.vx = this.vy = this.vz = this.wx = this.wy = this.wz = 0;
    this.time = 0;
    this.tc = this.trim = 1;
    this.stability = this.reverseHold = this.airTime = this.air0 = this.brakeOut = 0;
    this.absActive = this.nearWall = this.frontTouch = false;
    this.pinned = this.pivot = 0;
    this.sinceTouch = 9;
    this.scrape = this.scrapeNow = this.hitSpeed = this.hitQuiet = 0;
    this.scrapeKind = 'none';
    this.evCount = 0;
    this.cornerS.fill(pose.s);
    this.driver.reset();
    this.slide.reset();
    this.sliding = this.hill = 0;
    this.drive.reset(0);
    for (const w of this.w) {
      w.travel = w.travelRate = w.hubSpeed = w.omega = w.rotation = 0;
      w.zx = w.zy = w.steer = w.fx = w.fy = w.slip = w.slipRatio = w.slipTan = w.slideSpeed = 0;
      w.absMul = 1;
      w.absHit = w.onStop = false;
      w.stopHit = 0;
      w.load = w.preload + p.unsprungMass * GRAVITY;
      w.sample.s = pose.s;
    }
    // Let the suspension find its level with the wheels held.
    for (let i = 0; i < 720; i++) {
      this.substep(H, 0, 1, 1, 0);
      const k = 0.985;
      this.vx *= k;
      this.vy *= k;
      this.vz *= k;
      this.wx *= k;
      this.wy *= k;
      this.wz *= k;
    }
    const speed = pose.speed ?? 0;
    this.vx = fx * speed;
    this.vy = fy * speed;
    this.vz = fz * speed;
    this.wx = this.wy = this.wz = 0;
    this.drive.reset(speed);
    for (const w of this.w) {
      w.travelRate = 0;
      w.hubSpeed = this.vx * this.ux + this.vy * this.uy + this.vz * this.uz;
      w.omega = speed / p.wheelRadius;
      w.rotation = 0;
      if (speed > 0) w.zx = w.zy = 0;
      w.stopHit = 0;
      w.absMul = 1;
      w.absHit = false;
    }
    this.absActive = false;
    this.airTime = 0;
    this.evCount = 0;
    this.locate();
    this.writeState(0, 0, 0);
  }

  step(c: Controls): void {
    const p = this.p;
    const a = this.assists;
    const d = this.driver;
    const drv = this.drive;
    const w = this.w;
    const v0x = this.vx;
    const v0y = this.vy;
    const v0z = this.vz;

    const forward = -(v0x * this.bx + v0y * this.by + v0z * this.bz);
    const side = v0x * this.rx + v0y * this.ry + v0z * this.rz;
    const yaw = -(this.wx * this.ux + this.wy * this.uy + this.wz * this.uz);
    const speed = Math.abs(forward);
    // The arcade car drives with the standard aids whatever the others are set to, until it slides.
    const arcade = a.drive === 'arcade';
    const tractionControl = arcade || a.tractionControl;

    // --- reverse: stopped with the brake held. In reverse the pedals swap.
    const reversing = drv.pedalsSwapped;
    const ground = Math.sqrt(v0x * v0x + v0z * v0z);
    const askBack = c.brake > 0.5 && c.throttle < 0.1 && c.handbrake < 0.2;
    if (!reversing) {
      this.reverseHold = askBack && ground < 0.4 ? this.reverseHold + SIM_DT : 0;
      if (this.reverseHold > 0.3) {
        drv.selectStandstill(-1);
        this.reverseHold = 0;
      }
    } else if (c.throttle > 0.1 && forward > -0.6) {
      drv.selectStandstill(1);
    }
    const throttleIn = reversing ? c.brake : c.throttle;
    const brakeIn = reversing ? c.throttle : c.brake;
    d.pedals(SIM_DT, throttleIn, brakeIn, c.handbrake, c.analog);
    this.hill = arcade && d.brake > 0 ? this.downhill(ground) : 0;

    // --- steering
    const grip = 0.5 * (w[0].sample.grip + w[1].sample.grip);
    const peak = this.peakScale(grip) * p.peakSlipAngle;
    const angle0 = d.angle;
    const drift = !arcade && a.driftAssist === true;
    /** How much faster the rear tyres turn than the road goes by, m/s. */
    const excess = drift ? Math.max(0, Math.max(w[2].omega, w[3].omega) * p.wheelRadius - speed) : 0;
    // Without drive they lose some 25 m/s every second.
    d.spinning = Math.min(p.driftSpin, excess / 25);
    const hbFade = arcade ? clamp(1 - d.handbrake / 0.25, 0, 1) : 0;
    const nonSlide = hbFade > 0 ? hbFade * (1 - this.slide.mix) : 0;
    const speedBoost = nonSlide > 0 ? nonSlide * clamp((speed - 5.5) / 6.5, 0, 1) : 0;
    const steerGrip = speedBoost > 0 ? grip * (1 + speedBoost * (p.arcadeGripFront - 1)) : grip;
    d.steer(SIM_DT, c.steer, c.analog, forward, side, yaw, steerGrip, peak, arcade ? DEFAULT_ASSISTS.steeringHelp : a.steeringHelp, drift, nonSlide);
    if (arcade) this.steerSlide(c, forward, side, yaw, ground, angle0, speedBoost);
    else this.sliding = 0;
    const angle1 = d.angle;

    // --- traction control: follows the rear tyres' grip budget. What cornering
    // already uses is not available for drive, so the throttle is trimmed
    // before the tail goes, not after. Nothing here acts on lift or brake.
    this.air0 += (d.throttle - this.air0) * (SIM_DT / (p.throttleLag + SIM_DT));
    let throttle = this.air0;
    let tcWant = 1;
    let trim = 1;
    if (tractionControl && throttle > 0.05) {
      const rearGrip = w[2].grip + w[3].grip;
      const frontGrip = w[0].grip + w[1].grip;
      const tcHbFade = arcade ? clamp(1 - d.handbrake / 0.25, 0, 1) : 0;
      const tcLatScale = tcHbFade > 0 ? tcHbFade * (1 - this.slide.mix) * clamp((speed - 5.5) / 6.5, 0, 1) : 0;
      const rearLat = tcLatScale > 0 ? 1 + tcLatScale * (p.arcadeGripRear - 1) : 1;
      const frontLat = tcLatScale > 0 ? 1 + tcLatScale * (p.arcadeGripFront - 1) : 1;
      const rearUse = rearGrip > 1 ? Math.abs(w[2].fy + w[3].fy) / (rearLat !== 1 ? rearGrip * rearLat : rearGrip) : 1;
      // The front tyres load up first and show what the rear is about to need.
      const frontUse = frontGrip > 1 ? Math.abs(w[0].fy + w[1].fy) / (frontLat !== 1 ? frontGrip * frontLat : frontGrip) : 1;
      // Only cornering counts. At a crawl the tyres can be loaded sideways by a wall
      // or a slope, and trimming the throttle for that would pin the car there.
      const cornering = clamp((speed - 4) / 6, 0, 1);
      const use = cornering * Math.min(1, Math.max(rearUse, 0.9 * frontUse));
      const left = Math.sqrt(1 - use * use);
      // Steering into a slide gets enough to hold it, not enough to feed it.
      const floor = p.tcFloor + (p.tcHold - p.tcFloor) * d.counter;
      trim = clamp(drv.throttleFor(rearGrip * Math.max(floor, left * 1.1)), 0.05, 1);
      const spin = Math.max(Math.abs(w[2].omega), Math.abs(w[3].omega)) * p.wheelRadius;
      const over = spin - speed;
      const allowed = Math.max(0.3, spin * p.tcSlip * Math.max(0.3 + 0.5 * d.counter, left));
      if (over > allowed) tcWant = clamp(1 - (over - allowed) / (allowed * 1.2), 0.15, 1);
    }
    this.tc += (tcWant - this.tc) * (tcWant < this.tc ? 0.4 : 0.1);
    this.trim += (trim - this.trim) * (trim < this.trim ? 0.5 : p.tcBack);
    if (!tractionControl) this.tc = this.trim = 1;
    if (throttle > this.trim) throttle = this.trim;
    // Drift assist: spinning wheels cannot hold the tail. Down to what they can put on the road and still do so.
    if (d.trim > 0 && throttle > 0.05) {
      const rearGrip = Math.max(1, w[2].grip + w[3].grip);
      const share = p.driftDrive * clamp(1.6 - excess / (0.35 * ground), 0, 1);
      const keep = clamp(drv.throttleFor(rearGrip * share), 0.03, 1);
      throttle = Math.min(throttle, keep ** d.trim);
    }

    // --- stability (off by default): nothing below about 12 degrees of slide,
    // then the throttle eases and one front brake drags.
    const beta = speed > 6 ? Math.atan2(side, Math.max(forward, 1)) : 0;
    let help = 0;
    if (!arcade && a.stability && forward > 9 && d.handbrake < 0.1) {
      help = clamp((Math.abs(beta) - 0.21) / 0.2, 0, 1) * (1 - 0.8 * d.counter);
    }
    this.stability += (help - this.stability) * 0.1;
    if (this.stability < 1e-4) this.stability = 0;
    throttle *= 1 - 0.7 * this.stability;

    // --- gearbox
    drv.control(
      SIM_DT,
      forward,
      reversing ? 0 : d.throttle,
      d.handbrake,
      c.shiftUp,
      c.shiftDown,
      a.autoShift,
      Math.abs(d.angle) > 0.3 * d.limit,
      ground,
      Math.abs(beta) > 0.14,
      a.drive !== 'arcade' ? null : ground > 3 ? Math.atan2(side, forward) : 0,
    );
    if (drv.shiftStarted) this.event(EV_SHIFT, drv.shiftEventFrom, drv.shiftEventTo);

    // --- parked: hold the car when nothing is pressed, as a foot on the brake would
    let brake = d.brakeOut(c.analog, arcade ? p.arcadeBrakeWithSteer : p.brakeWithSteer);
    if (d.throttle < 0.02 && speed < 0.6) brake = Math.max(brake, 0.35);
    // In first gear the brake key held at rest must not fight the change to reverse.
    if (drv.shifting && drv.gear <= 1 && speed < 0.6) brake = Math.max(brake, 0.35);
    this.brakeOut = brake;

    let feed = throttle * this.tc;
    if (this.sliding > 0) feed += (this.feedSlide(ground) - feed) * this.sliding;

    this.pivotOffWall(c, ground, d.throttle);
    this.prepareWalls();
    this.absActive = false;
    for (let i = 0; i < SUBSTEPS; i++) {
      const angle = angle0 + (angle1 - angle0) * ((i + 1) / SUBSTEPS);
      this.setSteer(angle);
      this.substep(H, feed, brake, d.handbrake, this.stability * (beta > 0 ? 1 : -1));
    }

    this.time += SIM_DT;
    this.locate();
    this.airAndStops();
    this.flushImpact();
    const inv = 1 / SIM_DT;
    this.writeState((this.vx - v0x) * inv, (this.vy - v0y) * inv, (this.vz - v0z) * inv);
  }

  /**
   * Arcade: how much of the pull of a downhill road this press of the brake takes back, as a share of the car's weight.
   * All of it from a light press on, and less below that: a touch of the pedal is no step. It goes by the slope of the
   * road along the car's way, not by how fast the car sinks, which is never quite nothing on its springs.
   */
  private downhill(ground: number): number {
    const p = this.p;
    const n = this.body.normal;
    const fall = (n[0] * this.vx + n[2] * this.vz) / (n[1] * Math.max(1, ground));
    if (fall <= p.arcadeHillFrom) return 0;
    const press = Math.min(1, this.driver.brake / p.arcadeHillPedal);
    return (fall / Math.sqrt(1 + fall * fall)) * Math.min(1, fall / p.arcadeHillFrom - 1) * press * (2 - press);
  }

  /** Arcade: tell the slide how the car moves and take the front wheels over from the driver as far as it goes. */
  private steerSlide(c: Controls, forward: number, side: number, yaw: number, ground: number, before: number, latScale = 0): void {
    const p = this.p;
    const d = this.driver;
    const w = this.w;
    const t = this.told;
    const frontGrip = w[0].grip + w[1].grip;
    const rearGrip = w[2].grip + w[3].grip;
    const frontLat = latScale > 0 ? 1 + latScale * (p.arcadeGripFront - 1) : 1;
    t.speed = ground;
    t.nose = ground > 1 ? Math.atan2(-side, forward) : 0;
    t.yaw = yaw;
    t.grip = (frontGrip + rearGrip) / p.mass;
    t.use = frontGrip > 1 ? Math.abs(w[0].fy + w[1].fy) / (frontLat !== 1 ? frontGrip * frontLat : frontGrip) : 0;
    t.pull = Math.min(this.drive.pull(ground, this.assists.autoShift), SLIDE.pull * rearGrip) / p.mass;
    t.climb = (GRAVITY * this.vy) / Math.max(5, ground);
    // On its wheels only, like the turning it asks for: nothing in the air.
    t.hill = GRAVITY * this.hill * Math.min(1, (w[0].load + w[1].load + w[2].load + w[3].load) / (0.6 * p.mass * GRAVITY));
    t.front = Math.atan2(side + p.cgToFront * yaw, Math.max(forward, 3));
    t.throttle = d.throttle;
    t.brake = d.brake;
    t.handbrake = d.handbrake;
    t.touching = this.scrapeNow > 0;
    const s = this.slide;
    if (this.drive.gear < 0 || forward < -3) s.reset();
    else s.step(SIM_DT, c, t);
    this.sliding = s.mix * (1 - SLIDE.tyres);
    if (s.mix > 0) {
      const most = SLIDE.wheelRate * SIM_DT;
      d.angle = before + clamp(d.angle + (s.wheel - d.angle) * s.mix - before, -most, most);
      d.dropCourse();
    }
  }

  /** Arcade, in a slide: the throttle that keeps the rear wheels turning as much faster than the road as the foot says. */
  private feedSlide(ground: number): number {
    const p = this.p;
    const w = this.w;
    const drv = this.drive;
    const g = Math.abs(drv.ratio(drv.gear));
    const top = g > 0 ? ((p.limiterRpm - 250) * Math.PI) / (30 * g) : 1e3;
    const want = Math.min(top, (ground * (1 + this.slide.spin) + 2 * this.slide.spin) / p.wheelRadius);
    const now = 0.5 * (w[2].omega + w[3].omega);
    return this.air0 * clamp(0.35 + (want - now) * 0.12, 0, 1);
  }

  /**
   * Nose against a barrier with the throttle down, going nowhere: the car
   * scrubs round until it can run along the barrier, always in a forward gear.
   * Works below walking pace only, so it can never help a moving car.
   */
  private pivotOffWall(c: Controls, speed: number, throttle: number): void {
    this.pivot = 0;
    const pushing = throttle > 0.3 && c.brake < 0.1 && this.drive.gear > 0;
    if (this.frontTouch) this.sinceTouch = 0;
    else this.sinceTouch += SIM_DT;
    if (!pushing || speed > 2 || this.sinceTouch > 0.4) {
      this.pinned = 0;
      return;
    }
    this.pinned += SIM_DT;
    if (this.pinned < 0.35) return;
    const f = this.frame;
    const nx = -this.bx;
    const nz = -this.bz;
    // Angle from the nose to the road's direction, + = the road goes off to the right.
    const off = Math.atan2(nx * f.tangent[2] - nz * f.tangent[0], nx * f.tangent[0] + nz * f.tangent[2]);
    const away = Math.abs(off);
    const across = away > Math.PI / 2 ? Math.PI - away : away; // angle to the barrier
    if (across < 0.05) return;
    // Toward the nearer end of the barrier; square on, the way the player steers.
    let side = away < 1.75 ? Math.sign(off) : -Math.sign(off);
    if (across > 0.9 && Math.abs(c.steer) > 0.3) side = Math.sign(c.steer);
    this.pivot = side * Math.min(1, across / 0.3) * (1 - speed / 2);
  }

  private peakScale(grip: number): number {
    const f = this.p.peakSlipFloor;
    return f + (1 - f) * Math.min(grip, 1.1);
  }

  private setSteer(angle: number): void {
    const p = this.p;
    // The inner wheel turns further (partial Ackermann).
    const inner = angle * angle * p.ackermann * (p.trackFront / (2 * (p.cgToFront + p.cgToRear)));
    this.w[0].steer = angle - inner;
    this.w[1].steer = angle + inner;
  }

  /** One 480 Hz slice. `yawHelp`: signed stability request, + = brake the right front. */
  private substep(dt: number, throttle: number, brake: number, handbrake: number, yawHelp: number): void {
    const p = this.p;
    const w = this.w;
    const { ux, uy, uz, rx, ry, rz, bx, by, bz } = this;
    const vx = this.vx;
    const vy = this.vy;
    const vz = this.vz;
    const ox = this.wx;
    const oy = this.wy;
    const oz = this.wz;
    // forces and torques on the body; `up` = the part carried by the springs
    let Fx = 0;
    let Fy = 0;
    let Fz = 0;
    let up = 0;
    let Tx = 0;
    let Ty = 0;
    let Tz = 0;

    // what the tyres do in the road plane, for the arcade slide only
    const sliding = this.sliding;
    const arcade = this.assists.drive === 'arcade';
    const hbFade = arcade ? clamp(1 - handbrake / 0.25, 0, 1) : 0;
    const nonSlide = hbFade > 0 ? hbFade * (1 - this.slide.mix) : 0;
    const brakeAid = arcade ? this.driver.brake * (1 - sliding) : 0;
    const wheelBrakeBoost = brakeAid > 0 ? 1 + brakeAid * (p.arcadeBrakeGrip - 1) : 1;
    // Downhill the brakes press harder by what the road's pull is, and each tyre holds that much more for the load on it:
    // the car slows as on a level road, with its tyres as near to their limit as they are there.
    const hill = this.hill;
    const hillBrake = hill > 0 ? (hill * p.mass * GRAVITY * p.wheelRadius) / (2 * (p.brakeTorqueFront + p.brakeTorqueRear)) : 0;
    let Px = 0;
    let Py = 0;
    let Pz = 0;
    let Pt = 0;
    let Nx = 0;
    let Ny = 0;
    let Nz = 0;
    let weight = 0;

    const v = Math.sqrt(vx * vx + vy * vy + vz * vz);
    // d(v·up)/dt from the body turning under a moving car
    const swing = vx * (oy * uz - oz * uy) + vy * (oz * ux - ox * uz) + vz * (ox * uy - oy * ux);
    const latScale = nonSlide > 0 ? nonSlide * clamp((v - 5.5) / 6.5, 0, 1) : 0;

    for (let i = 0; i < 4; i++) {
      const k = w[i]!;
      const ly = k.py + k.travel;
      const hx = rx * k.px + ux * ly + bx * k.pz;
      const hy = ry * k.px + uy * ly + by * k.pz;
      const hz = rz * k.px + uz * ly + bz * k.pz;
      k.ox = hx;
      k.oy = hy;
      k.oz = hz;
      const s = this.track.sampleSurface(this.x + hx, this.z + hz, k.sample, k.sample.s);
      const nx = s.normal[0];
      const ny = s.normal[1];
      const nz = s.normal[2];
      // fine texture too small for the track's height field
      const bumps =
        s.roughness > 0
          ? s.roughness * 0.0035 * (noise(s.s * 2.9 + (i & 1) * 517.3) + 0.6 * noise(s.s * 0.83 + (i & 1) * 91.7))
          : 0;
      const gap = (this.y + hy - s.height) * ny - bumps;

      // velocity of the hub carried by the body, and along body up
      const cvx = vx + oy * hz - oz * hy;
      const cvy = vy + oz * hx - ox * hz;
      const cvz = vz + ox * hy - oy * hx;
      const mount = cvx * ux + cvy * uy + cvz * uz;
      const rate = k.hubSpeed - mount;
      k.travelRate = rate;
      const un = ux * nx + uy * ny + uz * nz;

      // --- vertical tyre load
      const deflection = p.wheelRadius - gap;
      let load = 0;
      if (deflection > 0) {
        const closing = -(cvx * nx + cvy * ny + cvz * nz + rate * un);
        load = p.tyreRate * deflection + p.tyreDamping * closing;
        // Squashed flat onto the rim: stiff, and it gives almost nothing back.
        const rim = deflection - 0.05;
        if (rim > 0) load += p.tyreRate * (2 * rim * (1 + clamp(closing * 1.5, -0.95, 0.95)) - rim);
        if (load < 0) load = 0;
        else if (load > 60000) load = 60000;
      }
      k.load = load;
      k.grounded = load > 0;

      // --- tyre in the ground plane
      // Standing water lifts the tyre at speed: from about 70 km/h, fully by 130.
      const deep = s.wetness > 0.6 ? (s.wetness - 0.6) * 2.5 : 0;
      k.float = deep > 0 && v > 18 ? Math.min(1, deep) * Math.min(1, (v - 18) / 18) : 0;
      k.drag = s.rollingResistance + 0.06 * k.float;
      const g = gap < p.wheelRadius ? gap : p.wheelRadius;
      const cx = hx - nx * g;
      const cy = hy - ny * g;
      const cz = hz - nz * g;
      k.cx = cx;
      k.cy = cy;
      k.cz = cz;
      const cs = Math.cos(k.steer);
      const sn = Math.sin(k.steer);
      let fx = -bx * cs + rx * sn;
      let fy = -by * cs + ry * sn;
      let fz = -bz * cs + rz * sn;
      const fn = fx * nx + fy * ny + fz * nz;
      fx -= fn * nx;
      fy -= fn * ny;
      fz -= fn * nz;
      const fl = 1 / Math.sqrt(fx * fx + fy * fy + fz * fz);
      fx *= fl;
      fy *= fl;
      fz *= fl;
      const sx = fy * nz - fz * ny;
      const sy = fz * nx - fx * nz;
      const sz = fx * ny - fy * nx;
      const pvx = vx + oy * cz - oz * cy;
      const pvy = vy + oz * cx - ox * cz;
      const pvz = vz + ox * cy - oy * cx;
      const long = pvx * fx + pvy * fy + pvz * fz;
      const lat = pvx * sx + pvy * sy + pvz * sz;
      k.vx = long;
      const roll = k.omega * p.wheelRadius;
      const slipX = roll - long;
      const slipY = -lat;
      const carry = Math.max(Math.abs(long), Math.abs(roll));

      let tx = 0;
      let ty = 0;
      let latBoost = 1;
      let brakeBoost = wheelBrakeBoost;
      if (load > 0) {
        // Loose ground needs far more slip before it gives its best.
        const pk = this.peakScale(s.grip) * (s.kind === 'gravel' || s.kind === 'dirt' || s.kind === 'grass' ? 2.2 : 1);
        k.peak = pk;
        const kx = 1 / (p.peakSlipRatio * pk);
        const ky = 1 / (p.peakSlipAngle * pk);
        k.zx = (k.zx + slipX * dt) / (1 + (carry * dt) / p.relaxX);
        k.zy = (k.zy + slipY * dt) / (1 + (carry * dt) / p.relaxY);
        let nxs = (k.zx / p.relaxX) * kx;
        let nys = (k.zy / p.relaxY) * ky;
        let m = Math.sqrt(nxs * nxs + nys * nys);
        if (m > MAX_SLIP) {
          const f = MAX_SLIP / m;
          k.zx *= f;
          k.zy *= f;
          nxs *= f;
          nys *= f;
          m = MAX_SLIP;
        }
        k.slip = m;
        k.slipRatio = k.zx / p.relaxX;
        k.slipTan = k.zy / p.relaxY;
        const heavy = 1 - p.loadSensitivity * (load / p.refLoad - 1);
        const mu = s.grip * k.mu * (1 - 0.5 * k.float) * (heavy < 0.75 ? 0.75 : heavy > 1.15 ? 1.15 : heavy);
        k.grip = mu * load;
        let grip = 0;
        let latGrip = 0;
        if (m > 1e-6) {
          const side = look(k.front ? this.curveF : this.curveR, m);
          const f = side + ((look(this.curveL, m) - side) * nxs * nxs) / (m * m);
          let fade = 1;
          if (m > 1) {
            const vs = Math.sqrt(slipX * slipX + slipY * slipY);
            fade = 1 - p.slideFade * Math.min(1, vs * 0.04) * Math.min(1, m - 1);
          }
          grip = (f * mu * load * fade) / m;
          latGrip = grip;
          if (brakeAid > 0 && nxs < 0) {
            const an = Math.max(Math.abs(nys), 1e-3);
            const pureSide = (look(k.front ? this.curveF : this.curveR, Math.min(an, MAX_SLIP)) * mu * load * fade) / an;
            const relief = k.front ? p.arcadeComboReliefFront : p.arcadeComboReliefRear;
            const brakeShare = (nxs * nxs) / (m * m);
            latGrip = grip + (pureSide - grip) * relief * brakeShare * brakeAid;
          }
        } else {
          grip = p.stiffnessLong * mu * load;
          latGrip = grip;
        }
        latBoost = latScale > 0 ? 1 + latScale * ((k.front ? p.arcadeGripFront : p.arcadeGripRear) - 1) : 1;
        if (hill > 0) brakeBoost += hill / (mu * p.muX);
        const longBoost = brakeAid > 0 && nxs < 0 ? brakeBoost : 1;
        tx = longBoost !== 1 ? grip * nxs * p.muX * longBoost : grip * nxs * p.muX;
        ty = latBoost !== 1 ? latGrip * nys * p.muY * latBoost : latGrip * nys * p.muY;
        // Close to standstill the tyre is a spring; damp it so the car sits still.
        if (carry < 3) {
          const slow = 1 - carry / 3;
          const share = (slow * slow * load) / p.refLoad;
          tx += slipX * 2600 * share;
          ty += slipY * 7000 * share;
          const cap = (longBoost !== 1 || latBoost !== 1)
            ? mu * Math.max(p.muX * longBoost, p.muY * latBoost) * load
            : mu * p.muX * load;
          const mag = Math.sqrt(tx * tx + ty * ty);
          if (mag > cap) {
            tx *= cap / mag;
            ty *= cap / mag;
          }
        }
        k.slideSpeed = m > 1 ? Math.sqrt(slipX * slipX + slipY * slipY) * Math.min(1, m - 1) : 0;
      } else {
        k.grip = 0;
        k.zx *= 0.95;
        k.zy *= 0.95;
        k.slip = k.slipRatio = k.slipTan = k.slideSpeed = 0;
      }
      k.fx = tx;
      k.fy = ty;
      const wx = fx * tx + sx * ty;
      const wy = fy * tx + sy * ty;
      const wz = fz * tx + sz * ty;
      // The tyre's normal force leans with the body: what the spring does not
      // carry goes through the links.
      const ax = wx + load * (nx - un * ux);
      const ay = wy + load * (ny - un * uy);
      const az = wz + load * (nz - un * uz);
      Fx += ax;
      Fy += ay;
      Fz += az;
      const longScale = brakeAid > 0 && tx < 0 ? 1 / brakeBoost : 1;
      const latRollScale = latBoost !== 1 ? 1 / latBoost : 1;
      if (longScale !== 1 || latRollScale !== 1) {
        const rwx = fx * (tx * longScale) + sx * (ty * latRollScale);
        const rwy = fy * (tx * longScale) + sy * (ty * latRollScale);
        const rwz = fz * (tx * longScale) + sz * (ty * latRollScale);
        const rax = rwx + load * (nx - un * ux);
        const ray = rwy + load * (ny - un * uy);
        const raz = rwz + load * (nz - un * uz);
        const mBaseX = cy * raz - cz * ray;
        const mBaseY = cz * rax - cx * raz;
        const mBaseZ = cx * ray - cy * rax;
        const mFullX = cy * az - cz * ay;
        const mFullY = cz * ax - cx * az;
        const mFullZ = cx * ay - cy * ax;
        const yawDelta = (mFullX - mBaseX) * ux + (mFullY - mBaseY) * uy + (mFullZ - mBaseZ) * uz;
        Tx += mBaseX + ux * yawDelta;
        Ty += mBaseY + uy * yawDelta;
        Tz += mBaseZ + uz * yawDelta;
      } else {
        Tx += cy * az - cz * ay;
        Ty += cz * ax - cx * az;
        Tz += cx * ay - cy * ax;
      }
      // Body-frame longitudinal force for the anti-dive / anti-squat linkage.
      k.link = k.anti * -(wx * bx + wy * by + wz * bz);
      k.wx = wx * rx + wy * ry + wz * rz;
      k.wy = load * un;
      if (sliding > 0) {
        Px += wx;
        Py += wy;
        Pz += wz;
        Pt += (cy * wz - cz * wy) * ux + (cz * wx - cx * wz) * uy + (cx * wy - cy * wx) * uz;
        Nx += nx * load;
        Ny += ny * load;
        Nz += nz * load;
        weight += load;
      }
    }

    // --- arcade: the slide's share. The difference between what it asks for and what the tyres do goes
    // onto the car where the tyres stand, each wheel by its load, so the springs feel it like any other force.
    if (weight > 500) {
      const l = 1 / Math.sqrt(Nx * Nx + Ny * Ny + Nz * Nz);
      const nx = Nx * l;
      const ny = Ny * l;
      const nz = Nz * l;
      const vn = vx * nx + vy * ny + vz * nz;
      let tx = vx - vn * nx;
      let ty = vy - vn * ny;
      let tz = vz - vn * nz;
      const tl = 1 / Math.sqrt(tx * tx + ty * ty + tz * tz + 1e-6);
      tx *= tl;
      ty *= tl;
      tz *= tl;
      const { along, across, turn } = this.slide;
      const m = p.mass;
      const dx = sliding * (m * (along * tx + across * (ty * nz - tz * ny)) - Px);
      const dy = sliding * (m * (along * ty + across * (tz * nx - tx * nz)) - Py);
      const dz = sliding * (m * (along * tz + across * (tx * ny - ty * nx)) - Pz);
      let done = 0;
      for (let i = 0; i < 4; i++) {
        const k = w[i]!;
        const part = k.load / weight;
        const ax = dx * part;
        const ay = dy * part;
        const az = dz * part;
        const mx = k.cy * az - k.cz * ay;
        const my = k.cz * ax - k.cx * az;
        const mz = k.cx * ay - k.cy * ax;
        Tx += mx;
        Ty += my;
        Tz += mz;
        done += mx * ux + my * uy + mz * uz;
        k.wx += ax * rx + ay * ry + az * rz;
      }
      Fx += dx;
      Fy += dy;
      Fz += dz;
      // About the car's own up axis: exactly the turning asked for, whatever the four parts add up to.
      const light = Math.min(1, weight / (0.6 * m * GRAVITY));
      const yaw = -sliding * (p.inertiaYaw * turn * light + Pt) - done;
      Tx += ux * yaw;
      Ty += uy * yaw;
      Tz += uz * yaw;
    }

    // --- suspension
    for (let i = 0; i < 4; i++) {
      const k = w[i]!;
      const o = w[i ^ 1]!;
      const t = k.travel;
      const rate = k.travelRate;
      const arb = nonSlide > 0 ? k.arb * (1 + 0.75 * nonSlide) : k.arb;
      let f = k.preload + k.spring * t + arb * (t - o.travel);
      // digressive damper: firm for body control, softer over sharp edges
      const c = rate > 0 ? k.bump : k.rebound;
      f += (c * rate) / (1 + Math.abs(rate) * 0.55);
      if (t > p.bumpTravel) {
        const e = t - p.bumpTravel;
        // Rubber: gives back much less than it takes, so a landing does not bounce.
        f += p.stopRate * e * (1 + e * 25) * (1 + clamp(rate * 1.5, -0.7, 0.7));
        if (!k.onStop) {
          k.onStop = true;
          if (rate > k.stopHit) k.stopHit = rate;
        }
      } else {
        if (t < p.bumpTravel - 0.01) k.onStop = false;
        if (t < -p.droopTravel) f += p.stopRate * (t + p.droopTravel) + 1500 * rate;
      }
      // lateral load transferred directly through the roll centre
      const axle = k.wx + o.wx;
      f += k.link + ((i & 1) === 0 ? 1 : -1) * ((axle * k.rollCentre) / k.trackWidth);
      up += f;
      const hx = k.ox;
      const hy = k.oy;
      const hz = k.oz;
      Tx += (hy * uz - hz * uy) * f;
      Ty += (hz * ux - hx * uz) * f;
      Tz += (hx * uy - hy * ux) * f;
      k.hubSpeed += dt * ((k.wy - f) / p.unsprungMass - GRAVITY * uy + swing);
    }

    // --- wheel spin: engine, differential, then brakes as pure friction
    const R = p.wheelRadius;
    const drv = this.drive;
    drv.omegaL = w[2].omega;
    drv.omegaR = w[3].omega;
    drv.substep(dt, throttle, -w[2].fx * R, -w[3].fx * R);
    w[2].omega = drv.omegaL;
    w[3].omega = drv.omegaR;
    w[0].omega -= (dt * w[0].fx * R) / p.wheelInertia;
    w[1].omega -= (dt * w[1].fx * R) / p.wheelInertia;
    const abs = this.assists.abs || arcade;
    for (let i = 0; i < 4; i++) {
      const k = w[i]!;
      let torque = ((wheelBrakeBoost !== 1 ? brake * wheelBrakeBoost : brake) + hillBrake) * (k.front ? p.brakeTorqueFront : p.brakeTorqueRear);
      if (yawHelp !== 0 && k.front && yawHelp > 0 === (i === 1)) {
        torque += Math.abs(yawHelp) * 0.45 * p.brakeTorqueFront;
      }
      if (abs && torque > 0 && Math.abs(k.vx) > 2.2) {
        const slip = k.vx > 0 ? -k.slipRatio : k.slipRatio;
        // Leave some of the tyre for cornering when it is already working sideways.
        const pk = k.peak;
        const lateral = Math.min(1, Math.abs(k.slipTan) / (p.peakSlipAngle * pk));
        const latCut = brakeAid > 0 ? 0.4 - 0.15 * brakeAid : 0.4;
        const target = p.peakSlipRatio * pk * (1.18 - latCut * lateral);
        if (slip > target) {
          k.absMul = Math.max(0.12, k.absMul - dt * 11 * Math.min(2, slip / target));
          if (!k.absHit) k.absHit = true;
        } else {
          k.absMul = Math.min(1, k.absMul + dt * 5);
          if (k.absMul >= 1) k.absHit = false;
        }
        if (k.absHit) this.absActive = true;
        torque *= k.absMul;
      } else {
        k.absMul = 1;
        k.absHit = false;
      }
      if (!k.front) torque += handbrake * p.handbrakeTorque;
      torque += k.drag * k.load * R;
      const dw = (torque * dt) / p.wheelInertia;
      if (k.omega > dw) k.omega -= dw;
      else if (k.omega < -dw) k.omega += dw;
      else k.omega = 0;
      k.rotation += k.omega * dt;
    }

    // --- air
    const air = 0.5 * p.airDensity * p.dragArea * v;
    Fx -= air * vx;
    Fy -= air * vy;
    Fz -= air * vz;
    const q = 0.5 * p.airDensity * v * v;
    const liftF = q * p.liftAreaFront;
    const liftR = q * p.liftAreaRear;
    Fx += ux * (liftF + liftR);
    Fy += uy * (liftF + liftR);
    Fz += uz * (liftF + liftR);
    // front lift raises the nose: + about the body's right axis
    const lift = liftF * p.cgToFront - liftR * p.cgToRear;
    Tx += rx * lift;
    Ty += ry * lift;
    Tz += rz * lift;

    // --- the crank's reaction rocks the body
    const rock = clamp(drv.crankAccel, -900, 900) * p.engineInertia;
    Tx -= bx * rock;
    Ty -= by * rock;
    Tz -= bz * rock;

    if (this.pivot !== 0) {
      const rate = -(ox * ux + oy * uy + oz * uz);
      // Enough to scrub four gripping tyres round while the engine pushes at the wall.
      const push = -clamp((this.pivot * 0.8 - rate) * 40000, -22000, 22000);
      Tx += ux * push;
      Ty += uy * push;
      Tz += uz * push;
    }

    // --- never end up on the roof
    if (uy < 0.8) {
      const f = (0.8 - uy) * 60000;
      Tx += -uz * f - this.wx * 1500;
      Tz += ux * f - this.wz * 1500;
    }

    // --- integrate: the springs carry the sprung mass, everything else moves together
    const sprung = p.mass - 4 * p.unsprungMass;
    const inv = 1 / p.mass;
    const extra = up / sprung;
    this.vx += dt * (Fx * inv + ux * extra);
    this.vy += dt * (Fy * inv + uy * extra - GRAVITY);
    this.vz += dt * (Fz * inv + uz * extra);

    const w1 = ox * rx + oy * ry + oz * rz;
    const w2 = ox * ux + oy * uy + oz * uz;
    const w3 = ox * bx + oy * by + oz * bz;
    const I1 = p.inertiaPitch;
    const I2 = p.inertiaYaw;
    const I3 = p.inertiaRoll;
    const a1 = (Tx * rx + Ty * ry + Tz * rz - (I3 - I2) * w2 * w3) / I1;
    const a2 = (Tx * ux + Ty * uy + Tz * uz - (I1 - I3) * w3 * w1) / I2;
    const a3 = (Tx * bx + Ty * by + Tz * bz - (I2 - I1) * w1 * w2) / I3;
    this.wx += dt * (rx * a1 + ux * a2 + bx * a3);
    this.wy += dt * (ry * a1 + uy * a2 + by * a3);
    this.wz += dt * (rz * a1 + uz * a2 + bz * a3);
    this.wx = clamp(this.wx, -12, 12);
    this.wy = clamp(this.wy, -12, 12);
    this.wz = clamp(this.wz, -12, 12);

    if (this.nearWall) this.walls(dt);

    this.x += dt * this.vx;
    this.y += dt * this.vy;
    this.z += dt * this.vz;
    for (let i = 0; i < 4; i++) {
      const k = w[i]!;
      // Suspension travel follows from the wheel's and the body's new speeds.
      const mount =
        (this.vx + this.wy * k.oz - this.wz * k.oy) * ux +
        (this.vy + this.wz * k.ox - this.wx * k.oz) * uy +
        (this.vz + this.wx * k.oy - this.wy * k.ox) * uz;
      const t = k.travel + dt * (k.hubSpeed - mount);
      if (t > 0.13 || t < -0.13) {
        // Metal on metal: the wheel moves with the body from here, no spring back.
        k.travel = t > 0 ? 0.13 : -0.13;
        k.hubSpeed = mount;
      } else k.travel = t;
    }

    const hx = this.wx * dt * 0.5;
    const hy = this.wy * dt * 0.5;
    const hz = this.wz * dt * 0.5;
    const { qx, qy, qz, qw } = this;
    const nx = qx + hx * qw + hy * qz - hz * qy;
    const ny = qy + hy * qw + hz * qx - hx * qz;
    const nz = qz + hz * qw + hx * qy - hy * qx;
    const nw = qw - hx * qx - hy * qy - hz * qz;
    const l = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz + nw * nw);
    this.qx = nx * l;
    this.qy = ny * l;
    this.qz = nz * l;
    this.qw = nw * l;
    this.updateAxes();
  }

  private setAxes(
    rx: number, ry: number, rz: number,
    ux: number, uy: number, uz: number,
    bx: number, by: number, bz: number,
  ): void {
    const t = rx + uy + bz;
    if (t > 0) {
      const s = Math.sqrt(t + 1) * 2;
      this.qw = 0.25 * s;
      this.qx = (uz - by) / s;
      this.qy = (bx - rz) / s;
      this.qz = (ry - ux) / s;
    } else if (rx > uy && rx > bz) {
      const s = Math.sqrt(1 + rx - uy - bz) * 2;
      this.qw = (uz - by) / s;
      this.qx = 0.25 * s;
      this.qy = (ux + ry) / s;
      this.qz = (bx + rz) / s;
    } else if (uy > bz) {
      const s = Math.sqrt(1 + uy - rx - bz) * 2;
      this.qw = (bx - rz) / s;
      this.qx = (ux + ry) / s;
      this.qy = 0.25 * s;
      this.qz = (by + uz) / s;
    } else {
      const s = Math.sqrt(1 + bz - rx - uy) * 2;
      this.qw = (ry - ux) / s;
      this.qx = (bx + rz) / s;
      this.qy = (by + uz) / s;
      this.qz = 0.25 * s;
    }
  }

  private updateAxes(): void {
    const { qx, qy, qz, qw } = this;
    this.rx = 1 - 2 * (qy * qy + qz * qz);
    this.ry = 2 * (qx * qy + qz * qw);
    this.rz = 2 * (qx * qz - qy * qw);
    this.ux = 2 * (qx * qy - qz * qw);
    this.uy = 1 - 2 * (qx * qx + qz * qz);
    this.uz = 2 * (qy * qz + qx * qw);
    this.bx = 2 * (qx * qz + qy * qw);
    this.by = 2 * (qy * qz - qx * qw);
    this.bz = 1 - 2 * (qx * qx + qy * qy);
  }

  private locate(): void {
    this.track.sampleSurface(this.x, this.z, this.body, this.body.s);
  }

  // -------------------------------------------------------------------------
  // Barriers: the track's left and right limits against points on the body
  // -------------------------------------------------------------------------

  private prepareWalls(): void {
    const f = this.track.frameAt(this.body.s, this.frame);
    const speed = Math.sqrt(this.vx * this.vx + this.vz * this.vz);
    const reach = 2.6 + 1.0 + speed * SIM_DT;
    const near = this.body.d - reach < f.leftLimit || this.body.d + reach > f.rightLimit;
    // The corners' places on the track are only kept up to date near a barrier. Coming
    // back to one, start from where the car is now, not from where it last touched.
    if (near && !this.nearWall) this.cornerS.fill(this.body.s);
    this.nearWall = near;
    this.scrapeNow = 0;
    this.frontTouch = false;
  }

  private walls(dt: number): void {
    const p = this.p;
    const c = this.cs;
    const aim = this.aim;
    let any = false;
    const pace = Math.sqrt(this.vx * this.vx + this.vz * this.vz);
    const slow = clamp(0.15 + pace / 7, 0.15, 1);
    for (let i = 0; i < CORNERS; i++) {
      const lx = (i & 1) === 0 ? -p.halfWidth : p.halfWidth;
      const lz = i < 2 ? -p.halfLength : i < 4 ? p.halfLength : 0;
      const ox = this.rx * lx + this.bx * lz;
      const oz = this.rz * lx + this.bz * lz;
      const s = this.track.sampleSurface(this.x + ox, this.z + oz, this.cornerSample, this.cornerS[i]!);
      this.cornerS[i] = s.s;
      const f = this.track.frameAt(s.s, this.cornerFrame);
      const len = 1 / Math.sqrt(f.right[0] * f.right[0] + f.right[2] * f.right[2]);
      const o = i * 8;
      c[o] = ox;
      c[o + 1] = oz;
      // normal points from the wall into the road
      const toRight = f.rightLimit - s.d;
      const toLeft = s.d - f.leftLimit;
      const sign = toRight < toLeft ? -1 : 1;
      c[o + 2] = sign * f.right[0] * len;
      c[o + 3] = sign * f.right[2] * len;
      const gap = sign < 0 ? toRight : toLeft;
      c[o + 4] = gap;
      c[o + 5] = 0;
      if (gap < 0.6) {
        any = true;
        const kind = sign < 0 ? f.rightBarrier : f.leftBarrier;
        // Grippy at speed, so a wall never pays; slippery at a crawl, so it never holds the car.
        const rough = kind === 'guardrail' ? 0.45 : kind === 'rock' ? 0.7 : 0.55;
        c[o + 6] = rough * slow;
        if (gap < 0.05) {
          this.scrapeKind = kind;
          if (i < 2) this.frontTouch = true;
        }
        // Record the approach speed before anything is resolved.
        const vn = -((this.vx + this.wy * oz) * c[o + 2]! + (this.vz - this.wy * ox) * c[o + 3]!);
        if (vn * dt > gap && vn > this.hitSpeed && vn > 0.6) {
          this.hitSpeed = vn;
          this.hitX = this.x + ox;
          this.hitY = this.y;
          this.hitZ = this.z + oz;
          this.hitNx = c[o + 2]!;
          this.hitNz = c[o + 3]!;
          this.hitKind = kind;
        }
      }
    }
    if (!any) return;

    const im = 1 / p.mass;
    // A corner folds as it hits, so a knock turns the car about half as much as a rigid box.
    const iI = 0.5 / p.inertiaYaw;
    let total = 0;
    // What each corner should be left with, decided before any of them is pushed.
    for (let i = 0; i < CORNERS; i++) {
      const o = i * 8;
      const gap = c[o + 4]!;
      c[o + 5] = 0;
      c[o + 7] = 0;
      if (gap >= 0.6) continue;
      const vn =
        (this.vx + this.wy * c[o + 1]!) * c[o + 2]! + (this.vz - this.wy * c[o]!) * c[o + 3]!;
      // Allowed to come right up to the wall within this slice, not through it.
      const floor = gap > 0 ? -gap / dt : 0;
      aim[i] = vn < floor && vn < -1.5 ? Math.max(floor, -0.12 * vn) : floor;
    }
    // Impulses add up over the passes and may be taken back, so a blow on two corners
    // ends up shared between them instead of spinning the car off the first.
    const passes = this.hitSpeed > 0 ? 24 : 5;
    for (let it = 0; it < passes; it++) {
      for (let i = 0; i < CORNERS; i++) {
        const o = i * 8;
        const gap = c[o + 4]!;
        if (gap >= 0.6) continue;
        const ox = c[o]!;
        const oz = c[o + 1]!;
        const nx = c[o + 2]!;
        const nz = c[o + 3]!;
        const vn = (this.vx + this.wy * oz) * nx + (this.vz - this.wy * ox) * nz; // negative = into the wall
        const armN = oz * nx - ox * nz;
        const was = c[o + 5]!;
        const now = Math.max(0, was + (aim[i]! - vn) / (im + armN * armN * iI));
        const j = now - was;
        if (now === 0 && j === 0) continue;
        c[o + 5] = now;
        this.vx += j * nx * im;
        this.vz += j * nz * im;
        this.wy += j * armN * iI;
        total += j;
        // Scraping friction along the wall. Bodywork slides and folds: the drag slows
        // the car far more than it turns it, so a touch leaves the nose down the road.
        const tx = -nz;
        const tz = nx;
        const vt = (this.vx + this.wy * oz) * tx + (this.vz - this.wy * ox) * tz;
        const armT = oz * tx - ox * tz;
        const cap = c[o + 6]! * now;
        const wasT = c[o + 7]!;
        const nowT = clamp(wasT - vt / (im + armT * armT * iI * 0.5), -cap, cap);
        const jt = nowT - wasT;
        c[o + 7] = nowT;
        this.vx += jt * tx * im;
        this.vz += jt * tz * im;
        this.wy += jt * armT * iI * 0.5;
      }
    }
    // Crumpling and grinding cost speed for as long as the contact lasts.
    if (total > 0 && pace > 4) {
      const keep = 1 - (p.wallDrag * dt * Math.min(1, (pace - 4) / 4)) / pace;
      this.vx *= keep;
      this.vz *= keep;
    }
    // Last word: no corner may still be closing on a wall it touches.
    let px = 0;
    let pz = 0;
    let deepest = 0;
    for (let i = 0; i < CORNERS; i++) {
      const o = i * 8;
      const gap = c[o + 4]!;
      if (gap < deepest) {
        deepest = gap;
        px = c[o + 2]!;
        pz = c[o + 3]!;
      }
    }
    if (deepest < 0) {
      const push = Math.min(-deepest * 0.35, 0.02);
      this.x += px * push;
      this.z += pz * push;
    }
    const along = Math.sqrt(this.vx * this.vx + this.vz * this.vz);
    const force = total / dt / (p.mass * GRAVITY);
    const amount = clamp(0.25 * Math.min(1, along / 6) * (total > 0 ? 1 : 0) + force * 0.35, 0, 1) * Math.min(1, along);
    if (amount > this.scrapeNow) this.scrapeNow = amount;
  }

  private flushImpact(): void {
    this.hitQuiet -= SIM_DT;
    if (this.hitSpeed > 0) {
      if (this.hitQuiet <= 0) {
        const o = this.event(EV_IMPACT, this.hitSpeed, this.hitX);
        if (o >= 0) {
          const e = this.ev;
          e[o + 3] = this.hitY;
          e[o + 4] = this.hitZ;
          e[o + 5] = this.hitNx;
          e[o + 6] = 0;
          e[o + 7] = this.hitNz;
          this.evKind[this.evCount - 1] = this.hitKind;
        }
      }
      this.hitQuiet = 0.12;
      this.driver.dropCourse();
      this.hitSpeed = 0;
    }
    this.scrape += (this.scrapeNow - this.scrape) * (this.scrapeNow > this.scrape ? 0.5 : 0.12);
    if (this.scrape < 0.002) {
      this.scrape = 0;
      this.scrapeKind = 'none';
    }
  }

  private airAndStops(): void {
    let ground = 0;
    for (let i = 0; i < 4; i++) {
      const k = this.w[i]!;
      if (k.grounded) ground++;
      if (k.stopHit > 0.35) this.event(EV_BOTTOM, i, k.stopHit);
      k.stopHit = 0;
    }
    if (ground === 0) {
      this.airTime += SIM_DT;
      const n = this.body.normal;
      this.fall = Math.max(0, -(this.vx * n[0] + this.vy * n[1] + this.vz * n[2]));
    } else {
      if (this.airTime > 0.12) this.event(EV_LANDING, this.fall, 0);
      this.airTime = 0;
    }
  }

  private writeState(ax: number, ay: number, az: number): void {
    const s = this.state;
    const p = this.p;
    const drv = this.drive;
    const d = this.driver;
    s.time = this.time;
    s.position[0] = this.x;
    s.position[1] = this.y;
    s.position[2] = this.z;
    s.orientation[0] = this.qx;
    s.orientation[1] = this.qy;
    s.orientation[2] = this.qz;
    s.orientation[3] = this.qw;
    s.velocity[0] = this.vx;
    s.velocity[1] = this.vy;
    s.velocity[2] = this.vz;
    s.angularVelocity[0] = this.wx;
    s.angularVelocity[1] = this.wy;
    s.angularVelocity[2] = this.wz;
    s.localVelocity[0] = this.vx * this.rx + this.vy * this.ry + this.vz * this.rz;
    s.localVelocity[1] = this.vx * this.ux + this.vy * this.uy + this.vz * this.uz;
    s.localVelocity[2] = this.vx * this.bx + this.vy * this.by + this.vz * this.bz;
    s.speed = -s.localVelocity[2];
    const m = MAX_REPORTED_ACCEL;
    s.localAcceleration[0] = clamp(ax * this.rx + ay * this.ry + az * this.rz, -m, m);
    s.localAcceleration[1] = clamp(ax * this.ux + ay * this.uy + az * this.uz, -m, m);
    s.localAcceleration[2] = clamp(ax * this.bx + ay * this.by + az * this.bz, -m, m);
    const e = s.engine;
    e.rpm = drv.rpm;
    e.throttle = drv.throttle;
    e.load = drv.load;
    e.torque = drv.torque;
    e.limiter = drv.limiter;
    s.gear = drv.gear;
    s.shifting = drv.shifting;
    s.clutch = drv.clutch;
    s.steeringWheelAngle = d.angle * p.steeringRatio;
    s.steerInput = clamp(d.angle / d.limit, -1, 1);
    s.brake = this.brakeOut;
    s.handbrake = d.handbrake;
    s.absActive = this.absActive;
    s.tcActive = this.tc < 0.93 || this.air0 > this.trim + 0.05;
    s.s = this.body.s;
    s.d = this.body.d;
    s.onRoad = this.body.onRoad;
    s.scrape = this.scrape;
    s.scrapeBarrier = this.scrapeKind;
    for (let i = 0; i < 4; i++) {
      const k = this.w[i]!;
      const o = s.wheels[i]!;
      o.position[0] = this.x + k.ox;
      o.position[1] = this.y + k.oy;
      o.position[2] = this.z + k.oz;
      o.contact[0] = this.x + k.cx;
      o.contact[1] = this.y + k.cy;
      o.contact[2] = this.z + k.cz;
      o.grounded = k.grounded;
      o.compression = k.travel + p.droopTravel;
      o.compressionRate = k.travelRate;
      o.angularVelocity = k.omega;
      o.rotation = k.rotation;
      o.steerAngle = k.steer;
      o.slipRatio = k.slipRatio;
      o.slipAngle = Math.atan(k.slipTan);
      o.load = k.load;
      o.fx = k.fx;
      o.fy = k.fy;
      o.slide = k.slip;
      o.slideSpeed = k.slideSpeed;
      o.surface = k.sample.kind;
      o.roughness = k.sample.roughness;
      o.wetness = k.sample.wetness;
    }
  }
}
