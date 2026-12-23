/**
 * Vehicle simulation. Pure TypeScript, no DOM, deterministic.
 *
 *   const sim = createVehicleSim(track);
 *   sim.reset({ s: track.gridS, d: 0 });
 *   sim.step(controls);            // exactly SIM_DT
 *   sim.drainEvents(events);
 */
import type { Track, VehicleSim } from '../core/types.ts';
import { Vehicle, type SimOptions } from './vehicle.ts';

export type { SimOptions } from './vehicle.ts';
export { DEFAULT_ASSISTS, STANDARD_POWER } from './vehicle.ts';
export { CAR, type CarParams } from './params.ts';

export function createVehicleSim(track: Track, opts?: SimOptions): VehicleSim {
  return new Vehicle(track, opts);
}
