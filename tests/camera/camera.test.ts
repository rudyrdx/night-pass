import { describe, expect, it } from 'vitest';
import { CAMERA, createCameraRig } from '../../src/camera';
import { DRIVER_EYE } from '../../src/car/layout';
import { SCRIPT_INFO, createScriptTrack, createScriptedDrive, createVehicleState } from '../../src/camera/scripted';
import type { CameraState, Quat } from '../../src/core/types';
import {
  DEG,
  IDLE,
  MOTION,
  conjugate,
  crash,
  hump,
  largestStep,
  longStraight,
  minus,
  multiply,
  newCamera,
  newPose,
  ordinary,
  range,
  run,
  twoBends,
  view,
  worstGap,
  type View,
} from './helpers';

const REST_PITCH = CAMERA.mounts.head.pitch / DEG;
const parked = { startSpeed: 0, duration: 20 };

const numbers = (c: CameraState): number[] => [
  ...c.position,
  ...c.orientation,
  ...c.velocity,
  ...c.angularVelocity,
  c.fovY,
  c.shutter,
  c.shake,
];
const allFinite = (c: CameraState): boolean => numbers(c).every(Number.isFinite);

/** Sign changes per second, halved: the dominant frequency of a signal around zero. */
const frequency = (signal: number[], seconds: number): number => {
  let changes = 0;
  for (let i = 1; i < signal.length; i++) if (signal[i]! >= 0 !== signal[i - 1]! >= 0) changes++;
  return changes / 2 / seconds;
};

describe('where the eye is', () => {
  it('is the point the cabin is built around, and can be tuned while running', () => {
    const vehicle = createVehicleState();
    const pose = newPose();
    const camera = newCamera();
    const rig = createCameraRig(SCRIPT_INFO, longStraight, { intensity: 0 });
    rig.update(vehicle, pose, IDLE, 1 / 72, camera);
    camera.position.forEach((p, i) => expect(p).toBeCloseTo(DRIVER_EYE[i]! + CAMERA.mounts.head.offset[i]!, 9));
    rig.framing.eyeOffset[1] = 0.03;
    rig.framing.pitch = -4 * DEG;
    rig.framing.fovX = 80 * DEG;
    rig.update(vehicle, pose, IDLE, 1 / 72, camera);
    expect(camera.position[1]).toBeCloseTo(DRIVER_EYE[1] + 0.03, 9);
    expect(view(0, pose, camera, rig.eye).pitch).toBeCloseTo(-4, 6);
    expect((2 * Math.atan((Math.tan(camera.fovY / 2) * 16) / 9)) / DEG).toBeCloseTo(80, 6);
  });

  it('never leaves a 12 x 7 x 12 cm box, even in a crash', () => {
    for (const script of [ordinary, crash, parked]) {
      const views = run(twoBends, script);
      for (const [key, limit] of [['x', 60], ['y', 35], ['z', 60]] as const) {
        const [lo, hi] = range(views, key);
        expect(Math.max(-lo, hi)).toBeLessThanOrEqual(limit);
      }
    }
  });

  it('stays within 4.5 cm in ordinary driving', () => {
    const views = run(twoBends, ordinary);
    for (const key of ['x', 'y', 'z'] as const) {
      const [lo, hi] = range(views, key);
      expect(Math.max(-lo, hi)).toBeLessThan(45);
    }
  });
});

describe('robustness', () => {
  it('stays finite with uneven, zero, huge and broken frame times', () => {
    const drive = createScriptedDrive(twoBends, ordinary);
    const vehicle = createVehicleState();
    const pose = newPose();
    const camera = newCamera();
    const rig = createCameraRig(SCRIPT_INFO, twoBends, { intensity: 1 });
    const steps = [0, 1e-7, 1 / 144, 1 / 60, 0.004, 0.5, 3, -0.01, Number.NaN, 1 / 72];
    let t = 0;
    for (let i = 0; i < 4000; i++) {
      const dt = steps[(i * 7) % steps.length]!;
      if (dt > 0) t = (t + Math.min(dt, 0.02)) % ordinary.duration;
      drive.sample(t, vehicle, pose);
      if (i % 50 === 0) rig.look(0.3, -0.2);
      rig.update(vehicle, pose, IDLE, dt, camera);
      expect(allFinite(camera)).toBe(true);
    }
  });

  it('survives a broken vehicle state and recovers from it', () => {
    const drive = createScriptedDrive(longStraight, { startSpeed: 20, duration: 10 });
    const vehicle = createVehicleState();
    const pose = newPose();
    const camera = newCamera();
    const rig = createCameraRig(SCRIPT_INFO, longStraight, { intensity: 1 });
    for (let i = 0; i < 600; i++) {
      drive.sample(i / 72, vehicle, pose);
      if (i > 200 && i < 230) {
        const bad = i % 2 ? Number.NaN : Number.POSITIVE_INFINITY;
        vehicle.localAcceleration[0] = bad;
        vehicle.angularVelocity[1] = bad;
        vehicle.velocity[2] = bad;
        vehicle.localVelocity[0] = bad;
        vehicle.speed = bad;
        vehicle.s = bad;
        vehicle.engine.rpm = bad;
        vehicle.engine.load = bad;
        vehicle.scrape = bad;
        vehicle.wheels[0].compression = bad;
        vehicle.wheels[1].roughness = bad;
        pose.position[0] = bad;
        pose.orientation[1] = bad;
      }
      rig.update(vehicle, pose, IDLE, 1 / 72, camera);
      vehicle.scrape = 0;
      expect(allFinite(camera)).toBe(true);
    }
    const v = view(0, pose, camera, rig.eye);
    expect(Math.abs(v.yaw)).toBeLessThan(1.5);
    expect(Math.abs(v.pitch - REST_PITCH)).toBeLessThan(1.5);
  });

  it('is deterministic, and the seed matters', () => {
    const a = run(twoBends, ordinary, { seed: 5 });
    expect(run(twoBends, ordinary, { seed: 5 })).toEqual(a);
    expect(run(twoBends, ordinary, { seed: 6 })).not.toEqual(a);
  });

  it('treats a car that was moved as a cut, not as an impact', () => {
    const drive = createScriptedDrive(longStraight, { startSpeed: 15, duration: 20 });
    const vehicle = createVehicleState();
    const pose = newPose();
    const camera = newCamera();
    const rig = createCameraRig(SCRIPT_INFO, longStraight, { intensity: 1 });
    for (let i = 0; i < 100; i++) {
      drive.sample(i / 72, vehicle, pose);
      rig.update(vehicle, pose, IDLE, 1 / 72, camera);
    }
    // The clock keeps running, as when the game puts the car back on the road.
    drive.sample(18, vehicle, pose);
    vehicle.time = 100 / 72;
    rig.update(vehicle, pose, IDLE, 1 / 72, camera);
    expect(Math.hypot(...camera.velocity)).toBeCloseTo(15, 1);
    expect(Math.hypot(...camera.angularVelocity)).toBeLessThan(0.1);
    expect(camera.shake).toBeLessThan(0.2);
  });
});

describe('smoothness', () => {
  // Limits per frame at 60 frames a second, the slowest rate allowed.
  it('ordinary driving: at most 1 degree and 5 mm per frame', () => {
    const views = run(twoBends, ordinary, { hz: 60 });
    for (const key of ['yaw', 'pitch', 'roll'] as const) expect(largestStep(views, key)).toBeLessThan(1);
    for (const key of ['x', 'y', 'z'] as const) expect(largestStep(views, key)).toBeLessThan(5);
  });

  it('a crash: at most 4 degrees and 25 mm per frame', () => {
    const views = run(longStraight, crash, { hz: 60 });
    for (const key of ['yaw', 'pitch', 'roll'] as const) expect(largestStep(views, key)).toBeLessThan(4);
    for (const key of ['x', 'y', 'z'] as const) expect(largestStep(views, key)).toBeLessThan(25);
  });
});

describe('frame rate', () => {
  const smooth = { ...ordinary, bump: () => 0 };

  it('gives the same path at 60, 72 and 144 frames a second', () => {
    const reference = run(twoBends, smooth, { hz: 144 });
    for (const hz of [60, 72]) {
      const views = run(twoBends, smooth, { hz });
      for (const key of ['yaw', 'pitch', 'roll'] as const) expect(worstGap(views, reference, key)).toBeLessThan(0.1);
      for (const key of ['x', 'y', 'z'] as const) expect(worstGap(views, reference, key)).toBeLessThan(0.5);
      expect(worstGap(views, reference, 'fov')).toBeLessThan(0.01);
      expect(worstGap(views, reference, 'shake')).toBeLessThan(0.05);
    }
  });

  it('stays close even for knocks shorter than three frames', () => {
    const script = { startSpeed: 22, duration: 6, bump: (s: number) => hump(s, 60, 1, 0.03) };
    const reference = run(longStraight, script, { hz: 144 });
    for (const hz of [60, 72]) {
      const views = run(longStraight, script, { hz });
      for (const key of ['yaw', 'pitch', 'roll'] as const) expect(worstGap(views, reference, key)).toBeLessThan(0.3);
      for (const key of ['x', 'y', 'z'] as const) expect(worstGap(views, reference, key)).toBeLessThan(1.5);
    }
  });

  it('holds when fed 120 Hz steps the way the game loop does', () => {
    const reference = run(twoBends, smooth, { hz: 144, stepped: true });
    for (const hz of [60, 72]) {
      const views = run(twoBends, smooth, { hz, stepped: true });
      for (const key of ['yaw', 'pitch', 'roll'] as const) expect(worstGap(views, reference, key)).toBeLessThan(0.25);
      for (const key of ['x', 'y', 'z'] as const) expect(worstGap(views, reference, key)).toBeLessThan(1);
    }
  });
});

describe('the head on its neck', () => {
  it('goes forward and nods under braking, and settles without bouncing', () => {
    const brake = { startSpeed: 30, duration: 6, accelerate: (t: number) => (t > 2 && t < 4 ? -8 : 0) };
    const still = run(longStraight, { startSpeed: 30, duration: 6 });
    const views = run(longStraight, brake);
    const z = minus(views, still, 'z');
    const held = z[Math.round(3.8 * 72)]!;
    expect(held).toBeLessThan(-15);
    expect(held).toBeGreaterThan(-40);
    // Overshoot while braking and after release, as a share of the travel.
    expect(Math.min(...z)).toBeGreaterThan(held * 1.05);
    expect(Math.max(...z.slice(4 * 72))).toBeLessThan(-held * 0.05);
    const nod = minus(views, still, 'pitch')[Math.round(3.8 * 72)]!;
    expect(nod).toBeLessThan(-0.4);
    expect(nod).toBeGreaterThan(-3);
  });

  it('is thrown to the outside of a bend', () => {
    const inBend = run(twoBends, { startSpeed: 18, duration: 14 }).filter((v) => v.t * 18 > 180 && v.t * 18 < 210);
    for (const v of inBend) expect(v.x).toBeLessThan(-10);
  });

  it('keeps the world within 1.5 degrees of level while the cabin tilts', () => {
    // 0.66 g, about the most the wet road allows; the body leans 2.6 degrees.
    const inBend = run(twoBends, { startSpeed: 18, duration: 14 }, { intensity: CAMERA.defaultIntensity }).filter(
      (v) => v.t * 18 > 185 && v.t * 18 < 210,
    );
    for (const v of inBend) {
      expect(Math.abs(v.tilt)).toBeLessThan(1.5);
      expect(v.roll).toBeLessThan(-1);
    }
  });
});

/**
 * Game design C1: "The view turns with the car body in yaw with no more than
 * about 60 ms of lag, so the start of a slide is visible at once. The 'look into
 * the corner' offset is added on top and capped near 12 degrees."
 */
describe('a slide is visible at once', () => {
  const START = 8;
  const speed = 20;

  /**
   * The same drive with and without the tail stepping out at `rate` degrees a
   * second. What the slide adds to the camera's heading is compared with what it
   * adds to the car's: the gap divided by the rate is the lag in seconds.
   */
  const script = { startSpeed: speed, duration: START + 0.6 };
  const lags = (track: typeof longStraight, plain: View[], rate: number, stepped: boolean, hz: number): number[] => {
    const options = { hz, stepped, intensity: 1 };
    const slide = (t: number): number => Math.min(45, Math.max(0, (t - START) * Math.abs(rate))) * Math.sign(rate) * DEG;
    const sliding = run(track, { ...script, slide }, options);
    const camera = minus(sliding, plain, 'heading');
    const car = minus(sliding, plain, 'carHeading');
    const end = START + Math.min(0.5, 45 / Math.abs(rate));
    return sliding.flatMap((v, i) => (v.t > START + 0.02 && v.t <= end ? [(car[i]! - camera[i]!) / rate] : []));
  };

  it('the view follows the car body in yaw within 60 ms', () => {
    // START is on the straight of one road and in the middle of the bend of the other.
    for (const track of [longStraight, twoBends]) {
      for (const stepped of [false, true]) {
        for (const hz of [60, 144]) {
          const plain = run(track, script, { hz, stepped, intensity: 1 });
          for (const rate of [20, 60, 120, -20, -60, -120]) {
            const all = lags(track, plain, rate, stepped, hz);
            expect(all.length).toBeGreaterThan(10);
            expect(Math.max(...all), `rate ${rate}, ${hz} fps`).toBeLessThan(0.06);
          }
        }
      }
    }
  });

  it('the look offset never passes 12 degrees, in any bend or slide', () => {
    const calm = run(longStraight, { startSpeed: 12, duration: 30 });
    const sweeper = createScriptTrack([
      { length: 200, curvature: 0 },
      { length: 200, curvature: -1 / 80 },
      { length: 600, curvature: 0 },
    ]);
    const offsets: number[] = [];
    for (const [track, v] of [[twoBends, 12], [twoBends, 16], [sweeper, 32]] as const) {
      for (const angle of [0, 40, -40]) {
        const script = { startSpeed: v, duration: 30, slide: (t: number) => angle * DEG * Math.sin(t) };
        offsets.push(...minus(run(track, script), calm, 'yaw'));
      }
    }
    const largest = Math.max(...offsets.map(Math.abs));
    expect(largest).toBeGreaterThan(9);
    expect(largest).toBeLessThanOrEqual(12.1);
  });
});

describe('gaze', () => {
  it('turns into a corner before the car does', () => {
    const speed = 20;
    const track = createScriptTrack([
      { length: 150, curvature: 0 },
      { length: 90, curvature: 1 / 50 },
      { length: 200, curvature: 0 },
    ]);
    const script = { startSpeed: speed, duration: 20 };
    const bend = run(track, script);
    const yaw = minus(bend, run(longStraight, script), 'yaw');
    const peak = Math.max(...yaw);
    expect(peak).toBeGreaterThan(7);
    const reach = (share: number): number => bend[yaw.findIndex((y) => y > share * peak)]!.t;
    const carTurnsIn = 150 / speed;
    // The head has begun to turn (20%) well before the car does, and is half way there first.
    expect(carTurnsIn - reach(0.2)).toBeGreaterThan(0.5);
    expect(carTurnsIn - reach(0.2)).toBeLessThan(1.3);
    expect(carTurnsIn - reach(0.5)).toBeGreaterThan(0.15);
    // It looks out of the corner again before the car straightens up.
    const last = yaw.length - 1 - [...yaw].reverse().findIndex((y) => y > 0.5 * peak);
    expect(240 / speed - bend[last]!.t).toBeGreaterThan(0.1);
  });

  it('looks left for a left-hand bend', () => {
    const views = run(twoBends, { startSpeed: 12, duration: 33 }).filter((v) => v.t * 12 > 345 && v.t * 12 < 390);
    expect(Math.min(...views.map((v) => v.yaw))).toBeLessThan(-8);
  });

  it('eases towards the direction of travel in a big slide', () => {
    // Nose 30 degrees to the right of the direction of travel, on a straight road.
    const slide = (t: number): number => 30 * DEG * Math.min(1, Math.max(0, t - 1));
    const views = run(longStraight, { startSpeed: 20, duration: 5, slide });
    const yaw = views[views.length - 1]!.yaw;
    expect(yaw).toBeLessThan(-5);
    expect(yaw).toBeGreaterThan(-12.5);
  });

  it('looks straight out of the car when it points backwards', () => {
    const views = run(longStraight, { startSpeed: 20, duration: 5, slide: (t) => Math.min(Math.PI, 2 * t) });
    expect(Math.abs(views[views.length - 1]!.yaw)).toBeLessThan(2);
    expect(largestStep(views, 'yaw')).toBeLessThan(1);
  });

  it('looks up a climb', () => {
    const hill = createScriptTrack([{ length: 400, curvature: 0 }], 12, (s) => (s > 100 ? 0.0015 * (s - 100) ** 2 : 0));
    const script = { startSpeed: 20, duration: 6 };
    const up = minus(run(hill, script), run(longStraight, script), 'pitch');
    expect(up[Math.round(4.6 * 72)]!).toBeGreaterThan(0.3);
    expect(Math.max(...up)).toBeLessThan(7);
  });
});

describe('vibration', () => {
  it('is never completely still, even parked, but only just', () => {
    const views = run(longStraight, parked);
    for (const key of ['yaw', 'pitch', 'roll'] as const) {
      const [lo, hi] = range(views, key);
      expect(hi - lo).toBeGreaterThan(0.3);
      expect(hi - lo).toBeLessThan(2);
    }
  });

  it('engine buzz rises with rpm and stays in a band every frame rate can show', () => {
    const buzz = (rpm: number): { hz: number; size: number } => {
      const vehicle = createVehicleState();
      const pose = newPose();
      const camera = newCamera();
      const on = createCameraRig(SCRIPT_INFO, longStraight, { intensity: 1 });
      const off = createCameraRig(SCRIPT_INFO, longStraight, { intensity: 1 });
      const signal: number[] = [];
      for (let i = 0; i < 1440; i++) {
        vehicle.time = i / 144;
        vehicle.engine.rpm = rpm;
        vehicle.engine.running = true;
        const a = view(0, pose, on.update(vehicle, pose, IDLE, 1 / 144, camera), on.eye).pitch;
        vehicle.engine.running = false;
        const b = view(0, pose, off.update(vehicle, pose, IDLE, 1 / 144, camera), off.eye).pitch;
        signal.push(a - b);
      }
      return { hz: frequency(signal, 10), size: Math.max(...signal.map(Math.abs)) };
    };
    const idle = buzz(850);
    const middle = buzz(3500);
    const top = buzz(6800);
    expect(idle.hz).toBeGreaterThan(9);
    expect(middle.hz).toBeGreaterThan(idle.hz);
    expect(top.hz).toBeGreaterThan(middle.hz);
    expect(top.hz).toBeLessThan(26);
    for (const b of [idle, middle, top]) expect(b.size).toBeLessThan(0.15);
    expect(top.size).toBeGreaterThan(middle.size);
  });

  it('road texture is small and fast, and grows with roughness and speed', () => {
    const shiver = (speed: number, roughness: number): { hz: number; size: number } => {
      const script = { startSpeed: speed, duration: 10 };
      const rough = run(longStraight, { ...script, roughness: () => roughness }, { hz: 144 });
      const signal = minus(rough, run(longStraight, script, { hz: 144 }), 'pitch');
      return { hz: frequency(signal, 10), size: Math.sqrt(signal.reduce((sum, y) => sum + y * y, 0) / signal.length) };
    };
    const asphalt = shiver(25, 0.22);
    const patched = shiver(25, 0.42);
    const slow = shiver(5, 0.22);
    expect(asphalt.hz).toBeGreaterThan(8);
    expect(asphalt.hz).toBeLessThan(26);
    expect(asphalt.size).toBeGreaterThan(0.02);
    expect(patched.size).toBeLessThan(0.2);
    expect(patched.size).toBeGreaterThan(asphalt.size * 1.2);
    expect(slow.size).toBeLessThan(asphalt.size * 0.6);
  });

  it('shake: plain road, then bump and kerb, then wall', () => {
    const shake = (script: Parameters<typeof run>[1]): number =>
      Math.max(...run(longStraight, script).map((v) => v.shake));
    const base = { startSpeed: 22, duration: 4, roughness: () => 0.22 };
    const road = shake(base);
    const kerb = shake({ ...base, kerb: (s, left) => left && s > 40 && s < 60 });
    const bump = shake({ ...base, bump: (s) => hump(s, 50, 1, 0.03) });
    const wall = shake(crash);
    expect(road).toBeLessThan(0.35);
    expect(bump).toBeGreaterThan(road + 0.05);
    expect(kerb).toBeGreaterThan(0.5);
    expect(wall).toBeGreaterThan(0.8);
    expect(wall).toBeLessThanOrEqual(1);
  });

  it('a knock is over in a third of a second', () => {
    const script = { startSpeed: 22, duration: 5 };
    const pitch = minus(
      run(longStraight, { ...script, bump: (s) => hump(s, 44, 1, 0.03) }),
      run(longStraight, script),
      'pitch',
    );
    const peak = Math.max(...pitch.map(Math.abs));
    expect(peak).toBeGreaterThan(0.3);
    expect(peak).toBeLessThan(1.5);
    const rearWheelsDone = (44 + 1 + 1.3) / 22;
    for (const p of pitch.slice(Math.ceil((rearWheelsDone + 0.33) * 72))) expect(Math.abs(p)).toBeLessThan(peak * 0.05);
  });
});

/** Tells the player that all the road has been used. */
describe('ribbed edge lines', () => {
  const speed = 25;
  const seconds = 6;
  const script = { startSpeed: speed, duration: seconds, roughness: () => 0.22 };
  const plain = (hz: number, intensity = 1): View[] => run(longStraight, script, { hz, intensity });
  const rms = (signal: number[]): number => Math.sqrt(signal.reduce((sum, y) => sum + y * y, 0) / signal.length);
  const settled = (signal: number[]): number[] => signal.slice(Math.round(signal.length / 3));

  /**
   * How far the picture moves up or down at its left and right edge, in pixels
   * at 1920 wide: pitch moves both edges alike, roll moves them apart.
   */
  const edges = (views: View[], hz: number, intensity = 1): { left: number[]; right: number[] } => {
    const base = plain(hz, intensity);
    const pitch = settled(minus(views, base, 'pitch'));
    const roll = settled(minus(views, base, 'roll'));
    return {
      left: pitch.map((p, i) => (p - roll[i]!) * DEG * 960),
      right: pitch.map((p, i) => (p + roll[i]!) * DEG * 960),
    };
  };
  const onLine = (side: 'left' | 'right', hz: number, intensity = 1): View[] =>
    run(longStraight, { ...script, line: (_s, left) => left === (side === 'left') }, { hz, intensity });

  it('a ribbed line trembles finely, more on its own side of the picture', () => {
    const left = edges(onLine('left', 144), 144);
    const right = edges(onLine('right', 144), 144);
    for (const [near, far] of [[left.left, left.right], [right.right, right.left]] as const) {
      expect(rms(near)).toBeGreaterThan(0.5);
      expect(Math.max(...near.map(Math.abs))).toBeLessThan(4);
      expect(rms(near)).toBeGreaterThan(2 * rms(far));
    }
  });

  it('is faster than road texture, and not just more of it', () => {
    const line = frequency(edges(onLine('left', 144), 144).left, (seconds * 2) / 3);
    const rough = run(longStraight, { ...script, roughness: () => 0.9 }, { hz: 144 });
    const texture = frequency(edges(rough, 144).left, (seconds * 2) / 3);
    expect(line).toBeGreaterThan(texture * 1.3);
    // Below 30 Hz, or 60 pictures a second could not show it.
    expect(line).toBeLessThan(29);
  });

  it('flat paint does not tremble: it is just smooth road', () => {
    const paint = run(longStraight, { ...script, paint: () => true }, { hz: 144 });
    const equallySmooth = run(longStraight, { ...script, roughness: () => 0.12 }, { hz: 144 });
    for (const key of MOTION) expect(worstGap(paint, equallySmooth, key)).toBeLessThan(1e-9);
  });

  it('scales with intensity and is the same at any frame rate', () => {
    const make = (hz: number, i: number): View[] => onLine('left', hz, i);
    const full = rms(edges(make(144, 1), 144, 1).left);
    expect(rms(edges(make(144, 0.5), 144, 0.5).left) / full).toBeCloseTo(0.5, 2);
    expect(rms(edges(make(144, 0), 144, 0).left)).toBeLessThan(1e-6);
    for (const hz of [60, 72]) {
      for (const key of ['yaw', 'pitch', 'roll'] as const) {
        expect(worstGap(make(hz, 1), make(144, 1), key)).toBeLessThan(0.1);
      }
    }
  });
});

describe('intensity', () => {
  it('0 is a rigid camera', () => {
    for (const script of [ordinary, crash]) {
      for (const v of run(twoBends, script, { intensity: 0 })) {
        for (const key of MOTION) expect(v[key]).toBeCloseTo(key === 'pitch' ? REST_PITCH : 0, 6);
        expect(v.fov).toBeCloseTo((2 * Math.atan((Math.tan(42.5 * DEG) * 9) / 16)) / DEG, 6);
        expect(v.shake).toBe(0);
      }
    }
  });

  it('scales everything in proportion', () => {
    const full = run(twoBends, ordinary, { intensity: 1 });
    const half = run(twoBends, ordinary, { intensity: 0.5 });
    const size = (views: View[], key: keyof View, rest = 0): number =>
      Math.max(...views.map((v) => Math.abs(v[key] - rest)));
    expect(size(half, 'yaw') / size(full, 'yaw')).toBeCloseTo(0.5, 1);
    expect(size(half, 'pitch', REST_PITCH) / size(full, 'pitch', REST_PITCH)).toBeCloseTo(0.5, 1);
    expect(size(half, 'z') / size(full, 'z')).toBeCloseTo(0.5, 1);
    expect(size(half, 'shake') / size(full, 'shake')).toBeCloseTo(0.5, 5);
  });

  it('can be changed while driving and is kept in 0..1', () => {
    const rig = createCameraRig(SCRIPT_INFO, longStraight);
    expect(rig.intensity).toBe(CAMERA.defaultIntensity);
    rig.setIntensity(4);
    expect(rig.intensity).toBe(1);
    rig.setIntensity(-1);
    expect(rig.intensity).toBe(0);
  });
});

describe('mouse look', () => {
  const looking = (hz: number, seconds: number, dx: number, dy: number): View[] => {
    const vehicle = createVehicleState();
    const pose = newPose();
    const camera = newCamera();
    const rig = createCameraRig(SCRIPT_INFO, longStraight, { intensity: 0 });
    const views: View[] = [];
    for (let i = 0; i <= seconds * hz; i++) {
      vehicle.time = i / hz;
      if (i === hz / 2) rig.look(dx, dy);
      views.push(view(i / hz, pose, rig.update(vehicle, pose, IDLE, 1 / hz, camera), rig.eye));
    }
    return views;
  };

  it('looks right and down with the mouse, waits, and comes back', () => {
    const views = looking(72, 5, 40 * DEG, 10 * DEG);
    const at = (t: number): View => views[Math.round(t * 72)]!;
    expect(at(0.4).yaw).toBeCloseTo(0, 5);
    expect(at(1.2).yaw).toBeCloseTo(40, 1);
    expect(at(1.2).pitch).toBeCloseTo(REST_PITCH - 10, 1);
    expect(Math.abs(at(4.5).yaw)).toBeLessThan(0.1);
    expect(at(4.5).pitch).toBeCloseTo(REST_PITCH, 1);
  });

  it('stops at the shoulders', () => {
    const L = CAMERA.look;
    expect(Math.max(...looking(72, 3, 50, 0).map((v) => v.yaw))).toBeLessThanOrEqual(L.yawLimit / DEG + 1e-6);
    expect(range(looking(72, 3, 0, 50), 'pitch')[0]).toBeGreaterThanOrEqual(REST_PITCH - L.pitchDown / DEG - 1e-6);
    expect(range(looking(72, 3, 0, -50), 'pitch')[1]).toBeLessThanOrEqual(REST_PITCH + L.pitchUp / DEG + 1e-6);
  });

  it('is the same at any frame rate', () => {
    const reference = looking(144, 4, 30 * DEG, 5 * DEG);
    for (const hz of [60, 72]) {
      // The mouse event lands on the frame that follows it, so skip the swing itself.
      expect(worstGap(looking(hz, 4, 30 * DEG, 5 * DEG), reference, 'yaw', 1)).toBeLessThan(0.5);
    }
  });
});

describe('lens and outputs for the picture effects', () => {
  it('is 85 degrees wide at 16:9 and 86 at full speed', () => {
    const across = (v: View): number => (2 * Math.atan((Math.tan((v.fov * DEG) / 2) * 16) / 9)) / DEG;
    expect(across(run(longStraight, parked)[100]!)).toBeCloseTo(85, 5);
    const fast = run(longStraight, { startSpeed: 50, duration: 6 });
    expect(across(fast[fast.length - 1]!)).toBeCloseTo(86, 1);
  });

  it('exposes for the same time whatever the frame rate', () => {
    const vehicle = createVehicleState();
    const pose = newPose();
    const camera = newCamera();
    const rig = createCameraRig(SCRIPT_INFO, longStraight);
    for (const [hz, shutter] of [[60, 60 / 72], [72, 1], [144, 1]] as const) {
      rig.update(vehicle, pose, IDLE, 1 / hz, camera);
      expect(camera.shutter).toBeCloseTo(shutter, 5);
    }
  });

  it('reports the velocity and rotation that were really on screen', () => {
    const dt = 1 / 72;
    const drive = createScriptedDrive(twoBends, ordinary);
    const vehicle = createVehicleState();
    const pose = newPose();
    const camera = newCamera();
    const rig = createCameraRig(SCRIPT_INFO, twoBends, { intensity: 1 });
    let before: CameraState | null = null;
    for (let i = 0; i < 1000; i++) {
      drive.sample(i * dt, vehicle, pose);
      rig.update(vehicle, pose, IDLE, dt, camera);
      if (before) {
        for (let k = 0; k < 3; k++) {
          expect(before.position[k]! + camera.velocity[k]! * dt).toBeCloseTo(camera.position[k]!, 9);
        }
        const w = camera.angularVelocity;
        const speed = Math.hypot(...w);
        const s = Math.sin((speed * dt) / 2) / Math.max(speed, 1e-12);
        const turned = multiply([w[0] * s, w[1] * s, w[2] * s, Math.cos((speed * dt) / 2)] as Quat, before.orientation);
        const gap = multiply(turned, conjugate(camera.orientation));
        expect(Math.hypot(gap[0], gap[1], gap[2])).toBeLessThan(1e-7);
      }
      before = structuredClone(camera);
    }
    // Mostly the car's own speed.
    expect(Math.abs(Math.hypot(...camera.velocity) - vehicle.speed)).toBeLessThan(1);
  });
});

describe('mounts', () => {
  const fixed = ['dash', 'bumper'] as const;
  const DASH = createCameraRig(SCRIPT_INFO, longStraight);
  DASH.setMount('dash');
  const places = { dash: [...DASH.eye], bumper: [0, 0, 0] };
  DASH.setMount('bumper');
  places.bumper = [...DASH.eye];

  it('starts on the head, reports the mount, and ignores a name it does not know', () => {
    const vehicle = createVehicleState();
    const pose = newPose();
    const camera = newCamera();
    const rig = createCameraRig(SCRIPT_INFO, longStraight);
    expect(rig.update(vehicle, pose, IDLE, 1 / 72, camera).mount).toBe('head');
    for (const mount of ['dash', 'bumper', 'head'] as const) {
      rig.setMount(mount);
      expect(rig.mount).toBe(mount);
      expect(rig.update(vehicle, pose, IDLE, 1 / 72, camera).mount).toBe(mount);
    }
    rig.setMount('roof' as 'head');
    expect(rig.mount).toBe('head');
  });

  // The position is the cabin's DASHCAM_MOUNT (src/car/layout.ts). The lead first asked for the
  // centreline, then accepted the cabin's offset to the right, which puts the wiper across the lens
  // as on a real dashcam. It must stay near the middle of the screen, below the mirror.
  it('dash is within 12 cm of the centreline', () => {
    expect(Math.abs(places.dash[0]!)).toBeLessThanOrEqual(0.12);
  });

  it('dash is ahead of the driver; bumper is half a metre up, clear of the body', () => {
    expect(places.dash[2]).toBeLessThan(DRIVER_EYE[2] - 0.3);
    const ground = SCRIPT_INFO.wheelPositions[0][1] - SCRIPT_INFO.wheelRadius;
    expect(places.bumper[0]).toBe(0);
    expect(places.bumper[1]! - ground).toBeCloseTo(0.5, 5);
    expect(places.bumper[2]).toBeLessThan(-SCRIPT_INFO.bodyHalfExtents[2]);
    // It follows the size of the car.
    const longer = { ...SCRIPT_INFO, bodyHalfExtents: [0.82, 0.6, 2.4] as [number, number, number] };
    const rig = createCameraRig(longer, longStraight);
    rig.setMount('bumper');
    expect(rig.eye[2]).toBeCloseTo(places.bumper[2]! - 0.25, 9);
  });

  it('the dash lens is narrower than the head lens, the bumper lens the widest', () => {
    const M = CAMERA.mounts;
    expect(M.dash.fovX).toBeLessThan(M.head.fovX);
    expect(M.bumper.fovX).toBeGreaterThan(M.head.fovX);
  });

  it('fixed mounts are bolted on: they roll, pitch and turn exactly with the car', () => {
    // Bends, braking and a 40 degree slide on perfectly smooth road with the engine as the only vibration.
    const script = {
      ...ordinary,
      roughness: () => 0,
      bump: () => 0,
      kerb: () => false,
      slide: (t: number) => 40 * DEG * Math.sin(t),
    };
    for (const mount of fixed) {
      const rest = CAMERA.mounts[mount].pitch / DEG;
      for (const v of run(twoBends, script, { mount })) {
        expect(Math.abs(v.yaw)).toBeLessThan(0.15);
        expect(Math.abs(v.pitch - rest)).toBeLessThan(0.15);
        expect(Math.abs(v.roll)).toBeLessThan(0.15);
        for (const key of ['x', 'y', 'z'] as const) expect(Math.abs(v[key])).toBeLessThan(1);
      }
    }
  });

  it('the mouse only turns the head', () => {
    const vehicle = createVehicleState();
    const pose = newPose();
    const camera = newCamera();
    const rig = createCameraRig(SCRIPT_INFO, longStraight, { intensity: 0 });
    rig.setMount('dash');
    for (let i = 0; i < 40; i++) {
      rig.look(0.05, 0.02);
      rig.update(vehicle, pose, IDLE, 1 / 72, camera);
      expect(Math.abs(view(0, pose, camera, rig.eye).yaw)).toBeLessThan(1e-9);
    }
  });

  it('are bounded, smooth and the same at any frame rate', () => {
    const smooth = { ...ordinary, bump: () => 0 };
    for (const mount of fixed) {
      for (const script of [ordinary, crash]) {
        const views = run(twoBends, script, { mount, hz: 60 });
        for (const v of views) for (const key of [...MOTION, 'fov', 'shake'] as const) expect(Number.isFinite(v[key])).toBe(true);
        const limit = script === crash ? 5 : 1.2;
        for (const key of ['yaw', 'pitch', 'roll'] as const) expect(largestStep(views, key)).toBeLessThan(limit);
        for (const key of ['x', 'y', 'z'] as const) {
          const [lo, hi] = range(views, key);
          expect(Math.max(-lo, hi)).toBeLessThan(25);
          expect(largestStep(views, key)).toBeLessThan(script === crash ? 25 : 5);
        }
        expect(range(views, 'shake')[1]).toBeLessThanOrEqual(1);
      }
      const reference = run(twoBends, smooth, { mount, hz: 144 });
      for (const hz of [60, 72]) {
        const views = run(twoBends, smooth, { mount, hz });
        for (const key of ['yaw', 'pitch', 'roll'] as const) expect(worstGap(views, reference, key)).toBeLessThan(0.1);
        for (const key of ['x', 'y', 'z'] as const) expect(worstGap(views, reference, key)).toBeLessThan(0.5);
      }
      for (const v of run(twoBends, ordinary, { mount, intensity: 0 })) {
        for (const key of MOTION) expect(v[key]).toBeCloseTo(key === 'pitch' ? CAMERA.mounts[mount].pitch / DEG : 0, 6);
      }
    }
  });

  it('the bumper shakes more than the dash on the same road', () => {
    const rough = { startSpeed: 25, duration: 6, roughness: () => 0.3 };
    const size = (mount: 'dash' | 'bumper'): number => largestStep(run(longStraight, rough, { mount }), 'pitch');
    expect(size('bumper')).toBeGreaterThan(size('dash') * 1.3);
  });

  it('switching is a cut: no jump shows up in the velocities', () => {
    const dt = 1 / 72;
    const drive = createScriptedDrive(longStraight, { startSpeed: 20, duration: 5 });
    const vehicle = createVehicleState();
    const pose = newPose();
    const camera = newCamera();
    const rig = createCameraRig(SCRIPT_INFO, longStraight, { intensity: 1 });
    for (let i = 0; i < 300; i++) {
      if (i % 50 === 49) rig.setMount((['dash', 'bumper', 'head'] as const)[Math.floor(i / 50) % 3]!);
      drive.sample(i * dt, vehicle, pose);
      rig.update(vehicle, pose, IDLE, dt, camera);
      expect(Math.abs(Math.hypot(...camera.velocity) - 20)).toBeLessThan(0.5);
      expect(Math.hypot(...camera.angularVelocity)).toBeLessThan(0.3);
      expect(camera.shake).toBeLessThan(0.3);
    }
  });
});
