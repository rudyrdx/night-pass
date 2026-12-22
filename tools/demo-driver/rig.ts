/** What the search needs around the simulation: saved states, distance to the walls. */
import { headingOf } from '../../src/core/math';
import type { Track, VehicleSim } from '../../src/core/types';
import { newSurfaceSample } from '../../src/game/autopilot';
import { newTrackFrame } from '../../src/game/maths';

export const DEG = Math.PI / 180;

/** Parts of the simulation that never change, or are shared: not saved. */
const FIXED = new Set(['track', 'p', 'info', 'curveF', 'curveR', 'curveL', 'wot', 'course', 'plan']);
type Bag = Record<string, unknown>;

/** A deep copy of everything that changes in an object, private fields included. */
export function save(from: object): unknown {
  if (ArrayBuffer.isView(from)) return (from as Float64Array).slice();
  if (Array.isArray(from)) return from.map((v: unknown) => (typeof v === 'object' && v ? save(v) : v));
  const out: Bag = {};
  for (const [k, v] of Object.entries(from)) {
    if (!FIXED.has(k)) out[k] = typeof v === 'object' && v ? save(v as object) : v;
  }
  return out;
}

/** Puts a copy made by `save` back into the same object. */
export function load(into: object, saved: unknown): void {
  if (ArrayBuffer.isView(into)) {
    (into as Float64Array).set(saved as Float64Array);
    return;
  }
  const to = into as Bag;
  for (const [k, v] of Object.entries(saved as Bag)) {
    const old = to[k];
    if (typeof v === 'object' && v && typeof old === 'object' && old) load(old, v);
    else to[k] = v;
  }
}

/** Smallest distance from the four corners of the body to the solid limits, metres. */
export function wallGap(track: Track, sim: VehicleSim): number {
  const [hw, , hl] = sim.info.bodyHalfExtents;
  const v = sim.state;
  const psi = -headingOf(v.orientation);
  const fx = Math.sin(psi);
  const fz = -Math.cos(psi);
  let gap = Infinity;
  for (const x of [-hw, hw]) {
    for (const z of [-hl, hl]) {
      const px = v.position[0] - fz * x + fx * z;
      const pz = v.position[2] + fx * x + fz * z;
      track.sampleSurface(px, pz, ground, v.s);
      track.frameAt(ground.s, frame);
      gap = Math.min(gap, frame.rightLimit - ground.d, ground.d - frame.leftLimit);
    }
  }
  return gap;
}
const ground = newSurfaceSample();
const frame = newTrackFrame();

/** Angle between nose and path, + = moving to the right of where the car points. */
export function bodySlip(sim: VehicleSim): number {
  const [x, , z] = sim.state.localVelocity;
  return Math.hypot(x, z) < 2 ? 0 : Math.atan2(x, -z);
}
