import type { Node } from 'three/webgpu';
import { Fn, If, float, hash, int, ivec2, length, max, min, screenCoordinate, smoothstep, uv, vec2, vec3, vec4 } from 'three/tsl';
import type { EffectInputs } from '../render/api';
import type { LightNodes } from './light';
import type { PostUniforms } from './uniforms';
import { everywhere } from './passes';
import { TILES_X, TILES_Y, motionLengths } from './tiles';

/**
 * Motion blur along the fastest motion nearby (after McGuire 2012 / Guertin 2014).
 *
 * The direction comes from a 48x27 picture of the largest motion around each tile, so a bright
 * lamp smears over the still sky next to it. Every tap asks who is in front: the road moving
 * behind a still pillar never bleeds onto the pillar, and the pillar never darkens the road.
 * On a still surface a refused tap counts as the surface itself, which keeps the amount of light
 * right; on a moving one it is left out, or a sharp copy of the wall would shine through its own smear.
 */
export function createMotionStage(inputs: EffectInputs, light: LightNodes, u: PostUniforms, taps: number): Node<'vec4'> {
  const tiles = vec2(TILES_X, TILES_Y);
  const { pxLength, halfSmear, speedsAt } = motionLengths(inputs, u);

  return Fn(() => {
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
    const vn = limit(light.fastest.load(ivec2(tileUv.mul(tiles)) as Node<'ivec2'>).xy as Node<'vec2'>).toVar();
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
}
