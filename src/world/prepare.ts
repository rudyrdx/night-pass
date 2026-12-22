/**
 * Turns the track's raw chunks into fewer, still cullable, three.js meshes and
 * adds the per-vertex values the world materials need.
 */
import { BufferAttribute, BufferGeometry } from 'three/webgpu';
import type { MeshBuffers, SurfaceSample, Track } from '../core/types';
import { GALVANISED, type Surf } from './geo';

/** The track's W-beam sheet: bottom edge above the road and full height, metres. */
export const RAIL_FOOT = 0.445;
export const RAIL_HEIGHT = 0.32;

export type StaticSlot = 'concrete' | 'tunnel' | 'metal' | 'rock' | 'terrain';

/** Which of our materials draws a track slot. `null`: not ours (road, kerb, shoulder). */
export function slotFor(material: string): StaticSlot | null {
  switch (material) {
    case 'concrete':
      return 'concrete';
    case 'tunnel':
      return 'tunnel';
    case 'guardrail':
    case 'post':
    case 'sign':
      return 'metal';
    case 'rock':
      return 'rock';
    case 'terrain':
      return 'terrain';
    case 'road':
    case 'kerb':
    case 'shoulder':
      return null;
    default:
      return /tunnel/i.test(material) ? 'tunnel' : /rock|cliff/i.test(material) ? 'rock' : 'concrete';
  }
}

/** Zinc: the measured albedo and roughness of the galvanised_steel set. Metal at a full 1 goes black wherever no lamp is mirrored; an old rail is half covered in dull oxide, which throws the headlights back. */
const RAIL_SHEET: Surf = { ...GALVANISED, tint: [0.541, 0.551, 0.564], metal: 0.45, rough: 0.5, grime: 0.85 };
const RAIL_POST: Surf = { ...GALVANISED, tint: [0.19, 0.195, 0.19], metal: 0.4, rough: 0.6, grime: 1 };

export interface StaticGroup {
  slot: StaticSlot;
  geometry: BufferGeometry;
  /** How many track chunks went into it. */
  chunks: number;
}

export const blankSurface = (): SurfaceSample => ({
  height: 0,
  normal: [0, 1, 0],
  kind: 'asphalt',
  wetness: 0,
  grip: 1,
  rollingResistance: 0,
  roughness: 0,
  s: 0,
  d: 0,
  onRoad: false,
});

/** Position of a chunk along the course, from the number at the end of its name. */
const chunkIndex = (m: MeshBuffers): number => Number(/(\d+)$/.exec(m.name)?.[1] ?? 0);

/**
 * Joins neighbouring chunks of one slot until a group spans about `span`
 * metres. Sorted by place along the course first, so neighbours in the list
 * are neighbours in the world.
 */
export function groupStatics(meshes: readonly MeshBuffers[], track: Track, span: Record<StaticSlot, number>): StaticGroup[] {
  const bySlot = new Map<StaticSlot, MeshBuffers[]>();
  for (const m of meshes) {
    const slot = slotFor(m.material);
    if (!slot || m.indices.length === 0) continue;
    const list = bySlot.get(slot);
    if (list) list.push(m);
    else bySlot.set(slot, [m]);
  }
  const out: StaticGroup[] = [];
  for (const [slot, list] of bySlot) {
    list.sort((a, b) => chunkIndex(a) - chunkIndex(b));
    let group: MeshBuffers[] = [];
    let box = emptyBox();
    const flush = (): void => {
      if (group.length) out.push({ slot, geometry: merge(group, slot, track), chunks: group.length });
      group = [];
      box = emptyBox();
    };
    for (const m of list) {
      const grown = growBox(box, m.positions);
      const size = Math.hypot(grown[3] - grown[0], grown[5] - grown[2]);
      if (group.length && size > span[slot]) {
        flush();
        box = growBox(emptyBox(), m.positions);
      } else box = grown;
      group.push(m);
    }
    flush();
  }
  return out;
}

type Box = [number, number, number, number, number, number];
const emptyBox = (): Box => [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
function growBox(b: Box, p: Float32Array): Box {
  const o: Box = [...b];
  for (let i = 0; i < p.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = p[i + k]!;
      if (v < o[k]!) o[k] = v;
      if (v > o[k + 3]!) o[k + 3] = v;
    }
  }
  return o;
}

function merge(list: MeshBuffers[], slot: StaticSlot, track: Track): BufferGeometry {
  let nv = 0;
  let ni = 0;
  for (const m of list) {
    nv += m.positions.length / 3;
    ni += m.indices.length;
  }
  const position = new Float32Array(nv * 3);
  const normal = new Float32Array(nv * 3);
  const uv = new Float32Array(nv * 2);
  const index = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni);
  let v = 0;
  let i = 0;
  for (const m of list) {
    position.set(m.positions, v * 3);
    normal.set(m.normals, v * 3);
    uv.set(m.uvs, v * 2);
    // Everything of ours has u along the course and v up; the lining comes the other way round.
    if (slot === 'tunnel') {
      for (let k = 0; k < m.uvs.length; k += 2) {
        uv[v * 2 + k] = m.uvs[k + 1]!;
        uv[v * 2 + k + 1] = m.uvs[k]!;
      }
    }
    for (let k = 0; k < m.indices.length; k++) index[i + k] = m.indices[k]! + v;
    if (m.material === 'post') tiltPosts(position.subarray(v * 3, v * 3 + m.positions.length), m.uvs, m.positions.length / 3);
    v += m.positions.length / 3;
    i += m.indices.length;
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(position, 3));
  g.setAttribute('normal', new BufferAttribute(normal, 3));
  if (slot !== 'terrain') g.setAttribute('uv', new BufferAttribute(uv, 2));
  g.setIndex(new BufferAttribute(index, 1));
  if (slot === 'concrete' || slot === 'tunnel') g.setAttribute('aEdge', new BufferAttribute(edges(position, slot, track), 2));
  if (slot === 'metal') {
    const tint = new Float32Array(nv * 3);
    const surf = new Float32Array(nv * 4);
    let k = 0;
    for (const m of list) {
      const rail = m.material === 'guardrail';
      const end = k + m.positions.length / 3;
      for (; k < end; k++) {
        tint.set(rail ? RAIL_SHEET.tint : RAIL_POST.tint, k * 3);
        const what = rail ? RAIL_SHEET : RAIL_POST;
        surf.set([what.metal, what.rough, what.grime, rail ? 1 : 0], k * 4);
        if (rail) uv[k * 2 + 1]! -= RAIL_FOOT;
      }
    }
    g.setAttribute('aTint', new BufferAttribute(tint, 3));
    g.setAttribute('aSurf', new BufferAttribute(surf, 4));
  }
  g.computeBoundingSphere();
  return g;
}

/** The track writes one rail post as 20 vertices, uv.y = height above the ground. Lean each a little, up to 1.5 degrees. */
function tiltPosts(position: Float32Array, uvs: Float32Array, n: number): void {
  const PER_POST = 20;
  if (n % PER_POST !== 0) return;
  for (let k = 0; k < n; k++) {
    const post = Math.floor(k / PER_POST) * PER_POST * 3;
    const a = Math.sin(position[post]! * 12.9898 + position[post + 2]! * 78.233) * 43758.5453;
    const angle = (a - Math.floor(a)) * Math.PI * 2;
    const lean = 0.026 * (((a * 7.13) % 1) + 1) * 0.5 * Math.max(0, uvs[k * 2 + 1]!);
    // The foot is the reference; only what stands above the ground moves.
    position[k * 3]! += Math.cos(angle) * lean;
    position[k * 3 + 2]! += Math.sin(angle) * lean;
  }
}

/**
 * concrete: [height above the road beside it, distance below the wall's top]
 * tunnel:   [height above the road, metres inside from the nearest mouth]
 */
function edges(position: Float32Array, slot: StaticSlot, track: Track): Float32Array {
  const n = position.length / 3;
  const out = new Float32Array(n * 2);
  const surface = blankSurface();
  const s = new Float32Array(n);
  let hint: number | undefined;
  for (let k = 0; k < n; k++) {
    track.sampleSurface(position[k * 3]!, position[k * 3 + 2]!, surface, hint);
    hint = surface.s;
    s[k] = surface.s;
    out[k * 2] = position[k * 3 + 1]! - surface.height;
  }
  if (slot === 'tunnel') {
    for (let k = 0; k < n; k++) {
      let best = 1e3;
      for (const z of track.zones) best = Math.min(best, Math.abs(s[k]! - z.startS), Math.abs(s[k]! - z.endS));
      out[k * 2 + 1] = best;
    }
    return out;
  }
  // Top of the wall per 4 m stretch and side; taking the neighbours in keeps it smooth.
  const top = new Map<number, number>();
  const key = (k: number, step: number): number => Math.floor(s[k]! / 4) + step;
  for (let k = 0; k < n; k++) {
    for (let j = -1; j <= 1; j++) top.set(key(k, j), Math.max(top.get(key(k, j)) ?? -Infinity, out[k * 2]!));
  }
  for (let k = 0; k < n; k++) out[k * 2 + 1] = Math.max(0, top.get(key(k, 0))! - out[k * 2]!);
  return out;
}
