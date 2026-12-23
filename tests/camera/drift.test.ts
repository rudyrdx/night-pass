import { describe, expect, it } from 'vitest';
import { CAMERA, createCameraRig, type CameraRig } from '../../src/camera';
import { SCRIPT_INFO, createScriptedDrive, createVehicleState } from '../../src/camera/scripted';
import { CAMERA_MOUNTS, type CameraMount, type CameraState, type DriveMode, type Track } from '../../src/core/types';
import { DEG, IDLE, largestStep, longStraight, minus, newCamera, newPose, ordinary, run, twoBends, view, worstGap, type View } from './helpers';

/**
 * Arcade: the driver's head turns into a slide, so that the road the car is travelling along stays in the
 * picture. Everything else, and everything in Realistic, is as it was.
 */
const D = CAMERA.drift;

const numbers = (c: CameraState): number[] => [...c.position, ...c.orientation, ...c.velocity, ...c.angularVelocity, c.fovY, c.shutter, c.shake];

/** Bends, bumps, a kerb and a slide that swings 45 degrees both ways. */
const lively = { ...ordinary, slide: (t: number) => 45 * DEG * Math.sin(t) };

/** Every number the rig gives out, frame by frame. */
function record(track: Track, script: Parameters<typeof createScriptedDrive>[1], drive: DriveMode | undefined, mount: CameraMount = 'head', hz = 72): number[][] {
  const source = createScriptedDrive(track, script);
  const vehicle = createVehicleState();
  const pose = newPose();
  const camera = newCamera();
  const rig = createCameraRig(SCRIPT_INFO, track, { intensity: 0.75 });
  rig.setMount(mount);
  const out: number[][] = [];
  for (let i = 0; i <= script.duration * hz; i++) {
    source.sample(i / hz, vehicle, pose);
    if (drive) rig.update(vehicle, pose, IDLE, 1 / hz, camera, drive);
    else rig.update(vehicle, pose, IDLE, 1 / hz, camera);
    out.push(numbers(camera));
  }
  return out;
}

/** What the head turn adds to the view, degrees, + right: the same drive with and without Arcade's turn. */
function turnOf(script: Parameters<typeof run>[1], options: Parameters<typeof run>[2] = {}, track = longStraight): number[] {
  return minus(run(track, script, { ...options, drive: 'arcade' }), run(track, { ...script, slide: undefined }, { ...options, drive: 'arcade' }), 'yaw');
}

/** The turn once it has settled, for a car that moves `angle` degrees to the right of its nose. */
function settled(angle: number, speed = 20, intensity = 1): number {
  const turn = turnOf({ startSpeed: speed, duration: 2.5, slide: () => -angle * DEG }, { intensity });
  return turn[turn.length - 1]!;
}

describe('Realistic', () => {
  it('is the same with the drive missing and named, number for number, on every mount', () => {
    for (const mount of CAMERA_MOUNTS) {
      expect(record(twoBends, lively, 'realistic', mount)).toEqual(record(twoBends, lively, undefined, mount));
    }
  });

  /** Written down from the code before Arcade existed: position, orientation, field of view, shake. */
  const BEFORE: Record<CameraMount, Record<number, number[]>> = {
    head: {
      130: [-0.385145462, 1.248603711, -41.160032149, -0.045994579, -0.311849159, -0.016087574, 0.948881336, 0.952089744, 0.157851284],
      700: [37.953263293, 1.231160557, -198.747838637, -0.047201843, -0.552984872, -0.024586828, 0.831489751, 0.952104165, 0.15328941],
      1500: [160.977278676, 1.247728577, -258.792361817, -0.042607581, 0.386086306, 0.02164968, 0.921223778, 0.951840498, 0.137744562],
    },
    dash: {
      130: [0.28993534, 1.222333525, -41.217957723, -0.045946222, -0.37231933, -0.018038731, 0.926791166, 0.882462983, 0.168229667],
      700: [38.614875538, 1.223319846, -198.566094737, -0.05738968, -0.521297209, -0.006992616, 0.851414557, 0.882490641, 0.161278229],
      1500: [161.019220026, 1.222747021, -259.468405777, -0.045673575, 0.32285798, 0.016564009, 0.9451996, 0.881984996, 0.151280668],
    },
    bumper: {
      130: [1.507998639, 0.514527857, -42.612586396, -0.01407772, -0.372805469, -0.005061367, 0.927788921, 1.182258047, 0.210840135],
      700: [40.233138172, 0.500072891, -199.453685064, -0.027626908, -0.521289191, 0.010937184, 0.852862657, 1.182324356, 0.215852168],
      1500: [159.820767449, 0.517286863, -260.881071509, -0.01260581, 0.323165942, 0.00521356, 0.946243989, 1.18111235, 0.159572904],
    },
  };
  it('is the camera from before Arcade existed', () => {
    for (const mount of CAMERA_MOUNTS) {
      const now = record(twoBends, lively, 'realistic', mount);
      const rows = Object.entries(BEFORE[mount]);
      expect(rows).toHaveLength(3);
      for (const [frame, wanted] of rows) {
        const got = now[Number(frame)]!;
        [...got.slice(0, 7), got[13]!, got[15]!].forEach((x, i) => expect(x, `${mount}, frame ${frame}, number ${i}`).toBeCloseTo(wanted[i]!, 7));
      }
    }
  });
});

describe('driving without a slide', () => {
  it('is the same picture in Arcade, on straights and in bends', () => {
    expect(record(twoBends, ordinary, 'arcade')).toEqual(record(twoBends, ordinary, 'realistic'));
  });

  it('an ordinary bend, where the car slips by up to 6 degrees, does not turn the head', () => {
    for (const angle of [2, 4, 5.9, -5.9]) expect(settled(angle)).toBeCloseTo(0, 9);
  });
});

describe('the turn against the slide angle', () => {
  it('goes the way the car goes: the same for both sides in a usual slide, less to the left in a steep one', () => {
    expect(settled(40)).toBeGreaterThan(15);
    for (const angle of [10, 20, 30]) expect(Math.abs(settled(-angle) + settled(angle)), `at ${angle} degrees`).toBeLessThan(0.3);
    // There the pillar and the dark side window would fill the picture.
    for (const angle of [55, 75]) expect(-settled(-angle)).toBeLessThan(0.85 * settled(angle));
  });

  it.each([
    ['right', 1, D.limitRight],
    ['left', -1, D.limitLeft],
  ] as const)('to the %s it starts softly, then takes a share of every further degree, and never passes the limit', (_name, side, limit) => {
    const turns = Array.from({ length: 80 }, (_, angle) => settled(side * angle) * side);
    for (let a = 1; a < turns.length; a++) {
      const step = turns[a]! - turns[a - 1]!;
      expect(step, `at ${a} degrees`).toBeGreaterThan(-1e-9);
      // The bonnet crosses the picture the way the car turns: at no angle does the head turn faster than the car.
      expect(step, `at ${a} degrees`).toBeLessThanOrEqual(D.share + 1e-6);
      expect(turns[a]!).toBeLessThan(limit / DEG);
    }
    expect(turns[10]!).toBeLessThan(1);
    expect(turns[12]!).toBeLessThan(1.5);
    expect(turns[25]! - turns[24]!).toBeCloseTo(D.share, 1);
  });

  it('keeps the way the car is going inside the picture up to 60 degrees', () => {
    const half = CAMERA.mounts.head.fovX / DEG / 2;
    for (const angle of [30, 40, 50, 60, -30, -40, -50, -60]) {
      const off = Math.abs(angle - settled(angle));
      expect(off / half, `at ${angle} degrees`).toBeLessThan(0.9);
      // And off the middle: a slide must look like one.
      expect(off / half, `at ${angle} degrees`).toBeGreaterThan(0.3);
    }
    // Before, it left the picture altogether.
    const today = minus(run(longStraight, { startSpeed: 20, duration: 2.5, slide: () => -60 * DEG }), run(longStraight, { startSpeed: 20, duration: 2.5 }), 'yaw');
    expect(60 - today[today.length - 1]!).toBeGreaterThan(half);
  });

  it('is a view and not a shake: the camera shake setting does not change it', () => {
    for (const intensity of [0, 0.3, 0.75]) expect(settled(40, 20, intensity)).toBeCloseTo(settled(40), 1);
  });

  it('lets go of a car that spins, and looks straight out of one that goes backwards', () => {
    expect(settled(180)).toBeCloseTo(0, 3);
    expect(settled(120)).toBeLessThan(settled(80));
    // All the way round in 2 s: neither the turn nor its return makes a jump.
    const views = run(longStraight, { startSpeed: 20, duration: 4, slide: (t) => Math.PI * Math.min(2, Math.max(0, t - 1)) }, { hz: 60, drive: 'arcade' });
    expect(largestStep(views, 'yaw')).toBeLessThan(3);
  });
});

describe('the turn against speed', () => {
  it('is not there at walking pace, comes in smoothly, and is complete at 8 m/s', () => {
    const full = settled(40, 20);
    expect(settled(40, 1)).toBeCloseTo(0, 9);
    expect(settled(40, D.speedFrom)).toBeCloseTo(0, 9);
    let last = -1e-9;
    for (let v = 3; v <= 8; v += 0.25) {
      const turn = settled(40, v);
      expect(turn).toBeGreaterThanOrEqual(last);
      expect(turn - last).toBeLessThan(0.1 * full);
      last = turn;
    }
    expect(settled(40, D.speedTo)).toBeCloseTo(full, 0);
  });
});

describe('the turn against time', () => {
  const ease = (x: number): number => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
  /** Out to 40 degrees in half a second, held, across to 40 the other way in 0.7 s, held, straight again in 0.8 s. */
  const slide = (t: number): number => 40 * DEG * (ease((t - 1) / 0.5) - 2 * ease((t - 3) / 0.7) + ease((t - 5) / 0.8));
  const script = { startSpeed: 18, duration: 8, slide };
  const at = (t: number, hz = 72): number => Math.round(t * hz);

  it('never swings past, neither when a slide starts, nor changes direction, nor ends', () => {
    const turn = turnOf(script);
    const left = settled(-40, 18);
    const right = settled(40, 18);
    // The nose goes right, so the car moves to its left.
    expect(Math.min(...turn)).toBeGreaterThan(left - 0.1);
    expect(Math.max(...turn)).toBeLessThan(right + 0.1);
    expect(turn[at(2.6)]!).toBeCloseTo(left, 0);
    expect(turn[at(4.8)]!).toBeCloseTo(right, 0);
    expect(Math.min(...turn.slice(at(5)))).toBeGreaterThan(-0.05);
    expect(Math.abs(turn[at(7)]!)).toBeLessThan(0.05);
    // One way out, one way across, one way back.
    for (const [from, to, way] of [[1, 2.5, -1], [3, 4.5, 1], [5, 7, -1]] as const) {
      for (let i = at(from) + 1; i < at(to); i++) expect((turn[i]! - turn[i - 1]!) * way, `at ${i / 72} s`).toBeGreaterThan(-0.01);
    }
  });

  it('the picture always turns the way the car turns, only slower, and stops when the car does', () => {
    const views = run(longStraight, script, { drive: 'arcade', intensity: 0 });
    for (const [from, to, way] of [[1, 1.5, 1], [3, 3.7, -1], [5, 5.8, 1]] as const) {
      for (let i = at(from) + 1; i <= at(to); i++) {
        const picture = (views[i]!.heading - views[i - 1]!.heading) * way;
        const car = (views[i]!.carHeading - views[i - 1]!.carHeading) * way;
        expect(picture, `at ${i / 72} s`).toBeGreaterThan(-1e-6);
        expect(picture, `at ${i / 72} s`).toBeLessThan(car + 1e-6);
      }
      // No swing past and back: a head that follows late does that by up to 10 degrees.
      expect(Math.abs(views[at(to) + 1]!.heading - views[at(to + 1)]!.heading), `after ${to} s`).toBeLessThan(0.05);
    }
  });

  it('a wall that turns the course by 60 degrees at once turns the head, but does not jerk it', () => {
    // The body keeps its heading: only the direction of travel jumps.
    for (const hz of [60, 144]) {
      const vehicle = createVehicleState();
      const pose = newPose();
      const camera = newCamera();
      const rig = createCameraRig(SCRIPT_INFO, longStraight, { intensity: 0 });
      const yaws: number[] = [];
      for (let i = 0; i < 2 * hz; i++) {
        const angle = (i < hz ? 40 : -20) * DEG;
        vehicle.time = i / hz;
        vehicle.velocity = [Math.sin(angle) * 15, 0, -Math.cos(angle) * 15];
        rig.update(vehicle, pose, IDLE, 1 / hz, camera, 'arcade');
        yaws.push(view(0, pose, camera, rig.eye).yaw);
      }
      let fastest = 0;
      for (let i = 1; i < yaws.length; i++) {
        fastest = Math.max(fastest, Math.abs(yaws[i]! - yaws[i - 1]!) * hz);
        expect(yaws[i]! - yaws[i - 1]!).toBeLessThan(1e-6);
      }
      expect(fastest).toBeGreaterThan(20);
      expect(fastest).toBeLessThan(300);
      expect(yaws[yaws.length - 1]!).toBeCloseTo(settled(-20, 15, 0), 1);
    }
  });

  it('is the same at 60, 72 and 144 frames a second, also in the steps of the game loop', () => {
    for (const stepped of [false, true]) {
      const reference = run(longStraight, script, { hz: 144, stepped, drive: 'arcade' });
      for (const hz of [60, 72]) {
        expect(worstGap(run(longStraight, script, { hz, stepped, drive: 'arcade' }), reference, 'yaw')).toBeLessThan(stepped ? 0.35 : 0.15);
      }
    }
  });
});

describe('cuts and changes', () => {
  const seat = (): { rig: CameraRig; frame(angle: number, drive?: DriveMode): View } => {
    const rig = createCameraRig(SCRIPT_INFO, longStraight, { intensity: 0 });
    const vehicle = createVehicleState();
    const pose = newPose();
    const camera = newCamera();
    let i = 0;
    return {
      rig,
      frame(angle, drive = 'arcade') {
        const t = i++ / 72;
        createScriptedDrive(longStraight, { startSpeed: 18, duration: t + 0.1, slide: () => -angle * DEG }).sample(t, vehicle, pose);
        rig.update(vehicle, pose, IDLE, 1 / 72, camera, drive);
        return view(t, pose, camera, rig.eye);
      },
    };
  };

  it('a restart in the middle of a slide leaves nothing of it', () => {
    const { rig, frame } = seat();
    for (let i = 0; i < 60; i++) frame(45);
    expect(frame(45).yaw).toBeGreaterThan(20);
    rig.reset();
    expect(frame(0).yaw).toBeCloseTo(0, 9);
    expect(frame(0).yaw).toBeCloseTo(0, 9);
  });

  it('a car that is found in a slide after a cut is looked out of the right way at once', () => {
    const { rig, frame } = seat();
    for (let i = 0; i < 20; i++) frame(0);
    rig.reset();
    expect(frame(40).yaw).toBeCloseTo(settled(40, 18, 0), 3);
  });

  it('changing the drive mode in a slide moves the head over, without a jump', () => {
    const { frame } = seat();
    for (let i = 0; i < 60; i++) frame(45);
    const views = [frame(45)];
    for (let i = 0; i < 80; i++) views.push(frame(45, 'realistic'));
    for (let i = 0; i < 80; i++) views.push(frame(45, 'arcade'));
    expect(largestStep(views, 'yaw')).toBeLessThan(2.5);
    expect(Math.abs(views[80]!.yaw)).toBeLessThan(0.01);
    expect(views[160]!.yaw).toBeCloseTo(views[0]!.yaw, 1);
  });

  it('broken numbers from the car do not stay in the head', () => {
    const { rig } = seat();
    const vehicle = createVehicleState();
    const pose = newPose();
    const camera = newCamera();
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, 1e300]) {
      vehicle.localVelocity[0] = bad;
      vehicle.localVelocity[2] = -bad;
      rig.update(vehicle, pose, IDLE, 1 / 72, camera, 'arcade');
      expect(numbers(camera).every(Number.isFinite)).toBe(true);
    }
    vehicle.localVelocity[0] = 0;
    vehicle.localVelocity[2] = -20;
    for (let i = 0; i < 144; i++) rig.update(vehicle, pose, IDLE, 1 / 72, camera, 'arcade');
    expect(view(0, pose, camera, rig.eye).yaw).toBeCloseTo(0, 6);
  });
});

describe('mounts', () => {
  it('only the head has a neck: the dashboard and the bumper camera give the same numbers in both modes', () => {
    for (const mount of ['dash', 'bumper'] as const) {
      expect(record(twoBends, lively, 'arcade', mount)).toEqual(record(twoBends, lively, 'realistic', mount));
    }
    expect(record(twoBends, lively, 'arcade', 'head')).not.toEqual(record(twoBends, lively, 'realistic', 'head'));
  });

  it('coming back to the driver in a slide, he looks where the car is going at once', () => {
    const views: View[] = [];
    const source = createScriptedDrive(longStraight, { startSpeed: 18, duration: 4, slide: () => 40 * DEG });
    const vehicle = createVehicleState();
    const pose = newPose();
    const camera = newCamera();
    const rig = createCameraRig(SCRIPT_INFO, longStraight, { intensity: 0 });
    rig.setMount('dash');
    for (let i = 0; i < 200; i++) {
      if (i === 100) rig.setMount('head');
      source.sample(i / 72, vehicle, pose);
      rig.update(vehicle, pose, IDLE, 1 / 72, camera, 'arcade');
      views.push(view(i / 72, pose, camera, rig.eye));
      expect(Math.hypot(...camera.angularVelocity)).toBeLessThan(0.05);
    }
    expect(views[99]!.yaw).toBeCloseTo(0, 6);
    expect(views[100]!.yaw).toBeCloseTo(settled(-40, 18, 0), 2);
  });
});
