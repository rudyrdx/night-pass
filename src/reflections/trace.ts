/**
 * The trace: runs only where the road is, because it draws the road's own meshes into a small target.
 * That gives the exact position and slope of the surface this frame, needs no mask from the renderer, and
 * leaves no dark outlines where a post or a wiper stands in front of the road.
 *
 * What the rays meet is the PREVIOUS frame: its depth and its finished, anti-aliased colour. The world stands
 * still, so a point found there is where it is now; only things that move by themselves lag one frame.
 *
 * Three.js has an SSRNode. It works on every pixel of the screen, needs a buffer of normals the renderer does
 * not have, blurs equally in all directions (wet asphalt smears upright), and gives up at the sky. The one
 * thing taken over from it is how it picks directions from the lobe (Dupuy & Benyoub 2023).
 *
 * Outputs: [0] mirror and [1] smear, both rgb x certainty and certainty; [2] distance to the hit, 1 where road.
 */
import { Matrix4, NoBlending, NodeMaterial, Vector2, type TextureNode } from 'three/webgpu';
import {
  Break, Fn, If, Loop, cos, float, interleavedGradientNoise, ivec2, max, min, mix, normalView, outputStruct, positionView, screenCoordinate, sin,
  smoothstep, struct, uniform, vec2, vec3, vec4,
} from 'three/tsl';
import type { LevelSettings } from './settings';

// TSL's published types do not follow values through long chains; the shader compiler checks these nodes.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type N = any;

export const traceUniforms = () => ({
  /** From this frame's camera space to the last one's, and the projection's scale then. */
  lastFromNow: uniform(new Matrix4()),
  lastProjection: uniform(new Vector2(1, 1)),
  depthSize: uniform(new Vector2(1, 1)),
  /** 1 / distance = depth * x + y (reversed depth buffer). */
  inverseDistance: uniform(new Vector2(1, 0)),
  frame: uniform(0),
  /** 0 when there is nothing to average with. */
  history: uniform(0),
  smearAlpha: uniform(0.2),
  limit: uniform(300),
  thickness: uniform(1),
});
export type TraceUniforms = ReturnType<typeof traceUniforms>;

export interface TraceInputs {
  /** Last frame: finished colour, a small blurred copy of it, and depth. */
  color: TextureNode;
  soft: TextureNode;
  depth: TextureNode;
  /** This pass's own outputs one frame ago. */
  lastMirror: TextureNode;
  lastSmear: TextureNode;
  lastInfo: TextureNode;
}

const Traced = struct({ mirror: 'vec4', smear: 'vec4', info: 'vec4' }) as N;
const GOLDEN = 0.61803399;
/** Farther than this, "nothing was hit" and "something was hit" look alike. */
const FAR = 400;

const toUv = (ndc: N): N => vec2(ndc.x.mul(0.5).add(0.5), ndc.y.mul(-0.5).add(0.5));

export function createTraceMaterial(level: LevelSettings, inputs: TraceInputs, uniforms: TraceUniforms): NodeMaterial {
  const U = uniforms as Record<keyof TraceUniforms, N>;
  const depth = inputs.depth as N;

  const inverseAt = (at: N): N =>
    depth.load(ivec2(at.mul(U.depthSize).clamp(vec2(0), U.depthSize.sub(1)))).r.mul(U.inverseDistance.x).add(U.inverseDistance.y);
  const lastUvOf = (p: N): N => {
    const q = U.lastFromNow.mul(vec4(p, 1)).xyz.toConst();
    return toUv(q.xy.mul(U.lastProjection).div(q.z.negate().max(0.05)));
  };
  const inside = (at: N): N => at.greaterThan(vec2(0)).all().and(at.lessThan(vec2(1)).all());

  /**
   * Walks from `origin` along `dir` (camera space) in equal steps ACROSS THE PICTURE, all the way to infinity.
   * With s the share of that path, distance is w0 / (1 - s): exact, and both ends are known without a length limit.
   */
  const march = (origin: N, dir: N, steps: number, halvings: number, offset: N) => {
    const c = U.lastFromNow.mul(vec4(origin, 1)).xyz.toConst();
    const d = U.lastFromNow.mul(vec4(dir, 0)).xyz.toConst();
    const w0 = c.z.negate().max(0.1).toConst();
    const dw = d.z.negate().toConst();
    const start = toUv(c.xy.mul(U.lastProjection).div(w0)).toConst();
    const path = toUv(d.xy.mul(U.lastProjection).div(dw.max(0.02))).sub(start).toConst();
    // Stop at the edge of the picture.
    const room = path.greaterThan(vec2(0)).select(vec2(1).sub(start), start).max(0).div(path.abs().max(1e-5)).toConst();
    const sEnd = min(min(room.x, room.y), 1).toConst();
    // The first few pixels are the road itself, seen at a coarser grain than the ray.
    const sBegin = float(2.5).div(path.mul(U.depthSize).length().max(1)).toConst();
    const ds = sEnd.sub(sBegin).div(steps).toConst();

    const hit = float(0).toVar();
    const s = float(0).toVar();
    const isSolid = (at: N, before: N): N => {
      const scene = inverseAt(start.add(path.mul(at))).toConst();
      const ray = float(1).sub(at).div(w0);
      // Behind what is seen there, but not so far behind that the ray passed at its back (pillars, posts, cabin).
      return scene.greaterThan(ray.mul(1.015)).and(scene.mul(before.mul(0.94).sub(U.thickness)).lessThan(1));
    };
    const seen = vec4(0).toVar(); // uv, distance along the ray, certainty

    If(dw.greaterThan(0.02).and(ds.greaterThan(0)).and(inside(start)), () => {
      Loop(steps, ({ i }: N) => {
        const at = sBegin.add(ds.mul(float(i).add(offset))).toConst();
        If(isSolid(at, w0.div(float(1).sub(at.sub(ds)).max(1e-3))), () => {
          hit.assign(1);
          s.assign(at);
          Break();
        });
      });
      If(hit.greaterThan(0.5), () => {
        const front = s.sub(ds).max(0).toVar();
        const before = w0.div(float(1).sub(front).max(1e-3)).toConst();
        for (let k = 0; k < halvings; k++) {
          const middle = front.add(s).mul(0.5).toConst();
          const solid = isSolid(middle, before).toConst();
          s.assign(solid.select(middle, s));
          front.assign(solid.select(front, middle));
        }
        const at = start.add(path.mul(s)).toConst();
        const w = w0.div(float(1).sub(s).max(1e-3)).toConst();
        seen.assign(vec4(at, w.sub(w0).div(dw).min(FAR), 1));
      }).Else(() => {
        // Nothing in the way. If the ray's last point in the picture is open to the distance, that is what it
        // sees: sky, skyline, the far end of the street. If something near covers it, nobody knows.
        const last = w0.div(float(1).sub(sEnd.sub(ds.mul(0.5))).max(1e-3));
        const end = start.add(path.mul(sEnd)).toConst();
        const open = sEnd.greaterThan(0.999).and(inverseAt(end).mul(last.mul(0.94).sub(U.thickness)).lessThan(1));
        seen.assign(vec4(end, FAR, open.select(1, 0)));
      });
      // Certainty fades towards the edges of the picture, so nothing switches on or off there.
      const edge = min(seen.xy, vec2(1).sub(seen.xy)).toConst();
      seen.w.mulAssign(smoothstep(0, 0.07, edge.x).mul(smoothstep(0, 0.1, edge.y)));
    });
    return { uv: seen.xy, distance: seen.z, certainty: seen.w };
  };

  const limited = (c: N): N => c.mul(U.limit.div(max(max(c.r, c.g), max(c.b, 1e-3))).min(1));

  const traced = Fn(() => {
    const mirror = vec4(0).toVar();
    const smear = vec4(0).toVar();
    const info = vec2(0).toVar();
    const p = (positionView as N).toConst();
    const view = p.normalize().toConst();
    const up = (normalView as N).normalize().toConst();

    // The dashboard and the pillars cover a third of the road. Skip what they hid last frame and the frame before
    // has no use for: all five points must be covered, so a passing wiper does not count.
    const here = lastUvOf(p).toConst();
    const reach = vec2(14).div(U.depthSize);
    const covered = inverseAt(here).greaterThan(0.45).toVar();
    // The four others are only read where the first says so, which is nowhere on the open road.
    If(covered, () => {
      for (const at of [here.add(vec2(reach.x, 0)), here.sub(vec2(reach.x, 0)), here.add(vec2(0, reach.y)), here.sub(vec2(0, reach.y))]) {
        covered.assign(covered.and(inverseAt(at).greaterThan(0.45)));
      }
    });

    If(covered.not(), () => {
      const pixel = screenCoordinate.xy.floor();
      const noise = (interleavedGradientNoise as N)(pixel.add(U.frame.mod(64).mul(5.588238))).toConst() as N;
      const noise2 = (interleavedGradientNoise as N)(pixel.yx.add(vec2(37, 17)).add(U.frame.mod(64).mul(5.588238))).toConst() as N;

      // --- what still water shows
      const image = march(p, view.reflect(up), level.mirrorSteps, level.mirrorHalvings, noise);
      mirror.assign(vec4(limited((inputs.color as N).sample(image.uv).level(0).rgb), 1).mul(image.certainty));
      const mirrorDistance = (mix as N)(30, image.distance, image.certainty).toConst();

      // --- what damp asphalt shows: rays spread over its lobe, seen in the plane of the line of sight
      const nv = up.dot(view).negate().clamp(0.01, 1).toConst();
      const forward = view.add(up.mul(nv)).normalize().toConst(); // along the road, away from the eye
      const side = forward.cross(up).toConst();
      const a = U.smearAlpha;
      const toEye = vec3(float(1).sub(nv.mul(nv)).max(0).sqrt().negate(), 0, nv).toConst(); // (forward, side, up)
      const stretched = (vec3 as N)(toEye.x.mul(a), 0, toEye.z).normalize().toConst();
      const weights = float(0).toVar();
      const distances = float(0).toVar();
      for (let k = 0; k < level.smearRays; k++) {
        const turn = noise2.add(k * GOLDEN).fract().mul(Math.PI * 2).toConst();
        const share = noise.add(k).div(level.smearRays).toConst();
        const z = float(1).sub(share).mul(stretched.z.add(1)).sub(stretched.z).toConst();
        const r = float(1).sub(z.mul(z)).max(0).sqrt().toConst();
        const h = (vec3 as N)(r.mul(cos(turn)), r.mul(sin(turn)), z).add(stretched).toConst();
        const m = (vec3 as N)(h.x.mul(a), h.y.mul(a), h.z.max(0)).normalize().toConst();
        const out = m.mul(toEye.dot(m).mul(2)).sub(toEye).toConst();
        // Directions that end up in the ground were blocked by the next stone; low ones partly.
        const weight = out.z.max(0).div(out.z.max(0).add(a.mul(0.5))).toConst();
        const dir = forward.mul(out.x).add(side.mul(out.y)).add(up.mul(out.z.max(0.004))).normalize().toConst();
        const ray = march(p, dir, level.smearSteps, 1, noise.add(k * GOLDEN).fract());
        smear.addAssign(vec4(limited((inputs.soft as N).sample(ray.uv).level(0).rgb), 1).mul(ray.certainty.mul(weight)));
        distances.addAssign((mix as N)(30, ray.distance, ray.certainty).mul(weight));
        weights.addAssign(weight);
      }
      smear.divAssign(weights.max(1e-3));
      const smearDistance = distances.div(weights.max(1e-3)).toConst();

      // --- running average. A reflection moves over the road like the thing itself would, seen through the
      // surface: as deep below it as the ray was long.
      const mean = (lastTexture: TextureNode, now: N, distance: N, blend: number): N => {
        const from = lastUvOf(p.add(view.mul(distance))).toConst();
        const road = (inputs.lastInfo as N).sample(from).level(0).g.toConst();
        const known = inside(from).and(road.greaterThan(0.6)).select(U.history, 0);
        const old = (lastTexture as N).sample(from).level(0).div(road.max(0.6));
        return mix(now, old, known.mul(1 - blend));
      };
      mirror.assign(mean(inputs.lastMirror, mirror, mirrorDistance, level.mirrorBlend));
      smear.assign(mean(inputs.lastSmear, smear, smearDistance, level.smearBlend));
      info.assign(vec2(mirrorDistance, 1));
    });
    return Traced(mirror, smear, vec4(info, 0, 1));
  })().toConst() as N;

  const material = new NodeMaterial();
  material.name = 'Road reflections: trace';
  material.blending = NoBlending;
  material.fragmentNode = outputStruct(traced.get('mirror'), traced.get('smear'), traced.get('info')) as N;
  return material;
}
