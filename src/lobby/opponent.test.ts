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
