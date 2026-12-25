import { Vector2 } from 'three/webgpu';
import type { Node, TextureNode } from 'three/webgpu';
import { Fn, If, float, int, min, mix, uint, uv, vec2, vec4 } from 'three/tsl';
import type { EffectInputs } from '../render/api';
import type { PostUniforms } from './uniforms';
import { SidePasses, fit, quadMaterial, smallTarget } from './passes';

export interface Haze {
  /** Quarter size. r: share of this place that is seen through the car's glass, 0..1. g: how thick the film is there, about -1..1. */
  map: TextureNode;
  dispose(): void;
}

const turned = (x: Node<'uint'>, by: number): Node<'uint'> => x.shiftLeft(uint(by)).bitOr(x.shiftRight(uint(32 - by))) as Node<'uint'>;

/** Bob Jenkins' mixing of three whole numbers, as in three's MaterialX noise. */
const scrambled = /*@__PURE__*/ Fn(([x, y, z]: [Node<'int'>, Node<'int'>, Node<'int'>]) => {
  const seed = (0xdeadbeef + (3 << 2) + 13) >>> 0;
  const a = uint(x).add(uint(seed)).toVar();
  const b = uint(y).add(uint(seed)).toVar();
  const c = uint(z).add(uint(seed)).toVar();
  const step = (to: Node<'uint'>, from: Node<'uint'>, by: number): void => {
    to.bitXorAssign(from);
    to.subAssign(turned(from, by));
  };
  step(c, b, 14);
  step(a, c, 11);
  step(b, a, 25);
  step(c, b, 16);
  step(a, c, 4);
  step(b, a, 14);
  step(c, b, 24);
  return c;
});

/**
 * three's mx_noise_float at (x, y, z) for a whole number z. The noise asks the eight corners of a cell, and in a sheet through the
 * corners the four behind it have no say: here they are left out, which is half of the work.
 */
export const sheetNoise = /*@__PURE__*/ Fn(([at, z]: [Node<'vec2'>, Node<'int'>]) => {
  const cell = at.floor().toVar();
  const f = at.sub(cell).toVar();
  const x = int(cell.x).toVar();
  const y = int(cell.y).toVar();
  const corner = (i: number, j: number): Node<'float'> => {
    const h = scrambled(x.add(int(i)), y.add(int(j)), z).bitAnd(uint(15)).toVar();
    const fx = f.x.sub(i).toVar();
    const fy = f.y.sub(j).toVar();
    const one = h.lessThan(uint(8)).select(fx, fy);
    const two = h.lessThan(uint(4)).select(fy, h.equal(uint(12)).or(h.equal(uint(14))).select(fx, 0));
    return h.bitAnd(uint(1)).equal(uint(0)).select(one, one.negate()).add(h.bitAnd(uint(2)).equal(uint(0)).select(two, two.negate())) as Node<'float'>;
  };
  const ease = f.mul(f).mul(f).mul(f.mul(f.mul(6).sub(15)).add(10)).toVar();
  return mix(mix(corner(0, 0), corner(1, 0), ease.x), mix(corner(0, 1), corner(1, 1), ease.x), ease.y).mul(0.982);
});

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
      // Outside the car there is no pane, and all of the picture is seen.
      const result = vec4(1, 0, 0, 1).toVar();
      If(u.outsideCar.lessThan(0.5), () => {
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
        const which = int(pane.front.mul(7)).toVar();
        const film = sheetNoise(pane.ab.mul(vec2(7, 5)), which).mul(1.3).add(sheetNoise(pane.ab.mul(vec2(23, 11)), which).mul(0.6));
        result.assign(vec4(seen.div(TAPS * TAPS), film, 0, 1));
      });
      return result;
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
