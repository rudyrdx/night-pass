/**
 * All the light of the game as ONE three.js light.
 *
 * Why not SpotLight with a map: three.js gives every light its own block of
 * shader code and uniforms, a spot light's map needs a square frustum (most of
 * it wasted on a beam that is 100 degrees wide and 15 high), and any light
 * added, removed or hidden recompiles every material. A light class may bring
 * its own light node (Light.registerNode, three 0.187+), so this one brings a
 * node that evaluates both headlamps from the pattern texture and then loops
 * over the few lamps listed for the pixel's grid cell. The number of lights
 * the renderer sees never changes.
 */
import { AnalyticLightNode, Light, LightingModel, Vector4, type Node, type NodeBuilder } from 'three/webgpu';
import { Break, Fn, If, Loop, cameraViewMatrix, normalWorld, positionWorld, uniform, uniformArray, vec3, vec4 } from 'three/tsl';
import { forEachLamp, headlightIlluminanceFrom, headlights, lampAt, type HeadlightSide, type UniformVec4Array } from './shared';

/** Lamps whose mirror image may lie on the wet road in front of the car. */
export const MAX_REFLECTED = 8;

/** Internal: filled by the module's update(). x = lamp index, y = weight. */
export const reflected = {
  slots: uniformArray(Array.from({ length: MAX_REFLECTED }, () => new Vector4()), 'vec4') as unknown as UniformVec4Array,
  count: uniform(0, 'int'),
};

type V3 = Node<'vec3'>;

interface LightingContext {
  lightingModel: {
    direct(data: { lightDirection: V3; lightColor: V3; lightNode: unknown; reflectedLight: { directDiffuse: V3; directSpecular: V3 } }, builder: NodeBuilder): void;
  };
  reflectedLight: { directDiffuse: V3; directSpecular: V3 };
}

/**
 * False for unlit materials. three sends its basic materials through the lights as well, with a lighting model whose
 * `direct` does nothing, so a light's own node has to stop by itself. Otherwise every pixel of the cabin and the sky
 * walks the list of lamps and throws the result away; the shader compiler does not remove a loop that reads a texture
 * to know when to end.
 */
export const takesLight = (lightingModel: object): boolean => (lightingModel as LightingModel).direct !== LightingModel.prototype.direct;

export class RigLight extends Light {
  readonly isRigLight = true;
  /** `shade`: 1 where the headlights reach a pixel, 0 in shadow; null = no shadows, and no trace of them in any shader. */
  constructor(readonly shade: Node<'float'> | null = null) {
    super(0xffffff, 1);
    this.name = 'headlights and lamps';
  }
}

class RigLightNode extends AnalyticLightNode<RigLight> {
  static get type(): string {
    return 'RigLightNode';
  }

  override setup(builder: NodeBuilder): undefined {
    const { lightingModel, reflectedLight } = (builder as unknown as { context: LightingContext }).context;
    if (!takesLight(lightingModel)) return undefined;
    // Collected in variables of our own, because the shared ones may not be written inside a loop.
    const diffuse = vec3(0).toVar('rigDiffuse') as unknown as V3;
    const specular = vec3(0).toVar('rigSpecular') as unknown as V3;
    const add = (toLight: V3, light: V3, into: { directDiffuse: V3; directSpecular: V3 }): void => {
      const lightDirection = cameraViewMatrix.mul(vec4(toLight, 0)).xyz.normalize().toVar() as unknown as V3;
      const lightColor = light.toVar() as unknown as V3;
      lightingModel.direct({ lightDirection, lightColor, lightNode: this, reflectedLight: into }, builder);
    };
    const both = { directDiffuse: diffuse, directSpecular: specular };
    const p = positionWorld as unknown as V3;

    const shadows = this.light!.shade;
    // The shadow code builds nothing unless the renderer has shadows switched on. No other light casts any.
    if (shadows) builder.renderer.shadowMap.enabled = true;

    Fn(() => {
      // Read once, before any branch: a depth comparison is not allowed inside one that differs between pixels.
      const shade = shadows ? shadows.toVar() : null;
      const headlamp = (side: HeadlightSide): void => {
        const full = headlightIlluminanceFrom(side, p, true);
        const e = vec3(shade ? full.mul(shade) : full).toVar();
        If(e.y.greaterThan(1e-4), () => {
          const lamp = (side === 'left' ? headlights.leftPosition : headlights.rightPosition) as unknown as V3;
          add(lamp.sub(p) as unknown as V3, e as unknown as V3, both);
        });
      };
      headlamp('left');
      headlamp('right');

      forEachLamp(p, (lamp) => {
        // Any channel: a pure red or blue sign has next to no green.
        If(lamp.lux.x.add(lamp.lux.y).add(lamp.lux.z).greaterThan(3e-4), () => {
          add(lamp.toLamp, lamp.lux, both);
        });
      });

      // Mirror images. A lamp 150 m away lights nothing here, but the wet road
      // still reflects it as a long streak. Only the part of its light that the
      // range fade removed above is added back, so nothing is counted twice.
      If(normalWorld.y.greaterThan(0.6), () => {
        const unused = vec3(0).toVar() as unknown as V3;
        Loop({ start: 0, end: MAX_REFLECTED, type: 'int', condition: '<' }, ({ i }: { i: Node<'int'> }) => {
          If(i.greaterThanEqual(reflected.count), () => {
            Break();
          });
          const slot = reflected.slots.element(i).toVar();
          const lamp = lampAt(slot.x.toInt() as unknown as Node<'int'>, p);
          add(lamp.toLamp, lamp.unfaded.sub(lamp.lux).mul(slot.y) as unknown as V3, { directDiffuse: unused, directSpecular: specular });
        });
      });
    }, 'void')();

    const target = reflectedLight as unknown as Record<'directDiffuse' | 'directSpecular', { addAssign(n: V3): void }>;
    target.directDiffuse.addAssign(diffuse);
    target.directSpecular.addAssign(specular);
    return undefined;
  }

  /** The base class would copy colour and intensity; the uniforms are written by the module instead. */
  override update(): undefined {
    return undefined;
  }
}

RigLight.registerNode(RigLightNode as never);
