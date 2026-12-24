/**
 * The camera: a small action camera worn at the driver's head.
 *
 * Pure maths. No three.js, no DOM, no Math.random, no allocation in update().
 * Every filter is solved exactly for the length of the frame, so the motion is
 * the same at 60, 72 or 144 frames a second.
 *
 * Signs inside this file: gaze and look angles are + to the RIGHT and + UP.
 * They become body-frame rotations (+Y turns left) only in compose().
 */
import type {
  CameraMount,
  CameraState,
  Controls,
  DriveMode,
  Pose,
  Quat,
  Track,
  TrackFrame,
  Vec3,
  VehicleInfo,
  VehicleState,
  WheelState,
} from '../core/types';
import { DASHCAM_MOUNT, DRIVER_EYE } from '../car/layout';
import { LowPass, Spring, clamp, finite, smoothstep, softClip } from './filters';
import { fovOf, fovScale } from './fov';
import { noise, shiver } from './noise';
import { CAMERA as C } from './params';

export { CAMERA } from './params';

export interface CameraRigOptions {
  /** 0 = bolted to the car, 1 = full motion. Default CAMERA.defaultIntensity. */
  intensity?: number;
  seed?: number;
  /** Rest positions in the body frame. Default DRIVER_EYE and DASHCAM_MOUNT of src/car/layout.ts. */
  eye?: Vec3;
  dash?: Vec3;
  /** Changes to the framing of the head mount. */
  framing?: Partial<Framing>;
}

/** What the picture shows with the car at rest. */
export interface Framing {
  /** Metres added to the mount's rest position, body frame: [right, up, back]. */
  eyeOffset: Vec3;
  /** Radians, + up. */
  pitch: number;
  /** Horizontal field of view at 16:9, radians, before the widening at speed. */
  fovX: number;
}

export interface CameraRig {
  readonly mount: CameraMount;
  /** Rest position of the present mount in the body frame, framing.eyeOffset included. */
  readonly eye: Readonly<Vec3>;
  /** Of the present mount. May be changed at any time, for tuning against the real cabin. */
  readonly framing: Framing;
  /**
   * Call once per rendered frame. Fills and returns `out`. `drive` is `FrameContext.drive`; missing means
   * 'realistic'. In 'arcade' the head turns into a slide (CAMERA.drift); nothing else differs.
   */
  update(vehicle: VehicleState, pose: Pose, controls: Controls, dt: number, out: CameraState, drive?: DriveMode): CameraState;
  /**
   * Mouse look. Pass movementX and movementY times a sensitivity in radians:
   * dxRad + looks right, dyRad + looks DOWN. The view drifts back by itself.
   */
  look(dxRad: number, dyRad: number): void;
  /** Switch the mount. The switch is a cut: it leaves no trace in the velocities. */
  setMount(mount: CameraMount): void;
  /** 0..1. */
  readonly intensity: number;
  /** May be changed at any time. Mouse look and the resting pitch are not affected. */
  setIntensity(value: number): void;
  /**
   * The player's setting, in degrees of the driver's view (CAMERA.fieldOfView): every mount is widened or narrowed by
   * the same factor. `framing` stays as it was designed. May be changed at any time.
   */
  setFieldOfView(degrees: number): void;
  /** Forget all motion. A car that jumps to another place is noticed without this. */
  reset(): void;
}

export function createCameraRig(info: VehicleInfo, track: Track, opts: CameraRigOptions = {}): CameraRig {
  return new Rig(info, track, opts);
}

const TAU = Math.PI * 2;

class Rig implements CameraRig {
  readonly eye: Vec3 = [0, 0, 0];
  mount: CameraMount = 'head';
  private readonly places: Record<CameraMount, Vec3>;
  private readonly framings: Record<CameraMount, Framing>;
  private cut = false;
  private amount = 0;
  private lensScale = 1;
  private readonly seed: number;
  private readonly track: Track;
  private readonly idleRpm: number;
  private readonly limiterRpm: number;

  private started = false;
  private time = 0;

  // Head on neck.
  private readonly headX = new Spring(C.head.omega[0]);
  private readonly headY = new Spring(C.head.omega[1]);
  private readonly headZ = new Spring(C.head.omega[2]);
  private readonly nod = new Spring(C.head.nodOmega);
  private readonly steadyPitch = new LowPass(C.steady.time);
  private readonly level = new Spring(C.steady.rollOmega);
  private levelTarget = 0;

  // Where the driver looks.
  private readonly gazeYaw = new Spring(C.gaze.omega);
  private readonly gazePitch = new Spring(C.gaze.omega);
  private gazeYawTarget = 0;
  private gazePitchTarget = 0;

  // Arcade: looking into a slide. The course is the velocity over the ground, world x and z.
  private readonly courseX = new Spring(C.drift.omega);
  private readonly courseZ = new Spring(C.drift.omega);
  private readonly arcade = new Spring(C.drift.omega);
  private driftYaw = 0;

  // Mouse look.
  private readonly lookYaw = new Spring(C.look.omega);
  private readonly lookPitch = new Spring(C.look.omega);
  private lookYawTarget = 0;
  private lookPitchTarget = 0;
  private lookIdle = 0;
  private lookMoved = false;

  // Vibration.
  private readonly rpm = new LowPass(C.engine.smoothing);
  private readonly engineLevel = new LowPass(C.engine.smoothing);
  private enginePhase = 0;
  private engineHz = 0;
  private readonly roadLevel = new LowPass(C.road.smoothing);
  private roadPhase = 0;
  private roadRate = 0;

  // Ribbed edge lines.
  private readonly ribsLeft = new LowPass(C.ribs.smoothing);
  private readonly ribsRight = new LowPass(C.ribs.smoothing);

  // Knocks.
  private readonly kickX = new Spring(C.kick.omega, C.kick.damping);
  private readonly kickY = new Spring(C.kick.omega, C.kick.damping);
  private readonly kickZ = new Spring(C.kick.omega, C.kick.damping);
  private readonly kickPitch = new Spring(C.kick.omega, C.kick.damping);
  private readonly kickYaw = new Spring(C.kick.omega, C.kick.damping);
  private readonly kickRoll = new Spring(C.kick.omega, C.kick.damping);
  private readonly lastCompression = [0, 0, 0, 0];
  private readonly lastVehicleVelocity: Vec3 = [0, 0, 0];
  private lastVehicleTime = 0;

  private readonly widen = new LowPass(C.lens.widenLag);
  private shake = 0;

  // This frame's body pose and the last output.
  private readonly bodyPosition: Vec3 = [0, 0, 0];
  private readonly bodyOrientation: Quat = [0, 0, 0, 1];
  private readonly position: Vec3 = [0, 0, 0];
  private readonly orientation: Quat = [0, 0, 0, 1];
  private readonly lastPosition: Vec3 = [0, 0, 0];
  private readonly lastOrientation: Quat = [0, 0, 0, 1];
  private readonly velocity: Vec3 = [0, 0, 0];
  private readonly angularVelocity: Vec3 = [0, 0, 0];
  private fovY = 0;
  private shutter = 1;

  private readonly v: Vec3 = [0, 0, 0];
  private readonly here = blankFrame();
  private readonly ahead = blankFrame();

  constructor(info: VehicleInfo, track: Track, opts: CameraRigOptions) {
    this.track = track;
    const ground = info.wheelPositions[0][1] - info.wheelRadius;
    this.places = {
      head: [...(opts.eye ?? DRIVER_EYE)],
      dash: [...(opts.dash ?? DASHCAM_MOUNT)],
      bumper: [0, ground + C.bumper.height, -info.bodyHalfExtents[2] - C.bumper.ahead],
    };
    const plain = (mount: CameraMount): Framing => ({
      eyeOffset: [...C.mounts[mount].offset],
      pitch: C.mounts[mount].pitch,
      fovX: C.mounts[mount].fovX,
    });
    this.framings = { head: plain('head'), dash: plain('dash'), bumper: plain('bumper') };
    Object.assign(this.framings.head, structuredClone(opts.framing));
    this.placeEye();
    this.seed = opts.seed ?? C.defaultSeed;
    this.idleRpm = info.idleRpm;
    this.limiterRpm = info.limiterRpm;
    this.setIntensity(opts.intensity ?? C.defaultIntensity);
  }

  get intensity(): number {
    return this.amount;
  }

  setIntensity(value: number): void {
    this.amount = clamp(finite(value), 0, 1);
  }

  setFieldOfView(degrees: number): void {
    this.lensScale = fovScale(fovOf(degrees));
  }

  reset(): void {
    this.started = false;
  }

  private placeEye(): void {
    const place = this.places[this.mount];
    const offset = this.framing.eyeOffset;
    for (let i = 0; i < 3; i++) this.eye[i] = place[i]! + finite(offset[i]!);
  }

  get framing(): Framing {
    return this.framings[this.mount];
  }

  setMount(mount: CameraMount): void {
    // A name from an old saved setting may no longer exist: stay where we are.
    if (mount === this.mount || !(mount in this.places)) return;
    this.mount = mount;
    this.cut = true;
    this.placeEye();
  }

  look(dxRad: number, dyRad: number): void {
    const L = C.look;
    this.lookYawTarget = clamp(this.lookYawTarget + finite(dxRad), -L.yawLimit, L.yawLimit);
    this.lookPitchTarget = clamp(this.lookPitchTarget - finite(dyRad), -L.pitchDown, L.pitchUp);
    this.lookMoved = true;
  }

  update(vehicle: VehicleState, pose: Pose, _controls: Controls, dt: number, out: CameraState, drive?: DriveMode): CameraState {
    const step = Math.min(finite(dt), C.maxDt);
    if (this.started && step <= 0) return this.write(out);

    this.readPose(pose);
    this.placeEye();
    const restart = !this.started || this.jumped(vehicle, step);
    this.aim(vehicle, drive === 'arcade');

    if (restart) {
      this.snap(vehicle, drive === 'arcade');
    } else {
      this.time += step;
      this.moveHead(vehicle, step);
      this.moveCourse(vehicle, drive === 'arcade', step);
      this.moveLook(step);
      this.vibrate(vehicle, step);
      this.knock(vehicle, step);
      this.moveShake(step);
    }
    this.driftYaw = this.arcade.x === 0 ? 0 : this.arcade.x * this.lookIntoSlide();

    const speed = Math.abs(finite(vehicle.speed));
    const wide = smoothstep(C.lens.widenFrom, C.lens.widenTo, speed);
    if (restart) this.widen.snap(wide);
    else this.widen.step(wide, step);

    this.compose();
    this.measure(vehicle, finite(dt), restart || this.cut);
    this.cut = false;
    this.remember(vehicle);

    const fovX = this.framing.fovX * this.lensScale + C.mounts[this.mount].speedWiden * this.widen.x * this.amount;
    this.fovY = 2 * Math.atan(Math.tan(fovX / 2) / C.lens.aspect);
    this.shutter = step > 0 ? Math.min(1, C.lens.exposure / step) : 1;
    this.started = true;
    return this.write(out);
  }

  /** Copies the pose. A broken one is ignored, so the last good one stays. */
  private readPose(pose: Pose): void {
    const p = pose.position;
    const q = pose.orientation;
    const size = q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3];
    if (!Number.isFinite(p[0] + p[1] + p[2]) || !Number.isFinite(size) || size < 1e-6) return;
    const k = 1 / Math.sqrt(size);
    for (let i = 0; i < 3; i++) this.bodyPosition[i] = p[i]!;
    for (let i = 0; i < 4; i++) this.bodyOrientation[i] = q[i]! * k;
  }

  /** True when the car was put somewhere else, or time ran backwards. */
  private jumped(vehicle: VehicleState, dt: number): boolean {
    const elapsed = finite(vehicle.time) - this.lastVehicleTime;
    if (elapsed < -1e-6) return true;
    const p = this.bodyPosition;
    // lastPosition is the eye, a metre or so from the body origin: well inside the margin.
    const dx = p[0] - this.lastPosition[0];
    const dy = p[1] - this.lastPosition[1];
    const dz = p[2] - this.lastPosition[2];
    const reach = C.teleportDistance + 2 * Math.abs(finite(vehicle.speed)) * Math.max(dt, elapsed);
    return dx * dx + dy * dy + dz * dz > reach * reach;
  }

  /**
   * Works out where the driver wants to look: gazeYawTarget and gazePitchTarget.
   * The angles to the road ahead are measured from the road at the car, never
   * from the car body, so turning the car turns the view by the same amount.
   */
  private aim(vehicle: VehicleState, arcade: boolean): void {
    const G = C.gaze;
    const p = this.bodyPosition;
    const v = this.v;
    const s = finite(vehicle.s);
    const speed = finite(vehicle.speed);

    const here = this.track.frameAt(this.wrap(s), this.here);
    const h = here.position;
    v[0] = p[0] - h[0];
    v[1] = p[1] - h[1];
    v[2] = p[2] - h[2];
    // The drawn pose is a little behind vehicle.s; measure from the pose itself.
    const along = clamp(dot(v, here.tangent), -5, 5);
    const d = dot(v, here.right);

    let yaw = 0;
    let climb = 0;
    const reach = clamp(speed * G.time, G.minDistance, G.maxDistance);
    for (let i = 0; i < 3; i++) {
      const f = this.track.frameAt(this.wrap(s + along + reach * G.spread[i]!), this.ahead);
      // From this lane here to the same lane there.
      v[0] = f.position[0] + f.right[0] * d - h[0] - here.right[0] * d - here.tangent[0] * along;
      v[1] = f.position[1] + f.right[1] * d - h[1] - here.right[1] * d - here.tangent[1] * along;
      v[2] = f.position[2] + f.right[2] * d - h[2] - here.right[2] * d - here.tangent[2] * along;
      const x = dot(v, here.right);
      const z = dot(v, here.tangent);
      yaw += G.weights[i]! * Math.atan2(x, z);
      climb += G.weights[i]! * Math.atan2(dot(v, here.up), Math.sqrt(x * x + z * z));
    }
    // Facing across the road or backwards, there is no road ahead to look at.
    v[0] = 0;
    v[1] = 0;
    v[2] = -1;
    toWorld(this.bodyOrientation, v);
    const road = smoothstep(0, 0.5, dot(v, here.tangent)) * smoothstep(G.speedFrom, G.speedTo, speed);

    // Direction of travel in the body frame: the car may be sliding.
    const lx = finite(vehicle.localVelocity[0]);
    const lz = finite(vehicle.localVelocity[2]);
    const ground = Math.sqrt(lx * lx + lz * lz);
    let slide = 0;
    // In Arcade, lookIntoSlide() does this part.
    if (ground > 0.5 && !arcade) {
      const angle = Math.atan2(lx, -lz);
      const share = (angle * angle) / (angle * angle + G.slideFrom * G.slideFrom);
      slide = angle * share * smoothstep(-0.1, 0.4, -lz / ground) * smoothstep(G.speedFrom, G.speedTo, ground);
    }

    this.gazeYawTarget = softClip(finite(yaw) * road * G.roadGain + slide * G.slideGain, G.yawLimit);
    this.gazePitchTarget = softClip(finite(climb) * road * G.gradeGain, G.pitchLimit);

    // The road's normal seen from the car gives the body's roll against the road.
    v[0] = here.up[0];
    v[1] = here.up[1];
    v[2] = here.up[2];
    toBody(this.bodyOrientation, v);
    this.levelTarget = -softClip(finite(Math.atan2(v[0], v[1])) * C.steady.roll, C.steady.rollLimit);
  }

  private wrap(s: number): number {
    const length = this.track.length;
    if (!this.track.closed) return clamp(s, 0, length);
    const r = s % length;
    return r < 0 ? r + length : r;
  }

  private moveHead(vehicle: VehicleState, dt: number): void {
    const H = C.head;
    const a = vehicle.localAcceleration;
    const ax = softClip(finite(a[0]), H.accelLimit);
    const ay = softClip(finite(a[1]), H.accelLimit);
    const az = softClip(finite(a[2]), H.accelLimit);
    // The head stays behind: it moves against the acceleration.
    this.headX.step(-ax * H.travel[0], dt);
    this.headY.step(-ay * H.travel[1], dt);
    this.headZ.step(-az * H.travel[2], dt);
    this.nod.step(-az * H.nod, dt);

    const w = this.v;
    for (let i = 0; i < 3; i++) w[i] = softClip(finite(vehicle.angularVelocity[i]!), 6);
    toBody(this.bodyOrientation, w);
    this.steadyPitch.step(-w[0] * C.steady.pitch * C.steady.time, dt);
    this.level.step(this.levelTarget, dt);

    this.gazeYaw.step(this.gazeYawTarget, dt);
    this.gazePitch.step(this.gazePitchTarget, dt);
  }

  private moveCourse(vehicle: VehicleState, arcade: boolean, dt: number): void {
    this.courseX.step(finite(vehicle.velocity[0]), dt);
    this.courseZ.step(finite(vehicle.velocity[2]), dt);
    this.arcade.step(arcade ? 1 : 0, dt);
  }

  /**
   * How far the head turns towards the direction of travel in a slide, + right. A function of the drawn car's
   * heading and of the course and of nothing else: it cannot swing past, and it cannot come late.
   */
  private lookIntoSlide(): number {
    const D = C.drift;
    const vx = this.courseX.x;
    const vz = this.courseZ.x;
    const ground = Math.sqrt(vx * vx + vz * vz);
    if (ground <= D.speedFrom) return 0;
    const q = this.bodyOrientation;
    // The nose, level: body -Z.
    const nx = -2 * (q[0] * q[2] + q[3] * q[1]);
    const nz = 2 * (q[0] * q[0] + q[1] * q[1]) - 1;
    const angle = Math.atan2(vz * nx - vx * nz, vx * nx + vz * nz);
    const size = Math.abs(angle);
    if (size <= D.from) return 0;
    // Bends into the straight part without a corner, and is never steeper than it.
    const beyond = size < D.full ? (size - D.from) ** 2 / (2 * (D.full - D.from)) : size - (D.from + D.full) / 2;
    const limit = angle > 0 ? D.limitRight : D.limitLeft;
    const turn = softClip(beyond * D.share, limit) * smoothstep(D.speedFrom, D.speedTo, ground) * (1 - smoothstep(D.spinFrom, D.spinTo, size));
    return angle > 0 ? turn : -turn;
  }

  private moveLook(dt: number): void {
    const L = C.look;
    // Waiting starts at the end of the frame that brought the last movement.
    const before = this.lookIdle;
    this.lookIdle = this.lookMoved ? 0 : before + dt;
    this.lookMoved = false;
    const drifting = this.lookIdle - Math.max(L.hold, before);
    if (drifting > 0) {
      const keep = Math.exp(-drifting / L.recentre);
      this.lookYawTarget *= keep;
      this.lookPitchTarget *= keep;
    }
    this.lookYaw.step(this.lookYawTarget, dt);
    this.lookPitch.step(this.lookPitchTarget, dt);
  }

  private engineTarget(vehicle: VehicleState): number {
    if (!vehicle.engine.running) return 0;
    const E = C.engine;
    const rpm = Math.max(0, finite(vehicle.engine.rpm));
    const load = Math.min(1, Math.abs(finite(vehicle.engine.load)));
    const top = Math.min(1.2, rpm / this.limiterRpm);
    const off = (rpm - this.idleRpm) / E.idleWidth;
    return E.base + E.idleExtra * Math.exp(-off * off) + E.topExtra * top * top * (0.6 + 0.4 * load);
  }

  private roadTarget(vehicle: VehicleState): number {
    const R = C.road;
    const speed = Math.abs(finite(vehicle.speed));
    let level = 0;
    for (let i = 0; i < 4; i++) {
      const wheel = vehicle.wheels[i]!;
      if (!wheel.grounded) continue;
      const ribs = ribbed(wheel);
      const plain = clamp(finite(wheel.roughness), 0, 1) * (1 - ribs) + C.ribs.asRoughness * ribs;
      const rough = Math.pow(plain, R.exponent);
      level += C.kick.wheelShare[i]! * (rough + (wheel.surface === 'kerb' ? R.kerb : 0));
    }
    level += R.scrape * clamp(finite(vehicle.scrape), 0, 1);
    return Math.min(R.maxLevel, level) * (1 - Math.exp(-speed / R.speedScale));
  }

  /** How strongly the wheels of one side (0 left, 1 right) run over a ribbed line, 0..1. */
  private ribsTarget(vehicle: VehicleState, side: 0 | 1): number {
    const speed = Math.abs(finite(vehicle.speed));
    const level = C.ribs.front * ribbed(vehicle.wheels[side]) + C.ribs.rear * ribbed(vehicle.wheels[side === 0 ? 2 : 3]);
    return level * (1 - Math.exp(-speed / C.road.speedScale));
  }

  private engineRate(): number {
    const E = C.engine;
    const t = clamp((this.rpm.x - this.idleRpm) / (this.limiterRpm - this.idleRpm), 0, 1);
    return E.hzAtIdle + (E.hzAtLimiter - E.hzAtIdle) * t;
  }

  private roadRateAt(vehicle: VehicleState): number {
    const R = C.road;
    const speed = Math.abs(finite(vehicle.speed));
    return R.rateFrom + (R.rateTo - R.rateFrom) * (1 - Math.exp(-speed / R.speedScale));
  }

  private vibrate(vehicle: VehicleState, dt: number): void {
    this.rpm.step(Math.max(0, finite(vehicle.engine.rpm)), dt);
    this.engineLevel.step(this.engineTarget(vehicle), dt);
    const hz = this.engineRate();
    this.enginePhase += 0.5 * (hz + this.engineHz) * dt;
    this.engineHz = hz;

    this.roadLevel.step(this.roadTarget(vehicle), dt);
    const rate = this.roadRateAt(vehicle);
    this.roadPhase += 0.5 * (rate + this.roadRate) * dt;
    this.roadRate = rate;

    this.ribsLeft.step(this.ribsTarget(vehicle, 0), dt);
    this.ribsRight.step(this.ribsTarget(vehicle, 1), dt);
  }

  /**
   * Bumps and impacts. Both are taken from what changed since the last frame
   * (suspension travel, velocity), not from momentary rates: a knock that falls
   * between two frames still arrives with its full strength.
   */
  private knock(vehicle: VehicleState, dt: number): void {
    const K = C.kick;
    const w = vehicle.wheels;
    let heave = 0;
    let pitch = 0;
    let roll = 0;
    for (let i = 0; i < 4; i++) {
      const rate = (this.compression(w[i]!, i) - this.lastCompression[i]!) / dt;
      const sharp = (softClip(rate, 8) * rate * rate) / (rate * rate + K.bumpFloor * K.bumpFloor);
      // The ripples of a kerb are too fast to show one by one; vibrate() covers them.
      const part = sharp * K.wheelShare[i]! * (w[i]!.surface === 'kerb' ? K.kerbShare : 1);
      heave += part;
      pitch += i < 2 ? part : -part;
      roll += i % 2 === 0 ? part : -part;
    }

    const j = this.v;
    for (let i = 0; i < 3; i++) j[i] = finite(vehicle.velocity[i]!) - this.lastVehicleVelocity[i]!;
    toBody(this.bodyOrientation, j);
    const size = Math.sqrt(j[0] * j[0] + j[1] * j[1] + j[2] * j[2]);
    const elapsed = finite(vehicle.time) - this.lastVehicleTime;
    const ordinary = K.impactFloor * Math.max(dt, elapsed);
    const share = size > ordinary ? (1 - ordinary / size) / dt : 0;
    const jx = j[0] * share;
    const jy = j[1] * share;
    const jz = j[2] * share;

    const k = 1 / (K.omega * K.omega);
    this.kickX.stepHeld(-jx * K.impactPosition * k, dt);
    this.kickY.stepHeld(-(heave * K.bumpPosition + jy * K.impactPosition) * k, dt);
    this.kickZ.stepHeld(-jz * K.impactPosition * k, dt);
    this.kickPitch.stepHeld(-(pitch * K.bumpPitch + heave * K.bumpPitch * 0.5 + (jz + jy) * K.impactPitch) * k, dt);
    this.kickYaw.stepHeld(jx * K.impactYaw * k, dt);
    this.kickRoll.stepHeld((roll * K.bumpRoll + jx * K.impactRoll) * k, dt);
  }

  private compression(wheel: WheelState, i: number): number {
    return Number.isFinite(wheel.compression) ? wheel.compression : this.lastCompression[i]!;
  }

  private moveShake(dt: number): void {
    const S = C.shake;
    const M = C.mounts[this.mount];
    const kick = Math.sqrt(
      this.kickPitch.x * this.kickPitch.x + this.kickYaw.x * this.kickYaw.x + this.kickRoll.x * this.kickRoll.x,
    );
    const target = softClip(
      S.engine * M.engine * this.engineLevel.x +
        S.road * M.road * this.roadLevel.x +
        (S.kick * M.knock * kick) / C.kick.angleLimit +
        S.ribs * M.road * (this.ribsLeft.x + this.ribsRight.x),
      1,
    );
    const time = target > this.shake ? S.attack : S.release;
    this.shake = target + (this.shake - target) * Math.exp(-dt / time);
  }

  /** Start at rest for the present situation, with no memory of the past. */
  private snap(vehicle: VehicleState, arcade: boolean): void {
    this.headX.snap(0);
    this.headY.snap(0);
    this.headZ.snap(0);
    this.nod.snap(0);
    this.steadyPitch.snap(0);
    this.level.snap(this.levelTarget);
    this.gazeYaw.snap(this.gazeYawTarget);
    this.gazePitch.snap(this.gazePitchTarget);
    this.courseX.snap(finite(vehicle.velocity[0]));
    this.courseZ.snap(finite(vehicle.velocity[2]));
    this.arcade.snap(arcade ? 1 : 0);
    this.lookYawTarget = 0;
    this.lookPitchTarget = 0;
    this.lookMoved = false;
    this.lookYaw.snap(0);
    this.lookPitch.snap(0);
    this.kickX.snap(0);
    this.kickY.snap(0);
    this.kickZ.snap(0);
    this.kickPitch.snap(0);
    this.kickYaw.snap(0);
    this.kickRoll.snap(0);
    this.rpm.snap(Math.max(0, finite(vehicle.engine.rpm)));
    this.engineLevel.snap(this.engineTarget(vehicle));
    this.engineHz = this.engineRate();
    this.roadRate = this.roadRateAt(vehicle);
    this.roadLevel.snap(this.roadTarget(vehicle));
    this.ribsLeft.snap(this.ribsTarget(vehicle, 0));
    this.ribsRight.snap(this.ribsTarget(vehicle, 1));
    this.shake = 0;
  }

  /** Puts all the parts together into position and orientation. */
  private compose(): void {
    const H = C.head;
    const K = C.kick;
    const E = C.engine;
    const R = C.road;
    const M = C.mounts[this.mount];
    const seed = this.seed;
    const amount = this.amount;
    const t = this.time;

    // Engine.
    const a = Math.sin(TAU * this.enginePhase);
    const b = Math.sin(TAU * this.enginePhase * E.secondTone + 1);
    const engine = this.engineLevel.x * M.engine;
    let pitch = engine * E.angle[0] * (a + E.secondLevel * b);
    let yaw = engine * E.angle[1] * (b - E.secondLevel * a);
    let roll = engine * E.angle[2] * (a - E.secondLevel * b);
    let x = engine * E.position * b;
    let y = engine * E.position * a;
    let z = 0;

    // Road.
    const road = this.roadLevel.x * M.road;
    const phase = this.roadPhase;
    pitch += road * R.angle[0] * shiver(phase, seed + 11);
    yaw += road * R.angle[1] * shiver(phase, seed + 12);
    roll += road * R.angle[2] * shiver(phase, seed + 13);
    x += road * R.position[0] * shiver(phase, seed + 14);
    y += road * R.position[1] * shiver(phase, seed + 15);
    z += road * R.position[2] * shiver(phase, seed + 16);

    // Ribbed line. Pitch moves the whole picture; roll adds on one side and cancels on the other.
    const ribs = C.ribs.angle * M.road * Math.sin(TAU * C.ribs.hz * t);
    pitch += ribs * (this.ribsLeft.x + this.ribsRight.x);
    roll += ribs * (this.ribsRight.x - this.ribsLeft.x);

    // Knocks.
    pitch += softClip(this.kickPitch.x * M.knock, K.angleLimit);
    yaw += softClip(this.kickYaw.x * M.knock, K.angleLimit);
    roll += softClip(this.kickRoll.x * M.knock, K.angleLimit);
    x += softClip(this.kickX.x * M.knock, K.positionLimit);
    y += softClip(this.kickY.x * M.knock, K.positionLimit);
    z += softClip(this.kickZ.x * M.knock, K.positionLimit);

    if (M.worn) {
      // Restlessness.
      const B = C.restless;
      const slow = t * B.slowRate;
      const fast = t * B.fastRate;
      const drift = t * B.positionRate;
      const breath = Math.sin(TAU * B.breathRate * t);
      pitch += noise(slow, seed + 1) * B.slow[0] + noise(fast, seed + 2) * B.fast[0] + breath * B.breathPitch;
      yaw += noise(slow, seed + 3) * B.slow[1] + noise(fast, seed + 4) * B.fast[1];
      roll += noise(slow, seed + 5) * B.slow[2] + noise(fast, seed + 6) * B.fast[2];
      x += noise(drift, seed + 7) * B.position[0];
      y += noise(drift, seed + 8) * B.position[1] + breath * B.breathRise;
      z += noise(drift, seed + 9) * B.position[2];

      // Weight transfer, steadying, gaze.
      pitch += this.nod.x + softClip(this.steadyPitch.x, C.steady.pitchLimit) + this.gazePitch.x;
      yaw += this.gazeYaw.x;
      roll += this.level.x;
      x += this.headX.x;
      y += this.headY.x;
      z += this.headZ.x;
    }

    pitch = pitch * amount + this.framing.pitch;
    yaw *= amount;
    roll *= amount;
    if (M.worn) {
      pitch += this.lookPitch.x;
      yaw += this.lookYaw.x + this.driftYaw;
      // Turning the head carries the eye round the neck.
      x += Math.sin(yaw) * H.neckForward;
      z += (1 - Math.cos(yaw)) * H.neckForward;
    }
    x *= amount;
    y *= amount;
    z *= amount;

    const p = this.position;
    p[0] = this.eye[0] + softClip(x, H.box[0]);
    p[1] = this.eye[1] + softClip(y, H.box[1]);
    p[2] = this.eye[2] + softClip(z, H.box[2]);
    toWorld(this.bodyOrientation, p);
    p[0] += this.bodyPosition[0];
    p[1] += this.bodyPosition[1];
    p[2] += this.bodyPosition[2];

    // body * turn(-yaw about Y) * tilt(pitch about X) * roll(about Z)
    const sy = Math.sin(-yaw / 2);
    const cy = Math.cos(yaw / 2);
    const sx = Math.sin(pitch / 2);
    const cx = Math.cos(pitch / 2);
    const sz = Math.sin(roll / 2);
    const cz = Math.cos(roll / 2);
    const lx = cy * sx * cz + sy * cx * sz;
    const ly = sy * cx * cz - cy * sx * sz;
    const lz = cy * cx * sz - sy * sx * cz;
    const lw = cy * cx * cz + sy * sx * sz;
    const o = this.bodyOrientation;
    const q = this.orientation;
    q[0] = o[3] * lx + o[0] * lw + o[1] * lz - o[2] * ly;
    q[1] = o[3] * ly - o[0] * lz + o[1] * lw + o[2] * lx;
    q[2] = o[3] * lz + o[0] * ly - o[1] * lx + o[2] * lw;
    q[3] = o[3] * lw - o[0] * lx - o[1] * ly - o[2] * lz;
    // Keep to one side of the double cover, so nobody interpolates the long way round.
    const l = this.lastOrientation;
    if (this.started && q[0] * l[0] + q[1] * l[1] + q[2] * l[2] + q[3] * l[3] < 0) {
      for (let i = 0; i < 4; i++) q[i] = -q[i]!;
    }
  }

  /** Velocities from what actually changed on screen, which is what blur must match. */
  private measure(vehicle: VehicleState, dt: number, restart: boolean): void {
    const v = this.velocity;
    const w = this.angularVelocity;
    if (restart || dt <= 0) {
      for (let i = 0; i < 3; i++) {
        v[i] = finite(vehicle.velocity[i]!);
        w[i] = finite(vehicle.angularVelocity[i]!);
      }
      return;
    }
    for (let i = 0; i < 3; i++) v[i] = (this.position[i]! - this.lastPosition[i]!) / dt;
    const q = this.orientation;
    const l = this.lastOrientation;
    // q * conjugate(l)
    const x = -q[3] * l[0] + q[0] * l[3] - q[1] * l[2] + q[2] * l[1];
    const y = -q[3] * l[1] + q[0] * l[2] + q[1] * l[3] - q[2] * l[0];
    const z = -q[3] * l[2] - q[0] * l[1] + q[1] * l[0] + q[2] * l[3];
    const c = q[0] * l[0] + q[1] * l[1] + q[2] * l[2] + q[3] * l[3];
    const s = Math.sqrt(x * x + y * y + z * z);
    const k = (s > 1e-9 ? (2 * Math.atan2(s, c)) / s : 2) / dt;
    w[0] = x * k;
    w[1] = y * k;
    w[2] = z * k;
  }

  private remember(vehicle: VehicleState): void {
    for (let i = 0; i < 3; i++) {
      this.lastPosition[i] = this.position[i]!;
      this.lastVehicleVelocity[i] = finite(vehicle.velocity[i]!);
    }
    for (let i = 0; i < 4; i++) {
      this.lastOrientation[i] = this.orientation[i]!;
      this.lastCompression[i] = this.compression(vehicle.wheels[i]!, i);
    }
    this.lastVehicleTime = finite(vehicle.time);
  }

  private write(out: CameraState): CameraState {
    for (let i = 0; i < 3; i++) {
      out.position[i] = this.position[i]!;
      out.velocity[i] = this.velocity[i]!;
      out.angularVelocity[i] = this.angularVelocity[i]!;
    }
    for (let i = 0; i < 4; i++) out.orientation[i] = this.orientation[i]!;
    out.fovY = this.fovY;
    out.shutter = this.shutter;
    out.mount = this.mount;
    out.shake = this.shake * this.amount;
    return out;
  }
}

/** 0..1: is this wheel on a ribbed line? Those are paint with a high roughness. */
function ribbed(wheel: WheelState): number {
  if (!wheel.grounded || wheel.surface !== 'paint') return 0;
  return smoothstep(C.ribs.roughnessFrom, C.ribs.roughnessTo, finite(wheel.roughness));
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/** Rotates v by q, in place. */
function toWorld(q: Quat, v: Vec3): void {
  rotate(q[0], q[1], q[2], q[3], v);
}

/** Rotates v by the inverse of q, in place. */
function toBody(q: Quat, v: Vec3): void {
  rotate(-q[0], -q[1], -q[2], q[3], v);
}

function rotate(x: number, y: number, z: number, w: number, v: Vec3): void {
  const tx = 2 * (y * v[2] - z * v[1]);
  const ty = 2 * (z * v[0] - x * v[2]);
  const tz = 2 * (x * v[1] - y * v[0]);
  const a = v[0] + w * tx + y * tz - z * ty;
  const b = v[1] + w * ty + z * tx - x * tz;
  const c = v[2] + w * tz + x * ty - y * tx;
  v[0] = a;
  v[1] = b;
  v[2] = c;
}

function blankFrame(): TrackFrame {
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
