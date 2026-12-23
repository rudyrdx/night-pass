/**
 * Takes the simulation and the tracks out of a working copy and gives them back behind their public interface.
 * The sources are copied to a temporary folder first, so that somebody editing the working copy during a run cannot
 * change half of the measurements.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Assists, Track, VehicleSim } from '../../../src/core/types.ts';
import { createPad } from './pad.ts';

/** `arcade` is what is being built. The others are the car of before: the three positions of its old setting. */
export type Mode = 'arcade' | 'full' | 'drift' | 'off';
export const MODES: Record<Mode, Partial<Assists>> = {
  arcade: { drive: 'arcade' },
  full: { abs: true, tractionControl: true, steeringHelp: 0.6, driftAssist: false },
  drift: { abs: true, tractionControl: false, steeringHelp: 0, driftAssist: true },
  off: { abs: false, tractionControl: false, steeringHelp: 0, driftAssist: false },
};

export type MapName = 'pad' | 'mountain' | 'city' | 'yard';

export interface Lab {
  mode: Mode;
  power: number;
  track(name: MapName): Promise<Track>;
  /** A new car, as the game sets it up. */
  car(track: Track, power?: number, extra?: Partial<Assists>): VehicleSim;
}

/** Only the TypeScript sources: the simulation needs nothing else. */
export function snapshot(copy: string, into: string): void {
  mkdirSync(into, { recursive: true });
  cpSync(join(copy, 'src'), join(into, 'src'), {
    recursive: true,
    filter: (from) => statSync(from).isDirectory() || from.endsWith('.ts') || from.endsWith('.json'),
  });
  writeFileSync(join(into, 'package.json'), '{"type":"module"}');
}

/** The same from a commit of the repository `copy` belongs to. */
export function snapshotOf(copy: string, commit: string, into: string): void {
  mkdirSync(into, { recursive: true });
  execFileSync('git', ['-C', copy, 'archive', '--format=tar', '-o', join(into, 'src.tar'), commit, 'src']);
  execFileSync('tar', ['-xf', 'src.tar'], { cwd: into });
  writeFileSync(join(into, 'package.json'), '{"type":"module"}');
}

/** Names the exact simulation that was measured. */
export function fingerprint(root: string): string {
  const h = createHash('sha1');
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name.endsWith('.ts')) h.update(name).update(readFileSync(path));
    }
  };
  walk(join(root, 'src', 'sim'));
  return h.digest('hex').slice(0, 10);
}

export async function openLab(root: string, mode: Mode, power: number): Promise<Lab> {
  const from = (path: string): Promise<Record<string, unknown>> => import(pathToFileURL(join(root, 'src', path, 'index.ts')).href) as never;
  const sim = await from('sim');
  const create = sim.createVehicleSim as (track: Track) => VehicleSim;
  const tracks = new Map<MapName, Track>();
  return {
    mode,
    power,
    async track(name) {
      let t = tracks.get(name);
      if (!t) {
        if (name === 'pad') t = createPad();
        else if (name === 'mountain') t = ((await from('track')).createTrack as () => Track)();
        else if (name === 'city') t = ((await from('track-city')).createCityTrack as () => Track)();
        else t = ((await from('track-yard')).createYardTrack as () => Track)();
        tracks.set(name, t);
      }
      return t;
    },
    car(track, hp = power, extra) {
      const car = create(track);
      car.setAssists({ ...MODES[mode], ...extra });
      car.setPower?.(hp);
      return car;
    },
  };
}
