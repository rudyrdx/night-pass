import { Quaternion } from 'three/webgpu';
import { SIM_HZ } from '../core/types';
import type { OpponentPose } from './opponent';

export type RemotePose = OpponentPose & {
  tick: number;
  generation: number;
  velocity: readonly [number, number, number];
};

const DELAY = 2 * SIM_HZ / 30; // Two snapshots, in simulation ticks.
const PREDICT = 0.05 * SIM_HZ;
const STALE_MS = 500;

/** Presentation only. Both methods use the same local monotonic clock in milliseconds. */
export class PoseBuffer {
  private readonly poses: RemotePose[] = [];
  private readonly rotation = new Quaternion();
  private readonly target = new Quaternion();
  private received = 0;
  private cursor = 0;
  private rate = 1;

  clear(): void {
    this.poses.length = 0;
  }

  private tickAt(nowMs: number): number {
    return this.cursor + (nowMs - this.received) * SIM_HZ / 1000 * this.rate;
  }

  push(pose: RemotePose, nowMs: number): void {
    const last = this.poses.at(-1);
    if (last && (pose.generation < last.generation ||
      (pose.generation === last.generation && pose.tick <= last.tick))) return;

    const desired = pose.tick - DELAY;
    if (!last || pose.generation !== last.generation ||
        nowMs - this.received >= 250 || pose.tick - last.tick >= SIM_HZ / 4) {
      // Never blend across a teleport or a long interruption.
      this.clear();
      this.cursor = desired;
      this.rate = 1;
    } else {
      // Keep playback continuous across packet arrivals. Correct drift gradually.
      this.cursor = Math.min(this.tickAt(nowMs), last.tick + PREDICT);
      this.rate = 1 + Math.max(-0.1, Math.min(0.1, (desired - this.cursor) * 0.02));
    }
    this.received = nowMs;
    this.poses.push(pose);
    if (this.poses.length > 16) this.poses.shift();
  }

  sample(nowMs: number): OpponentPose | null {
    const last = this.poses.at(-1);
    if (!last || nowMs - this.received >= STALE_MS) return null;
    const tick = this.tickAt(nowMs);
    let a = this.poses[0];
    if (tick <= a.tick) return a;
    for (let i = 1; i < this.poses.length; i++) {
      const b = this.poses[i];
      if (tick <= b.tick) {
        const t = (tick - a.tick) / (b.tick - a.tick);
        const q = this.rotation.set(...a.orientation).slerp(this.target.set(...b.orientation), t);
        const [x, y, z] = a.position;
        return {
          position: [x + (b.position[0] - x) * t, y + (b.position[1] - y) * t, z + (b.position[2] - z) * t],
          orientation: [q.x, q.y, q.z, q.w],
          steerAngle: a.steerAngle + (b.steerAngle - a.steerAngle) * t,
          brake: a.brake + (b.brake - a.brake) * t,
        };
      }
      a = b;
    }

    // Only predict translation. Hold that position if packets stop arriving.
    const dt = Math.min(tick - last.tick, PREDICT) / SIM_HZ;
    const [x, y, z] = last.position;
    const [vx, vy, vz] = last.velocity;
    return { ...last, position: [x + vx * dt, y + vy * dt, z + vz * dt] };
  }
}
