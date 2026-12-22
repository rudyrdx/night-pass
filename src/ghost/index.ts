/**
 * The ghost: the player's best lap, shown as nothing but two red tail-lights
 * ahead in the rain and their reflection on the wet road.
 *
 *   const ghost = await createGhost({ track });
 *   scene.add(ghost.root);           // or renderer.add(ghost)
 *   ghost.update(frame);             // reads frame.ghost
 *
 * One draw call, one material, one light. The light stays in the scene for
 * good, with zero power when there is no ghost, so no shader is ever rebuilt.
 */
import { Group, Quaternion, Vector3 } from 'three/webgpu';
import { hazeDensity } from '../lighting';
import type { SceneModule } from '../core/scene';
import type { FrameContext, Pose, Vec3 } from '../core/types';
import { createLamps, STOP, TAIL } from './lamps';
import { GhostLight } from './light';
import { ghostRelativeTo, newGhostRelation } from './relative';
import { Sight, type SightTrack } from './sight';

export { ghostRelativeTo, newGhostRelation, type GhostRelation } from './relative';

export interface GhostOptions {
  /** Lets the module know when a corner or a crest hides the ghost, so that its light is hidden too. Strongly advised. */
  track?: SightTrack | null;
}

/** Look settings, live. Luminances are of the red channel of the lit lens, cd/m². */
export interface GhostLook {
  /** Candela of one lamp: tail alone, and added by full braking. */
  tailCandela: number;
  stopCandela: number;
  /** Lens luminance a car's length ahead, where real values would dazzle. Real values apply from 27 m on. */
  tailNear: number;
  stopNear: number;
}

export interface GhostModule extends SceneModule {
  readonly look: GhostLook;
  readonly light: GhostLight;
  readonly lamps: ReturnType<typeof createLamps>;
  /** 0..1: how much of the ghost is showing right now, and how clear the line of sight is. */
  readonly state: { shown: number; clear: number; distance: number };
}

/** Lamp cluster in the body frame (origin = centre of mass, 0.5 m above the road). */
const HALF_SPACING = 0.6;
const LAMP_UP = 0.22;
const LAMP_BACK = 2.13;
const ABOVE_ROAD = 0.72;

/**
 * Close up the lamps are dimmed to a quarter, never removed: a near miss is seen as the best lap's tail-lights
 * crossing the line a car's length ahead. They go out only while the two cars overlap (metres between the
 * centres of mass along the player's axis; the car is 4.3 m long) and stay out behind, where the mirror takes over.
 */
const NEAR_LEVEL = 0.25;
const OVERLAP_GONE = 2.4;
const OVERLAP_FULL = 4.3;
/** Far enough that a lamp is smaller than anything the road can show. */
const FADE_FAR = 650;

/** Red-channel intensity of one candela of tail-light red. */
const RED = 4.2;

/** From a to b in even steps of exposure. */
const blend = (a: number, b: number, t: number): number => a * Math.pow(b / a, t);

const ramp = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export async function createGhost(opts: GhostOptions = {}): Promise<GhostModule> {
  const root = new Group();
  root.name = 'ghost';
  const lamps = createLamps(HALF_SPACING, ABOVE_ROAD);
  const light = new GhostLight();
  root.add(lamps.mesh, light);
  const sight = opts.track ? new Sight(opts.track) : null;

  const look: GhostLook = { tailCandela: 8, stopCandela: 100, tailNear: 5, stopNear: 16 };
  const state = { shown: 0, clear: 1, distance: 0 };
  const turn = new Quaternion();
  const middle = new Vector3();
  const eye = new Vector3();
  const middleTuple: Vec3 = [0, 0, 0];
  const relation = newGhostRelation();
  const LEFT = new Vector3(-HALF_SPACING, 0, 0);
  /** The last pose the game showed. */
  const pose: Pose = { position: [0, 0, 0], orientation: [0, 0, 0, 1] };
  /** Smoothed values, in an object so that updating them allocates nothing. */
  const now = { wanted: 0, brake: 0, present: 0 };
  lamps.mesh.visible = false;

  return {
    root,
    look,
    light,
    lamps,
    state,
    update(frame: FrameContext): void {
      const { ghost } = frame;
      const dt = Math.min(0.1, Math.max(0, frame.dt));
      const on = ghost !== undefined && ghost.visible;
      // Switching it on or off is a fade of a third of a second.
      now.present += ((on ? 1 : 0) - now.present) * (1 - Math.exp(-dt / 0.12));
      if (!on && now.present < 0.01) now.present = 0;
      if (now.present === 0) {
        hide();
        return;
      }
      if (on) {
        // While it fades out it stays where it was last seen, whatever the pose does. After a jump (a new best lap,
        // a restart) it lights up afresh in the new place.
        const a = ghost.pose.position;
        if (Math.abs(a[0] - pose.position[0]) + Math.abs(a[1] - pose.position[1]) + Math.abs(a[2] - pose.position[2]) > 20) {
          now.present = Math.min(now.present, 0.05);
          if (sight) state.clear = 0;
        }
        for (let i = 0; i < 3; i++) pose.position[i] = a[i]!;
        for (let i = 0; i < 4; i++) pose.orientation[i] = ghost.pose.orientation[i]!;
        now.wanted = Math.min(1, Math.max(0, ghost.brake));
      }

      const p = pose.position;
      const q = pose.orientation;
      turn.set(q[0], q[1], q[2], q[3]);
      middle.set(0, LAMP_UP, LAMP_BACK).applyQuaternion(turn);
      middle.x += p[0];
      middle.y += p[1];
      middle.z += p[2];
      lamps.mesh.position.copy(middle);
      lamps.mesh.quaternion.copy(turn);
      light.axisRight.value.set(1, 0, 0).applyQuaternion(turn);
      light.axisUp.value.set(0, 1, 0).applyQuaternion(turn);
      light.axisBack.value.set(0, 0, 1).applyQuaternion(turn);

      // --- how much of it to show
      const c = frame.camera.position;
      eye.set(middle.x - c[0], middle.y - c[1], middle.z - c[2]);
      const distance = eye.length();
      // Ahead of the player's car, whichever way the driver happens to look. Behind it, the cabin's mirror takes over.
      const { along } = ghostRelativeTo(frame.pose, pose, relation);
      // Tail-lights are seen from behind only.
      const facing = -eye.dot(light.axisBack.value) / Math.max(0.5, distance);
      const shown =
        now.present * ramp(OVERLAP_GONE, OVERLAP_FULL, along) * ramp(0.02, 0.35, facing) * (1 - ramp(FADE_FAR * 0.6, FADE_FAR, distance));
      state.shown = shown;
      state.distance = distance;
      if (shown < 0.002) {
        hide();
        return;
      }

      if (sight) {
        middleTuple[0] = middle.x;
        middleTuple[1] = middle.y;
        middleTuple[2] = middle.z;
        const clear = sight.clear(c, frame.vehicle.s, middleTuple);
        state.clear += (clear - state.clear) * (1 - Math.exp(-dt / 0.07));
      }

      // --- the filaments: lit at once, dark after about 0.15 s
      const lit = now.wanted > 0.02 ? 0.35 + 0.65 * now.wanted : 0;
      now.brake += (lit - now.brake) * (1 - Math.exp(-dt / (lit > now.brake ? 0.015 : 0.065)));

      // Water running over the glass makes lamps shiver, each on its own.
      const { rain, mist, enclosed, time } = frame.env;
      const t = time % 1000;
      const shiver = 0.13 * rain;
      const left = 1 - shiver * (0.5 + 0.5 * Math.sin(t * 9.1) * Math.sin(t * 5.3 + 1));
      const right = 0.84 * (1 - shiver * (0.5 + 0.5 * Math.sin(t * 7.7 + 2) * Math.sin(t * 6.1)));
      // Nothing may dazzle when the ghost is a few lengths ahead.
      const calm = shown * (NEAR_LEVEL + 0.2 * ramp(7, 11, distance) + (0.8 - NEAR_LEVEL) * ramp(9, 28, distance));

      // The lenses are hundreds of times brighter than white on this camera; that is what gives them their glow at a
      // distance. Close up they come down in even steps of exposure to a lens you can look at.
      const far = ramp(4, 27, distance);
      const tail = shown * (1 + 0.5 * now.brake) * blend(look.tailNear, (RED * look.tailCandela) / TAIL.area, far);
      const stop = shown * now.brake * blend(look.stopNear, (RED * look.stopCandela) / STOP.area, far);
      // A little of the tail bulb leaks into the lens beside it.
      lamps.level.value.set(tail * left, tail * right, stop * left + tail * 0.03, stop * right * 1.08 + tail * 0.03);
      const density = hazeDensity(mist * (1 - 0.45 * enclosed), rain);
      lamps.air.value.set(density, rain, t, state.clear);
      lamps.trim.value.w = shown;
      lamps.mesh.visible = true;

      const power = RED * (look.tailCandela * (1 + 0.5 * now.brake) + look.stopCandela * now.brake) * calm * state.clear;
      const g = 0.018 + 0.008 * now.brake;
      const b = 0.012 + 0.008 * now.brake;
      light.leftPower.value.set(power * left, power * left * g, power * left * b);
      light.rightPower.value.set(power * right, power * right * g, power * right * b);
      light.left.value.copy(LEFT).applyQuaternion(lamps.mesh.quaternion).add(middle);
      light.right.value.copy(LEFT).negate().applyQuaternion(lamps.mesh.quaternion).add(middle);
      // A mirror image never outshines the lamp, and far away the lamp is smaller than a pixel. The water is never a
      // perfect mirror either: rain keeps it moving.
      const blur = 0.0028 * distance;
      const limit = Math.max(0.5, (90 + 420 * now.brake) * calm * Math.min(1, 0.2 / blur) * Math.min(1, 0.11 / blur));
      light.lens.value.set(now.brake > 0.05 ? 0.17 : TAIL.halfWidth, STOP.halfHeight, limit, density);
    },
    dispose(): void {
      lamps.geometry.dispose();
      lamps.material.dispose();
      light.dispose();
      root.clear();
    },
  };

  function hide(): void {
    state.shown = 0;
    now.brake = 0;
    lamps.mesh.visible = false;
    light.leftPower.value.set(0, 0, 0);
    light.rightPower.value.set(0, 0, 0);
  }
}
