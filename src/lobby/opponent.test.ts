import { Group, Mesh, Vector3 } from 'three/webgpu';
import { expect, it, vi } from 'vitest';
import { createStubTrack } from '../core/stubs/track';
import { createVehicleSim } from '../sim';
import { createOpponent } from './opponent';

it('draws a remote saloon in body coordinates and releases shared wheel resources once', () => {
  const { info } = createVehicleSim(createStubTrack());
  const car = createOpponent(info);
  const { root } = car;
  new Group().add(root);
  expect(root.visible).toBe(false);
  const meshes = root.children.filter((m): m is Mesh => m instanceof Mesh);
  expect(meshes).toHaveLength(4);
  expect(meshes.every((m) => m.userData.headlightShadow === false)).toBe(true);
  const wheels = meshes.filter((m) => m.geometry.name === 'front wheel');
  expect(wheels).toHaveLength(2);
  expect(wheels[0].geometry).toBe(wheels[1].geometry);
  const resources = new Set<{ dispose(): void }>(meshes.map((m) => m.geometry));
  for (const material of meshes.flatMap((m) => m.material)) resources.add(material);
  const releases = Array.from(resources, (r) => vi.spyOn(r, 'dispose'));
  try {
    car.update({ position: [12, 3, -8], orientation: [0, 1, 0, 0], steerAngle: 0.32, brake: 1 });
    expect(root.visible).toBe(true);
    for (const [i, wheel] of wheels.entries()) {
      const [x, y, z] = info.wheelPositions[i];
      expect(wheel.getWorldPosition(new Vector3()).toArray()).toEqual([12 - x, 3 + y, -8 - z]);
      expect(wheel.rotation.y).toBe(-0.32);
    }
    car.update(null);
    expect(root.visible).toBe(false);
  } finally {
    car.dispose();
  }
  expect(root.parent).toBeNull();
  for (const release of releases) expect(release).toHaveBeenCalledTimes(1);
});

it('thins out beside the player and is solid again further away', () => {
  const { info } = createVehicleSim(createStubTrack());
  const car = createOpponent(info);
  const own = { position: [1000, 0, 500] as [number, number, number], orientation: [0, 0, 0, 1] as [number, number, number, number] };
  const eye = [999.6, 0.7, 500.2] as const;
  const at = (ahead: number) => {
    car.update({ position: [1000, 0, 500 - ahead], orientation: [0, 0, 0, 1], steerAngle: 0, brake: 0 }, own, eye);
    expect(car.root.visible).toBe(true); // Also right in one another.
    return car.solid;
  };
  expect(at(12)).toBe(1);
  expect(at(0)).toBeCloseTo(0.34, 2);
  expect(at(4.4)).toBeGreaterThan(at(3));
  car.dispose();
});
