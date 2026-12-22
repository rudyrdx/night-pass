/**
 * Picks the few road lamps that matter to the cabin this frame and puts them
 * in the body frame. Sources, in order of preference:
 *   1. the lamp list passed to createCabin (TrackGeometry.lights),
 *   2. the lamp table that src/lighting publishes (lampTables in shared.ts),
 *   3. point and spot lights found in the scene the cabin was added to.
 *
 * Two selections: the nearest few in any direction light the cabin, and the
 * nearest few BEHIND the car are what the mirrors show.
 * No allocation after the first frame.
 */
import type { Object3D } from 'three/webgpu';
import { Vector3, Vector4 } from 'three/webgpu';
import type { LightInstance, Pose, Vec3 } from '../core/types';
import { lampTables } from '../lighting/shared';

export const LAMP_SLOTS = 4;
export const MIRROR_SLOTS = 6;
/** Beyond these distances a lamp is out of the selection, metres. */
const REACH = 140, MIRROR_REACH = 320;

interface Candidate {
  position: Vector3;
  color: Vec3;
  intensity: number;
  /** Set for scene lights, which may move or change. */
  light: (Object3D & { intensity: number; color: { r: number; g: number; b: number }; power?: number }) | null;
}

/** The nearest few candidates of one kind, in the body frame. */
class Selection {
  /** xyz in the body frame, w = luminous intensity in candela (already faded at the edge of the selection). */
  readonly position: Vector4[];
  /** Linear RGB. */
  readonly color: Vector4[];
  private readonly best: Int32Array;
  private readonly bestD: Float64Array;

  constructor(readonly slots: number, private readonly reach: number, private readonly fadeFrom: number) {
    this.position = Array.from({ length: slots }, () => new Vector4(0, 10, 0, 0));
    this.color = Array.from({ length: slots }, () => new Vector4(1, 0.5, 0.15, 0));
    this.best = new Int32Array(slots);
    this.bestD = new Float64Array(slots + 1);
  }

  clear(): void {
    this.best.fill(-1);
    this.bestD.fill(this.reach * this.reach);
  }

  /** d = squared distance. */
  offer(i: number, d: number): void {
    const { best, bestD, slots } = this;
    if (d >= bestD[slots]!) return;
    let k = slots;
    while (k > 0 && bestD[k - 1]! > d) {
      bestD[k] = bestD[k - 1]!;
      if (k < slots) best[k] = best[k - 1]!;
      k--;
    }
    bestD[k] = d;
    if (k < slots) best[k] = i;
  }

  /** `clearAir` is the extinction of the air per metre: far lamps drown in the mist. */
  write(list: readonly Candidate[], pose: Pose, clearAir: number): void {
    // Fade out towards the distance of the first lamp that did not make it, so that nothing pops.
    const limit = Math.sqrt(this.bestD[this.slots]!);
    const [px, py, pz] = pose.position;
    const [qx, qy, qz, qw] = pose.orientation;
    for (let k = 0; k < this.slots; k++) {
      const p = this.position[k]!, col = this.color[k]!;
      const i = this.best[k]!;
      if (i < 0) {
        p.set(0, 10, 0, 0);
        continue;
      }
      const c = list[i]!;
      const dx = c.position.x - px, dy = c.position.y - py, dz = c.position.z - pz;
      // Inverse rotation by the body quaternion.
      const tx = 2 * (-qy * dz + qz * dy), ty = 2 * (-qz * dx + qx * dz), tz = 2 * (-qx * dy + qy * dx);
      const d = Math.sqrt(this.bestD[k]!);
      const f = Math.min(1, Math.max(0, (limit - d) / ((1 - this.fadeFrom) * limit)));
      p.set(
        dx + qw * tx + (-qy * tz + qz * ty),
        dy + qw * ty + (-qz * tx + qx * tz),
        dz + qw * tz + (-qx * ty + qy * tx),
        c.intensity * f * f * (3 - 2 * f) * Math.exp(-clearAir * d),
      );
      col.set(c.color[0], c.color[1], c.color[2], 0);
    }
  }
}

export class LampPicker {
  readonly around = new Selection(LAMP_SLOTS, REACH, 0.7);
  readonly behind = new Selection(MIRROR_SLOTS, MIRROR_REACH, 0.8);
  /** What arrives at the door mirror from behind, lux, linear RGB. */
  readonly rearLux = new Vector3();

  private list: Candidate[] = [];
  private readonly fixed: boolean;
  private fromTable = false;
  private tableVersion = -1;
  private scanIn = 0;
  private lastChildren = -1;

  constructor(lamps?: readonly LightInstance[]) {
    this.fixed = !!lamps && lamps.length > 0;
    if (lamps) for (const l of lamps) this.list.push({ position: new Vector3(...l.position), color: [...l.color], intensity: l.intensity, light: null });
  }

  /** The lighting module fills its table once, some time after the cabin was made. */
  private readTable(): void {
    const table = lampTables.data;
    if (table.version === this.tableVersion) return;
    this.tableVersion = table.version;
    const { data, width } = table.image as unknown as { data: Float32Array; width: number };
    const found: Candidate[] = [];
    for (let i = 0; i < width; i++) {
      // Row 0: position and range. Row 1: candela per channel.
      const a = i * 4, b = (width + i) * 4;
      const r = data[b]!, g = data[b + 1]!, bl = data[b + 2]!;
      const peak = Math.max(r, g, bl);
      if (!(data[a + 3]! > 0) || peak <= 0) continue;
      found.push({ position: new Vector3(data[a]!, data[a + 1]!, data[a + 2]!), color: [r / peak, g / peak, bl / peak], intensity: peak, light: null });
    }
    this.fromTable = found.length > 0;
    if (this.fromTable) this.list = found;
  }

  /** Look for lights in the scene. Runs only when the scene's child count changes. */
  private scan(root: Object3D): void {
    let top: Object3D = root;
    while (top.parent) top = top.parent;
    if (top === root || top.children.length === this.lastChildren) return;
    this.lastChildren = top.children.length;
    this.list = [];
    top.traverse((o) => {
      const l = o as Object3D & { isPointLight?: boolean; isSpotLight?: boolean; intensity: number; color: { r: number; g: number; b: number } };
      if (l.isPointLight || l.isSpotLight) this.list.push({ position: new Vector3(), color: [1, 1, 1], intensity: l.intensity, light: l });
    });
  }

  update(root: Object3D, pose: Pose, clearAir: number): void {
    if (!this.fixed) {
      this.readTable();
      if (!this.fromTable && --this.scanIn < 0) {
        this.scanIn = 120;
        this.scan(root);
      }
    }
    const [px, py, pz] = pose.position;
    const [qx, qy, qz, qw] = pose.orientation;
    // The car's backward axis in the world.
    const bx = 2 * (qx * qz + qw * qy), by = 2 * (qy * qz - qw * qx), bz = 1 - 2 * (qx * qx + qy * qy);
    const { around, behind, list } = this;
    around.clear();
    behind.clear();
    for (let i = 0; i < list.length; i++) {
      const c = list[i]!;
      if (c.light) {
        c.position.setFromMatrixPosition(c.light.matrixWorld);
        c.intensity = c.light.intensity;
        c.color[0] = c.light.color.r;
        c.color[1] = c.light.color.g;
        c.color[2] = c.light.color.b;
      }
      if (c.intensity <= 0) continue;
      const dx = c.position.x - px, dy = c.position.y - py, dz = c.position.z - pz;
      const d = dx * dx + dy * dy + dz * dz;
      // A light carried by the car itself (its headlamps) is not a road lamp.
      if (c.light && d < 9) continue;
      around.offer(i, d);
      if (dx * bx + dy * by + dz * bz > 1) behind.offer(i, d);
    }
    around.write(list, pose, 0);
    behind.write(list, pose, clearAir);
    this.rearLux.set(0, 0, 0);
    for (let k = 0; k < MIRROR_SLOTS; k++) {
      const p = behind.position[k]!, c = behind.color[k]!;
      if (p.w <= 0) continue;
      const e = p.w / (p.x * p.x + p.y * p.y + p.z * p.z + 1);
      this.rearLux.x += c.x * e;
      this.rearLux.y += c.y * e;
      this.rearLux.z += c.z * e;
    }
  }
}
