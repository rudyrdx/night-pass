/** Builds a game in Node from the real track, car and camera when they exist, otherwise core's stand-ins. */
import { createStubCameraRig } from '../../src/core/stubs/camera';
import { createStubSim } from '../../src/core/stubs/sim';
import { createStubTrack } from '../../src/core/stubs/track';
import type { Controls, Track, VehicleInfo, VehicleSim } from '../../src/core/types';
import { createGame, type CameraRig, type Game, type GameDeps, type KeyValueStore } from '../../src/game';

const loaders = import.meta.glob([
  '../../src/track/index.ts',
  '../../src/sim/index.ts',
  '../../src/camera/index.ts',
]);

/** The real thing, or undefined when it does not exist or does not load at the moment. */
async function find<T>(module: string, name: string): Promise<T | undefined> {
  try {
    const exports = (await loaders[`../../src/${module}/index.ts`]?.()) as Record<string, T> | undefined;
    return exports?.[name];
  } catch (error) {
    console.warn(`src/${module} does not load, using the stand-in: ${(error as Error).message}`);
    return undefined;
  }
}

const realTrack = await find<() => Track>('track', 'createTrack');
const realSim = await find<(track: Track) => VehicleSim>('sim', 'createVehicleSim');
const realCamera = await find<(info: VehicleInfo, track: Track) => CameraRig>('camera', 'createCameraRig');

export const source = {
  track: realTrack ? 'real' : 'stub',
  sim: realSim ? 'real' : 'stub',
  camera: realCamera ? 'real' : 'stub',
};

export const makeTrack = (): Track => (realTrack ?? createStubTrack)();
export const makeSim = (track: Track): VehicleSim => (realSim ?? createStubSim)(track);

export const released = (): Controls => ({
  steer: 0,
  throttle: 0,
  brake: 0,
  handbrake: 0,
  shiftUp: false,
  shiftDown: false,
  analog: false,
});

/** Controls as a function of the number of the simulation step. */
export type Script = (step: number, out: Controls) => void;

/** Keys pressed on and off at odd moments, like a player who has no idea. */
export const keyMash: Script = (i, out) => {
  out.throttle = i % 300 < 230 ? 1 : 0;
  out.brake = i % 300 > 260 ? 1 : 0;
  out.steer = [0, 1, 0, -1, -1, 0, 1][Math.floor(i / 37) % 7]!;
  out.handbrake = i % 1000 > 970 ? 1 : 0;
  out.shiftUp = i % 411 === 410;
  out.shiftDown = i % 733 === 732;
};

export function memoryStore(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
  };
}

/** In the Realistic car, unless `settings` say otherwise: a player would begin in Arcade. */
export function makeGame(script: Script = () => {}, { settings, ...deps }: Partial<GameDeps> = {}): Game {
  const track = deps.track ?? makeTrack();
  const sim = deps.sim ?? makeSim(track);
  const controls = released();
  let step = 0;
  return createGame({
    track,
    sim,
    input: {
      sample() {
        Object.assign(controls, released());
        script(step++, controls);
        return controls;
      },
      dispose() {},
    },
    camera: (realCamera ?? createStubCameraRig)(sim.info, track),
    storage: null,
    window: null,
    settings: { assists: { ...sim.getAssists(), drive: 'realistic' }, ...settings },
    ...deps,
  });
}
