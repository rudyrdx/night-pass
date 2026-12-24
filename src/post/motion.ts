import type { Node } from 'three/webgpu';
import { Fn, If, Loop, float, hash, int, ivec2, length, max, min, mix, screenCoordinate, smoothstep, texture, uv, vec2, vec3, vec4 } from 'three/tsl';
import type { EffectInputs } from '../render/api';
import type { LightNodes } from './light';
import type { PostUniforms } from './uniforms';
import { SidePasses, quadMaterial, smallTarget } from './passes';

const TILES_X = 48;
const TILES_Y = 27;
/** Texels looked at per tile and axis. Dense enough not to miss a lamp a few pixels wide. */
const TILE_TAPS = 24;

export interface MotionStage {
  node: Node<'vec4'>;
  dispose(): void;
}

/**
 * Motion blur along the fastest motion nearby (after McGuire 2012 / Guertin 2014).
 *
 * The direction comes from a 48x27 picture of the largest motion around each tile, so a bright
 * lamp smears over the still sky next to it. Every tap asks who is in front: the road moving
 * behind a still pillar never bleeds onto the pillar, and the pillar never darkens the road.
 * On a still surface a refused tap counts as the surface itself, which keeps the amount of light
 * right; on a moving one it is left out, or a sharp copy of the wall would shine through its own smear.
 */
export function createMotionStage(inputs: EffectInputs, light: LightNodes, u: PostUniforms, taps: number): MotionStage {
  // Reduce each row in parallel, then combine the row winners in the original scan order.
  // Preserve full precision until the winning vector for the whole tile is known.
  const rows = smallTarget('motion rows', { nearest: true, float32: true });
  rows.setSize(TILES_X, TILES_Y * TILE_TAPS);
  const tile = smallTarget('motion tiles', { nearest: true });
  const near = smallTarget('motion around tiles', { nearest: true });
  tile.setSize(TILES_X, TILES_Y);
  near.setSize(TILES_X, TILES_Y);
  const tiles = vec2(TILES_X, TILES_Y);
  const toPx = vec2(u.output.x.div(u.output.y), 1).mul(1080);

  const rowMaterial = quadMaterial(
    'motion_rows',
    Fn(() => {
      const corner = uv().mul(tiles).floor().div(tiles).toVar();
      const row = uv().y.mul(TILES_Y * TILE_TAPS).floor().mod(TILE_TAPS).toVar();
      const best = vec2(0).toVar();
      const bestLength = float(0).toVar();
      Loop({ start: int(0), end: int(TILE_TAPS), type: 'int', condition: '<' }, ({ i }) => {
        const cell = vec2(float(i), row);
        const p = corner.add(cell.add(0.5).div(tiles.mul(TILE_TAPS)));
        const v = inputs.motion(p as Node<'vec2'>).toVar();
        const l = length(v.mul(toPx)).toVar();
        If(l.greaterThan(bestLength), () => {
          bestLength.assign(l);
          best.assign(v);
        });
      });
      return vec4(best, bestLength, 1);
    })(),
  );

  const rowNode = texture(rows.texture);
  const tileMaterial = quadMaterial(
    'motion_tiles',
    Fn(() => {
      const first = ivec2(uv().mul(tiles).floor().mul(vec2(1, TILE_TAPS))).toVar();
      const best = vec4(0).toVar();
      Loop({ start: int(0), end: int(TILE_TAPS), type: 'int', condition: '<' }, ({ i }) => {
        const v = rowNode.load(first.add(ivec2(0, i)) as Node<'ivec2'>).toVar();
        If(v.z.greaterThan(best.z), () => {
          best.assign(v);
        });
      });
      return best;
    })(),
  );

  const tileNode = texture(tile.texture);
  const nearMaterial = quadMaterial(
    'motion_near',
    Fn(() => {
      const here = uv().mul(tiles).floor();
      const best = vec4(0).toVar();
      for (let y = -1; y <= 1; y++) {
        for (let x = -1; x <= 1; x++) {
          const at = ivec2(here.add(vec2(x, y)).clamp(vec2(0), tiles.sub(1)));
          const v = tileNode.load(at as Node<'ivec2'>).toVar();
          If(v.z.greaterThan(best.z), () => {
            best.assign(v);
          });
        }
      }
      return best;
    })(),
  );

  const passes = new SidePasses('Bodycam motion', (draw) => {
    draw(rowMaterial, rows);
    draw(tileMaterial, tile);
    draw(nearMaterial, near);
  });
  passes.addMaterial(rowMaterial);
  passes.own(rows);
  passes.addMaterial(tileMaterial);
  passes.addMaterial(nearMaterial);
  passes.own(tile);
  const nearNode = passes.output(near);

  const pxLength = (v: Node<'vec2'>): Node<'float'> => length(v.mul(toPx)) as Node<'float'>;

  const node = Fn(() => {
    const p = uv().toVar();
    const centre = max(inputs.color.sample(p).rgb, vec3(0)).toVar();
    const result = centre.toVar();

    // Shaken lookups hide the tile borders and the steps between taps. White noise, not a dither
    // pattern: what is left of it reads as sensor grain.
    const seed = screenCoordinate.x.add(screenCoordinate.y.mul(2203)).add(inputs.u.frameIndex.mul(7919)).toVar();
    const n1 = hash(seed).toVar();
    const n2 = hash(seed.add(977));
    const tileUv = p.add(vec2(n1, n2).sub(0.5).mul(0.6).div(tiles)).clamp(0, 0.9999);

    const limit = (v: Node<'vec2'>): Node<'vec2'> => {
      const scaled = v.mul(u.blurScale);
      return scaled.mul(min(u.p.maxBlur.div(max(pxLength(scaled as Node<'vec2'>), 1e-3)), 1)) as Node<'vec2'>;
    };
    const vn = limit(nearNode.load(ivec2(tileUv.mul(tiles)) as Node<'ivec2'>).xy as Node<'vec2'>).toVar();
    const ln = pxLength(vn).toVar();

    If(ln.greaterThan(0.75), () => {
      const vx = limit(inputs.motion(p)).toVar();
      const lx = pxLength(vx).mul(0.5).toVar(); // half length: the shutter opens and closes around this instant
      const zx = inputs.viewDistance(p).toVar();
      const lampLimit = u.p.lampClip.div(max(light.gain.load(ivec2(0, 0)).r, 1e-4)).toVar();
      const still = min(centre, vec3(lampLimit)).toVar();
      const stays = smoothstep(1, 4, lx).oneMinus().toVar();
      const sum = still.mul(0.02).toVar();
      const total = float(0.02).toVar();

      Loop({ start: int(0), end: int(taps), type: 'int', condition: '<' }, ({ i }) => {
        const t = float(i).add(n1).div(taps).sub(0.5);
        const own = i.mod(int(2)).equal(int(1)).and(lx.greaterThan(1));
        const dir = own.select(vx, vn);
        const q = p.add(dir.mul(t)).clamp(0, 1).toVar();
        const reach = pxLength(dir as Node<'vec2'>).toVar();
        const dist = reach.mul(t.abs()).toVar();

        // A gap between taps wider than what one tap covers turns small lights and posts into stripes: read a
        // smaller picture as soon as the taps are more than about 1 px (half size) or 4 px (quarter) apart.
        const cy = vec3(0).toVar();
        If(reach.greaterThan(taps * 4), () => {
          cy.assign(light.quarter.sample(q).level(int(0)).rgb);
        }).ElseIf(reach.greaterThan(taps * 1.2), () => {
          cy.assign(light.half.sample(q).level(int(0)).rgb);
        }).Else(() => {
          cy.assign(inputs.color.sample(q).level(int(0)).rgb.clamp(0, lampLimit));
        });

        const ly = pxLength(limit(inputs.motion(q as Node<'vec2'>))).mul(0.5);
        const zy = inputs.viewDistance(q as Node<'vec2'>);
        const soft = min(zx, zy).mul(0.2).add(0.05);
        const inFront = zy.sub(zx).div(soft).oneMinus().clamp(0, 1);
        const behind = zx.sub(zy).div(soft).oneMinus().clamp(0, 1);
        const covers = ly.sub(dist).add(1).clamp(0, 1); // the tap's surface passed over this pixel
        const reveals = lx.sub(dist).add(1).clamp(0, 1); // this pixel's surface moved off the tap
        const w = inFront.mul(covers).add(behind.mul(reveals)).clamp(0, 1);
        // Depth is unfiltered and smaller than the picture: over a few px it would only add dots.
        const trust = smoothstep(2, 7, reach);
        const taken = mix(1, w, trust).toVar();
        const filled = taken.oneMinus().mul(stays).toVar();
        sum.addAssign(cy.mul(taken).add(still.mul(filled)));
        total.addAssign(taken.add(filled));
      });
      result.assign(sum.div(total));
    });

    return vec4(result, 1);
  })() as Node<'vec4'>;

  return {
    node,
    dispose: () => passes.dispose(),
  };
}

