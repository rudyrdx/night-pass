/** Stand-in frames for the demo and the checks: a car on rails, not a simulation. */
import type { SimEvent, SurfaceKind, WheelState } from '../core/types.ts';
import type { OfflineFrame } from './index.ts';

/** Stand-in for VehicleInfo where no sim is running. The game passes the real one. */
export const DEMO_INFO = { idleRpm: 800, limiterRpm: 6500 };

const GEARS = [3.6, 2.05, 1.4, 1.05, 0.85];
const FINAL = 4.1;
const WHEEL_RADIUS = 0.29;
export const rpmAt = (speed: number, gear: number): number =>
  Math.max(DEMO_INFO.idleRpm, ((speed / WHEEL_RADIUS) * GEARS[gear - 1]! * FINAL * 60) / (2 * Math.PI));

const wheel = (): WheelState => ({
  position: [0, 0, 0], contact: [0, 0, 0], grounded: true, compression: 0.08, compressionRate: 0, angularVelocity: 0, rotation: 0,
  steerAngle: 0, slipRatio: 0, slipAngle: 0, load: 2600, fx: 0, fy: 0, slide: 0.1, slideSpeed: 0, surface: 'asphalt', roughness: 0.2, wetness: 0.55,
});

export function neutralFrame(): OfflineFrame & { events: SimEvent[] } {
  return {
    dt: 1 / 72,
    vehicle: {
      time: 0, position: [0, 0, 0], orientation: [0, 0, 0, 1], velocity: [0, 0, 0], angularVelocity: [0, 0, 0], localVelocity: [0, 0, 0],
      speed: 0, localAcceleration: [0, 0, 0],
      engine: { rpm: DEMO_INFO.idleRpm, throttle: 0, load: 0, torque: 0, limiter: false, running: true },
      gear: 1, shifting: false, clutch: 1, steeringWheelAngle: 0, steerInput: 0, brake: 0, handbrake: 0, absActive: false, tcActive: false,
      wheels: [wheel(), wheel(), wheel(), wheel()], s: 0, d: 0, onRoad: true, scrape: 0, scrapeBarrier: 'none',
    },
    pose: { position: [0, 0, 0], orientation: [0, 0, 0, 1] },
    camera: { position: [0, 0, 0], orientation: [0, 0, 0, 1], fovY: 1, velocity: [0, 0, 0], angularVelocity: [0, 0, 0], shutter: 0.5, shake: 0 },
    env: { rain: 0.6, mist: 0.3, enclosed: 0, wiper: 0, wiperDirection: 0, time: 0 },
    controls: { steer: 0, throttle: 0, brake: 0, handbrake: 0, shiftUp: false, shiftDown: false, analog: false },
    events: [],
  };
}

/** Wipers as a function of time: 0.7 s out, 0.7 s back, a pause. */
export function setWiper(f: OfflineFrame, t: number, period = 1.9): void {
  const p = t % period;
  const stroke = 0.7;
  f.env.wiper = p < stroke ? 0.5 - 0.5 * Math.cos((Math.PI * p) / stroke) : p < 2 * stroke ? 0.5 + 0.5 * Math.cos((Math.PI * (p - stroke)) / stroke) : 0;
  f.env.wiperDirection = p < stroke ? 1 : p < 2 * stroke ? -1 : 0;
}

type WheelPatch = Partial<Pick<WheelState, 'slide' | 'slideSpeed' | 'wetness' | 'roughness' | 'compressionRate' | 'load'>> & { surface?: SurfaceKind };
/** Patch the wheels: all of them, or only 'front' / 'rear' / one index. */
export function setWheels(f: OfflineFrame, w: WheelPatch, which: 'all' | 'front' | 'rear' | number = 'all'): void {
  f.vehicle.wheels.forEach((x, i) => {
    if (which === 'all' || which === i || (which === 'front' && i < 2) || (which === 'rear' && i > 1)) Object.assign(x, w);
  });
}

export interface Phase {
  name: string;
  from: number;
  to: number;
}

export interface Script {
  seconds: number;
  phases: Phase[];
  rpmTrace: [time: number, rpm: number][];
  frameAt(index: number, time: number): OfflineFrame | null;
}

/**
 * The run rendered for review: standby in the rain, starter, idle, a pull
 * through three gears to the limiter, a lift, braking until the front tyres
 * scrub, a tunnel in and out, a rear slide, a guard-rail hit and a stop.
 */
export function scriptedRun(): Script {
  const plan: [name: string, seconds: number][] = [
    ['standby', 3], ['starter', 0.7], ['idle', 6.3], ['pull', 12], ['lift', 2.5], ['brake, front scrub', 2.5],
    ['tunnel', 7], ['rear slide', 4], ['guard rail', 2], ['stop', 6],
  ];
  const phases: Phase[] = [];
  let seconds = 0;
  for (const [name, length] of plan) phases.push({ name, from: seconds, to: (seconds += length) });
  const f = neutralFrame();
  const v = f.vehicle;
  const rpmTrace: [number, number][] = [];
  let speed = 0, gear = 1, shift = 0, rpm = DEMO_INFO.idleRpm, limiter = false, hit = false;

  const frameAt = (_index: number, t: number): OfflineFrame | null => {
    const p = phases.find((x) => t < x.to);
    if (!p) return null;
    const dt = f.dt;
    const into = t - p.from;
    f.events.length = 0;
    let throttle = 0, brake = 0;
    setWheels(f, { slide: 0.1, slideSpeed: 0, wetness: 0.55, roughness: 0.27, compressionRate: 0 });
    f.env.enclosed = 0;
    f.env.rain = 0.6;
    f.camera.shake = 0;
    v.scrape = 0;
    v.scrapeBarrier = 'none';
    f.ignition = { state: p.name === 'standby' ? 'standby' : p.name === 'starter' ? 'cranking' : 'running', time: into };
    v.engine.running = f.ignition.state === 'running';

    switch (p.name) {
      case 'pull':
        throttle = 1;
        break;
      case 'brake, front scrub': {
        brake = 0.55;
        // Up to the limit, a moment past it, and eased off again.
        const k = Math.sin((Math.PI * into) / 2.5);
        setWheels(f, { slide: 0.45 + 0.75 * k, slideSpeed: 4 * k }, 'front');
        break;
      }
      case 'tunnel': {
        throttle = 0.45;
        const e = Math.min(1, into / 0.35, (p.to - t) / 0.35);
        f.env.enclosed = e;
        f.env.rain = 0.6 * (1 - e);
        setWheels(f, { wetness: 0.55 * (1 - e) });
        break;
      }
      case 'rear slide': {
        throttle = 0.7;
        const k = Math.sin((Math.PI * into) / 4);
        setWheels(f, { slide: 0.45 + 1.05 * k, slideSpeed: 6 * k }, 'rear');
        break;
      }
      case 'guard rail':
        brake = 0.5;
        if (!hit) f.events.push({ type: 'impact', speed: 7, position: [0, 0, 0], normal: [-1, 0, 0], barrier: 'guardrail' });
        hit = true;
        v.d = 5;
        v.scrape = Math.max(0, 0.8 - into);
        v.scrapeBarrier = 'guardrail';
        f.camera.shake = Math.max(0, 1 - 2 * into);
        break;
      case 'stop':
        brake = 0.6;
        break;
    }

    if (shift > 0) {
      shift -= dt;
      if (shift <= 0) v.shifting = false;
    }
    if (throttle > 0.9 && rpm > DEMO_INFO.limiterRpm - 300 && gear < 3 && !v.shifting) {
      f.events.push({ type: 'shift', from: gear, to: gear + 1 });
      gear++;
      shift = 0.22;
      v.shifting = true;
    }
    const drive = v.shifting || limiter ? 0 : throttle;
    const accel = drive * [5, 3.9, 3.4][gear - 1]! - brake * 8 - (throttle < 0.05 ? 0.9 : 0) - 0.00035 * speed * speed;
    speed = Math.max(0, speed + accel * dt);
    // Below walking pace the clutch slips and the engine sits above idle.
    const target = Math.max(DEMO_INFO.idleRpm + (speed < 6 ? 1500 * throttle : 0), rpmAt(speed, gear));
    rpm += (target - rpm) * Math.min(1, dt / (v.shifting ? 0.06 : 0.02));
    if (rpm > DEMO_INFO.limiterRpm) limiter = true;
    else if (rpm < DEMO_INFO.limiterRpm - 150) limiter = false;

    v.time = t;
    v.speed = speed;
    v.gear = gear;
    v.clutch = speed < 2 ? 0 : 1;
    v.brake = brake;
    v.s += speed * dt;
    v.engine.rpm = rpm;
    v.engine.throttle = drive;
    f.controls.throttle = throttle;
    v.engine.limiter = limiter;
    v.engine.load = drive > 0 ? drive : speed > 1 ? -Math.min(1, Math.max(0, (rpm - DEMO_INFO.idleRpm) / 4200)) : 0;
    f.env.time = t;
    // The first stroke waits for the engine.
    const wiping = t - (phases[2]!.from + 0.6);
    if (wiping > 0) setWiper(f, wiping);
    // Small road bumps, so the suspension is never perfectly still.
    if (speed > 3) for (let i = 0; i < 4; i++) v.wheels[i]!.compressionRate = 0.22 * Math.sin(t * (11 + 3 * i)) * Math.sin(t * 2.3 + i);
    rpmTrace.push([t, rpm]);
    return f;
  };
  return { seconds, phases, frameAt, rpmTrace };
}

/** Test programme for the car stereo: kick, saw bass and hats at 128 beats per minute. Not music. */
export function testTone(ctx: BaseAudioContext): AudioNode {
  const beat = 60 / 128;
  const n = Math.round(beat * 4 * ctx.sampleRate);
  const buf = ctx.createBuffer(2, n, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    let noise = 1;
    for (let i = 0; i < n; i++) {
      const t = i / ctx.sampleRate;
      const b = t % beat;
      const kick = Math.sin(2 * Math.PI * (55 * b + 6 * (1 - Math.exp(-b / 0.03)))) * Math.exp(-b / 0.13);
      const note = [110, 110, 131, 98][Math.min(3, Math.floor(t / beat))]!;
      const e = (t + beat / 2) % beat;
      const bass = (((t * note * (c ? 1.004 : 0.996)) % 1) * 2 - 1) * Math.min(1, b / 0.1);
      noise = (noise * 16807) % 2147483647;
      const hat = ((noise / 2147483647) * 2 - 1) * Math.exp(-e / 0.03);
      d[i] = 0.5 * kick + 0.24 * bass + 0.16 * hat;
    }
  }
  const s = ctx.createBufferSource();
  s.buffer = buf;
  s.loop = true;
  s.start();
  return s;
}
