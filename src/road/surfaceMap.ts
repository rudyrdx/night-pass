/**
 * The track's surface colours (R puddle depth, G patch, B polish) as a small
 * texture: one row per metre of road, u across it.
 *
 * Interpolated over triangles, a puddle outline becomes a row of scallops one
 * quad long. The shader reads this map through a B-spline instead, which draws
 * the same samples as a smooth shoreline in the same place.
 */
import { ClampToEdgeWrapping, DataTexture, LinearFilter, RGBAFormat, RepeatWrapping, UnsignedByteType, type Texture } from 'three/webgpu';
import { mix, vec2, vec4 } from 'three/tsl';
import type { MeshBuffers } from '../core/types';
import type { N } from './wetMaterial';

export const MAP_COLUMNS = 32;

export interface SurfaceMap {
  texture: Texture;
  rows: number;
  /** Metres of road covered by the texture's height. */
  span: number;
}

export function buildSurfaceMap(meshes: readonly MeshBuffers[], length: number): SurfaceMap {
  // Vertices grouped into rows across the road.
  const byS = new Map<number, number[]>();
  for (const m of meshes) {
    for (let i = 0; i < m.uvs.length / 2; i++) {
      const s = Math.round(m.uvs[i * 2 + 1]! * 1000) / 1000;
      let r = byS.get(s);
      if (!r) byS.set(s, (r = []));
      r.push(m.uvs[i * 2]!, m.colors![i * 3]!, m.colors![i * 3 + 1]!, m.colors![i * 3 + 2]!);
    }
  }
  const lines = [...byS]
    .sort((a, b) => a[0] - b[0])
    .map(([s, flat]) => {
      const pts: [number, number, number, number][] = [];
      for (let i = 0; i < flat.length; i += 4) pts.push([flat[i]!, flat[i + 1]!, flat[i + 2]!, flat[i + 3]!]);
      pts.sort((a, b) => a[0] - b[0]);
      const out = new Float32Array(MAP_COLUMNS * 3);
      let k = 0;
      for (let c = 0; c < MAP_COLUMNS; c++) {
        const u = (c + 0.5) / MAP_COLUMNS;
        while (k + 2 < pts.length && pts[k + 1]![0] < u) k++;
        const a = pts[k]!;
        const b = pts[Math.min(k + 1, pts.length - 1)]!;
        const t = b[0] > a[0] ? Math.min(1, Math.max(0, (u - a[0]) / (b[0] - a[0]))) : 0;
        for (let q = 0; q < 3; q++) out[c * 3 + q] = a[q + 1]! + (b[q + 1]! - a[q + 1]!) * t;
      }
      return { s, out };
    });
  const rows = Math.min(8192, Math.max(4, Math.round(length)));
  const data = new Uint8Array(MAP_COLUMNS * rows * 4);
  let k = 0;
  for (let r = 0; r < rows; r++) {
    const s = ((r + 0.5) / rows) * length;
    while (k + 2 < lines.length && lines[k + 1]!.s < s) k++;
    const a = lines[k]!;
    const b = lines[Math.min(k + 1, lines.length - 1)]!;
    const t = b.s > a.s ? Math.min(1, Math.max(0, (s - a.s) / (b.s - a.s))) : 0;
    for (let c = 0; c < MAP_COLUMNS; c++) {
      const o = (r * MAP_COLUMNS + c) * 4;
      for (let q = 0; q < 3; q++) {
        const v = a.out[c * 3 + q]! + (b.out[c * 3 + q]! - a.out[c * 3 + q]!) * t;
        data[o + q] = Math.round(Math.min(1, Math.max(0, v)) * 255);
      }
      data[o + 3] = 255;
    }
  }
  const texture = new DataTexture(data, MAP_COLUMNS, rows, RGBAFormat, UnsignedByteType);
  texture.name = 'road surface map';
  texture.wrapS = ClampToEdgeWrapping;
  texture.wrapT = RepeatWrapping;
  texture.minFilter = texture.magFilter = LinearFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return { texture, rows, span: length };
}

/** Cubic B-spline lookup in four bilinear taps. */
export function sampleSurfaceMap(node: N, map: SurfaceMap, u: N, s: N): N {
  const size = vec2(MAP_COLUMNS, map.rows);
  const p = vec2(u, s.div(map.span)).mul(size).sub(0.5).toVar() as N;
  const i = p.floor().toVar();
  const f = p.sub(i).toVar();
  const g = f.oneMinus().toVar();
  const w0 = g.mul(g).mul(g).div(6);
  const w1 = f.mul(f).mul(f.mul(3).sub(6)).add(4).div(6);
  const w3 = f.mul(f).mul(f).div(6);
  const lo = w0.add(w1).toVar();
  const a = i.sub(0.5).add(w1.div(lo)).div(size).toVar();
  const b = i.add(1.5).add(w3.div(lo.oneMinus())).div(size).toVar();
  const tap = (x: N, y: N): N => node.sample(vec2(x, y)).level(0);
  const hi = lo.oneMinus();
  return vec4(mix(mix(tap(a.x, a.y), tap(b.x, a.y), hi.x), mix(tap(a.x, b.y), tap(b.x, b.y), hi.x), hi.y));
}
