/** Joins the track's many small meshes into a few draws and adds the attributes the shaders need. */
import { BufferAttribute, BufferGeometry, Sphere, Vector3 } from 'three/webgpu';
import type { MeshBuffers, Track, TrackFrame, TrackZone } from '../core/types';

export function blankFrame(): TrackFrame {
  return {
    s: 0,
    position: [0, 0, 0],
    tangent: [0, 0, -1],
    right: [1, 0, 0],
    up: [0, 1, 0],
    halfWidth: 3.6,
    leftLimit: -5,
    rightLimit: 5,
    leftBarrier: 'none',
    rightBarrier: 'none',
    curvature: 0,
    grade: 0,
    bank: 0,
  };
}

/** 0 in the open .. 1 deep in a tunnel; tyres carry water 25 m in. */
export function shelterAt(zones: readonly TrackZone[], s: number): number {
  let best = 0;
  for (const z of zones) {
    if (z.kind === 'bridge') continue;
    const inside = Math.min(s - z.startS, z.endS - s);
    const t = Math.min(1, Math.max(0, (inside - 2) / 23));
    best = Math.max(best, t * t * (3 - 2 * t));
  }
  return best;
}

/** Which uv component runs along the road: the one that spans more metres. */
function alongAxis(m: MeshBuffers): 0 | 1 {
  let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
  for (let i = 0; i < m.uvs.length; i += 2) {
    a0 = Math.min(a0, m.uvs[i]!);
    a1 = Math.max(a1, m.uvs[i]!);
    b0 = Math.min(b0, m.uvs[i + 1]!);
    b1 = Math.max(b1, m.uvs[i + 1]!);
  }
  return a1 - a0 > b1 - b0 ? 0 : 1;
}

export interface MergeResult {
  geometry: BufferGeometry;
  triangles: number;
}

/**
 * `coord` receives (mesh, vertex index, out) and writes the four extra values.
 */
function merge(meshes: readonly MeshBuffers[], name: string, coord: (m: MeshBuffers, i: number, out: Float32Array, o: number) => void): MergeResult {
  let nv = 0;
  let ni = 0;
  for (const m of meshes) {
    nv += m.positions.length / 3;
    ni += m.indices.length;
  }
  const pos = new Float32Array(nv * 3);
  const nor = new Float32Array(nv * 3);
  const extra = new Float32Array(nv * 4);
  const idx = new Uint32Array(ni);
  let v = 0;
  let k = 0;
  for (const m of meshes) {
    pos.set(m.positions, v * 3);
    nor.set(m.normals, v * 3);
    const n = m.positions.length / 3;
    for (let i = 0; i < n; i++) coord(m, i, extra, (v + i) * 4);
    for (let i = 0; i < m.indices.length; i++) idx[k++] = m.indices[i]! + v;
    v += n;
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(pos, 3));
  g.setAttribute('normal', new BufferAttribute(nor, 3));
  g.setAttribute(name, new BufferAttribute(extra, 4));
  g.setIndex(new BufferAttribute(idx, 1));
  g.computeBoundingSphere();
  if (!g.boundingSphere || !Number.isFinite(g.boundingSphere.radius)) g.boundingSphere = new Sphere(new Vector3(), 1e6);
  return { geometry: g, triangles: ni / 3 };
}

/** Split a list into at most `n` runs of neighbours. */
export function groups<T>(list: readonly T[], n: number): T[][] {
  const size = Math.max(1, Math.ceil(list.length / n));
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** `lanes` (lanes at a half width) adds the `roadLanes` attribute that city paint reads. */
export function mergeRoad(meshes: readonly MeshBuffers[], track: Pick<Track, 'frameAt' | 'zones'>, lanes?: (halfWidth: number) => number): MergeResult {
  const f = blankFrame();
  let lastS = NaN;
  let hw = 3.6;
  let shelter = 0;
  const result = merge(meshes, 'roadCoord', (m, i, out, o) => {
    const s = m.uvs[i * 2 + 1]!;
    if (s !== lastS) {
      hw = track.frameAt(s, f).halfWidth;
      shelter = shelterAt(track.zones, s);
      lastS = s;
    }
    out[o] = (m.uvs[i * 2]! * 2 - 1) * hw;
    out[o + 1] = s;
    out[o + 2] = hw;
    out[o + 3] = shelter;
  });
  if (lanes) {
    const coord = result.geometry.getAttribute('roadCoord');
    const n = new Float32Array(coord.count);
    for (let i = 0; i < n.length; i++) n[i] = lanes(coord.getZ(i));
    result.geometry.setAttribute('roadLanes', new BufferAttribute(n, 1));
  }
  return result;
}

export function mergeVerge(meshes: readonly MeshBuffers[], track: Pick<Track, 'zones'>): MergeResult {
  const axis = new Map(meshes.map((m) => [m, alongAxis(m)] as const));
  return merge(meshes, 'vergeCoord', (m, i, out, o) => {
    const a = axis.get(m)!;
    const s = m.uvs[i * 2 + a]!;
    out[o] = s;
    out[o + 1] = m.uvs[i * 2 + 1 - a]!;
    out[o + 2] = m.material === 'kerb' ? 1 : 0;
    out[o + 3] = shelterAt(track.zones, s);
  });
}
