/** The other driver's saloon, in the same centre-of-mass frame as the cabin. */
import { BoxGeometry, CylinderGeometry, DoubleSide, Group, Matrix4, Mesh, MeshBasicNodeMaterial, MeshStandardNodeMaterial, Quaternion, Vector3 } from 'three/webgpu';
import type { Node, Object3D } from 'three/webgpu';
import {
  attribute, cameraProjectionMatrix, Fn, frontFacing, interleavedGradientNoise, normalView, positionGeometry, positionLocal, positionView, positionViewDirection,
  screenCoordinate, smoothstep, uniform, vec2, vec3, vec4,
} from 'three/tsl';
import { loft, PartBuilder, type Ring, type Surf } from '../car/geo';
import { DOOR_MIRROR, REAR, SIDE } from '../car/layout';
import { headlightLocalPosition } from '../core/headlights';
import type { Pose, Quat, Vec3, VehicleInfo } from '../core/types';
import { around, CABIN, gap, GHOST, solidity } from './overlap';

export interface OpponentPose {
  position: Readonly<Vec3>;
  orientation: Readonly<Quat>;
  /** Front road wheels in radians, positive right. */
  steerAngle: number;
  /** Brake pressure, 0..1. */
  brake: number;
}

const paint: Surf = { color: [0.022, 0.052, 0.069], rough: 0.34 };
const glass: Surf = { color: [0.014, 0.027, 0.04], rough: 0.13 };
const rubber: Surf = { color: [0.013, 0.012, 0.011], rough: 0.68 };
const alloy: Surf = { color: [0.36, 0.34, 0.31], rough: 0.32 };

function wheel(parts: PartBuilder, r: number, [x, y, z]: Vec3): void {
  // Symmetric hubcaps need no wheel spin in the network pose.
  const disc = (radius: number, width: number, surface: Surf) =>
    parts.add(new CylinderGeometry(radius, radius, width, 20).rotateZ(Math.PI / 2).translate(x, y, z), surface);
  disc(r, 0.19, rubber);
  disc(r * 0.66, 0.2, alloy);
  disc(r * 0.54, 0.205, glass);
  disc(r * 0.32, 0.21, alloy);
}

function saloon(info: VehicleInfo) {
  const body = new PartBuilder();
  const lenses = new PartBuilder();
  const [w, , length] = info.bodyHalfExtents;
  const [front, , rear] = info.wheelPositions;
  const box = (x: number, y: number, z: number, dx: number, dy: number, dz: number, surf: Surf) =>
    body.add(new BoxGeometry(dx, dy, dz).translate(x, y, z), surf);

  // Run the shoulder from nose to boot. Lift only the outer sill over each tyre.
  const section = (z: number, top: number, sill = -0.33, width = w): Ring => [
    [-width + 0.09, top, z], [width - 0.09, top, z], [width, top - 0.085, z],
    [width, sill, z], [w - 0.29, sill, z], [w - 0.29, -0.36, z],
    [-w + 0.29, -0.36, z], [-w + 0.29, sill, z], [-width, sill, z], [-width, top - 0.085, z],
  ];
  const arch = ([, y, z]: Vec3, top: number): Ring[] => {
    const r = info.wheelRadius + 0.055;
    return [-1, -0.9, -0.62, -0.32, 0, 0.32, 0.62, 0.9, 1].map((t) =>
      section(z + t * r, top, Math.abs(t) === 1 ? -0.33 : y + r * Math.sqrt(1 - t * t)));
  };
  const capped = { capStart: true, capEnd: true };
  body.add(loft([
    section(-length, 0.245, -0.28, w - 0.04), ...arch(front, 0.35),
    section(-0.8, 0.415), section(0.7, 0.44), ...arch(rear, 0.46), section(length, 0.39, -0.3, w - 0.035),
  ], capped), paint);

  // Tinted glass and a shallow crown, following the same pillars as the first-person camera.
  const cabin = (x: number, y: number, nose: number, back: number): Ring => [
    [-x + 0.06, y, nose], [x - 0.06, y, nose], [x, y, nose + 0.1], [x, y, back - 0.12],
    [x - 0.06, y, back], [-x + 0.06, y, back], [-x, y, back - 0.12], [-x, y, nose + 0.1],
  ];
  body.add(loft([cabin(SIDE.x0, 0.39, -0.84, REAR.z0), cabin(SIDE.x1, SIDE.y1, -0.25, REAR.z1)], capped), glass);
  body.add(loft([cabin(0.625, 0.83, -0.27, 1.03), cabin(0.58, 0.89, -0.22, 0.98)], capped), paint);
  for (const side of [-1, 1] as const) {
    const pillar = (base: number, top: number, width: number) =>
      body.add(loft([[0.39, SIDE.x0, base], [SIDE.y1, SIDE.x1, top]].map(([y, x, z]): Ring => [
        [side * x - 0.025, y, z], [side * x + 0.025, y, z],
        [side * x + 0.025, y, z + width], [side * x - 0.025, y, z + width],
      ]), capped), paint);
    pillar(-0.75, -0.16, 0.055);
    pillar(0.3, 0.29, 0.08);
    pillar(1.04, 0.72, 0.18);
    box(side * 0.84, DOOR_MIRROR.centre[1], DOOR_MIRROR.centre[2], 0.33, 0.11, 0.13, paint);
    box(side * w, -0.09, 0, 0.018, 0.055, 1.73, rubber);
    for (const z of [0.17, 0.86]) box(side * w, 0.25, z, 0.03, 0.034, 0.14, alloy);

    const [x, y] = headlightLocalPosition(info, side, [0, 0, 0]);
    lenses.add(new BoxGeometry(0.31, 0.105, 0.06).translate(x, y, -length), glass);
    lenses.add(new BoxGeometry(0.35, 0.11, 0.06).translate(side * 0.6, 0.22, length), glass);
  }
  box(0, 0.11, -length, 0.85, 0.13, 0.024, rubber);
  box(0, 0.22, length, 1.55, 0.15, 0.025, rubber);
  // Raised centre stop light, kept in the same draw as the two outer lights.
  lenses.add(new BoxGeometry(0.34, 0.04, 0.058).translate(0, 0.5, REAR.z0 - 0.08), glass);
  box(0, -0.05, length, 0.64, 0.175, 0.06, rubber);
  box(0, -0.05, length + 0.03, 0.5, 0.112, 0.018, alloy);
  box(0, -0.275, length, 1.52, 0.1, 0.075, rubber);
  for (const end of [-1, 1]) box(0, -0.19, end * length, 1.59, 0.11, 0.09, rubber);
  wheel(body, info.wheelRadius, rear);
  wheel(body, info.wheelRadius, info.wheelPositions[3]);
  const tyre = new PartBuilder();
  wheel(tyre, info.wheelRadius, [0, 0, 0]);
  return { shell: body.build('saloon'), lamps: lenses.build('lenses'), tyre: tyre.build('front wheel') };
}

/**
 * How the materials of the other car make room for the player's own: see ./overlap for the numbers.
 *
 * Thinning out is a screen door, not a blend. Single dots of the car are left away, other ones in every frame, and the
 * upscaler, the shutter and the tape's own noise melt them together. So it stays an opaque car to everything else: it
 * needs no sorting, its lamps glow less because there is less of them, and what shows through keeps its own motion.
 */
function passage(info: VehicleInfo) {
  const solid = uniform(1);
  const eye = uniform(new Vector3());
  const tick = uniform(0);
  const fromWorld = new Matrix4();
  const placed = new WeakMap<Object3D, Matrix4>();
  // Multiplied here, in double precision: far from the middle of the map the graphics card would make the cut tremble.
  const toOwn = uniform(new Matrix4()).onObjectUpdate(({ object }) => {
    const mesh = object as Object3D;
    let m = placed.get(mesh);
    if (!m) placed.set(mesh, m = new Matrix4());
    return m.multiplyMatrices(fromWorld, mesh.matrixWorld);
  });
  const at = toOwn.mul(vec4(positionLocal, 1)).xyz.toVarying('v_inOwnCar') as Node<'vec3'>;

  const near = smoothstep(GHOST.nearGone, GHOST.nearWhole, at.sub(eye).length());

  /** Which dots are drawn. */
  const mask = Fn(() => {
    const outside = CABIN.map(([x, y, z, d]) => at.dot(vec3(x, y, z)).sub(d)).reduce((a, b) => a.max(b));
    const share = solid.mul(near);
    const dot = interleavedGradientNoise(screenCoordinate.xy.floor().add(vec2(tick.mul(5.588238))));
    return outside.greaterThan(0).and(dot.lessThan(share));
  })();

  /** Behind everything of the own car, where it would cover some of it. */
  const depth = Fn(() => {
    const { size, centre } = around(info.bodyHalfExtents);
    const way = at.sub(eye).add(1e-6).toConst(); // Never exactly nought.
    const leaves = vec3(...centre).add(way.sign().mul(vec3(...size))).sub(eye).div(way).toConst();
    const far = leaves.x.min(leaves.y).min(leaves.z).toConst();
    const clip = cameraProjectionMatrix.mul(vec4(positionView.mul(far.sub(far.sub(1).mul(GHOST.keep)).max(1)), 1)).toConst();
    return clip.z.div(clip.w);
  })();

  /**
   * Light of its own, that comes as the paint goes. The saloon is nearly black at night: thinned out, nothing would say
   * where it is. Most of it lies along the outline, where a surface is seen edge on. From within there is less of it,
   * or its floor and roof would lie over the road like a veil.
   */
  const edge = normalView.dot(positionViewDirection).abs().oneMinus();
  const glow = vec3(...GHOST.glow).mul(edge.pow(GHOST.edge).mul(GHOST.outline).add(GHOST.fill)).mul(frontFacing.select(1, GHOST.within)).mul(solid.oneMinus().div(1 - GHOST.thinnest));

  const place = new Vector3(), turn = new Quaternion(), one = new Vector3(1, 1, 1);
  return {
    glow,
    /** For the lamps. They are so bright that single dots of them would be seen: they go dim as well. */
    dim: solid.mul(near).mul(near),
    apply(material: MeshStandardNodeMaterial | MeshBasicNodeMaterial): void {
      material.maskNode = mask;
      material.depthNode = depth;
      material.side = DoubleSide; // From within, its far side is all there is to see of it.
    },
    update(pose: OpponentPose, own: Pick<Pose, 'position' | 'orientation'>, camera: Readonly<Vec3>): void {
      fromWorld.compose(place.fromArray(own.position), turn.fromArray(own.orientation).normalize(), one).invert();
      eye.value.fromArray(camera).applyMatrix4(fromWorld);
      solid.value = solidity(gap(own, pose, info.bodyHalfExtents));
      tick.value = (tick.value + 1) % 64;
    },
    get solid() { return solid.value; },
  };
}

/** Four opaque draws. Independent wheel transforms let the scene pass track their motion. */
export function createOpponent(info: VehicleInfo) {
  const root = new Group();
  root.name = 'lobby opponent';
  root.visible = false;
  const { shell, lamps, tyre } = saloon(info);
  const finish = new MeshStandardNodeMaterial();
  const albedo = attribute('color', 'vec3');
  // The shell is hollow. Its inside is there to be seen through, not for the player's own headlamps to light up.
  finish.colorNode = frontFacing.select(albedo, vec3(0));
  finish.roughnessNode = frontFacing.select(attribute('surf', 'vec4').x, 1);
  const pass = passage(info);
  pass.apply(finish);
  // A little sky fill keeps the outline readable alongside the car, outside the dipped beams.
  finish.emissiveNode = albedo.mul(0.12).add(pass.glow);
  const body = new Mesh(shell, finish);
  const left = new Mesh(tyre, finish);
  const right = new Mesh(tyre, finish);
  left.position.fromArray(info.wheelPositions[0]);
  right.position.fromArray(info.wheelPositions[1]);

  // Only the lenses emit. They don't register lights or write to the player's headlight rig.
  const brake = uniform(0);
  const lit = new MeshBasicNodeMaterial();
  const red = positionGeometry.y.greaterThan(0.4).select(brake.mul(54), brake.mul(40).add(10));
  lit.colorNode = positionGeometry.z.lessThan(0).select(vec3(36, 30, 22), vec3(1, 0.012, 0.007).mul(red)).mul(pass.dim);
  pass.apply(lit);
  const lights = new Mesh(lamps, lit);
  root.add(body, left, right, lights);
  for (const mesh of root.children) mesh.userData.headlightShadow = false;

  return {
    root,
    /** How much of it is drawn, 0..1. */
    get solid() { return pass.solid; },
    /** `own`: the player's car as it is drawn, and `eye` the camera, in the world. */
    update(pose: OpponentPose | null, own?: Pick<Pose, 'position' | 'orientation'>, eye?: Readonly<Vec3>): void {
      root.visible = pose !== null;
      if (!pose) return;
      if (own && eye) pass.update(pose, own, eye);
      root.position.fromArray(pose.position);
      root.quaternion.fromArray(pose.orientation).normalize();
      left.rotation.y = right.rotation.y = -pose.steerAngle;
      brake.value = pose.brake;
    },
    dispose(): void {
      root.removeFromParent();
      shell.dispose();
      tyre.dispose();
      lamps.dispose();
      finish.dispose();
      lit.dispose();
    },
  };
}
