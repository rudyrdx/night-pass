/**
 * The cabin: inside of an unbranded late-1980s left-hand-drive saloon, built
 * in code, seen from the driver's head at night.
 *
 *   const cabin = await createCabin({ info, lamps: geometry.lights });
 *   renderer.add(cabin);
 *
 * FOR THE CAMERA MODULE   DRIVER_EYE and DASHCAM_MOUNT, in ./layout (no three.js in that file).
 *                         A camera ahead of the windscreen (the bumper mount) switches the whole cabin off.
 * FOR THE WEATHER MODULE  `cabin.windscreen` / `cabin.sideGlass`: named meshes with uv, hidden until
 *                         somebody gives them a material and sets `visible = true`; or the plain
 *                         numbers WINDSCREEN, WIPERS and wiperAngle() in ./layout.
 */
import { Group, Matrix4, Mesh, Quaternion, Vector3, type BufferGeometry, type Vector4, type Material } from 'three/webgpu';
import type { SceneModule } from '../core/scene';
import type { FrameContext, LightInstance, VehicleInfo } from '../core/types';
import { hazeDensity } from '../lighting/shared';
import { DIAL, drawAtlas, GLOW, LAMPS, revMax, TAPE_CELLS, type LampName } from './atlas';
import { facing } from './geo';
import { GhostInMirror, type GhostTrack } from './ghost';
import { Electrics } from './ignition';
import { LampPicker, LAMP_SLOTS } from './lamps';
import { glassS, glassT, HANGER, LEVER, WHEEL, WINDSCREEN, windscreenPoint, wiperAngle, WIPERS } from './layout';
import { beadTexture, createCabinUniforms, createMaterials, grainTexture, type CabinUniforms } from './materials';
import {
  buildCrane, buildInstruments, buildLever, buildMirrorGlass, buildNeedle, buildSideGlass, buildSteeringWheel, buildWindscreen, buildWiper,
  CLUSTER_FRAME,
} from './parts';
import { buildShell } from './shell';

export { DASHCAM_MOUNT, DRIVER_EYE, WINDSCREEN, WIPERS, wiperAngle, windscreenPoint } from './layout';
export type { WiperSpec } from './layout';

export const WINDSCREEN_MESH_NAME = 'windscreen';
export const SIDE_GLASS_MESH_NAMES = ['side-glass-left', 'side-glass-right'] as const;

export interface CabinOptions {
  info: VehicleInfo;
  /** TrackGeometry.lights. Without it the cabin looks for point and spot lights in the scene. */
  lamps?: readonly LightInstance[];
  /** With it, hillsides and walls hide the ghost's headlamps in the mirror. Without it they always show. */
  track?: GhostTrack | null;
}

export interface CabinModule extends SceneModule {
  readonly windscreen: Mesh;
  readonly sideGlass: readonly [Mesh, Mesh];
  /** Live shader values: dialNits, ambient, roadGlow and so on. */
  readonly tuning: CabinUniforms;
  /** Switch a direction indicator or any other warning lamp by hand (0..1). null = back to automatic. */
  setLamp(name: LampName, level: number | null): void;
  /** The best-lap ghost behind the car, as the mirrors show it this frame. */
  readonly ghost: Readonly<GhostInMirror['state']>;
  stats(): { draws: number; triangles: number; materials: number; textureBytes: number };
}

const GRAVITY = 9.81;
/** A camera further forward than this (body frame, metres) is outside the car. */
const OUTSIDE_Z = -1.2;
/** The road pattern in the mirrors repeats after this many metres (whole repeats of the textures that use it). */
const TRAVEL_WRAP = 1000;
const damp = (rate: number, dt: number): number => 1 - Math.exp(-rate * dt);

export async function createCabin(options: CabinOptions): Promise<CabinModule> {
  const { info } = options;
  // Canvas text needs its font; Bahnschrift ships with Windows, so this resolves at once.
  if (typeof document !== 'undefined' && document.fonts) await document.fonts.ready;

  const picker = new LampPicker(options.lamps);
  const ghost = new GhostInMirror(info, options.track ?? null);
  const u = createCabinUniforms(picker, ghost);
  const gains: number[] = new Array(GLOW.firstLamp + LAMPS.length).fill(0);
  const atlas = drawAtlas(info);
  const grain = grainTexture();
  const beads = beadTexture();
  const mats = createMaterials(u, gains, atlas, grain, beads);

  const root = new Group();
  root.name = 'cabin';

  const mesh = (geometry: BufferGeometry, material: Material, name: string, order: number, moving = false): Mesh => {
    const m = new Mesh(geometry, material);
    m.name = name;
    m.frustumCulled = false;
    m.matrixAutoUpdate = false;
    m.renderOrder = order;
    if (moving) m.userData.toBody = m.matrix;
    root.add(m);
    return m;
  };

  // The cabin hides more than half of the road: draw it first.
  mesh(buildShell(), mats.trim, 'cabin-shell', -20);
  const wheel = mesh(buildSteeringWheel(), mats.trim, 'steering-wheel', -21, true);
  const lever = mesh(buildLever(), mats.trim, 'gear-lever', -20, true);
  const wiperGeometry = buildWiper();
  const wipers = [mesh(wiperGeometry, mats.trim, 'wiper-left', -20, true), mesh(wiperGeometry, mats.trim, 'wiper-right', -20, true)] as const;
  const crane = mesh(buildCrane(HANGER.thread), mats.trim, 'paper-crane', -20, true);
  mesh(buildInstruments(), mats.instruments, 'instruments', -19);
  const bigNeedle = buildNeedle(0.0485, 0.014, 0.00125, 0.0085);
  const smallNeedle = buildNeedle(0.0235, 0.005, 0.0009, 0.0048);
  const needles = [
    { mesh: mesh(bigNeedle, mats.instruments, 'needle-rev', -19, true), dial: DIAL.rev, dy: 0, value: 0 },
    { mesh: mesh(bigNeedle, mats.instruments, 'needle-speed', -19, true), dial: DIAL.speed, dy: 0, value: 0 },
    { mesh: mesh(smallNeedle, mats.instruments, 'needle-fuel', -19, true), dial: DIAL.fuel, dy: -0.008, value: 0 },
    { mesh: mesh(smallNeedle, mats.instruments, 'needle-temp', -19, true), dial: DIAL.temp, dy: -0.008, value: 0 },
  ];
  mesh(buildMirrorGlass(), mats.mirror, 'mirror-glass', -19);

  const windscreenGeometry = buildWindscreen();
  mesh(windscreenGeometry, mats.reflection, 'windscreen-reflection', 90);
  const windscreen = mesh(windscreenGeometry, mats.glass, WINDSCREEN_MESH_NAME, 100);
  const sideGlass = [
    mesh(buildSideGlass(-1), mats.glass, SIDE_GLASS_MESH_NAMES[0], 100),
    mesh(buildSideGlass(1), mats.glass, SIDE_GLASS_MESH_NAMES[1], 100),
  ] as const;
  windscreen.visible = sideGlass[0].visible = sideGlass[1].visible = false;

  // ---- scratch, allocated once -------------------------------------------
  const wheelBase = facing(WHEEL.centre, 0, WHEEL.tilt);
  const rot = new Matrix4();
  const q = new Quaternion(), qi = new Quaternion();
  const down = new Vector3();
  const vx = new Vector3(), vy = new Vector3(), vz = new Vector3(), p0 = new Vector3();
  const pa: [number, number, number] = [0, 0, 0], pb: [number, number, number] = [0, 0, 0], pc: [number, number, number] = [0, 0, 0];
  const override: (number | null)[] = LAMPS.map(() => null);
  const lampIndex = (n: LampName): number => LAMPS.indexOf(n);
  const slotAbs = lampIndex('abs'), slotBrake = lampIndex('brake'), slotOil = lampIndex('oil'), slotBat = lampIndex('battery');
  const slotTc = lampIndex('traction');
  const slotLights = lampIndex('lights'), slotMain = lampIndex('mainBeam');
  const slotLeft = lampIndex('left'), slotRight = lampIndex('right');
  const rpmFull = revMax(info);
  const electrics = new Electrics(info);

  /** Filament bulbs: quick, not instant. */
  function lampNow(slot: number, on: number, dt: number): void {
    const target = (override[slot] ?? on) * 1.15;
    const i = GLOW.firstLamp + slot;
    gains[i] = gains[i]! + (Math.max(0.0015, target) - gains[i]!) * damp(28, dt);
  }

  let lastS = -1, wasInside = false;
  let tcHold = 0, brakeGlow = 0, travelled = 0;
  // Hanging crane: two swing angles and a twist.
  const hang = { x: 0, z: 0, vx: 0, vz: 0, twist: 0.5, vt: 0 };
  const hangLength = HANGER.thread + 0.012;
  const leverPose = { x: 0, z: 0 };

  const setMoved = (m: Mesh): void => {
    m.matrixWorldNeedsUpdate = true;
  };

  function placeNeedle(i: number, fraction: number, dt: number, rate: number): void {
    const n = needles[i]!;
    n.value += (fraction - n.value) * damp(rate, dt);
    const a = -(Math.min(1.03, Math.max(-0.012, n.value)) * 2 - 1) * n.dial.sweep;
    n.mesh.matrix.makeRotationZ(a).setPosition(n.dial.at[0], n.dial.at[1] + n.dy, 0).premultiply(CLUSTER_FRAME);
    setMoved(n.mesh);
  }

  function placeWiper(i: 0 | 1, stroke: number): void {
    const w = WIPERS[i];
    const a = wiperAngle(w, stroke);
    const c = Math.cos(a), s = Math.sin(a);
    // Rest the two ends of the blade on the curved glass.
    const a0 = w.a + w.inner * c, b0 = w.b + w.inner * s, a1 = w.a + w.outer * c, b1 = w.b + w.outer * s;
    windscreenPoint(glassS(a0, b0), glassT(b0), pa);
    windscreenPoint(glassS(a1, b1), glassT(b1), pb);
    vx.set(pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]);
    const len = vx.length();
    vx.divideScalar(len);
    // Normal of the glass at the middle of the blade.
    const am = (a0 + a1) / 2, bm = (b0 + b1) / 2;
    windscreenPoint(glassS(am + 0.05, bm), glassT(bm), pc);
    vz.set(pc[0], pc[1], pc[2]);
    windscreenPoint(glassS(am - 0.05, bm), glassT(bm), pc);
    vz.x -= pc[0];
    vz.y -= pc[1];
    vz.z -= pc[2];
    vy.set(WINDSCREEN.up[0], WINDSCREEN.up[1], WINDSCREEN.up[2]);
    vz.cross(vy).normalize();
    vy.crossVectors(vz, vx).normalize();
    vz.crossVectors(vx, vy);
    // Geometry runs from the pivot at x = 0; its blade starts at `inner`.
    p0.set(pa[0], pa[1], pa[2]).addScaledVector(vx, -WIPERS[0].inner);
    const m = wipers[i].matrix;
    m.makeBasis(vx, vy, vz).setPosition(p0);
    setMoved(wipers[i]);
  }

  function swing(dt: number, ax: number, ay: number, az: number): void {
    // Everything in the body frame: apparent gravity is gravity minus the car's own acceleration.
    const steps = Math.min(8, Math.max(1, Math.ceil(dt / 0.006)));
    const h = Math.min(dt, 0.05) / steps;
    const gx = down.x * GRAVITY - ax, gy = Math.min(-1, down.y * GRAVITY - ay), gz = down.z * GRAVITY - az;
    for (let i = 0; i < steps; i++) {
      // x, z: horizontal offset of the crane as sines of the swing angles.
      const k = 1 / hangLength;
      hang.vx += (k * (gx * Math.cos(hang.x) + gy * Math.sin(hang.x)) - 1.1 * hang.vx) * h;
      hang.vz += (k * (gz * Math.cos(hang.z) + gy * Math.sin(hang.z)) - 1.1 * hang.vz) * h;
      hang.x += hang.vx * h;
      hang.z += hang.vz * h;
      // The thread winds up a little and air moves the wings.
      hang.vt += (-1.3 * (hang.twist - 0.5) - 0.35 * hang.vt + 0.9 * hang.vx * hang.vz * 0.2 + 0.5 * hang.vx) * h;
      hang.twist += hang.vt * h;
    }
    hang.x = Math.min(1.2, Math.max(-1.2, hang.x));
    hang.z = Math.min(1.0, Math.max(-1.0, hang.z));
  }

  /** Gate positions: 1-2 left, 3-4 middle, 5-R right; odd gears forward. */
  function leverTarget(gear: number, shifting: boolean): void {
    let x = 0, z = 0;
    if (!shifting && gear !== 0) {
      const g = gear < 0 ? 6 : gear;
      x = (Math.floor((g - 1) / 2) - 1) * 0.15;
      z = g % 2 === 1 ? -0.17 : 0.17;
    }
    leverPose.x = x;
    leverPose.z = z;
  }
  const leverNow = { x: 0, z: 0 };

  const module: CabinModule = {
    root,
    windscreen,
    sideGlass,
    tuning: u,
    ghost: ghost.state,
    setLamp(name, level) {
      override[lampIndex(name)] = level;
    },
    update(frame: FrameContext) {
      const { vehicle, pose, env, camera } = frame;
      const dt = Math.min(0.1, Math.max(0, frame.dt));
      root.position.set(pose.position[0], pose.position[1], pose.position[2]);
      root.quaternion.set(pose.orientation[0], pose.orientation[1], pose.orientation[2], pose.orientation[3]);
      q.copy(root.quaternion);
      qi.copy(q).invert();

      // ---- light -----------------------------------------------------------
      picker.update(root, pose, hazeDensity(env.mist, env.rain));
      u.eye.value.set(camera.position[0], camera.position[1], camera.position[2]).sub(root.position).applyQuaternion(qi);
      // Seen from the bumper there is no cabin. Hiding it keeps every material compiled.
      root.visible = camera.mount !== 'bumper' && u.eye.value.z > OUTSIDE_Z;
      const head = frame.headlights;
      const beam = head ? (head.on ? (1 + 0.9 * head.highBeam) * (head.supply ?? 1) : 0) : 1;
      const road = u.roadGlow.value as Vector3, mist = u.mistGlow.value as Vector3;
      road.set(0.6, 0.43, 0.26).multiplyScalar(beam);
      const fog = 0.25 + env.mist;
      mist.set(0.055, 0.047, 0.036).multiplyScalar(beam * fog);
      mist.x += 0.006;
      mist.y += 0.007;
      mist.z += 0.009;
      for (let k = 0; k < LAMP_SLOTS; k++) {
        const lp = picker.around.position[k]!, lc = picker.around.color[k]!;
        if (lp.w <= 0 || lp.z > 5) continue;
        // Its pool on the road ahead and its halo in the haze.
        const d = Math.hypot(lp.x, lp.z);
        const f = lp.w / (1 + d * d * 0.004);
        const a = f * 0.00016, b = f * 0.00001 * (0.5 + 2 * env.mist);
        road.x += lc.x * a;
        road.y += lc.y * a;
        road.z += lc.z * a;
        mist.x += lc.x * b;
        mist.y += lc.y * b;
        mist.z += lc.z * b;
      }
      const tunnel = env.enclosed;
      u.ambient.value.set(0.012 + 0.09 * tunnel, 0.013 + 0.045 * tunnel, 0.016 + 0.008 * tunnel);
      ghost.update(frame, dt);
      // Faint: the roof lining only hints at what the mirror shows.
      u.ghostGlow.value = 0.35 * ghost.glow;
      u.rain.value = env.rain;
      u.time.value = env.time;

      // ---- instruments -----------------------------------------------------
      electrics.update(frame);
      gains[GLOW.dials] = 1;
      gains[GLOW.needle] = 2.3;
      gains[GLOW.console] = 0.2;
      // The deck: TAPE and a number while music plays, dark when it is off.
      const deck = frame.music;
      const playing = deck ? deck.playing && deck.track >= 0 : true;
      gains[GLOW.display] = gains[GLOW.display]! + ((playing ? 0.3 : 0) - gains[GLOW.display]!) * damp(22, dt);
      gains[GLOW.tape] = gains[GLOW.display]!;
      u.tapeCell.value = Math.max(0, deck?.track ?? 0) % TAPE_CELLS;
      lampNow(slotBat, electrics.battery, dt);
      lampNow(slotOil, electrics.oil, dt);
      lampNow(slotBrake, Math.max(electrics.brake, vehicle.handbrake > 0.05 ? 1 : 0), dt);
      lampNow(slotAbs, Math.max(electrics.abs, vehicle.absActive ? 1 : 0), dt);
      // Traction control cuts in bursts; hold each one long enough to be seen, and let the lamp stutter with it.
      if (vehicle.tcActive) tcHold = 0.14;
      else tcHold = Math.max(0, tcHold - dt);
      const stutter = tcHold > 0 && Math.sin(env.time * 2 * Math.PI * 8.5) > -0.45 ? 1 : 0;
      lampNow(slotTc, Math.max(electrics.traction, stutter), dt);
      lampNow(slotLights, beam > 0 ? 0.5 : 0, dt);
      lampNow(slotMain, head ? head.highBeam : 0, dt);
      lampNow(slotLeft, 0, dt);
      lampNow(slotRight, 0, dt);

      placeNeedle(0, electrics.revs / rpmFull, dt, electrics.needleRate);
      placeNeedle(1, (Math.abs(vehicle.speed) * 3.6) / DIAL.speed.max, dt, 9);
      const ax = vehicle.localAcceleration[0], ay = vehicle.localAcceleration[1], az = vehicle.localAcceleration[2];
      // The float in the tank feels long corners.
      placeNeedle(2, 0.63 - 0.004 * ax, dt, 1.2);
      placeNeedle(3, 0.47 + 0.05 * Math.min(1, env.time / 240), dt, 0.8);

      // ---- what the mirrors need -------------------------------------------
      const rolled = Math.abs(vehicle.speed) * dt;
      travelled = (travelled + rolled) % TRAVEL_WRAP;
      u.travelled.value = travelled;
      // The tunnel we are in or have just left: its mouth and its end move away behind us as we drive.
      const tube = u.tunnel.value as Vector4;
      const jumped = Math.abs(vehicle.s - lastS) > 6 + rolled * 3 && Math.abs(vehicle.s - lastS) < 1e9 && lastS >= 0 && vehicle.s > 20;
      const inside = env.enclosed > 0.5;
      if (jumped || lastS < 0) tube.set(0, inside ? 80 : 0, 0, inside ? 1 : 0);
      else {
        if (inside && !wasInside) tube.set(0, 0, 0, 1);
        tube.y += rolled;
        if (!inside) tube.x += rolled;
        if (tube.x > 420) tube.w = 0;
      }
      if (inside) tube.z = -vehicle.d;
      // cd/m² of the lit wall in the mirror. The eye (and the camera) adapts inside; outside it must stay a dim glow.
      if (tube.w > 0) tube.w = 0.75 + 4.5 * env.enclosed * env.enclosed;
      wasInside = inside;
      lastS = vehicle.s;
      const braking = vehicle.brake > 0.02 ? 0.35 + 0.65 * vehicle.brake : 0;
      brakeGlow += (braking - brakeGlow) * damp(braking > brakeGlow ? 20 : 9, dt);
      u.redLight.value = 0.02 + 0.3 * brakeGlow;
      // Spray needs a wet road and speed.
      u.spray.value = Math.min(1, Math.abs(vehicle.speed) / 28) * (0.25 + 0.75 * Math.min(1, env.rain * 1.6));

      // ---- moving parts ----------------------------------------------------
      rot.makeRotationZ(-vehicle.steeringWheelAngle);
      wheel.matrix.multiplyMatrices(wheelBase, rot);
      setMoved(wheel);

      leverTarget(vehicle.gear, vehicle.shifting);
      const lk = damp(16, dt);
      leverNow.x += (leverPose.x - leverNow.x) * lk;
      leverNow.z += (leverPose.z - leverNow.z) * lk;
      // The stick buzzes with the engine.
      const buzz = electrics.alive ? 0.0016 * Math.sin(env.time * 97) : 0;
      lever.matrix.makeRotationX(leverNow.z + buzz);
      rot.makeRotationZ(-leverNow.x);
      lever.matrix.multiply(rot).setPosition(LEVER.pivot[0], LEVER.pivot[1], LEVER.pivot[2]);
      setMoved(lever);

      placeWiper(0, env.wiper);
      placeWiper(1, env.wiper);

      down.set(0, -1, 0).applyQuaternion(qi);
      if (dt > 0) swing(dt, ax, ay, az);
      crane.matrix.makeRotationZ(hang.x);
      rot.makeRotationX(-hang.z);
      crane.matrix.premultiply(rot);
      rot.makeRotationY(hang.twist);
      crane.matrix.multiply(rot).setPosition(HANGER.pivot[0], HANGER.pivot[1], HANGER.pivot[2]);
      setMoved(crane);
    },
    stats() {
      let draws = 0, triangles = 0;
      root.traverse((o) => {
        const m = o as Mesh;
        if (!m.isMesh || !m.visible) return;
        draws++;
        triangles += (m.geometry.index?.count ?? 0) / 3;
      });
      return { draws, triangles, materials: 5, textureBytes: Math.round((2048 * 1024 * 4 + 2 * 256 * 256 * 4) * 1.333) };
    },
    dispose() {
      const seen = new Set<BufferGeometry>();
      root.traverse((o) => {
        const m = o as Mesh;
        if (m.isMesh) seen.add(m.geometry);
      });
      for (const g of seen) g.dispose();
      for (const m of Object.values(mats)) m.dispose();
      atlas.dispose();
      grain.dispose();
      beads.dispose();
      root.removeFromParent();
    },
  };
  return module;
}
