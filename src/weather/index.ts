/**
 * Weather: rain in the air, splashes, mist, and water on the glass.
 *
 *   const weather = await createWeather({ track, nodes: renderer.nodes });
 *   weather.install(renderer);        // before renderer.warmup()
 *   weather.module.update(frame);     // every frame, after the lighting module
 *
 * install() does exactly this, in case the assembler wants to do it by hand:
 *   renderer.add(weather.module);               // rain, splashes: on the renderer's overlay layer
 *   renderer.addOverlay(weather.windscreen);    // wet glass, bends the finished image
 *   renderer.scene.fogNode = weather.fogNode;   // haze on every surface
 */
import { Group, type Node, type Scene } from 'three/webgpu';
import type { SceneModule } from '../core/scene';
import type { FrameContext, Track } from '../core/types';
import type { GameRenderer, OverlayBuilder, OverlayLayer, SceneNodes } from '../render/api';
import { createAir, type Air } from './air';
import { DEFAULT_GLASS, Glass, type GlassSpec } from './glass';
import { LensWater } from './lens';
import { createMist } from './mist';
import { GlassWater } from './water';
import { createWindscreen, FLOW } from './windscreen';

export { DEFAULT_GLASS, type GlassSpec, type WiperSpec } from './glass';

const OVERLAY_LAYER: OverlayLayer = 1;

export interface WeatherDeps {
  track: Track;
  /** `renderer.nodes`. Without it, rain is not hidden by walls and pillars. */
  nodes?: SceneNodes | null;
  /** Where the glass and the wipers are. Default: the cabin's layout. */
  glass?: GlassSpec;
}

export interface Weather {
  /** Rain and splashes, on the renderer's overlay layer. */
  readonly module: SceneModule;
  /** For renderer.addOverlay(). */
  readonly windscreen: OverlayBuilder;
  /** For scene.fogNode. */
  readonly fogNode: Node<'vec4'>;
  install(renderer: Pick<GameRenderer, 'add' | 'addOverlay' | 'scene'>): void;
  /**
   * The glass as it is after standing in the rain with the wipers off: fully
   * beaded, lamps only soft blobs. This is also the state after creation; the
   * first stroke of the wipers clears it. Call it when a new game starts.
   */
  soak(): void;
  /** A restart or respawn: the water on the glass stays, nothing else carries over. */
  reset(): void;
  /** Dry glass. */
  dry(): void;
  /** Throws a sheet of water over the glass, as if the front wheels had hit a puddle; strength per side, 0..1. For tests. */
  splash(left: number, right: number): void;
  /** Look controls, for the settings screen and tuning. */
  readonly tune: {
    rainGain: Air['gain'];
    /** Bending of light in drops, image heights at the rim. */
    bend: { value: number };
    /** Glow of lamps on the film of the glass, and light caught by beads: 1 = as tuned, 0 = none. */
    veil: { value: number };
    glint: { value: number };
  };
  stats(): { stamps: number; runningDrops: number; wetness: number };
}

export async function createWeather(deps: WeatherDeps): Promise<Weather> {
  const { track } = deps;
  const glass = new Glass(deps.glass ?? DEFAULT_GLASS);
  const water = new GlassWater(glass.spec, glass.panes);
  const lens = new LensWater();
  const screen = createWindscreen(glass, water, lens);
  const air = createAir(track, deps.nodes ?? null);
  const mist = createMist(track);

  water.soak();

  const root = new Group();
  root.name = 'weather';
  air.mesh.layers.set(OVERLAY_LAYER);
  root.add(air.mesh);

  const input = { dt: 0, rain: 0, speed: 0, sideways: 0, lateral: 0, wiper: 0, wetLeft: 0, wetRight: 0, closeA: NaN, closeB: NaN };
  let flow = 0;
  let wet = 0.5;
  /** Water and wet dirt in the film on the glass: dries off within seconds under a tunnel roof. */
  let film = 0.7;
  let aspect = 16 / 9;

  const module: SceneModule = {
    root,
    update(frame: FrameContext): void {
      const { env, vehicle, camera, pose } = frame;
      const rain = env.rain * (1 - env.enclosed);
      input.dt = frame.dt;
      input.rain = rain;
      input.speed = -vehicle.localVelocity[2];
      input.sideways = vehicle.localVelocity[0];
      input.lateral = vehicle.localAcceleration[0];
      input.wiper = env.wiper;
      const [fl, fr] = vehicle.wheels;
      input.wetLeft = fl.grounded ? fl.wetness : 0;
      input.wetRight = fr.grounded ? fr.wetness : 0;
      glass.update(camera, pose, aspect);
      input.closeA = input.closeB = NaN;
      if (camera.mount === 'dash') {
        const e = glass.eye.value;
        const [, oy, oz] = glass.spec.origin;
        input.closeA = e.x;
        input.closeB = (e.y - oy) * Math.sin(glass.spec.rake) + (e.z - oz) * Math.cos(glass.spec.rake);
      }
      water.update(input);
      const { left, right, age } = water.sheet;
      flow = (flow + frame.dt * (2 + 0.09 * vehicle.speed)) % FLOW;
      screen.sheet.value.set(left, right, age, flow);
      screen.soaked.value = water.soaked;
      const { blades } = water;
      screen.blade.value.set(blades.position, blades.direction, blades.rate, 0);
      screen.slant.value = Math.max(-1, Math.min(1, (-1.5 * input.sideways) / Math.max(8, input.speed)));
      // The glass wets quickly and dries slowly.
      const rate = rain > wet ? 1.2 : 0.12;
      wet += (rain - wet) * Math.min(1, frame.dt * rate);
      screen.wet.value = Math.sqrt(wet);
      const soaking = 0.12 + 0.88 * Math.min(1, rain * 2.2);
      film += (soaking - film) * Math.min(1, frame.dt * (soaking > film ? 1.5 : 0.55));
      screen.film.value = film;
      screen.update(frame.dt);
      if (typeof innerWidth === 'number' && innerHeight > 0) aspect = innerWidth / innerHeight;
      // The one switch between behind the windscreen (head, dash) and outside the car.
      const outside = camera.mount === 'bumper';
      screen.outsideCar.value = outside ? 1 : 0;
      if (outside) lens.update(input);
      else lens.clear();
      mist.update(frame);
      air.update(frame);
    },
    dispose(): void {
      air.dispose();
      water.dispose();
      screen.dispose();
    },
  };

  return {
    module,
    windscreen: screen.overlay,
    fogNode: mist.fogNode,
    install(renderer): void {
      renderer.add(module);
      renderer.addOverlay(screen.overlay);
      (renderer.scene as unknown as Scene & { fogNode: Node | null }).fogNode = mist.fogNode;
    },
    soak(): void {
      wet = 0.5;
      water.soak();
    },
    reset(): void {
      water.cut();
      screen.cut();
    },
    dry(): void {
      wet = 0;
      water.reset();
    },
    splash: (left, right) => water.splash(left, right),
    tune: { rainGain: air.gain, bend: screen.bend, veil: screen.veil, glint: screen.glint },
    stats: () => ({ stamps: water.stamps, runningDrops: water.running, wetness: wet }),
  };
}
