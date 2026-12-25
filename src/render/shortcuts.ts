/**
 * Answers that three.js works out again at every draw or every pass, although in this game they stay the same. Each is
 * kept together with what it depends on and worked out again when that changes: the answers are three.js's own.
 */
import { Object3D, type LightsNode, type WebGPURenderer } from 'three/webgpu';

type Lights = Pick<LightsNode, 'getCacheKey' | 'customCacheKey'>;
/** What is used of `Lighting` of three.js 0.188. */
interface Lighting {
  getNode(scene: Object3D): Lights;
  createNode(...args: never[]): Lights;
}

/** Changes how one renderer goes about it. Call it once, after `init()`. */
export function takeShortcuts(three: WebGPURenderer): void {
  const lighting = three.lighting as unknown as Lighting;
  keepLightsKey(lighting.getNode(new Object3D())); // The lights of whatever is not a scene, like a full-screen pass: none.
  const createNode = lighting.createNode.bind(lighting);
  lighting.createNode = (...args) => keepLightsKey(createNode(...args));
}

/**
 * The key says which lights there are. It is asked for once in every render call and goes through three nodes that
 * hold the results and are the same for every list of lights; what differs is in `customCacheKey`, a few numbers.
 */
export function keepLightsKey<T extends Lights>(node: T): T {
  const full = node.getCacheKey.bind(node);
  let lights: number | undefined;
  let key = 0;
  node.getCacheKey = (force, ignores) => {
    if (ignores) return full(force, ignores);
    const now = node.customCacheKey();
    if (now !== lights) {
      key = full(true);
      lights = now;
    }
    return key;
  };
  return node;
}
