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
import { AnalyticLightNode, Light, LightingModel, Vector3, Vector4, type Node, type NodeBuilder } from 'three/webgpu';
import { Break, Fn, If, Loop, cameraViewMatrix, normalView, positionView, positionWorld, renderGroup, uniform, uniformArray, vec3, vec4 } from 'three/tsl';
import type { Quat, Vec3 } from '../core/types';
import { MAX_LAMPS, type LampField } from './lamps';
import {
  candelaAlong, closenessOf, forEachLamp, headlightLuxAt, headlights, lampSeen, lampTables, type HeadlightSide, type LampRay, type UniformVec4Array,
} from './shared';

/** Lamps whose mirror image may lie on the wet road in front of the car. */
export const MAX_REFLECTED = 8;

const eight = (): UniformVec4Array => uniformArray(Array.from({ length: MAX_REFLECTED }, () => new Vector4()), 'vec4').setGroup(renderGroup) as unknown as UniformVec4Array;

/** Internal: filled by the module's update(). x = lamp index, y = weight, z = 1 for a slot in use, w = the sum of its colour's channels. */
export const reflected = {
  slots: eight(),
  count: uniform(0, 'int').setGroup(renderGroup),
  /** The rows of the lamp table for these eight, the place in the camera's frame and the brightness of a blinking one worked in. */
  place: eight(),
  color: eight(),
  shape: eight(),
  /** Straight up, in the camera's frame. */
  up: uniform(new Vector3(0, 1, 0)).setGroup(renderGroup),
  /** The same eight lamp indices again, four to a vector, -1 for an empty slot: for asking whether a lamp is one of them. */
  first: uniform(new Vector4(-1, -1, -1, -1)).setGroup(renderGroup),
  second: uniform(new Vector4(-1, -1, -1, -1)).setGroup(renderGroup),
};

/** Internal: the headlights as the camera sees them: `headlights` of shared.ts in the camera's frame. */
export const seenHeadlights = {
  left: uniform(new Vector3()).setGroup(renderGroup),
  right: uniform(new Vector3()).setGroup(renderGroup),
  forward: uniform(new Vector3(0, 0, -1)).setGroup(renderGroup),
  sideways: uniform(new Vector3(1, 0, 0)).setGroup(renderGroup),
  up: uniform(new Vector3(0, 1, 0)).setGroup(renderGroup),
};

type Camera = { position: Vec3; orientation: Quat };

/** World direction to the camera's frame. */
function turn(out: { x: number; y: number; z: number }, [qx, qy, qz, qw]: Quat, x: number, y: number, z: number): void {
  const tx = 2 * (qz * y - qy * z), ty = 2 * (qx * z - qz * x), tz = 2 * (qy * x - qx * y);
  out.x = x + qw * tx + (qz * ty - qy * tz);
  out.y = y + qw * ty + (qx * tz - qz * tx);
  out.z = z + qw * tz + (qy * tx - qx * ty);
}

/** After applyHeadlights(): the same for the camera of this frame. */
export function placeHeadlights({ position: [px, py, pz], orientation: q }: Camera): void {
  const { left, right, forward, sideways, up } = seenHeadlights;
  const { leftPosition: l, rightPosition: r, forward: f, right: s, up: u } = headlights;
  turn(left.value, q, l.value.x - px, l.value.y - py, l.value.z - pz);
  turn(right.value, q, r.value.x - px, r.value.y - py, r.value.z - pz);
  turn(forward.value, q, f.value.x, f.value.y, f.value.z);
  turn(sideways.value, q, s.value.x, s.value.y, s.value.z);
  turn(up.value, q, u.value.x, u.value.y, u.value.z);
}

/** After the slots have been filled: copies what the shader needs of each lamp, as this frame's camera sees it. */
export function placeReflected(field: LampField, camera: Camera): void {
  const { data, lamps } = field;
  const [px, py, pz] = camera.position;
  turn(reflected.up.value, camera.orientation, 0, 1, 0);
  for (let k = 0; k < MAX_REFLECTED; k++) {
    const slot = reflected.slots.array[k]!;
    (k < 4 ? reflected.first : reflected.second).value.setComponent(k % 4, slot.z > 0 ? slot.x : -1);
    if (slot.z <= 0) continue;
    const i = slot.x;
    const lamp = lamps[i]!;
    const place = reflected.place.array[k]!;
    turn(place, camera.orientation, lamp.position[0] - px, lamp.position[1] - py, lamp.position[2] - pz);
    place.w = data[i * 4 + 3]!;
    const b = (MAX_LAMPS + i) * 4;
    const lit = lampTables.blink.value.getComponent(lamp.blink);
    reflected.color.array[k]!.set(data[b]! * lit, data[b + 1]! * lit, data[b + 2]! * lit, data[b + 3]!);
    slot.w = (data[b]! + data[b + 1]! + data[b + 2]!) * lit;
    reflected.shape.array[k]!.fromArray(data, (MAX_LAMPS * 2 + i) * 4);
  }
}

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
    const addSeen = (lightDirection: V3, light: V3, into: { directDiffuse: V3; directSpecular: V3 }): void => {
      const lightColor = light.toVar() as unknown as V3;
      lightingModel.direct({ lightDirection, lightColor, lightNode: this, reflectedLight: into }, builder);
    };
    /** `towards`: unit world vector to the light. */
    const add = (towards: V3, light: V3, into: { directDiffuse: V3; directSpecular: V3 }): void => {
      addSeen(cameraViewMatrix.mul(vec4(towards, 0)).xyz.toVar() as unknown as V3, light, into);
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
        const { left, right, forward, sideways, up } = seenHeadlights;
        const ray = positionView.sub(side === 'left' ? left : right).toVar();
        const d2 = ray.dot(ray).toVar() as unknown as Node<'float'>;
        const closeness = closenessOf(d2).toVar() as unknown as Node<'float'>;
        const along = { forward: ray.dot(forward), right: ray.dot(sideways), up: ray.dot(up), closeness } as unknown as LampRay;
        const full = headlightLuxAt(side, candelaAlong(along, (side === 'left' ? headlights.leftAim : headlights.rightAim) as unknown as Node<'vec2'>, true), d2);
        const e = vec3(shade ? full.mul(shade) : full).toVar();
        If(e.y.greaterThan(1e-4), () => {
          addSeen(ray.mul(closeness.negate()).toVar() as unknown as V3, e as unknown as V3, both);
        });
      };
      headlamp('left');
      headlamp('right');

      /** Lux, all channels together: a pure red or blue sign has next to no green. */
      const LEAST = 3e-4;

      // Mirror images. A lamp 150 m away lights nothing here, but the wet road
      // still reflects it as a long streak: the part of its light that the
      // range fade removed is added back. A lamp of these eight that does reach
      // this pixel gives all its light here, so that its highlight is worked
      // out once, and the list below leaves it out.
      const flat = normalView.dot(reflected.up).greaterThan(0.6).toVar() as unknown as Node<'bool'>;
      If(flat, () => {
        const unused = vec3(0).toVar() as unknown as V3;
        Loop({ start: 0, end: MAX_REFLECTED, type: 'int', condition: '<' }, ({ i }: { i: Node<'int'> }) => {
          If(i.greaterThanEqual(reflected.count), () => {
            Break();
          });
          const slot = reflected.slots.element(i).toVar();
          If(slot.z.greaterThan(0), () => {
            // Worked out in the camera's frame, which is what the lighting model asks for.
            const place = reflected.place.element(i).toVar() as unknown as Node<'vec4'>;
            const toLamp = place.xyz.sub(positionView).toVar() as unknown as V3;
            const color = reflected.color.element(i).toVar() as unknown as Node<'vec4'>;
            const lamp = lampSeen(toLamp, toLamp.dot(reflected.up) as unknown as Node<'float'>, place.w, color, reflected.shape.element(i));
            const here = slot.w.mul(lamp.strength).mul(lamp.fade).greaterThan(LEAST).toVar() as unknown as Node<'bool'>;
            // Its share as a light, if it reaches this far, and of the rest its weight as a mirror image.
            const share = slot.y.mul(lamp.fade.oneMinus()).add(here.toFloat().mul(lamp.fade));
            addSeen(lamp.direction, color.rgb.mul(lamp.strength.mul(share)) as unknown as V3, { directDiffuse: unused, directSpecular: specular });
            If(here, () => {
              addSeen(lamp.direction, lamp.lux, { directDiffuse: diffuse, directSpecular: unused });
            });
          });
        });
      });

      const done = (index: Node<'float'>): Node<'bool'> =>
        flat.and(reflected.first.equal(vec4(index)).any().or(reflected.second.equal(vec4(index)).any())) as unknown as Node<'bool'>;
      forEachLamp(p, (lamp) => {
        If(lamp.lux.x.add(lamp.lux.y).add(lamp.lux.z).greaterThan(LEAST), () => {
          add(lamp.direction, lamp.lux, both);
        });
      }, done);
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
