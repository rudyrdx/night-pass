import { MaterialBlending } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { leaveMotionAlone, sceneOutputs } from './velocity';

describe('the motion of the scene', () => {
  it('is blended as the colour is, so not at all for solid things', () => {
    expect((sceneOutputs() as unknown as { getBlendMode(name: string): { blending: number } }).getBlendMode('velocity').blending).toBe(MaterialBlending);
  });
  it('is not written by anything see-through', () => {
    const made: { fragment?: { targets: { blend?: object; writeMask?: number }[] } }[] = [];
    const device = {
      createRenderPipeline(d: (typeof made)[0]) { made.push(d); return this === device ? 'made' : 'wrong this'; },
      createRenderPipelineAsync(d: (typeof made)[0]) { made.push(d); return Promise.resolve('made'); },
    };
    leaveMotionAlone({ backend: { device } } as never);
    const additive = { color: 'adds' };
    const pipeline = (...blends: (object | undefined)[]): (typeof made)[0] => ({ fragment: { targets: blends.map((blend) => ({ blend, writeMask: 15 })) } });
    expect(device.createRenderPipeline(pipeline(additive, additive))).toBe('made');
    void device.createRenderPipelineAsync(pipeline(additive, additive));
    for (const { fragment } of made.splice(0)) {
      expect(fragment!.targets[0]).toEqual({ blend: additive, writeMask: 15 });
      expect(fragment!.targets[1]).toEqual({ blend: undefined, writeMask: 0 });
    }
    // Solid things, passes into one, two or three targets of another kind, and a shadow map without colour stay as they are.
    for (const other of [pipeline(undefined, undefined), pipeline(additive), pipeline(undefined, additive), pipeline(additive, additive, additive), {}]) {
      const before = structuredClone(other);
      device.createRenderPipeline(other);
      expect(made.pop()).toEqual(before);
    }
  });
});
