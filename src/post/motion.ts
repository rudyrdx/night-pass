import type { Node } from 'three/webgpu';
import { Fn, If, Loop, float, hash, int, ivec2, length, max, min, mix, screenCoordinate, smoothstep, texture, uv, vec2, vec3, vec4 } from 'three/tsl';
import type { EffectInputs } from '../render/api';
import type { LightNodes } from './light';
import type { PostUniforms } from './uniforms';
import { SidePasses, everywhere, quadMaterial, smallTarget } from './passes';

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
    const empty = stored.map((v) => v.w.lessThanEqual(0.5));
    If(empty.reduce((some, one) => some.or(one) as never), () => {
      speeds.forEach((speed, k) => speed.assign(empty[k]!.select(ofSky(pxLength(inputs.skyMotion(places[k]!))), speed)));
    });
    return speeds as Node<'float'>[];
  };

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
          best.assign(speed.greaterThan(bestLength).select(places[k]!, best));
          bestLength.assign(max(bestLength, speed));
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
      const whole = pxLength(vx).toVar();
      const lx = whole.mul(0.5).toVar(); // half length: the shutter opens and closes around this instant
      const cx = inputs.closeness(inputs.texel(p)).toVar();
      const lampLimit = everywhere(u.p.lampClip.div(max(light.gain.load(ivec2(0, 0)).r, 1e-4)) as Node<'float'>);
      const still = min(centre, vec3(lampLimit)).toVar();
      const stays = smoothstep(1, 4, lx).oneMinus().toVar();
      const reveal = lx.add(1).toVar();
      const longest = everywhere(u.p.maxBlur.mul(0.5) as Node<'float'>);
      const sum = vec3(0).toVar();
      const kept = float(0).toVar();

      // Every other tap lies along the surface's own motion if it has any, the rest along the fastest one nearby. All taps of one
      // direction are done together: they read the same picture, and no read waits for the one before.
      const own = lx.greaterThan(1).toVar();
      const lanes = [
        { dir: vn, reach: ln, first: 0 },
        { dir: own.select(vx, vn).toVar(), reach: own.select(whole, ln).toVar(), first: 1 },
      ];
      for (const { dir, reach, first } of lanes) {
        const spots = Array.from({ length: Math.ceil((taps - first) / 2) }, (_, k) => {
          const t = n1.add(first + 2 * k).div(taps).sub(0.5).toVar();
          return { at: p.add(dir.mul(t)).clamp(0, 1).toVar() as Node<'vec2'>, dist: reach.mul(t.abs()).toVar(), light: vec3(0).toVar() };
        });

        // A gap between taps wider than what one tap covers turns small lights and posts into stripes: read a
        // smaller picture as soon as the taps are more than about 1 px (half size) or 4 px (quarter) apart.
        If(reach.greaterThan(taps * 4), () => {
          for (const s of spots) s.light.assign(light.quarter.sample(s.at).level(int(0)).rgb);
        }).ElseIf(reach.greaterThan(taps * 1.2), () => {
          for (const s of spots) s.light.assign(light.half.sample(s.at).level(int(0)).rgb);
        }).Else(() => {
          for (const s of spots) s.light.assign(inputs.color.sample(s.at).level(int(0)).rgb.clamp(0, lampLimit));
        });

        const depths = spots.map((s) => inputs.closeness(inputs.texel(s.at)).toVar());
        const smears = speedsAt(spots.map((s) => s.at), halfSmear, (speed) => speed.mul(u.blurScale).mul(0.5) as Node<'float'>);

        // Depth is unfiltered and smaller than the picture: over a few px it would only add dots.
        const trust = smoothstep(2, 7, reach).toVar();
        const blind = trust.oneMinus().toVar();
        spots.forEach(({ dist, light: seen }, k) => {
          const cy = depths[k]!;
          // (zy - zx) / (0.2 * the nearer of the two + 0.05), with z = 1 / closeness.
          const further = cx.sub(cy).div(min(cx, cy).mul(max(cx, cy).mul(0.05).add(0.2))).toVar();
          const inFront = further.oneMinus().clamp(0, 1);
          const behind = further.add(1).clamp(0, 1);
          const covers = min(smears[k]!, longest).sub(dist).add(1).clamp(0, 1); // the tap's surface passed over this pixel (see limit)
          const reveals = reveal.sub(dist).clamp(0, 1); // this pixel's surface moved off the tap
          const taken = inFront.mul(covers).add(behind.mul(reveals)).clamp(0, 1).mul(trust).add(blind).toVar();
          sum.addAssign(seen.mul(taken));
          kept.addAssign(taken);
        });
      }
      // What the taps were refused is filled with the surface itself, and a little of it is always there.
      const filled = float(taps).sub(kept).mul(stays).add(0.02).toVar();
      result.assign(sum.add(still.mul(filled)).div(kept.add(filled)));
    });

    return vec4(result, 1);
  })() as Node<'vec4'>;

  return {
    node,
    dispose: () => passes.dispose(),
  };
}

