/** Stand-in camera: rigidly at the driver's eye. Replaced by src/camera when it exists. */
import { clamp, qmul, qrotate } from '../math';
import type { CameraRig, CameraState, Controls, Pose, Quat, Vec3, VehicleInfo, VehicleState } from '../types';

/** Driver's eye in the body frame (left-hand drive): left of centre, above and just behind the centre of mass. */
export const STUB_EYE: Vec3 = [-0.36, 0.62, 0.15];

export function createStubCameraRig(_info: VehicleInfo): CameraRig {
  let yaw = 0;
  let pitch = 0;
  const offset: Vec3 = [0, 0, 0];
  const look: Quat = [0, 0, 0, 1];
  return {
    update(vehicle: VehicleState, pose: Pose, _controls: Controls, dt: number, out: CameraState): CameraState {
      qrotate(offset, pose.orientation, STUB_EYE);
      out.position[0] = pose.position[0] + offset[0];
      out.position[1] = pose.position[1] + offset[1];
      out.position[2] = pose.position[2] + offset[2];
      // free look: yaw about body +Y, then pitch about +X; eases back to centre
      const cy = Math.cos(yaw / 2), sy = Math.sin(yaw / 2);
      const cp = Math.cos(pitch / 2), sp = Math.sin(pitch / 2);
      look[0] = cy * sp;
      look[1] = sy * cp;
      look[2] = -sy * sp;
      look[3] = cy * cp;
      qmul(out.orientation, pose.orientation, look);
      const ease = Math.exp(-1.5 * dt);
      yaw *= ease;
      pitch *= ease;
      out.fovY = (58 * Math.PI) / 180;
      out.velocity[0] = vehicle.velocity[0];
      out.velocity[1] = vehicle.velocity[1];
      out.velocity[2] = vehicle.velocity[2];
      out.angularVelocity[0] = vehicle.angularVelocity[0];
      out.angularVelocity[1] = vehicle.angularVelocity[1];
      out.angularVelocity[2] = vehicle.angularVelocity[2];
      out.shutter = 0.5;
      out.shake = 0;
      return out;
    },
    look(dxRad: number, dyRad: number): void {
      yaw = clamp(yaw - dxRad, -1.6, 1.6);
      pitch = clamp(pitch - dyRad, -0.6, 0.5);
    },
  };
}
