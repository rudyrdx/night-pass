/**
 * Repair patches as a small lookup table: one texel per PATCH_CELL metres of
 * road holding the nearest patch as (s0, s1, d0, d1).
 *
 * The track marks patches in its vertex colours, one value per vertex, which
 * drawn directly would give saw-tooth edges a metre wide. Reading the outlines
 * back out of the mesh once at load gives the shader straight, sharp seams that
 * still sit where the car feels them.
 *
 * Row 0: patches of the track. Row 1: the saw-cuts of timing loops, or small
 * invented cut-outs on courses that carry no surface colours.
 */
import { DataTexture, FloatType, NearestFilter, RGBAFormat, type Texture } from 'three/webgpu';
import type { MeshBuffers } from '../core/types';
import { mulberry } from './textures';

export const PATCH_CELL = 12;

export interface PatchBox {
  s0: number;
  s1: number;
  d0: number;
  d1: number;
}

export function patchesFromMeshes(meshes: readonly MeshBuffers[], halfWidthAt: (s: number) => number): PatchBox[] {
  /** Per row of vertices: extent of the marked vertices. */
  const rows = new Map<number, [number, number]>();
  let across = 0;
  for (const m of meshes) {
    if (!m.colors) continue;
    for (let i = 0; i < m.colors.length / 3; i++) {
      if (m.uvs[i * 2 + 1] === m.uvs[1]) across++;
      if (m.colors[i * 3 + 1]! < 0.5) continue;
      const s = Math.round(m.uvs[i * 2 + 1]! * 100) / 100;
      const d = (m.uvs[i * 2]! * 2 - 1) * halfWidthAt(s);
      const r = rows.get(s);
      if (r) {
        r[0] = Math.min(r[0], d);
        r[1] = Math.max(r[1], d);
      } else rows.set(s, [d, d]);
    }
  }
  const half = across > 0 ? 0.2 : 0;
  const out: PatchBox[] = [];
  for (const [s, [a, b]] of [...rows].sort((p, q) => p[0] - q[0])) {
    const last = out[out.length - 1];
    if (last && s - last.s1 < 3.5 && a < last.d1 && b > last.d0) {
      last.s1 = s;
      last.d0 = Math.min(last.d0, a);
      last.d1 = Math.max(last.d1, b);
    } else out.push({ s0: s, s1: s, d0: a, d1: b });
  }
  for (const p of out) {
    p.s0 -= 0.6;
    p.s1 += 0.6;
    p.d0 -= half;
    p.d1 += half;
  }
  return out;
}

/** Stand-in for tracks that mark no patches: a lane's width relaid now and then. */
export function inventPatches(length: number, halfWidth: number, seed: number): PatchBox[] {
  const rnd = mulberry(seed);
  const out: PatchBox[] = [];
  for (let s = 14 + rnd() * 20; s < length - 20; s += 28 + rnd() * 90) {
    const len = 2.5 + 16 * rnd() * rnd();
    const side = rnd() < 0.5 ? -1 : 1;
    const a = side * (0.15 + rnd());
    const b = a + side * (1 + rnd() * (halfWidth - 1.6));
    out.push({ s0: s, s1: s + len, d0: Math.min(a, b), d1: Math.max(a, b) });
    s += len;
  }
  return out;
}

/** Service cut-outs: under a metre wide, anywhere on the road. */
export function inventCutouts(length: number, halfWidth: number, seed: number): PatchBox[] {
  const rnd = mulberry(seed);
  const out: PatchBox[] = [];
  for (let s = 9 + rnd() * 20; s < length - 10; s += 15 + rnd() * 60) {
    const l = 0.5 + rnd() * 1.6;
    const w = 0.4 + rnd() * 0.7;
    const d = (rnd() * 2 - 1) * (halfWidth - 1);
    out.push({ s0: s, s1: s + l, d0: d - w / 2, d1: d + w / 2 });
  }
  return out;
}

export function buildPatchTable(length: number, ...lists: PatchBox[][]): Texture {
  const w = Math.max(1, Math.ceil(length / PATCH_CELL) + 1);
  const data = new Float32Array(w * lists.length * 4);
  lists.forEach((list, row) => {
    for (let c = 0; c < w; c++) {
      const mid = (c + 0.5) * PATCH_CELL;
      let best: PatchBox = { s0: 1e6, s1: 1e6 + 1, d0: 0, d1: 1 };
      let near = Infinity;
      for (const p of list) {
        const dist = Math.max(p.s0 - mid, mid - p.s1, 0);
        if (dist < near) {
          near = dist;
          best = p;
        }
      }
      data.set([best.s0, best.s1, best.d0, best.d1], (row * w + c) * 4);
    }
  });
  const t = new DataTexture(data, w, lists.length, RGBAFormat, FloatType);
  t.name = 'road patches';
  t.minFilter = t.magFilter = NearestFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}
