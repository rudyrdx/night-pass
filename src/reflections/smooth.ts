/**
 * Two small full-screen steps around the trace. They draw every pixel of a small target but leave at once where
 * there is no road.
 * - `soft`: a quarter-size copy of the last frame, so that a widely spread ray meets an average and not a point.
 * - `smooth`: averages the grain of the trace along the direction wet asphalt smears, upright; makes `streak`,
 *   the mirror image dragged upright, which is what the thin film between the stones shows; and carries all three
 *   a little past the edge of the road, so that reading them at full resolution finds no dark fringe.
 */
import { NoBlending, NodeMaterial, QuadMesh, Vector2, type TextureNode } from 'three/webgpu';
import { Fn, If, float, interleavedGradientNoise, max, outputStruct, screenCoordinate, struct, uniform, uv, vec2, vec4 } from 'three/tsl';
import type { N } from './trace';

const Smoothed = struct({ mirror: 'vec4', smear: 'vec4', streak: 'vec4' }) as N;

const quad = (name: string, node: N): QuadMesh => {
  const material = new NodeMaterial();
  material.name = `Road reflections: ${name}`;
  material.blending = NoBlending;
  material.depthTest = false;
  material.depthWrite = false;
  material.fragmentNode = node;
  const mesh = new QuadMesh(material);
  mesh.name = material.name;
  return mesh;
};

export function createSoft(color: TextureNode, texel: N, limit: N): QuadMesh {
  const read = (x: number, y: number): N => {
    const c = (color as N).sample(uv().add(texel.mul(vec2(x, y)))).level(0).rgb.toConst();
    // Before averaging: a lamp's face would otherwise own every texel it touches.
    return c.mul(limit.div(max(max(c.r, c.g), max(c.b, 1e-3))).min(1));
  };
  return quad('soft copy', vec4(read(-1, -1).add(read(1, -1)).add(read(-1, 1)).add(read(1, 1)).mul(0.25), 1));
}

/** Rows above and below, in texels, and their weight. Each read averages 2 x 2. */
const ROWS: readonly [number, number][] = [[-6.5, 0.3], [-4.5, 0.6], [-2.5, 0.85], [-0.5, 1], [1.5, 0.95], [3.5, 0.7], [5.5, 0.4]];

/** Half length of the streak in texels, and reads along it. The film's slopes (alpha 0.07) tilt the view by about 4 degrees. */
const STREAK_REACH = 20;
const STREAK_READS = 14;

export function createSmooth(mirror: TextureNode, smear: TextureNode, info: TextureNode) {
  const texel = uniform(new Vector2(1, 1));
  const node = (Fn(() => {
    const here = uv();
    const at = (x: number, y: number): N => here.add((texel as N).mul(vec2(x, y)));
    const road = (p: N): N => (info as N).sample(p).level(0).g;
    const sharp = vec4(0).toVar();
    const sharpRoad = vec2(0).toVar();
    const wide = vec4(0).toVar();
    const wideRoad = vec2(0).toVar();
    const drawn = vec4(0).toVar();
    const drawnRoad = vec2(0).toVar();
    const near = max(road(here), max(road(at(0, 6)), road(at(0, -6))));
    If(near.greaterThan(0.01), () => {
      for (const [x, y] of [[-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]] as const) {
        const p = at(x, y).toConst();
        sharp.addAssign((mirror as N).sample(p).level(0));
        sharpRoad.x.addAssign(road(p));
      }
      for (const [y, w] of ROWS) for (const x of [-0.75, 0.75]) {
        const p = at(x, y).toConst();
        wide.addAssign((smear as N).sample(p).level(0).mul(w));
        wideRoad.x.addAssign(road(p).mul(w));
      }
      // Each pixel starts at its own height, so the reads do not show as copies of the image.
      const start = ((interleavedGradientNoise as N)((screenCoordinate as N).xy.floor()) as N).toConst();
      for (let i = 0; i < STREAK_READS; i++) {
        const y = start.add(i).mul(2 / STREAK_READS).sub(1).toConst();
        const p = here.add((texel as N).mul(vec2(0, y.mul(STREAK_REACH)))).toConst();
        const w = float(1).sub(y.mul(y)).max(0).toConst();
        drawn.addAssign((mirror as N).sample(p).level(0).mul(w));
        drawnRoad.x.addAssign(road(p).mul(w));
      }
    });
    return Smoothed(sharp.div(sharpRoad.x.max(0.05)), wide.div(wideRoad.x.max(0.05)), drawn.div(drawnRoad.x.max(0.05)));
  })() as N).toConst() as N;
  return { mesh: quad('smooth', outputStruct(node.get('mirror'), node.get('smear'), node.get('streak'))), texel };
}
