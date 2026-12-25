/**
 * Motion vectors for the scene pass. Replaces three's `velocity` node for two reasons:
 * - previous model-view matrices are multiplied on the CPU in double precision. Two kilometres from
 *   the origin, 32-bit matrices on the GPU make the dashboard (0.5 m away) wobble by half a pixel;
 * - it also writes the change in view depth, which the upscaler needs to recognise that the cabin,
 *   which travels with the camera, has valid history.
 *
 * Output (vec4): xy = NDC now minus NDC one frame ago (y up), z = view-space z now minus then
 * (metres), w = 1 where geometry was drawn.
 */
import { BlendMode, MaterialBlending, Matrix4, Vector2 } from 'three/webgpu';
import type { Material, MRTNode, Node, NodeBuilder, NodeMaterial, Object3D, WebGPURenderer } from 'three/webgpu';
import { Fn, mrt, output, positionLocal, positionPrevious, positionView, renderGroup, uniform, vec4 } from 'three/tsl';

interface ObjectMotion {
  frame: number;
  current: Matrix4;
  previous: Matrix4;
  previousModelView: Matrix4;
}

const objects = new WeakMap<Object3D, ObjectMotion>();
const previousView = new Matrix4();
let frameNumber = 0;
let isCut = true;

/** Projection scale (P00, P11) without jitter, now and one frame ago. */
const projection = uniform(new Vector2(1, 1)).setGroup(renderGroup);
const previousProjection = uniform(new Vector2(1, 1)).setGroup(renderGroup);

/** Call once per frame before drawing the scene. */
export function beginMotionFrame(
  view: Matrix4, projX: number, projY: number, lastView: Matrix4, lastProjX: number, lastProjY: number, cut: boolean,
): void {
  frameNumber++;
  isCut = cut;
  previousView.copy(cut ? view : lastView);
  projection.value.set(projX, projY);
  previousProjection.value.set(cut ? projX : lastProjX, cut ? projY : lastProjY);
}

function previousModelViewOf(object: Object3D): Matrix4 {
  let m = objects.get(object);
  if (m === undefined) {
    m = { frame: -1, current: new Matrix4(), previous: new Matrix4(), previousModelView: new Matrix4() };
    objects.set(object, m);
  }
  if (m.frame !== frameNumber) {
    // Not drawn last frame (it was culled) or a camera cut: assume the object itself did not move.
    if (m.frame === frameNumber - 1 && !isCut) m.previous.copy(m.current);
    else m.previous.copy(object.matrixWorld);
    m.current.copy(object.matrixWorld);
    m.frame = frameNumber;
    m.previousModelView.multiplyMatrices(previousView, m.previous);
  }
  return m.previousModelView;
}

const previousModelView = uniform(new Matrix4()).onObjectUpdate(({ object }) => previousModelViewOf(object as Object3D));

export const sceneVelocity = Fn((builder: NodeBuilder) => {
  const material = builder.material as NodeMaterial;
  const own = material.userData.previousPositionNode as Node<'vec3'> | undefined;
  // A static displacement (positionNode) has no "previous" version, so take the displaced position itself.
  const local = own ?? (material.positionNode ? positionLocal : positionPrevious);
  const before = previousModelView.mul(vec4(local, 1)).xyz.toVarying('v_previousView');
  const ndcNow = positionView.xy.mul(projection).div(positionView.z.negate());
  const ndcBefore = before.xy.mul(previousProjection).div(before.z.negate().max(1e-4));
  return vec4(ndcNow.sub(ndcBefore), positionView.z.sub(before.z), 1);
})();

/**
 * The scene pass's outputs. Motion is blended the way the material blends its colour. Solid things do not blend: the
 * graphics card writes their motion without first reading what is there. See-through things write 0 with a weight of 0
 * (keepBackgroundMotion), and any blending that adds its source to what is behind then leaves the motion alone.
 * (Blend modes set on a material's own MRT are ignored by three r188; only the pass's count.)
 */
export function sceneOutputs(): MRTNode {
  const outputs = mrt({ output, velocity: sceneVelocity });
  outputs.setBlendMode('velocity', new BlendMode(MaterialBlending));
  outputs.setClearColor('velocity', 0x000000, 0);
  return outputs;
}

/**
 * See-through things leave the motion behind them as it is: whatever blending they use, it adds 0 to 1 times what is
 * there. Left to blend, the card still reads and writes the 8 bytes of motion of every pixel of mist, glow and glass to
 * come to that. three cannot switch one target of a material off, so it is done where the pipeline is made: a pass
 * into colour and motion whose motion would be blended does not write motion at all.
 */
export function leaveMotionAlone(renderer: WebGPURenderer): void {
  const { device } = renderer.backend as unknown as { device: Record<'createRenderPipeline' | 'createRenderPipelineAsync', (d: Pipeline) => unknown> };
  for (const name of ['createRenderPipeline', 'createRenderPipelineAsync'] as const) {
    const make = device[name].bind(device);
    device[name] = (descriptor) => {
      const targets = descriptor.fragment?.targets;
      // Both have the blending of the material: that is sceneOutputs() above and nothing else.
      if (targets?.length === 2 && targets[1]!.blend && targets[1]!.blend === targets[0]!.blend) {
        targets[1]!.blend = undefined;
        targets[1]!.writeMask = 0;
      }
      return make(descriptor);
    };
  }
}

interface Pipeline {
  fragment?: { targets: { blend?: object; writeMask?: number }[] };
}

const keep = mrt({ velocity: vec4(0) });

/**
 * For see-through things (mist, beams, halos): the motion of what is behind stays in the velocity buffer.
 * Applied automatically to transparent materials without depth write that are present at warm-up. Without it, motion of
 * their own would be added to what is there.
 */
export function keepBackgroundMotion(material: Material): void {
  const m = material as NodeMaterial;
  if (m.mrtNode) return;
  m.mrtNode = keep;
  m.needsUpdate = true;
}
