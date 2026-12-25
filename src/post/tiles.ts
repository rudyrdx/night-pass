import type { Node, NodeMaterial, RenderTarget } from 'three/webgpu';
import { Fn, If, float, ivec2, length, max, min, texture, uv, vec2, vec4 } from 'three/tsl';
import type { EffectInputs } from '../render/api';
import { everywhere, quadMaterial, smallTarget } from './passes';
import type { PostUniforms } from './uniforms';

/** The picture is searched for its fastest motion in this many tiles. The light meter looks at as many fields. */
export const TILES_X = 48;
export const TILES_Y = 27;
/** Texels looked at per tile and axis. Dense enough not to miss a lamp a few pixels wide. */
const TILE_TAPS = 24;

/** Lengths of the scene's motion, in px of a 1080-line picture. */
export function motionLengths(inputs: EffectInputs, u: PostUniforms) {
  const toPx = vec2(u.output.x.div(u.output.y), 1).mul(1080);
  const px = everywhere(toPx as Node<'vec2'>);
  const pxLength = (v: Node<'vec2'>): Node<'float'> => length(v.mul(px)) as Node<'float'>;
  /** What is stored in the motion texture -> px. */
  const storedPx = everywhere(vec2(0.5).mul(inputs.u.cut.oneMinus()).mul(toPx) as Node<'vec2'>);
  /** The same -> half the smear, px. */
  const halfSmear = everywhere(vec2(0.25).mul(inputs.u.cut.oneMinus()).mul(u.blurScale).mul(toPx) as Node<'vec2'>);
  /**
   * Lengths of inputs.motion() at several places, all read before anything is done with them. `scale`: from what is stored to the
   * length wanted, `ofSky`: the same for a length in px. Only where nothing was drawn does the camera's turn have to be worked out.
   */
  const speedsAt = (places: Node<'vec2'>[], scale: Node<'vec2'>, ofSky: (px: Node<'float'>) => Node<'float'>): Node<'float'>[] => {
    const stored = places.map((at) => inputs.velocity.load(inputs.texel(at)).toVar());
    const speeds = stored.map((v) => length(v.xy.mul(scale)).toVar());
    const empty = stored.map((v) => v.w.greaterThan(0.5).not());
    If(empty.reduce((some, one) => some.or(one) as never), () => {
      speeds.forEach((speed, k) => speed.assign(empty[k]!.select(ofSky(pxLength(inputs.skyMotion(places[k]!))), speed)));
    });
    return speeds as Node<'float'>[];
  };
  /** Motion of one frame -> smear of one exposure, no longer than `maxBlur`. */
  const limit = (v: Node<'vec2'>): Node<'vec2'> => {
    const scaled = v.mul(u.blurScale);
    return scaled.mul(min(u.p.maxBlur.div(max(pxLength(scaled as Node<'vec2'>), 1e-3)), 1)) as Node<'vec2'>;
  };
  /**
   * Half the smear that the surfaces at `places` leave in one exposure, px. A speed that is no number (stored as infinite when
   * something crossed the plane of the eye) covers nothing: far below 0, by a comparison, because what min() and max() make
   * of it is up to the card.
   */
  const reachesAt = (places: Node<'vec2'>[]): Node<'float'>[] => {
    const longest = everywhere(u.p.maxBlur.mul(0.5) as Node<'float'>);
    return speedsAt(places, halfSmear, (speed) => speed.mul(u.blurScale).mul(0.5) as Node<'float'>)
      .map((reach) => reach.lessThan(1e30).select(min(reach, longest), -1e9) as Node<'float'>);
  };
  return { pxLength, storedPx, speedsAt, reachesAt, limit };
}

export interface Tiles {
  /** To be drawn first, in this order: the fastest motion in each row of texels of every tile, then in every tile. */
  passes: { material: NodeMaterial; target: RenderTarget }[];
  /**
   * For a picture of TILES_X x TILES_Y: the smear that the largest motion in this tile and the eight around it leaves in one exposure,
   * uv in xy, and its length, px, in z.
   */
  fastest: Node<'vec4'>;
}

/**
 * The fastest motion around every tile. Each row of every tile is reduced in parallel, then its rows; the winner among nine tiles is
 * found in a pass that does other work of the same size as well (light.ts).
 */
export function createTiles(inputs: EffectInputs, u: PostUniforms): Tiles {
  // Preserve full precision until the winning vector is known.
  const rows = smallTarget('motion rows', { nearest: true, float32: true });
  rows.setSize(TILES_X, TILES_Y * TILE_TAPS);
  const tiles = vec2(TILES_X, TILES_Y);
  const { pxLength, storedPx, speedsAt, limit } = motionLengths(inputs, u);

  const rowMaterial = quadMaterial(
    'motion_rows',
    Fn(() => {
      const corner = uv().mul(tiles).floor().div(tiles).toVar();
      const row = uv().y.mul(TILES_Y * TILE_TAPS).floor().mod(TILE_TAPS).toVar();
      const best = vec2(0).toVar();
      const bestLength = float(0).toVar();
      for (let i = 0; i < TILE_TAPS; i += 8) {
        const places = Array.from({ length: 8 }, (_, k) => corner.add(vec2(i + k, row).add(0.5).div(tiles.mul(TILE_TAPS))).toVar() as Node<'vec2'>);
        speedsAt(places, storedPx, (speed) => speed).forEach((speed, k) => {
          const faster = speed.greaterThan(bestLength).toVar();
          best.assign(faster.select(places[k]!, best));
          bestLength.assign(faster.select(speed, bestLength));
        });
      }
      const moved = vec2(0).toVar();
      If(bestLength.greaterThan(0), () => {
        moved.assign(inputs.motion(best as Node<'vec2'>));
      });
      return vec4(moved, bestLength, 1);
    })(),
  );

  const rowNode = texture(rows.texture);
  const tile = smallTarget('motion tiles', { nearest: true });
  tile.setSize(TILES_X, TILES_Y);
  const tileMaterial = quadMaterial(
    'motion_tiles',
    Fn(() => {
      const first = ivec2(uv().mul(tiles).floor().mul(vec2(1, TILE_TAPS))).toVar();
      const best = vec4(0).toVar();
      for (let i = 0; i < TILE_TAPS; i += 8) {
        const some = Array.from({ length: 8 }, (_, k) => rowNode.load(first.add(ivec2(0, i + k)) as Node<'ivec2'>).toVar());
        for (const v of some) best.assign(v.z.greaterThan(best.z).select(v, best));
      }
      return best;
    })(),
  );

  const tileNode = texture(tile.texture);
  const fastest = Fn(() => {
    const here = uv().mul(tiles).floor().toVar();
    const best = vec4(0).toVar();
    for (let y = -1; y <= 1; y++) {
      for (let x = -1; x <= 1; x++) {
        const v = tileNode.load(ivec2(here.add(vec2(x, y)).clamp(vec2(0), tiles.sub(1))) as Node<'ivec2'>).toVar();
        best.assign(v.z.greaterThan(best.z).select(v, best));
      }
    }
    const smear = limit(best.xy as Node<'vec2'>).toVar() as Node<'vec2'>;
    return vec4(smear, pxLength(smear), 0);
  })() as unknown as Node<'vec4'>;

  return { passes: [{ material: rowMaterial, target: rows }, { material: tileMaterial, target: tile }], fastest };
}
