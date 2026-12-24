/** The field of view setting as the lens gets it: nothing changes at the standard one, and only the lens hears of it. */
import { describe, expect, it } from 'vitest';
import { CAMERA, createCameraRig } from '../../src/camera';
import { FOV, degreesAcross, fovOf, fovScale } from '../../src/camera/fov';
import { SCRIPT_INFO, createScriptedDrive, createVehicleState } from '../../src/camera/scripted';
import { CAMERA_MOUNTS, type CameraMount, type CameraState } from '../../src/core/types';
import { DEG, IDLE, longStraight, newCamera, newPose, ordinary, twoBends } from './helpers';

const across = (fovY: number): number => (2 * Math.atan((Math.tan(fovY / 2) * 16) / 9)) / DEG;

/** The camera at every frame of a lively drive. */
function drive(mount: CameraMount, setting?: number, intensity = 1): CameraState[] {
  const script = createScriptedDrive(twoBends, ordinary);
  const vehicle = createVehicleState();
  const pose = newPose();
  const rig = createCameraRig(SCRIPT_INFO, twoBends, { intensity });
  rig.setMount(mount);
  if (setting !== undefined) rig.setFieldOfView(setting);
  return Array.from({ length: 600 }, (_, i) => {
    script.sample(i / 72, vehicle, pose);
    return rig.update(vehicle, pose, IDLE, 1 / 72, newCamera());
  });
}

/** Standing still, or after a while at full speed. */
function lens(mount: CameraMount, setting: number, speed = 0): number {
  const rig = createCameraRig(SCRIPT_INFO, longStraight, { intensity: 1 });
  rig.setMount(mount);
  rig.setFieldOfView(setting);
  const vehicle = Object.assign(createVehicleState(), { speed });
  return rig.update(vehicle, newPose(), IDLE, 1 / 72, newCamera()).fovY;
}

describe('the field of view setting', () => {
  it('is the driver\'s own view in degrees, on a step of the slider', () => {
    expect(FOV.standard * DEG).toBe(CAMERA.mounts.head.fovX);
    expect(Number.isInteger((FOV.standard - FOV.min) / FOV.step)).toBe(true);
    expect(Number.isInteger((FOV.max - FOV.min) / FOV.step)).toBe(true);
  });

  it('changes nothing at the standard one, to the bit', () => {
    expect(fovScale(FOV.standard)).toBe(1);
    for (const mount of CAMERA_MOUNTS) {
      expect(lens(mount, FOV.standard)).toBe(2 * Math.atan(Math.tan(CAMERA.mounts[mount].fovX / 2) / (16 / 9)));
      expect(drive(mount, FOV.standard)).toEqual(drive(mount));
    }
  });

  it('gives at its ends what they say, and widens every view by the same factor', () => {
    for (const setting of [FOV.min, 70, FOV.max]) {
      expect(across(lens('head', setting))).toBeCloseTo(setting, 9);
      for (const mount of CAMERA_MOUNTS) {
        const now = across(lens(mount, setting));
        expect(now / across(lens(mount, FOV.standard))).toBeCloseTo(setting / 85, 9);
        expect(degreesAcross(setting, mount)).toBeCloseTo(now, 9);
      }
    }
    expect([65, 85, 110].map((v) => CAMERA_MOUNTS.map((m) => Math.round(degreesAcross(v, m))))).toEqual([[65, 61, 76], [85, 80, 100], [110, 104, 129]]);
  });

  it('leaves the widening at speed on top as it is', () => {
    for (const mount of CAMERA_MOUNTS) {
      for (const setting of [FOV.min, FOV.max]) {
        const wider = across(lens(mount, setting, 60)) - across(lens(mount, setting));
        expect(wider * DEG).toBeCloseTo(CAMERA.mounts[mount].speedWiden, 9);
      }
    }
  });

  it('moves nothing but the lens', () => {
    for (const mount of CAMERA_MOUNTS) {
      const rest = (states: CameraState[]) => states.map(({ fovY: _, ...others }) => others);
      expect(rest(drive(mount, FOV.max))).toEqual(rest(drive(mount, FOV.min)));
    }
  });

  it('takes whole degrees within its range, and the standard one for nonsense', () => {
    expect([fovOf(90), fovOf(90.4), fovOf(10), fovOf(-1e9), fovOf(500)]).toEqual([90, 90, 65, 65, 110]);
    for (const odd of [undefined, null, 'wide', '90', NaN, Infinity, {}]) expect(fovOf(odd)).toBe(85);
    expect(lens('head', NaN)).toBe(lens('head', 85));
    expect(lens('head', 1000)).toBe(lens('head', 110));
  });
});
