import { Vector2, Vector3, Vector4 } from 'three/webgpu';
import type { UniformNode } from 'three/webgpu';
import { uniform } from 'three/tsl';
import type { FrameContext } from '../core/types';
import { DEFAULT_GLASS, Glass } from '../weather/glass';
import { blurFrames, evToGain, type BodycamParams, type NumericKey, type TapeParams } from './params';

export type ParamUniforms = Record<NumericKey, UniformNode<'float'>>;

const MAX_SHAKE_RATE = 3; // rad/s: keeps the skew under about 12 px at the top and bottom edge
const CHROMA_STEPS = 2; // colour blotches crawl: they change with every second noise picture
const CRAWL_STEPS = 10; // noise pictures that a set of tape blotches lives while it drifts

/** All GPU-side values of the module. sync() is the only place that writes them, plus `output` in light.ts. */
export class PostUniforms {
  readonly p: ParamUniforms;
  readonly output = uniform(new Vector2(1920, 1080));
  /** Motion per game frame -> smear per camera exposure. */
  readonly blurScale = uniform(1);

  /** Shares of the four wide halos; they add up to 1. */
  readonly halo = uniform(new Vector4(0.25, 0.25, 0.25, 0.25));
  readonly core = uniform(0);
  /** Share scattered by lens and glass, and by the air per metre. */
  readonly wide = uniform(0);
  readonly air = uniform(0);

  /** Gain at which the noise parameters hold. */
  readonly gainNoise = uniform(evToGain(1.5));
  readonly gainMin = uniform(0.001);
  readonly gainMax = uniform(0.3);
  readonly rateToBright = uniform(0);
  readonly rateToDark = uniform(0);
  readonly rateOfColour = uniform(0);
  /** 1 while the light meter may jump straight to its goal: the first frames ever, and after cut(). */
  readonly settle = uniform(1);

  /** Where the car's glass is: the weather module's own description, so water and milk lie on the same panes. */
  readonly glass = new Glass(DEFAULT_GLASS);
  /** 1 = the camera is outside the car and there is no cabin in front of it. */
  readonly outsideCar = uniform(0);

  /** Camera rotation relative to the car, camera space, rad/s. */
  readonly shakeRate = uniform(new Vector3());
  /** Focal length in picture heights. */
  readonly focal = uniform(1);

  /** Offsets into the noise texture: xy grain, zw blotches. Current and previous noise picture. */
  readonly noiseNow = uniform(new Vector4(0.13, 0.57, 0.71, 0.29));
  readonly noiseBefore = uniform(new Vector4(0.83, 0.17, 0.31, 0.49));
  readonly noiseColour = uniform(new Vector2(0.37, 0.91));
  readonly noiseStep = uniform(0);
  /** Two drifting sets of colour blotches on the tape (offsets), and the share of the first one. */
  readonly crawl = uniform(new Vector4(0.21, 0.43, 0.67, 0.11));
  readonly crawlMix = uniform(1);
  /** The line lost right now: height and left end (uv), length (uv), strength 0..1. */
  readonly dropout = uniform(new Vector4(0, 0, 0.1, 0));

  /** Exposure error on top of the metered gain, a factor: standby hunting and the first moments after cut(). */
  readonly huntGain = uniform(1);
  /** After cut(): softness of the first pictures, tear line and jump (uv). */
  readonly joinSoft = uniform(0);
  readonly joinTear = uniform(new Vector2(1, 0));

  private readonly keys: NumericKey[];
  /** The parameters at the present `look`. */
  private readonly now: BodycamParams;
  private crawlAge = 0;
  private settleFrames = 40;
  private noiseClock = 0;
  private joinFrame = -1;
  private joinClock = 0;
  private frames = 0;
  private still = 0;
  private parked = 0;
  private standbyClock = 0;
  private drift = 0;
  private driftSpeed = 0;
  private seed = 0x2f6e2b1;

  constructor(private readonly params: BodycamParams, private readonly tape: TapeParams) {
    this.now = { ...params };
    this.keys = (Object.keys(params) as (keyof BodycamParams)[]).filter((k): k is NumericKey => typeof params[k] === 'number');
    this.p = {} as ParamUniforms;
    for (const k of this.keys) this.p[k] = uniform(params[k] as number);
  }

  /** How far the camera may amplify: less while parked, back to normal over 2 s after driving off. */
  private evLimit(frame: FrameContext, dt: number): number {
    const { minEv, parkedEv, standby } = this.now;
    const waiting = standby || frame.ignition?.state === 'standby';
    this.still = Math.abs(frame.vehicle.speed) < 1 ? this.still + dt : 0;
    const parked = waiting || this.still > 2;
    // The title screen is there from the first frame: begin parked rather than dimming into it.
    if (this.frames === 0) this.parked = parked ? 1 : 0;
    this.parked = Math.min(1, Math.max(0, this.parked + (parked ? dt : -dt) / 2));
    return minEv + (parkedEv - minEv) * this.parked;
  }

  /** The next picture is the first one of a new recording. */
  startJoin(): void {
    this.joinFrame = 0;
    this.joinClock = 0;
    this.settleFrames = Math.max(this.settleFrames, 8); // the meter finds the new scene while the hunt below hides how fast
  }

  /** Standby, in stops: a damped spring that follows a slow wander below the metered exposure, or rest at 0. */
  private syncStandby(dt: number, waiting: boolean): number {
    const { standbyDrift, standbyUnder } = this.now;
    const standby = this.now.standby || waiting;
    if (standby) this.standbyClock += dt;
    // The title screen is there from the first frame: start in place instead of swinging down to it.
    if (standby && this.frames === 0) this.drift = -standbyUnder;
    this.frames++;
    if (!standby && Math.abs(this.drift) < 1e-4 && Math.abs(this.driftSpeed) < 1e-3) return 0;
    const t = this.standbyClock;
    const goal = standby ? standbyDrift * (0.7 * Math.sin(t * 1.35) + 0.3 * Math.sin(t * 3.1 + 1)) - standbyUnder : 0;
    this.driftSpeed += (49 * (goal - this.drift) - 6.5 * this.driftSpeed) * dt; // 7 rad/s, one clear overshoot
    this.drift += this.driftSpeed * dt;
    return this.drift;
  }

  /** The exposure swing after cut(), in stops, and the state of the first pictures. */
  private syncJoin(dt: number): number {
    const { cutTime, cutExposure, cutTear } = this.now;
    if (this.joinFrame < 0) return 0;
    const t = this.joinClock / Math.max(cutTime, 0.01);
    if (t >= 1) {
      this.joinFrame = -1;
      this.joinSoft.value = 0;
      this.joinTear.value.set(1, 0);
      return 0;
    }
    // Too bright, a little too dark, right: one swing of a light meter that starts from a guess.
    const swing = cutExposure * Math.cos(t * 5.2) * Math.exp(-3.2 * t) * (1 - t);
    // An encoder starts a file with a picture it cannot afford: soft for two camera pictures.
    this.joinSoft.value = Math.max(0, 1 - this.joinClock / 0.066);
    if (this.joinFrame === 0) this.joinTear.value.set(0.52 + 0.3 * this.random(), cutTear / 1080);
    else this.joinTear.value.set(1, 0);
    this.joinFrame++;
    this.joinClock += dt;
    return swing;
  }

  private random(): number {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }

  /** Blends the clean picture and the tape by `look`. */
  private syncLook(): void {
    const { params, tape, now } = this;
    const look = Math.min(1, Math.max(0, params.look));
    for (const k of this.keys) {
      const clean = params[k];
      const value = k === 'look' ? look : clean + ((tape[k] ?? clean) - clean) * look;
      now[k] = value;
      this.p[k].value = value;
    }
    now.standby = params.standby;
    now.halo = params.halo;

    // Both switches scale what `look` has set, so the clean picture never has either.
    const { p } = this;
    const haze = now.glassHazeOn;
    p.cabinBlack.value = now.tapeBlack + (now.cabinBlack - now.tapeBlack) * haze;
    p.cabinClear.value = now.cabinClear * haze;
    p.hazeUneven.value = now.hazeUneven * haze;
    p.whiteBalance.value = now.whiteBalance * now.whiteBalanceOn;
    p.clipFade.value = now.clipFade * now.whiteBalanceOn;
  }

  /** Once per noise picture: move the blotches on, and now and then lose a line. */
  private syncTape(): void {
    const c = this.crawl.value;
    c.x += 2.2 / 512;
    c.y -= 0.9 / 512;
    c.z += 2.2 / 512;
    c.w -= 0.9 / 512;
    this.crawlAge = (this.crawlAge + 1) % CRAWL_STEPS;
    // Each set is replaced at the moment when only the other one is visible.
    const half = CRAWL_STEPS / 2;
    if (this.crawlAge === half) {
      c.x = this.random();
      c.y = this.random();
    } else if (this.crawlAge === 0) {
      c.z = this.random();
      c.w = this.random();
    }
    this.crawlMix.value = Math.abs(1 - this.crawlAge / half);

    const lost = this.random() < this.now.tapeDropouts / 60 / Math.max(this.now.noiseRate, 1);
    if (lost) this.dropout.value.set(this.random(), this.random() * 0.8, 0.05 + 0.25 * this.random() ** 2, 0.5 + 0.5 * this.random());
    else this.dropout.value.w = 0;
  }

  sync(frame: FrameContext): void {
    this.syncLook();
    const params = this.now;
    const { env } = frame;

    const dt = Math.min(Math.max(frame.dt, 1 / 500), 0.1);
    this.blurScale.value = blurFrames(frame.camera.shutter, dt, params.fullShutter) * params.motionBlurOn;

    const [h0, h1, h2, h3] = params.halo;
    const sum = Math.max(h0 + h1 + h2 + h3, 1e-6);
    this.halo.value.set(h0 / sum, h1 / sum, h2 / sum, h3 / sum);
    this.core.value = params.glowCore * params.glowOn;
    this.wide.value = params.glowWide * (1 + env.rain * params.glowRain) * params.glowOn;
    // Tunnels are clear: half of the base haze and no mist.
    this.air.value = (params.airBase * (1 - 0.5 * env.enclosed) + params.airMist * env.mist * (1 - env.enclosed)) * params.glowOn;

    this.gainMin.value = evToGain(params.maxEv);
    this.gainMax.value = evToGain(this.evLimit(frame, dt));
    this.settle.value = this.settleFrames > 0 ? 1 : 0;
    if (this.settleFrames > 0) this.settleFrames--;
    this.rateToBright.value = 1 - Math.exp(-dt / Math.max(params.adaptToBright, 0.01));
    this.rateToDark.value = 1 - Math.exp(-dt / Math.max(params.adaptToDark, 0.01));
    this.rateOfColour.value = 1 - Math.exp(-dt / Math.max(params.whiteBalanceTime, 0.01));

    this.glass.update(frame.camera, frame.pose, this.output.value.x / Math.max(this.output.value.y, 1));
    this.outsideCar.value = frame.camera.mount === 'bumper' ? 1 : 0;

    this.huntGain.value = 2 ** (this.syncJoin(dt) + this.syncStandby(dt, frame.ignition?.state === 'standby'));
    this.setShake(frame);
    this.focal.value = 0.5 / Math.tan(frame.camera.fovY * 0.5);

    this.noiseClock += dt * params.noiseRate;
    if (this.noiseClock >= 1) {
      this.noiseClock %= 1;
      this.noiseBefore.value.copy(this.noiseNow.value);
      this.noiseNow.value.set(this.random(), this.random(), this.random(), this.random());
      this.noiseStep.value = (this.noiseStep.value + 1) % 1024;
      if (this.noiseStep.value % CHROMA_STEPS === 0) this.noiseColour.value.set(this.random(), this.random());
      this.syncTape();
    }
  }

  /**
   * The cabin turns with the car, so only the camera's rotation relative to the car skews
   * the whole picture. World angular velocity -> camera space by the inverse orientation.
   */
  private setShake(frame: FrameContext): void {
    const a = frame.camera.angularVelocity;
    const b = frame.vehicle.angularVelocity;
    const q = frame.camera.orientation;
    const x = a[0] - b[0];
    const y = a[1] - b[1];
    const z = a[2] - b[2];
    // v' = v + 2 w (u x v) + 2 u x (u x v) with u = -q.xyz
    const ux = -q[0];
    const uy = -q[1];
    const uz = -q[2];
    const w = q[3];
    const cx = uy * z - uz * y;
    const cy = uz * x - ux * z;
    const cz = ux * y - uy * x;
    const rx = x + 2 * (w * cx + uy * cz - uz * cy);
    const ry = y + 2 * (w * cy + uz * cx - ux * cz);
    const rz = z + 2 * (w * cz + ux * cy - uy * cx);
    const rate = Math.hypot(rx, ry, rz);
    const k = rate > MAX_SHAKE_RATE ? MAX_SHAKE_RATE / rate : 1;
    this.shakeRate.value.set(rx * k, ry * k, rz * k);
  }
}
