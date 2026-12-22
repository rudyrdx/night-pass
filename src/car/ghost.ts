/**
 * The best lap, chasing: when the player is ahead of the ghost, its two
 * headlamps show in the mirrors and a little of their light reaches the roof
 * lining. Behind the player only; ahead of him the ghost module draws
 * tail-lights. This file is the arithmetic: where the lamps are in the body
 * frame and how strong they look. materials.ts draws them in the mirror glass.
 */
import { Vector4 } from 'three/webgpu';
import { headlightLocalPosition } from '../core/headlights';
import { clamp, qrotate, smoothstep } from '../core/math';
import { ghostRelativeTo, newGhostRelation } from '../ghost';
import type { FrameContext, SurfaceSample, Track, TrackFrame, Vec3, VehicleInfo } from '../core/types';

/** Nothing is shown beyond the second distance; full strength inside the first. Metres. */
const FAR_FULL = 120, FAR_GONE = 150;
/**
 * The hand-over to the ghost module's tail-lights, on its own measure (ghostRelativeTo): metres the ghost's centre
 * is behind ours. The mirror image of its numbers, so one pair goes out as the other comes on.
 */
const OVERLAP_GONE = 2.4, OVERLAP_FULL = 4.3;
/**
 * A new best lap replaces the ghost at the finish line, so its lamps jump. No car closes this many metres in
 * one frame: treat it as the lamps being switched off, and keep them off for a moment.
 */
const JUMP = 3, DARK_FOR = 1.5;
/** What a dipped beam sends into the mirror of the car in front: stray light above the cutoff, candela. */
const GLARE_CD = 700;

export type GhostTrack = Pick<Track, 'length' | 'closed' | 'frameAt' | 'sampleSurface'>;

export class GhostInMirror {
  /** Left and right lamp of the ghost: xyz in the player's body frame, w = candela towards the player. */
  readonly lamps: [Vector4, Vector4] = [new Vector4(0, 0, 50, 0), new Vector4(0, 0, 50, 0)];
  /** Illuminance at the player's rear window, lux. */
  glow = 0;
  /** For the demo and for checks. */
  readonly state = { shown: 0, distance: 0, clear: 1 };

  private readonly relation = newGhostRelation();
  private present = 0;
  private dark = 0;
  private last = Number.NaN;
  private readonly local: Vec3 = [0, 0, 0];
  private readonly world: Vec3 = [0, 0, 0];
  private readonly forward: Vec3 = [0, 0, -1];
  private hint = Number.NaN;
  private readonly frame: TrackFrame = {
    s: 0, position: [0, 0, 0], tangent: [0, 0, -1], right: [1, 0, 0], up: [0, 1, 0], halfWidth: 4, leftLimit: -5, rightLimit: 5,
    leftBarrier: 'none', rightBarrier: 'none', curvature: 0, grade: 0, bank: 0,
  };
  private readonly surface: SurfaceSample = {
    height: 0, normal: [0, 1, 0], kind: 'asphalt', wetness: 0, grip: 1, rollingResistance: 0, roughness: 0, s: 0, d: 0, onRoad: true,
  };

  constructor(private readonly info: VehicleInfo, private readonly track: GhostTrack | null) {}

  update(ctx: FrameContext, dt: number): void {
    const ghost = ctx.ghost;
    const on = ghost !== undefined && ghost.visible;
    this.dark = Math.max(0, this.dark - dt);
    const lit = on && this.dark === 0;
    // Fades in; goes out as fast as a filament does. On the finish line that is the whole effect.
    this.present += ((lit ? 1 : 0) - this.present) * (1 - Math.exp(-dt / (lit ? 0.12 : 0.035)));
    if (!lit && this.present < 0.01) this.present = 0;
    if (!ghost || this.present === 0) {
      this.last = Number.NaN;
      this.hide();
      return;
    }
    const { position: gp, orientation: gq } = ghost.pose;
    const { position: cp, orientation: cq } = ctx.pose;

    for (let k = 0; k < 2; k++) {
      headlightLocalPosition(this.info, k === 0 ? -1 : 1, this.local);
      qrotate(this.world, gq, this.local);
      this.world[0] += gp[0] - cp[0];
      this.world[1] += gp[1] - cp[1];
      this.world[2] += gp[2] - cp[2];
      inverseRotate(this.local, cq, this.world);
      const l = this.lamps[k]!;
      l.x = this.local[0];
      l.y = this.local[1];
      l.z = this.local[2];
    }
    const [a, b] = this.lamps;
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2, mz = (a.z + b.z) / 2;
    const distance = Math.hypot(mx, my, mz);
    if (lit && Math.abs(distance - this.last) > JUMP) {
      this.dark = DARK_FOR;
      this.present = 0;
      this.last = Number.NaN;
      this.hide();
      return;
    }
    this.last = distance;
    // Is it pointing at us? Dipped beams are bright within some twenty degrees of straight ahead.
    this.local[0] = 0;
    this.local[1] = 0;
    this.local[2] = -1;
    qrotate(this.world, gq, this.local);
    inverseRotate(this.forward, cq, this.world);
    const facing = -(this.forward[0] * mx + this.forward[1] * my + this.forward[2] * mz) / Math.max(1, distance);
    const { ahead, along } = ghostRelativeTo(ctx.pose, ghost.pose, this.relation);
    const shown = this.present
      * (ahead ? 0 : smoothstep(OVERLAP_GONE, OVERLAP_FULL, -along))
      * (1 - smoothstep(FAR_FULL, FAR_GONE, distance))
      * smoothstep(0.55, 0.94, facing);
    this.state.shown = shown;
    this.state.distance = distance;
    if (shown < 0.002) {
      this.hide();
      return;
    }
    if (this.track) {
      const clear = this.sight(this.track, ctx, gp);
      this.state.clear += (clear - this.state.clear) * (1 - Math.exp(-dt / 0.08));
    }
    // Bumps lift and drop the cutoff across our mirror: the lamps shimmer, each on its own.
    const t = ctx.env.time % 1000;
    const base = GLARE_CD * shown * this.state.clear;
    a.w = base * (0.86 + 0.14 * Math.sin(t * 7.3) * Math.sin(t * 3.1 + 1));
    b.w = base * 0.93 * (0.86 + 0.14 * Math.sin(t * 6.1 + 2) * Math.sin(t * 4.3));
    this.glow = (a.w + b.w) / (distance * distance + 30);
  }

  private hide(): void {
    this.lamps[0].w = 0;
    this.lamps[1].w = 0;
    this.glow = 0;
    this.state.shown = 0;
  }

  /** 1 clear .. 0 hidden by a hillside, a wall or a tunnel mouth between the two cars. Same course, so only the sides can be in the way. */
  private sight(track: GhostTrack, ctx: FrameContext, ghost: Vec3): number {
    const { frame, surface } = this;
    const eye = ctx.pose.position;
    let hit = track.sampleSurface(ghost[0], ghost[2], surface, Number.isNaN(this.hint) ? undefined : this.hint);
    if (Math.abs(hit.height - ghost[1]) > 4 || Math.abs(hit.d) > 12) hit = track.sampleSurface(ghost[0], ghost[2], surface);
    this.hint = hit.s;
    let span = hit.s - ctx.vehicle.s;
    if (track.closed) span -= Math.round(span / track.length) * track.length;
    const dx = ghost[0] - eye[0], dz = ghost[2] - eye[2];
    let clear = 1;
    const steps = 14;
    for (let i = 1; i < steps; i++) {
      let s = ctx.vehicle.s + (span * i) / steps;
      s = track.closed ? ((s % track.length) + track.length) % track.length : clamp(s, 0, track.length);
      track.frameAt(s, frame);
      const { position: c, tangent: t, right: r } = frame;
      const along = dx * t[0] + dz * t[2];
      if (Math.abs(along) < 1e-3) continue;
      const f = ((c[0] - eye[0]) * t[0] + (c[2] - eye[2]) * t[2]) / along;
      if (f <= 0.03 || f >= 0.97) continue;
      const d = (eye[0] + dx * f - c[0]) * r[0] + (eye[2] + dz * f - c[2]) * r[2];
      const over = d > 0 ? d - frame.rightLimit : frame.leftLimit - d;
      const kind = d > 0 ? frame.rightBarrier : frame.leftBarrier;
      // Rails and open edges can be seen over at lamp height; everything else is taller than a car.
      if (over > 0 && kind !== 'none' && kind !== 'guardrail') clear = Math.min(clear, 1 - Math.min(1, over / 0.5));
    }
    return clear;
  }
}

/** Rotate v by the inverse of q. */
function inverseRotate(out: Vec3, q: readonly [number, number, number, number], v: Vec3): Vec3 {
  const x = v[0], y = v[1], z = v[2];
  const qx = -q[0], qy = -q[1], qz = -q[2], qw = q[3];
  const tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x);
  out[0] = x + qw * tx + (qy * tz - qz * ty);
  out[1] = y + qw * ty + (qz * tx - qx * tz);
  out[2] = z + qw * tz + (qx * ty - qy * tx);
  return out;
}
