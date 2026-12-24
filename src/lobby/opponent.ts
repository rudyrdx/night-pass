/** The other driver's saloon, in the same centre-of-mass frame as the cabin. */
import { BoxGeometry, CylinderGeometry, Group, Mesh, MeshBasicNodeMaterial, MeshStandardNodeMaterial } from 'three/webgpu';
import { attribute, positionGeometry, uniform, vec3 } from 'three/tsl';
import { loft, PartBuilder, type Ring, type Surf } from '../car/geo';
import { DOOR_MIRROR, REAR, SIDE } from '../car/layout';
import { headlightLocalPosition } from '../core/headlights';
import type { Quat, Vec3, VehicleInfo } from '../core/types';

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

/** Four opaque draws. Independent wheel transforms let the scene pass track their motion. */
export function createOpponent(info: VehicleInfo) {
  const root = new Group();
  root.name = 'lobby opponent';
  root.visible = false;
  const { shell, lamps, tyre } = saloon(info);
  const finish = new MeshStandardNodeMaterial();
  const albedo = attribute('color', 'vec3');
  finish.colorNode = albedo;
  // A little sky fill keeps the outline readable alongside the car, outside the dipped beams.
  finish.emissiveNode = albedo.mul(0.12);
  finish.roughnessNode = attribute('surf', 'vec4').x;
  const body = new Mesh(shell, finish);
  const left = new Mesh(tyre, finish);
  const right = new Mesh(tyre, finish);
  left.position.fromArray(info.wheelPositions[0]);
  right.position.fromArray(info.wheelPositions[1]);

  // Only the lenses emit. They don't register lights or write to the player's headlight rig.
  const brake = uniform(0);
  const lit = new MeshBasicNodeMaterial();
  const red = positionGeometry.y.greaterThan(0.4).select(brake.mul(54), brake.mul(40).add(10));
  lit.colorNode = positionGeometry.z.lessThan(0).select(vec3(36, 30, 22), vec3(1, 0.012, 0.007).mul(red));
  const lights = new Mesh(lamps, lit);
  root.add(body, left, right, lights);
  for (const mesh of root.children) mesh.userData.headlightShadow = false;

  return {
    root,
    update(pose: OpponentPose | null): void {
      root.visible = pose !== null;
      if (!pose) return;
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
