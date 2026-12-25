import { FloatType, HalfFloatType, LinearFilter, NearestFilter, Node, NodeMaterial, NodeUpdateType, QuadMesh, RendererUtils, RenderTarget } from 'three/webgpu';
import type { NodeBuilder, NodeFrame, Renderer, TextureNode, Vector2 } from 'three/webgpu';
import { context, passTexture, varying } from 'three/tsl';

/** A small render target without depth. */
export function smallTarget(name: string, options: { nearest?: boolean; float32?: boolean; count?: number } = {}): RenderTarget {
  const filter = options.nearest ? NearestFilter : LinearFilter;
  const target = new RenderTarget(1, 1, {
    depthBuffer: false,
    type: options.float32 ? FloatType : HalfFloatType,
    magFilter: filter,
    minFilter: filter,
    generateMipmaps: false,
    count: options.count ?? 1,
  });
  target.texture.name = `post / ${name}`;
  return target;
}

export function quadMaterial(name: string, fragment: Node): NodeMaterial {
  const material = new NodeMaterial();
  material.name = `post_${name}`;
  material.fragmentNode = fragment as NodeMaterial['fragmentNode'];
  return material;
}

/**
 * A value that is the same all over the picture (what the light meter says, the size of a texture, sums of settings): worked out at the
 * three corners of the full-screen triangle and handed to the pixels as it is, instead of anew at every pixel.
 */
export function everywhere<T extends string>(value: Node<T>): Node<T> {
  return (varying(value as Node) as unknown as { setInterpolation(type: 'flat'): Node }).setInterpolation('flat') as unknown as Node<T>;
}

export type Draw = (material: NodeMaterial, target: RenderTarget) => void;

/**
 * Runs a list of small full-target passes once per frame, before whatever pass reads
 * one of its outputs. Same mechanism as three's BloomNode.
 */
export class SidePasses extends Node<'vec4'> {
  static get type(): string {
    return 'PostSidePasses';
  }

  private readonly _materials: NodeMaterial[] = [];
  private readonly _targets: RenderTarget[] = [];
  private readonly _quad = new QuadMesh(new NodeMaterial());
  private _state: object | undefined;
  private _first: TextureNode | null = null;

  constructor(
    private readonly _label: string,
    private readonly _run: (draw: Draw, renderer: Renderer) => void,
  ) {
    super('vec4');
    this.updateBeforeType = NodeUpdateType.FRAME;
  }

  addMaterial(material: NodeMaterial): void {
    this._materials.push(material);
  }

  /** A texture node that makes the passes run before it is read. */
  output(target: RenderTarget, index = 0): TextureNode {
    if (!this._targets.includes(target)) this._targets.push(target);
    const node = passTexture(this as never, target.textures[index]!) as unknown as TextureNode;
    this._first ??= node;
    return node;
  }

  own(target: RenderTarget): RenderTarget {
    if (!this._targets.includes(target)) this._targets.push(target);
    return target;
  }

  override setup(builder: NodeBuilder): Node {
    // The shared context lets nested passes find the scene and upscale nodes of the main pipeline.
    const shared = context((builder as unknown as { getSharedContext(): object }).getSharedContext() as never);
    for (const material of this._materials) {
      material.contextNode = shared as never;
      material.needsUpdate = true;
    }
    return this._first as unknown as Node;
  }

  private readonly _draw: Draw = (material, target) => {
    const renderer = this._renderer!;
    this._quad.material = material;
    this._quad.name = `${this._label} / ${material.name}`;
    renderer.setRenderTarget(target);
    this._quad.render(renderer);
  };
  private _renderer: Renderer | null = null;

  override updateBefore(frame: NodeFrame): undefined {
    const renderer = frame.renderer as Renderer;
    this._renderer = renderer;
    this._state = RendererUtils.resetRendererState(renderer, this._state as never) as object;
    this._run(this._draw, renderer);
    RendererUtils.restoreRendererState(renderer, this._state as never);
    return undefined;
  }

  override dispose(): void {
    super.dispose();
    for (const m of this._materials) m.dispose();
    for (const t of this._targets) t.dispose();
  }
}

/** Resizes only when needed: setSize drops the GPU texture. */
export function fit(target: RenderTarget, size: Vector2, divisor: number): void {
  const w = Math.max(1, Math.round(size.x / divisor));
  const h = Math.max(1, Math.round(size.y / divisor));
  if (target.width !== w || target.height !== h) target.setSize(w, h);
}
