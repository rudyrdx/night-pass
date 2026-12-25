/**
 * Lighting: headlight beams, street and tunnel lamps, light in the mist.
 *
 *   const lighting = await createLighting({ track, geometry, info });
 *   scene.add(lighting.root);        // or renderer.add(lighting)
 *   lighting.update(frame);          // before the other modules
 *
 * Every lit three.js material (MeshStandardNodeMaterial and relatives) in the
 * same scene is then lit; other modules add no lights of their own. Only the
 * headlights cast shadows: whatever sits under the car's roof has to mask lamp
 * light itself, as the car module does.
 */
import { Group, Quaternion, Vector3 } from 'three/webgpu';
import { computeHeadlights, createHeadlightState } from '../core/headlights';
import type { QualityLevel } from '../core/project';
import type { SceneModule } from '../core/scene';
import type { FrameContext, Track, TrackGeometry, VehicleInfo } from '../core/types';
import { createHaze, type Haze } from './haze';
import { createHeadlightShadow, SHADOW_MAPS } from './headlight-shadow';
import { blinkLevel, buildLampField, buildLamps, isOpenYard, SIGHT_SPACING, SIGHT_STEPS, type Lamp, type LampField } from './lamps';
import { MAX_REFLECTED, RigLight, reflected } from './rig-light';
import { applyHeadlights, CAR_LAMPS, carLamps, headlights, lampTables, NEAR_LAMPS, nearLamps, type UniformVec4Array } from './shared';

export * from './shared';

export interface LightingDeps {
  /** May be null in a demo without a course: then lamps are never hidden by corners. */
  track: Track | null;
  geometry: Pick<TrackGeometry, 'lights'>;
  info: VehicleInfo;
  /** Shadows of the headlights: low = none, medium = 1024 x 320, high (default) = 2048 x 640. Fixed at load. */
  quality?: QualityLevel;
  /** Which map is being built. The weak light beside the beam belongs to the unlit mountain road; any other map does without it. */
  map?: string;
}

export interface LightingOptions {
  /** Beams and lamp glow in mist and rain. Default true. */
  haze?: boolean;
}

export interface LightingModule extends SceneModule {
  readonly light: RigLight;
  readonly haze: Haze | null;
  readonly field: LampField;
  /** For the report and the debug overlay. */
  stats(): { lamps: number; tunnelLamps: number; maxLampsPerCell: number; droppedFromCells: number; ignored: number; shortened: number; cellMetres: number; shadowMap: (typeof SHADOW_MAPS)[QualityLevel]; shadowCasters: number };
}

/** Lamps further along the road than this, either way, are not in the mirror list. */
const CAR_LAMP_REACH = 170;

/** Seconds a halogen filament takes to come up or die away. */
const FILAMENT_TIME = 0.06;

export async function createLighting(deps: LightingDeps, options: LightingOptions = {}): Promise<LightingModule> {
  const { track, geometry, info, quality = 'high', map = 'mountain' } = deps;
  headlights.sideSpill.value = map === 'mountain' ? 1 : 0;
  const root = new Group();
  root.name = 'lighting';

  const lamps = buildLamps(geometry.lights, track);
  const field = buildLampField(lamps);
  (lampTables.data.image.data as Float32Array).set(field.data);
  (lampTables.grid.image.data as Float32Array).set(field.grid);
  lampTables.data.needsUpdate = true;
  lampTables.grid.needsUpdate = true;
  lampTables.origin.value.set(field.originX, field.originZ, 1 / field.cell);

  const shadow = createHeadlightShadow(quality);
  const light = new RigLight(shadow?.shade ?? null);
  root.add(light);
  const haze = options.haze === false ? null : createHaze(lamps);
  if (haze) root.add(haze.root);

  const own = createHeadlightState();
  const shown = createHeadlightState();
  let highBeam = -1;

  /** On an open yard: how far each lamp is from the car as it stands now, instead of along the road. */
  const far = isOpenYard(track) ? new Float64Array(lamps.length) : null;
  const reflections = createSelector(lamps, MAX_REFLECTED, far);
  const nearest = createSelector(lamps, NEAR_LAMPS, far);
  const around = createSelector(lamps, CAR_LAMPS, far);
  const toBody = new Quaternion();
  const local = new Vector3();

  return {
    root,
    light,
    haze,
    field,
    update(frame: FrameContext): void {
      const state = frame.headlights ?? computeHeadlights(frame.pose, info, own);
      // A switch is instant, a filament is not.
      if (highBeam < 0) highBeam = state.highBeam;
      highBeam += (state.highBeam - highBeam) * (1 - Math.exp(-Math.max(0, frame.dt) / FILAMENT_TIME));
      shown.on = state.on;
      shown.highBeam = highBeam;
      shown.left = state.left;
      shown.right = state.right;
      shown.direction = state.direction;
      shown.up = state.up;
      applyHeadlights(shown);

      const { time } = frame.env;
      lampTables.blink.value.set(1, blinkLevel(time, 1), blinkLevel(time, 2));

      if (far) measure(lamps, frame, far);
      const s = frame.vehicle.s;
      const length = track && track.closed ? track.length : 0;
      reflected.count.value = reflections.select(s, length, 14, far ? 420 : 240, frame.dt, reflected.slots, null);
      for (let k = 0; k < MAX_REFLECTED; k++) {
        const slot = reflected.slots.array[k]!;
        (k < 4 ? reflected.first : reflected.second).value.setComponent(k % 4, slot.z > 0 ? slot.x : -1);
      }
      nearest.select(s, length, -12, far ? 260 : 120, frame.dt, nearLamps.position, nearLamps.color);

      // The same lamps as the driver's mirrors need them: behind as well as ahead, in the body frame.
      around.select(s, length, -CAR_LAMP_REACH, CAR_LAMP_REACH, frame.dt, carLamps.position, carLamps.color);
      const { position: p, orientation: q } = frame.pose;
      toBody.set(-q[0], -q[1], -q[2], q[3]);
      for (const lamp of carLamps.position.array) {
        if (lamp.w <= 0) continue;
        local.set(lamp.x - p[0], lamp.y - p[1], lamp.z - p[2]).applyQuaternion(toBody);
        lamp.set(local.x, local.y, local.z, lamp.w);
      }
      shadow?.update(root);
      haze?.update(frame);
    },
    stats: () => ({
      lamps: lamps.length,
      tunnelLamps: lamps.reduce((n, l) => n + (l.tunnel ? 1 : 0), 0),
      maxLampsPerCell: field.maxPerCell,
      droppedFromCells: field.droppedFromCells,
      ignored: geometry.lights.length - lamps.length,
      shortened: field.shortened,
      cellMetres: field.cell,
      shadowMap: SHADOW_MAPS[quality],
      shadowCasters: shadow?.casters() ?? 0,
    }),
    dispose(): void {
      haze?.dispose();
      shadow?.dispose();
      light.dispose();
      (lampTables.data.image.data as Float32Array).fill(0);
      (lampTables.grid.image.data as Float32Array).fill(0);
      lampTables.data.needsUpdate = true;
      lampTables.grid.needsUpdate = true;
    },
  };
}

/** Exported for the tests. */
export { createSelector as createLampSelector };

/** Fastest a lamp's weight may change, per second. */
const HANDOVER_RATE = 3;

/** Metres from the car to every lamp over open ground, negative for those behind it. */
function measure(lamps: readonly Lamp[], { pose }: FrameContext, out: Float64Array): void {
  const { position: p, orientation: q } = pose;
  const nx = -2 * (q[0] * q[2] + q[3] * q[1]);
  const nz = 2 * (q[0] * q[0] + q[1] * q[1]) - 1;
  for (let i = 0; i < out.length; i++) {
    const at = lamps[i]!.position;
    const dx = at[0] - p[0];
    const dz = at[2] - p[2];
    out[i] = Math.hypot(dx, dz) * (dx * nx + dz * nz < 0 ? -1 : 1);
  }
}

/**
 * Keeps up to `count` lamps between `from` and `to` metres along the road in
 * fixed slots, nearest first. A lamp keeps its slot until its weight has gone
 * down to 0, a new one starts from 0, and weights change at a limited rate, so
 * nothing can jump however the car moves. After a respawn everything snaps.
 * `far`, if given, holds the distances instead (see measure).
 */
function createSelector(lamps: Lamp[], count: number, far: Float64Array | null = null) {
  const slotLamp = new Int32Array(count).fill(-1);
  const weight = new Float64Array(count);
  const chosen = new Int32Array(count);
  const ahead = new Float64Array(count);
  let lastS = NaN;
  return {
    select(s: number, length: number, from: number, to: number, dt: number, slots: UniformVec4Array, colors: UniformVec4Array | null): number {
      const along = (i: number): number => {
        if (far) return far[i]!;
        const d = lamps[i]!.s - s;
        return length > 0 ? d - Math.round(d / length) * length : d;
      };
      const target = (i: number): number => {
        const d = along(i);
        return fade(to, to * 0.8, Math.abs(d)) * fade(from, from + 10, d) * sightAt(lamps[i]!, d);
      };
      let n = 0;
      for (let i = 0; i < lamps.length; i++) {
        const d = along(i);
        if (d <= from || d >= to || (n === count && Math.abs(d) >= Math.abs(ahead[count - 1]!))) continue;
        if (target(i) <= 0) continue;
        let j = Math.min(n, count - 1);
        for (; j > 0 && Math.abs(ahead[j - 1]!) > Math.abs(d); j--) {
          ahead[j] = ahead[j - 1]!;
          chosen[j] = chosen[j - 1]!;
        }
        ahead[j] = d;
        chosen[j] = i;
        n = Math.min(n + 1, count);
      }

      const moved = Math.abs(s - lastS);
      const snap = !(Math.min(moved, Math.abs(length - moved)) < 20);
      lastS = s;
      const step = snap ? 1 : HANDOVER_RATE * dt;
      if (snap) slotLamp.fill(-1);
      for (let k = 0; k < count; k++) {
        const i = slotLamp[k]!;
        if (i < 0) continue;
        let wanted = false;
        for (let j = 0; j < n; j++) {
          if (chosen[j] !== i) continue;
          wanted = true;
          chosen[j] = -1; // has a slot already
        }
        const goal = wanted ? target(i) : 0;
        weight[k]! += Math.max(-step, Math.min(step, goal - weight[k]!));
        if (!wanted && weight[k]! <= 0) slotLamp[k] = -1;
      }
      let used = 0;
      let next = 0;
      for (let k = 0; k < count; k++) {
        if (slotLamp[k]! < 0) {
          while (next < n && chosen[next]! < 0) next++;
          if (next < n) {
            slotLamp[k] = chosen[next]!;
            chosen[next] = -1;
            weight[k] = Math.min(step, target(slotLamp[k]!));
          }
        }
        const slot = slots.array[k]!;
        const i = slotLamp[k]!;
        if (i < 0) {
          slot.set(0, 0, 0, 0);
          continue;
        }
        used = k + 1;
        const lamp = lamps[i]!;
        if (colors) {
          slot.set(lamp.position[0], lamp.position[1], lamp.position[2], weight[k]!);
          const lit = lampTables.blink.value.getComponent(lamp.blink);
          colors.array[k]!.set(lamp.rgb[0] * lit, lamp.rgb[1] * lit, lamp.rgb[2] * lit, 0);
        } else {
          slot.set(i, weight[k]!, 1, 0);
        }
      }
      return used;
    },
  };
}

function fade(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** `ahead` < 0: the lamp is behind the car, seen in a mirror. */
function sightAt(lamp: Lamp, ahead: number): number {
  const table = ahead < 0 ? lamp.sightBack : lamp.sight;
  const f = Math.abs(ahead) / SIGHT_SPACING;
  const i = Math.min(SIGHT_STEPS - 2, Math.floor(f));
  const t = Math.min(1, f - i);
  return table[i]! * (1 - t) + table[i + 1]! * t;
}
