/** Builds a game in Node from the real track, car and camera when they exist, otherwise core's stand-ins. */
import { createStubCameraRig } from '../../src/core/stubs/camera';
import { createStubSim } from '../../src/core/stubs/sim';
import { createStubTrack } from '../../src/core/stubs/track';
import { SIM_DT, type Controls, type SimEvent, type Track, type VehicleInfo, type VehicleSim } from '../../src/core/types';
import { createGame, type CameraRig, type Game, type GameDeps, type KeyValueStore } from '../../src/game';
import { newTrackFrame } from '../../src/game/maths';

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

/**
 * A car on a rail: it goes round the middle of the road at `go` m/s (or as it was put down), turned by `angle` degrees
 * from its way, + = tail out to the left, and touches a wall while `wall` is on. For everything the game does with the
 * car whatever its handling is like.
 */
export interface Puppet extends VehicleSim {
  go: number | null;
  angle: number;
  wall: boolean;
}
export function puppetSim(track: Track): Puppet {
  const sim = createStubSim(track);
  const { state } = sim;
  const frame = newTrackFrame();
  const events: SimEvent[] = [];
  let speed = 0;
  const place = () => {
    track.frameAt(state.s, frame);
    const turn = (puppet.angle * Math.PI) / 180;
    state.position = [...frame.position];
    state.velocity = frame.tangent.map((t) => t * speed) as typeof state.velocity;
    state.localVelocity = [-Math.sin(turn) * speed, 0, -Math.cos(turn) * speed];
    state.speed = Math.cos(turn) * speed;
    state.d = 0;
  };
  const puppet: Puppet = {
    ...sim,
    info: sim.info,
    state,
    go: null,
    angle: 0,
    wall: false,
    reset(pose) {
      state.s = pose.s;
      speed = pose.speed ?? 0;
      state.scrape = 0;
      events.length = 0;
      place();
    },
    step() {
      speed = puppet.go ?? speed;
      state.s = (state.s + speed * SIM_DT) % track.length;
      if (puppet.wall && state.scrape === 0) events.push({ type: 'impact', speed: 2, position: [0, 0, 0], normal: [1, 0, 0], barrier: 'wall' });
      state.scrape = puppet.wall ? 0.5 : 0;
      place();
    },
    drainEvents: (out) => void out.push(...events.splice(0)),
  };
  return puppet;
}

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
