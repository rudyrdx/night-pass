import { Vector2 } from 'three/webgpu';
import type { Node, TextureNode } from 'three/webgpu';
import { Fn, float, min, mx_noise_float, uv, vec2, vec3, vec4 } from 'three/tsl';
import type { EffectInputs } from '../render/api';
import type { PostUniforms } from './uniforms';
import { SidePasses, fit, quadMaterial, smallTarget } from './passes';

export interface Haze {
  /** Quarter size. r: share of this place that is seen through the car's glass, 0..1. g: how thick the film is there, about -1..1. */
  map: TextureNode;
  dispose(): void;
}

/** Samples per side and texel: enough to keep the edge of a pillar still while the scene is drawn with a moving jitter. */
const TAPS = 3;

/**
 * Where the picture looks out through the glass. Milk on a real recording from inside a car is light scattered by water
 * and dirt on the panes: it lies over the view, and the cabin in front of it stays the darkest thing in the frame.
 *
 * Whatever lies behind the pane counts, so the bonnet, the wipers and the door mirror are outside and get it too.
 */
export function createHaze(inputs: EffectInputs, u: PostUniforms): Haze {
  const { p, glass } = u;
  const target = smallTarget('haze');
  const material = quadMaterial(
    'haze',
    Fn(() => {
      const at = uv().toVar();
      const pane = glass.hit(at as unknown as Node<'vec2'>);
      // Nothing of the cabin is further away than `cabinDepth`, also where the picture shows no pane that we know of.
      const reach = min(pane.t, p.cabinDepth).toVar();
      const seen = float(0).toVar();
      const step = vec2(4 / TAPS).div(u.output).toVar();
      for (let j = 0; j < TAPS; j++) {
        for (let i = 0; i < TAPS; i++) {
          const q = at.add(step.mul(vec2(i - (TAPS - 1) / 2, j - (TAPS - 1) / 2))) as unknown as Node<'vec2'>;
          seen.addAssign(inputs.viewDistance(q).greaterThan(reach).select(float(1), float(0)));
        }
      }
      // Patches of film some 10 to 20 cm wide that stay where they are on the pane.
      const place = vec3(pane.ab, pane.front.mul(7)).toVar();
      const film = mx_noise_float(place.mul(vec3(7, 5, 1))).mul(1.3).add(mx_noise_float(place.mul(vec3(23, 11, 1))).mul(0.6));
      return vec4(seen.div(TAPS * TAPS).max(u.outsideCar), film.mul(u.outsideCar.oneMinus()), 0, 1);
    })(),
  );

  const size = new Vector2();
  const passes = new SidePasses('Bodycam haze', (draw, renderer) => {
    fit(target, renderer.getDrawingBufferSize(size), 4);
    if (p.look.value > 0 && p.glassHazeOn.value > 0) draw(material, target);
  });
  passes.addMaterial(material);
  return { map: passes.output(target), dispose: () => passes.dispose() };
}
