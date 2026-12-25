/**
 * The light the ghost's two lamps throw on the world, as ONE three.js light.
 *
 * Why a light and not a drawn streak: the road's own material already knows
 * where the puddles, wheel tracks, tar seams and rain rings are, and turns any
 * light into a streak that breaks up over them. A drawn decal would slide over
 * all of that. Both lamps share one light class with its own node, the way
 * src/lighting does it, so that
 * - a pixel pays for one `if` when there is no ghost near;
 * - the lamps can have a SIZE: each pixel uses the point of the lamp its own
 *   mirror ray comes closest to, so a puddle shows a lamp and not a dot.
 */
import { AnalyticLightNode, Light, Vector3, Vector4 } from 'three/webgpu';
import {
  Fn, If, cameraPosition, cameraViewMatrix, cameraWorldMatrix, exp, float, normalView, normalWorld, positionViewDirection, positionWorld, renderGroup, uniform, vec3, vec4,
} from 'three/tsl';
import { takesLight } from '../lighting/rig-light';

// TSL's published types do not follow values through long chains.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type N = any;

export class GhostLight extends Light {
  readonly isGhostLight = true;
  /** Lamp centres, world. */
  readonly left = uniform(new Vector3()).setGroup(renderGroup);
  readonly right = uniform(new Vector3()).setGroup(renderGroup);
  /** The ghost's own axes, world: to its right, up, and backwards. */
  readonly axisRight = uniform(new Vector3(1, 0, 0)).setGroup(renderGroup);
  readonly axisUp = uniform(new Vector3(0, 1, 0)).setGroup(renderGroup);
  readonly axisBack = uniform(new Vector3(0, 0, 1)).setGroup(renderGroup);
  /** Linear RGB times candela. Black = off. */
  readonly leftPower = uniform(new Vector3()).setGroup(renderGroup);
  readonly rightPower = uniform(new Vector3()).setGroup(renderGroup);
  /**
   * x, y half width and half height of the lit lens, metres; z the brightest a reflection may get (red channel,
   * cd/m²: never brighter than the lamp looks); w extinction of the air per metre. One vector, so that writing it
   * every frame allocates nothing.
   */
  readonly lens = uniform(new Vector4(0.1, 0.055, 100, 0.003)).setGroup(renderGroup);

  constructor() {
    super(0xffffff, 1);
    this.name = 'ghost tail-lights';
  }
}

class GhostLightNode extends AnalyticLightNode<GhostLight> {
  static get type(): string {
    return 'GhostLightNode';
  }

  override setup(builder: N): undefined {
    const { lightingModel, reflectedLight } = builder.context;
    if (!takesLight(lightingModel)) return undefined;
    const light = this.light as unknown as Record<string, N>;
    const diffuse = vec3(0).toVar('ghostDiffuse') as N;
    const specular = vec3(0).toVar('ghostSpecular') as N;

    const lamp = (centre: N, power: N): void => {
      const p = positionWorld as N;
      const to = centre.sub(p).toVar() as N;
      const d2 = to.dot(to).max(0.04).toVar();
      const toUnit = to.div(d2.sqrt()).toVar();
      // A tail lamp's ribbed lens throws its light straight back in a flat fan: half strength 12 degrees up or
      // down and 25 degrees to the side. Without this the road right behind the car lights up in a hard-edged bar.
      const rise = toUnit.dot(light.axisUp).div(0.2);
      const swing = toUnit.dot(light.axisRight).div(0.43);
      const beam = toUnit.dot(light.axisBack).negate().smoothstep(0.02, 0.6)
        .div(rise.mul(rise).add(1)).div(swing.mul(swing).add(1)).toVar();
      const lux = power.mul(beam).div(d2).toVar();
      // Straight surfaces only matter close to the lamps. Flat ones mirror them from far away.
      const flat = (normalWorld as N).y.greaterThan(0.6);
      If(lux.x.greaterThan(0.004).or(flat.and(beam.greaterThan(0.001))), () => {
        // The point of the lens that lies nearest to this pixel's mirror ray.
        const ray = (positionViewDirection as N).negate().reflect(normalView).transformDirection(cameraWorldMatrix).toVar();
        const facing = ray.dot(light.axisBack).toVar();
        const reach = to.dot(light.axisBack).div(facing.min(-0.02)).toVar();
        const miss = ray.mul(reach.max(0)).sub(to).toVar();
        const near = to
          .add(light.axisRight.mul(miss.dot(light.axisRight).clamp(light.lens.x.negate(), light.lens.x)))
          .add(light.axisUp.mul(miss.dot(light.axisUp).clamp(light.lens.y.negate(), light.lens.y)));
        const lightDirection = (cameraViewMatrix as N).mul(vec4(near, 0)).xyz.normalize().toVar();
        const through = exp(light.lens.w.negate().mul(d2.sqrt().add((cameraPosition as N).sub(p).length())));
        const lightColor = lux.mul(through).toVar();
        const into = { directDiffuse: vec3(0).toVar(), directSpecular: vec3(0).toVar() } as Record<string, N>;
        lightingModel.direct({ lightDirection, lightColor, lightNode: this, reflectedLight: into }, builder);
        diffuse.addAssign(into.directDiffuse);
        const peak = into.directSpecular!.x.max(1e-5);
        // Soft limit: x / (1 + x / ceiling).
        specular.addAssign(into.directSpecular!.div(float(1).add(peak.div(light.lens.z))));
      });
    };

    Fn(() => {
      If(light.leftPower.x.greaterThan(1e-3), () => {
        lamp(light.left, light.leftPower);
        lamp(light.right, light.rightPower);
      });
    }, 'void')();

    reflectedLight.directDiffuse.addAssign(diffuse);
    reflectedLight.directSpecular.addAssign(specular);
    return undefined;
  }

  /** The base class would copy colour and intensity; the uniforms are written by the module instead. */
  override update(): undefined {
    return undefined;
  }
}

GhostLight.registerNode(GhostLightNode as never);
