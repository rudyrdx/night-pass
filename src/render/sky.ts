import { BackSide, LessEqualDepth, Mesh, MeshBasicNodeMaterial, SphereGeometry, type Node, type NodeBuilder } from 'three/webgpu';
import { vec4 } from 'three/tsl';

/**
 * Shade only pixels left clear by opaque scenery. Never occlude the transparent pass.
 *
 * The sky lies exactly at the value the depth buffer is cleared to and nothing can lie beyond that, so "nearer or
 * equal" lets through the same pixels as "equal". It is also the direction every other material tests in, which is
 * what a graphics card needs to throw whole blocks of covered pixels away at once.
 */
export class SkyMaterial extends MeshBasicNodeMaterial {
  constructor() {
    super({ side: BackSide, fog: false, depthFunc: LessEqualDepth, depthWrite: false });
  }

  override setupVertex(builder: NodeBuilder): Node<'vec4'> {
    // Keep the real view-space position for motion vectors. Setting vertexNode
    // makes three reconstruct it in the fragment shader from the far-plane depth.
    const clip = super.setupVertex(builder) as Node<'vec4'>;
    return vec4(clip.xy, builder.renderer.reversedDepthBuffer ? 0 : clip.w, clip.w);
  }
}

export function createSkyDome(material: SkyMaterial, columns: number, rows: number): Mesh {
  const dome = new Mesh(new SphereGeometry(50, columns, rows), material);
  dome.name = 'sky';
  dome.renderOrder = 1000;
  dome.frustumCulled = false;
  dome.userData.headlightShadow = false;
  return dome;
}
