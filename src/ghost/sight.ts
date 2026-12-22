/**
 * Can the driver see the ghost's lamps, or is there a hillside, a wall or a
 * crest in between? The depth buffer hides the lamps themselves; this is for
 * the light they throw on the wet road and into the mist, which no depth test
 * can hide. Pure maths, no three.js, no allocation after construction.
 */
import type { BarrierKind, SurfaceSample, Track, TrackFrame, Vec3 } from '../core/types';

const STEPS = 20;
/** How high each kind of roadside stands above the road edge, metres. */
const HEIGHT: Record<BarrierKind, number> = { none: 0, guardrail: 0.55, wall: 2.2, bank: 4, rock: 12 };

export type SightTrack = Pick<Track, 'length' | 'closed' | 'zones' | 'frameAt' | 'sampleSurface'>;

export class Sight {
  private readonly frame: TrackFrame = {
    s: 0, position: [0, 0, 0], tangent: [0, 0, -1], right: [1, 0, 0], up: [0, 1, 0], halfWidth: 4, leftLimit: -5, rightLimit: 5,
    leftBarrier: 'none', rightBarrier: 'none', curvature: 0, grade: 0, bank: 0,
  };
  private readonly surface: SurfaceSample = {
    height: 0, normal: [0, 1, 0], kind: 'asphalt', wetness: 0, grip: 1, rollingResistance: 0, roughness: 0, s: 0, d: 0, onRoad: true,
  };
  private lampS = Number.NaN;

  constructor(private readonly track: SightTrack) {}

  /** 1 clear .. 0 hidden, along the straight line from `eye` to `lamp`. `eyeS` is the player's place on the course. */
  clear(eye: Vec3, eyeS: number, lamp: Vec3): number {
    const { track, frame } = this;
    // Far apart from the last place it was seen (a new lap, a restart): search again from scratch.
    let hit = track.sampleSurface(lamp[0], lamp[2], this.surface, Number.isNaN(this.lampS) ? undefined : this.lampS);
    if (Math.abs(hit.height - lamp[1]) > 4 || Math.abs(hit.d) > 12) hit = track.sampleSurface(lamp[0], lamp[2], this.surface);
    this.lampS = hit.s;

    let span = hit.s - eyeS;
    if (track.closed) span -= Math.round(span / track.length) * track.length;
    const dx = lamp[0] - eye[0];
    const dy = lamp[1] - eye[1];
    const dz = lamp[2] - eye[2];
    let clear = 1;
    for (let i = 1; i < STEPS && clear > 0; i++) {
      const s = eyeS + (span * i) / STEPS;
      track.frameAt(track.closed ? ((s % track.length) + track.length) % track.length : Math.min(track.length, Math.max(0, s)), frame);
      const { position: c, tangent: t, right: r } = frame;
      // Where the line of sight crosses this cross-section of the road.
      const along = dx * t[0] + dz * t[2];
      if (Math.abs(along) < 1e-3) continue;
      const f = ((c[0] - eye[0]) * t[0] + (c[2] - eye[2]) * t[2]) / along;
      if (f <= 0.02 || f >= 0.98) continue;
      const d = (eye[0] + dx * f - c[0]) * r[0] + (eye[2] + dz * f - c[2]) * r[2];
      const over = d > 0 ? d - frame.rightLimit : frame.leftLimit - d;
      const above = eye[1] + dy * f - (c[1] + Math.max(frame.leftLimit, Math.min(frame.rightLimit, d)) * r[1]);
      let top = 0;
      if (over > 0) top = this.inTunnel(s) ? 12 : HEIGHT[d > 0 ? frame.rightBarrier : frame.leftBarrier];
      // Soft edges: a lamp slides out from behind a corner, it is not switched on.
      const hidden = Math.min(1, Math.max(0, (top - above) / 0.25 + 0.2)) * (over > 0 ? Math.min(1, over / 0.4) : 1);
      if (hidden > 0) clear = Math.min(clear, 1 - hidden);
    }
    return clear;
  }

  private inTunnel(s: number): boolean {
    for (const z of this.track.zones) if (z.kind !== 'bridge' && s >= z.startS && s <= z.endS) return true;
    return false;
  }
}
