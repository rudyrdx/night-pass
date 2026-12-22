/**
 * Stand-in vehicle: a kinematic bicycle model that follows the Track contract
 * and fills every field of VehicleState with plausible values. It has no
 * tyres or suspension; it exists so the game runs before src/sim lands.
 */
import { approach, clamp, qFromHeadingPitchRoll, qrotate } from '../math';
import {
  SIM_DT,
  type Assists,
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
} from '../types';

const G = 9.81;
const CG_HEIGHT = 0.5;

const INFO: VehicleInfo = {
  name: 'Stand-in saloon',
  mass: 1050,
  wheelbase: 2.5,
  trackFront: 1.4,
  trackRear: 1.4,
  wheelRadius: 0.29,
  wheelPositions: [
    [-0.7, -0.21, -1.25],
    [0.7, -0.21, -1.25],
    [-0.7, -0.21, 1.25],
    [0.7, -0.21, 1.25],
  ],
  bodyHalfExtents: [0.82, 0.65, 2.1],
  cylinders: 4,
  idleRpm: 800,
  peakTorqueRpm: 4200,
  peakPowerRpm: 5800,
  limiterRpm: 6500,
  gearRatios: [3.6, 2.1, 1.4, 1.0, 0.8],
  reverseRatio: 3.5,
  finalDrive: 4.1,
  maxSteeringWheelAngle: 7.8,
};

function newWheel(): WheelState {
  return {
    position: [0, 0, 0],
    contact: [0, 0, 0],
    grounded: true,
    compression: 0.08,
    compressionRate: 0,
    angularVelocity: 0,
    rotation: 0,
    steerAngle: 0,
    slipRatio: 0,
    slipAngle: 0,
    load: (INFO.mass * G) / 4,
    fx: 0,
    fy: 0,
    slide: 0,
    slideSpeed: 0,
    surface: 'asphalt',
    roughness: 0.15,
    wetness: 0,
  };
}

function newSample(): SurfaceSample {
  return { height: 0, normal: [0, 1, 0], kind: 'asphalt', wetness: 0, grip: 1, rollingResistance: 0.012, roughness: 0.1, s: 0, d: 0, onRoad: true };
}

function newFrame(): TrackFrame {
  return {
    s: 0, position: [0, 0, 0], tangent: [0, 0, -1], right: [1, 0, 0], up: [0, 1, 0], halfWidth: 4,
    leftLimit: -6, rightLimit: 6, leftBarrier: 'none', rightBarrier: 'none', curvature: 0, grade: 0, bank: 0,
  };
}

/** Flat-ish torque curve, N·m at full throttle. */
function torqueAt(rpm: number): number {
  const x = clamp((rpm - 1000) / 5800, 0, 1);
  return 120 + 60 * Math.sin(Math.PI * clamp(x * 1.15, 0, 1)) - 25 * x * x;
}

export function createStubSim(track: Track): VehicleSim {
  const state: VehicleState = {
    time: 0,
    position: [0, CG_HEIGHT, 0],
    orientation: [0, 0, 0, 1],
    velocity: [0, 0, 0],
    angularVelocity: [0, 0, 0],
    localVelocity: [0, 0, 0],
    speed: 0,
    localAcceleration: [0, 0, 0],
    engine: { rpm: INFO.idleRpm, throttle: 0, load: 0, torque: 0, limiter: false, running: true },
    gear: 1,
    shifting: false,
    clutch: 1,
    steeringWheelAngle: 0,
    steerInput: 0,
    brake: 0,
    handbrake: 0,
    absActive: false,
    tcActive: false,
    wheels: [newWheel(), newWheel(), newWheel(), newWheel()],
    s: 0,
    d: 0,
    onRoad: true,
    scrape: 0,
    scrapeBarrier: 'none',
  };
  const assists: Assists = { abs: true, tractionControl: true, stability: true, autoShift: true, autoClutch: true, steeringHelp: 0.5 };
  const events: SimEvent[] = [];
  const sample = newSample();
  const frame = newFrame();
  const tmp: Vec3 = [0, 0, 0];

  let x = 0;
  let z = 0;
  let heading = 0;
  let v = 0;
  let steer = 0; // -1..1 after shaping
  let throttle = 0;
  let brake = 0;
  let shiftTimer = 0;
  let reverseHold = 0;
  let pitch = 0;
  let roll = 0;
  let hintS = 0;

  function place(): void {
    track.sampleSurface(x, z, sample, hintS);
    hintS = sample.s;
    const fx = -Math.sin(heading), fz = -Math.cos(heading);
    const rx = Math.cos(heading), rz = -Math.sin(heading);
    const n = sample.normal;
    const ny = Math.max(n[1], 0.2);
    const slopeF = -(n[0] * fx + n[2] * fz) / ny;
    const slopeR = -(n[0] * rx + n[2] * rz) / ny;
    state.position[0] = x;
    state.position[1] = sample.height + CG_HEIGHT;
    state.position[2] = z;
    qFromHeadingPitchRoll(state.orientation, heading, Math.atan(slopeF) + pitch, Math.atan(slopeR) + roll);
    state.s = sample.s;
    state.d = sample.d;
    state.onRoad = sample.onRoad;
    for (let i = 0; i < 4; i++) {
      const w = state.wheels[i];
      qrotate(tmp, state.orientation, INFO.wheelPositions[i]);
      w.position[0] = x + tmp[0];
      w.position[1] = state.position[1] + tmp[1];
      w.position[2] = z + tmp[2];
      w.contact[0] = w.position[0];
      w.contact[1] = w.position[1] - INFO.wheelRadius;
      w.contact[2] = w.position[2];
      w.surface = sample.kind;
      w.roughness = sample.roughness;
      w.wetness = sample.wetness;
    }
  }

  function reset(pose: StartPose): void {
    track.frameAt(pose.s, frame);
    track.toWorld(pose.s, pose.d, tmp);
    x = tmp[0];
    z = tmp[2];
    heading = Math.atan2(-frame.tangent[0], -frame.tangent[2]);
    v = pose.speed ?? 0;
    steer = 0;
    throttle = 0;
    brake = 0;
    shiftTimer = 0;
    reverseHold = 0;
    pitch = 0;
    roll = 0;
    hintS = pose.s;
    state.time = 0;
    state.gear = 1;
    state.shifting = false;
    state.scrape = 0;
    state.scrapeBarrier = 'none';
    state.engine.rpm = INFO.idleRpm;
    for (const w of state.wheels) {
      w.rotation = 0;
      w.angularVelocity = v / INFO.wheelRadius;
    }
    events.length = 0;
    place();
    state.speed = v;
    state.velocity[0] = -Math.sin(heading) * v;
    state.velocity[1] = 0;
    state.velocity[2] = -Math.cos(heading) * v;
  }

  function shift(to: number): void {
    if (to === state.gear) return;
    events.push({ type: 'shift', from: state.gear, to });
    state.gear = to;
    shiftTimer = 0.22;
  }

  function step(c: Controls): void {
    const dt = SIM_DT;
    const speedAbs = Math.abs(v);

    // --- shape the inputs when they come from keys -------------------------
    let wantThrottle = c.throttle;
    let wantBrake = c.brake;
    if (state.gear === -1) {
      wantThrottle = c.brake;
      wantBrake = c.throttle;
    }
    if (c.analog) {
      steer = clamp(c.steer, -1, 1);
      throttle = wantThrottle;
      brake = wantBrake;
    } else {
      const returning = Math.abs(c.steer) < 0.01 || Math.sign(c.steer) !== Math.sign(steer);
      steer = approach(steer, c.steer, (returning ? 4.5 : 2.6) * dt);
      throttle = approach(throttle, wantThrottle, dt / 0.12);
      brake = approach(brake, wantBrake, dt / 0.08);
    }

    // --- gearbox ------------------------------------------------------------
    if (speedAbs < 0.5 && c.throttle < 0.05 && c.brake > 0.5 && state.gear !== -1) {
      reverseHold += dt;
      if (reverseHold > 0.45) shift(-1);
    } else if (state.gear === -1 && speedAbs < 0.5 && c.throttle > 0.3) {
      shift(1);
      reverseHold = 0;
    } else {
      reverseHold = 0;
    }
    if (shiftTimer > 0) shiftTimer -= dt;
    state.shifting = shiftTimer > 0;
    const ratio = state.gear === -1 ? -INFO.reverseRatio : state.gear === 0 ? 0 : INFO.gearRatios[state.gear - 1];
    const wheelRpm = (v / INFO.wheelRadius) * (60 / (2 * Math.PI));
    let rpm = Math.abs(wheelRpm * ratio * INFO.finalDrive);
    if (state.gear > 0 && !state.shifting) {
      const manual = !assists.autoShift;
      if ((manual ? c.shiftUp : rpm > 6100) && state.gear < INFO.gearRatios.length) shift(state.gear + 1);
      else if ((manual ? c.shiftDown : rpm < 2500) && state.gear > 1) shift(state.gear - 1);
    }
    const limiter = rpm > INFO.limiterRpm;
    rpm = clamp(rpm, INFO.idleRpm, INFO.limiterRpm);

    // --- along the car ------------------------------------------------------
    const tq = state.shifting || limiter ? 0 : torqueAt(rpm) * throttle;
    const drive = (tq * ratio * INFO.finalDrive * 0.9) / INFO.wheelRadius;
    const grip = sample.grip;
    const maxDrive = INFO.mass * G * 0.55 * grip;
    const fDrive = clamp(drive, -maxDrive, maxDrive);
    const dir = v >= 0 ? 1 : -1;
    const moving = speedAbs > 0.05;
    const fBrake = moving ? dir * brake * INFO.mass * G * 0.95 * grip : 0;
    const fDrag = 0.42 * v * speedAbs;
    const fRoll = moving ? dir * sample.rollingResistance * INFO.mass * G : 0;
    const fEngineBrake = moving && throttle < 0.02 && state.gear !== 0 ? dir * 350 * (rpm / INFO.limiterRpm) * Math.abs(ratio) * 0.4 : 0;
    const fHandbrake = moving ? dir * c.handbrake * INFO.mass * G * 0.4 : 0;
    const fGrade = -INFO.mass * G * 0; // the stand-in ignores gravity along the road
    let aLong = (fDrive - fBrake - fDrag - fRoll - fEngineBrake - fHandbrake + fGrade) / INFO.mass;
    let vNext = v + aLong * dt;
    if (moving && Math.sign(vNext) !== Math.sign(v) && Math.abs(fDrive) < 1) vNext = 0; // brakes stop, they do not reverse
    if (!moving && Math.abs(fDrive) < 1) vNext = 0;
    aLong = (vNext - v) / dt;
    v = vNext;

    // --- turning ------------------------------------------------------------
    const aLatMax = 0.85 * G * grip;
    const lockAtSpeed = Math.atan((INFO.wheelbase * aLatMax) / Math.max(v * v, 1)) * 1.1;
    const lock = Math.min(0.58, lockAtSpeed);
    const wheelAngle = steer * lock; // + = right
    let yawRate = (v / INFO.wheelbase) * Math.tan(wheelAngle); // + = turning right
    const aLat = clamp(v * yawRate, -aLatMax, aLatMax);
    if (speedAbs > 1) yawRate = aLat / v;
    heading -= yawRate * dt;

    x += -Math.sin(heading) * v * dt;
    z += -Math.cos(heading) * v * dt;

    // --- barriers, in track space -------------------------------------------
    track.sampleSurface(x, z, sample, hintS);
    hintS = sample.s;
    track.frameAt(sample.s, frame);
    const half = INFO.bodyHalfExtents[0];
    let scrape = 0;
    let over = 0;
    let barrier = frame.rightBarrier;
    if (sample.d > frame.rightLimit - half) {
      over = sample.d - (frame.rightLimit - half);
    } else if (sample.d < frame.leftLimit + half) {
      over = sample.d - (frame.leftLimit + half);
      barrier = frame.leftBarrier;
    }
    if (over !== 0) {
      x -= frame.right[0] * over;
      z -= frame.right[2] * over;
      const tangentHeading = Math.atan2(-frame.tangent[0], -frame.tangent[2]);
      let diff = heading - tangentHeading;
      while (diff > Math.PI) diff -= 2 * Math.PI;
      while (diff < -Math.PI) diff += 2 * Math.PI;
      const backwards = Math.abs(diff) > Math.PI / 2;
      const closing = Math.abs(v * Math.sin(diff));
      if (closing > 1.5 && state.scrape === 0) {
        events.push({ type: 'impact', speed: closing, position: [x, sample.height + 0.4, z], normal: [-Math.sign(over) * frame.right[0], 0, -Math.sign(over) * frame.right[2]], barrier });
      }
      if (!backwards) heading -= diff * Math.min(1, 6 * dt);
      v *= 1 - Math.min(0.9, 1.2 * dt + closing * 0.01);
      scrape = clamp(speedAbs / 30, 0.05, 1);
    }
    state.scrape = scrape;
    state.scrapeBarrier = scrape > 0 ? barrier : 'none';

    // --- body attitude from acceleration, eased -----------------------------
    pitch += (clamp(aLong, -12, 6) * 0.0045 - pitch) * Math.min(1, 8 * dt);
    roll += (aLat * 0.005 - roll) * Math.min(1, 8 * dt);
    place();

    // --- fill the rest of the state -----------------------------------------
    state.time += dt;
    state.speed = v;
    state.velocity[0] = -Math.sin(heading) * v;
    state.velocity[1] = 0;
    state.velocity[2] = -Math.cos(heading) * v;
    state.angularVelocity[0] = 0;
    state.angularVelocity[1] = -yawRate;
    state.angularVelocity[2] = 0;
    state.localVelocity[0] = 0;
    state.localVelocity[1] = 0;
    state.localVelocity[2] = -v;
    state.localAcceleration[0] = aLat;
    state.localAcceleration[1] = 0;
    state.localAcceleration[2] = -aLong;
    state.engine.rpm = rpm;
    state.engine.throttle = throttle;
    state.engine.load = throttle > 0.02 ? throttle : moving ? -clamp(rpm / INFO.limiterRpm, 0, 1) * 0.6 : 0;
    state.engine.torque = tq;
    state.engine.limiter = limiter;
    state.clutch = state.shifting ? 0 : 1;
    state.steerInput = steer;
    state.steeringWheelAngle = (wheelAngle / 0.58) * INFO.maxSteeringWheelAngle;
    state.brake = brake;
    state.handbrake = c.handbrake;
    state.absActive = false;
    state.tcActive = Math.abs(drive) > maxDrive;
    const slide = clamp(Math.abs(aLat) / aLatMax, 0, 1.2);
    const loadShiftLong = (INFO.mass * aLong * CG_HEIGHT) / INFO.wheelbase / 2;
    const loadShiftLat = (INFO.mass * aLat * CG_HEIGHT) / INFO.trackFront / 2;
    for (let i = 0; i < 4; i++) {
      const w = state.wheels[i];
      const front = i < 2;
      const right = i % 2 === 1;
      w.steerAngle = front ? wheelAngle : 0;
      w.angularVelocity = v / INFO.wheelRadius;
      w.rotation += w.angularVelocity * dt;
      w.load = Math.max(0, (INFO.mass * G) / 4 + (front ? -loadShiftLong : loadShiftLong) + (right ? -loadShiftLat : loadShiftLat));
      w.compression = clamp(0.08 + (w.load - (INFO.mass * G) / 4) / 60000, 0, 0.16);
      w.slipAngle = Math.sign(aLat) * slide * 0.1;
      w.slipRatio = front ? 0 : clamp(drive / maxDrive - 1, -0.2, 0.3) * (Math.abs(drive) > maxDrive ? 1 : 0);
      w.fx = front ? -fBrake * 0.3 : fDrive / 2 - fBrake * 0.2;
      w.fy = (INFO.mass * aLat) / 4;
      w.slide = slide;
      w.slideSpeed = slide > 0.9 ? (slide - 0.9) * speedAbs * 0.5 : 0;
    }
  }

  return {
    info: INFO,
    state,
    reset,
    step,
    drainEvents(out: SimEvent[]): void {
      for (const e of events) out.push(e);
      events.length = 0;
    },
    getAssists: () => ({ ...assists }),
    setAssists(a: Partial<Assists>): void {
      Object.assign(assists, a);
    },
  };
}
