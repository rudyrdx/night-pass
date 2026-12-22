/**
 * Static geometry: takes the track's meshes and our own built parts, sorts them
 * along the course and joins neighbours, so that each material costs a handful
 * of draws and whole stretches can still be culled.
 */
import { BufferAttribute, BufferGeometry, Matrix4, Vector3 } from 'three/webgpu';
import type { MeshBuffers, SurfaceSample, Track } from '../core/types';
import { METAL_FORM } from './surfaces';

export type Slot = 'facade' | 'concrete' | 'metal' | 'decal' | 'water';

export interface Piece {
  slot: Slot;
  /** Place along the course, metres: only for sorting. */
  s: number;
  position: Float32Array;
  normal: Float32Array;
  uv: Float32Array;
  index: ArrayLike<number>;
  /** Extra attributes of the slot's material. */
  extra: Record<string, { size: number; data: Float32Array }>;
}

/** Names of the extra attributes each slot must have. */
const NEEDS: Record<Slot, readonly [string, number][]> = {
  facade: [['aSeed', 4]],
  concrete: [['aEdge', 3]],
  metal: [['aTint', 3], ['aSurf', 4]],
  decal: [],
  water: [],
};

/** Greatest diagonal in plan of one joined mesh, metres. */
const SPAN: Record<Slot, number> = { facade: 330, concrete: 300, metal: 420, decal: 700, water: 900 };

export const blankSurface = (): SurfaceSample => ({
  height: 0, normal: [0, 1, 0], kind: 'asphalt', wetness: 0, grip: 1, rollingResistance: 0, roughness: 0, s: 0, d: 0, onRoad: false,
});

/** Which of our materials draws a track mesh; null: the road module's, or nothing. */
export function slotOf(m: MeshBuffers): Slot | null {
  switch (m.material) {
    case 'water':
      return 'water';
    case 'road':
    case 'kerb':
    case 'shoulder':
      return null;
    case 'facade':
      return 'facade';
    case 'marking':
      return 'decal';
    case 'metal':
    case 'guardrail':
    case 'post':
    case 'sign':
      return 'metal';
    default:
      return 'concrete';
  }
}

interface Look {
  tint: [number, number, number];
  /** metalness, roughness, grime, METAL_FORM */
  surf: [number, number, number, number];
}
const COVER: Look = { tint: [0.2, 0.19, 0.18], surf: [0.8, 0.24, 0.45, METAL_FORM.cover] };
const GRATE: Look = { tint: [0.16, 0.155, 0.15], surf: [0.7, 0.35, 0.8, METAL_FORM.grate] };
const RAIL: Look = { tint: [0.5, 0.49, 0.47], surf: [1, 0.14, 0.15, METAL_FORM.plain] };
const JOINT: Look = { tint: [0.15, 0.145, 0.14], surf: [0.7, 0.4, 0.8, METAL_FORM.joint] };
const PLAIN: Look = { tint: [0.42, 0.44, 0.46], surf: [0.6, 0.45, 0.8, METAL_FORM.plain] };

/** What a vertex of the track's metal is made of: its red vertex colour is DECAL_CODE of src/track-city. */
const metalLook = (code: number | undefined): Look =>
  code === undefined ? PLAIN : code < 0.125 ? COVER : code < 0.375 ? GRATE : code < 0.625 ? RAIL : JOINT;

/** Metres added to the track's own lift of 6 mm. */
const DECAL_EXTRA = 0.006;

export function pieceFromTrack(m: MeshBuffers, slot: Slot, track: Track): Piece {
  const n = m.positions.length / 3;
  const c = centre(m.positions);
  const surface = blankSurface();
  track.sampleSurface(c.x, c.z, surface);
  const extra: Piece['extra'] = {};
  if (slot === 'facade') {
    // The track gives seed, share of lit windows and tower flag; the fourth number is the building's height.
    const data = new Float32Array(n * 4);
    const tops = new Map<number, number>();
    for (let k = 0; k < n; k++) {
      const seed = m.colors?.[k * 3] ?? 0.5;
      data.set([seed, m.colors?.[k * 3 + 1] ?? 0.16, m.colors?.[k * 3 + 2] ?? 0], k * 4);
      // Roofs carry plan coordinates in v, walls the height above the foot.
      if (Math.abs(m.normals[k * 3 + 1]!) < 0.5) tops.set(seed, Math.max(tops.get(seed) ?? 0, m.uvs[k * 2 + 1]!));
    }
    for (let k = 0; k < n; k++) data[k * 4 + 3] = tops.get(m.colors?.[k * 3] ?? 0.5) ?? 0;
    extra.aSeed = { size: 4, data };
  } else if (slot === 'concrete') {
    extra.aEdge = { size: 3, data: edges(m, track, surface.s) };
  } else if (slot === 'metal') {
    const tint = new Float32Array(n * 3);
    const surf = new Float32Array(n * 4);
    for (let k = 0; k < n; k++) {
      const look = metalLook(m.colors?.[k * 3]);
      tint.set(look.tint, k * 3);
      surf.set(look.surf, k * 4);
    }
    extra.aTint = { size: 3, data: tint };
    extra.aSurf = { size: 4, data: surf };
  }
  // Everything of ours has u along the course and v up; the lining comes the other way round.
  let uv = m.uvs;
  if (m.material === 'tunnel') {
    uv = new Float32Array(m.uvs.length);
    for (let k = 0; k < uv.length; k += 2) {
      uv[k] = m.uvs[k + 1]!;
      uv[k + 1] = m.uvs[k]!;
    }
  }
  // Paint and metal on the road float a little higher than the track puts them, because their triangles are
  // not the road's. No depth offset: it would also pull a sign's housing in front of its own lit face.
  let position = m.positions;
  if (m.material === 'marking' || (m.material === 'metal' && m.colors)) {
    position = m.positions.slice();
    for (let k = 1; k < position.length; k += 3) position[k]! += DECAL_EXTRA;
  }
  return { slot, s: surface.s, position, normal: m.normals, uv, index: m.indices, extra };
}

/** Height above the road beside it, distance below the wall's top, 1 for the underpass lining. */
function edges(m: MeshBuffers, track: Track, nearS: number): Float32Array {
  const n = m.positions.length / 3;
  const out = new Float32Array(n * 3);
  const surface = blankSurface();
  const s = new Float32Array(n);
  const lining = m.material === 'tunnel' ? 1 : 0;
  let hint = nearS;
  const top = new Map<number, number>();
  for (let k = 0; k < n; k++) {
    track.sampleSurface(m.positions[k * 3]!, m.positions[k * 3 + 2]!, surface, hint);
    hint = surface.s;
    s[k] = surface.s;
    const h = m.positions[k * 3 + 1]! - surface.height;
    out[k * 3] = h;
    out[k * 3 + 2] = lining;
    const bin = Math.floor(surface.s / 4);
    for (let j = -1; j <= 1; j++) top.set(bin + j, Math.max(top.get(bin + j) ?? -Infinity, h));
  }
  for (let k = 0; k < n; k++) out[k * 3 + 1] = Math.max(0, top.get(Math.floor(s[k]! / 4))! - out[k * 3]!);
  return out;
}

function centre(p: Float32Array): Vector3 {
  const lo = new Vector3(Infinity, Infinity, Infinity);
  const hi = lo.clone().negate();
  for (let i = 0; i < p.length; i += 3) {
    lo.set(Math.min(lo.x, p[i]!), Math.min(lo.y, p[i + 1]!), Math.min(lo.z, p[i + 2]!));
    hi.set(Math.max(hi.x, p[i]!), Math.max(hi.y, p[i + 1]!), Math.max(hi.z, p[i + 2]!));
  }
  return lo.add(hi).multiplyScalar(0.5);
}

/** A mesh built by PartBuilder as a piece of the metal slot. */
export function pieceFromGeometry(g: BufferGeometry, s: number): Piece {
  const a = (name: string): Float32Array => g.getAttribute(name).array as Float32Array;
  return {
    slot: 'metal',
    s,
    position: a('position'),
    normal: a('normal'),
    uv: a('uv'),
    index: g.index!.array,
    extra: { aTint: { size: 3, data: a('aTint') }, aSurf: { size: 4, data: a('aSurf') } },
  };
}

/** Concrete boxes, with uv in metres and the edge values the shader wants. */
export class ConcreteBuilder {
  private position: number[] = [];
  private normal: number[] = [];
  private uv: number[] = [];
  private edge: number[] = [];
  private index: number[] = [];
  readonly matrix = new Matrix4();

  /** Centre and size in the local frame. `foot`: height above the road of the local y = 0. */
  box(cx: number, cy: number, cz: number, w: number, h: number, d: number, foot = 0, taper = 1): void {
    const v = new Vector3();
    const n = new Vector3();
    const faces: [number, number, number][] = [[0, 0, 1], [0, 0, -1], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0]];
    for (const [nx, ny, nz] of faces) {
      const u = new Vector3(nz !== 0 ? nz : 0, 0, nx !== 0 ? -nx : 0);
      if (ny !== 0) u.set(1, 0, 0);
      const up = ny !== 0 ? new Vector3(0, 0, -ny) : new Vector3(0, 1, 0);
      const i = this.position.length / 3;
      for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
        const x = (nx + u.x * a + up.x * b) * 0.5;
        const y = (ny + u.y * a + up.y * b) * 0.5;
        const z = (nz + u.z * a + up.z * b) * 0.5;
        const k = y > 0 ? taper : 1;
        v.set(cx + x * w * k, cy + y * h, cz + z * d * k);
        const along = ny !== 0 ? v.x : nx !== 0 ? v.z : v.x;
        this.uv.push(along, ny !== 0 ? v.z : v.y);
        this.edge.push(v.y + foot, Math.max(0, cy + h / 2 - v.y), 0);
        v.applyMatrix4(this.matrix);
        n.set(nx, ny, nz).transformDirection(this.matrix);
        this.position.push(v.x, v.y, v.z);
        this.normal.push(n.x, n.y, n.z);
      }
      this.index.push(i, i + 1, i + 2, i, i + 2, i + 3);
    }
  }

  piece(s: number): Piece | null {
    if (this.index.length === 0) return null;
    return {
      slot: 'concrete',
      s,
      position: new Float32Array(this.position),
      normal: new Float32Array(this.normal),
      uv: new Float32Array(this.uv),
      index: this.index,
      extra: { aEdge: { size: 3, data: new Float32Array(this.edge) } },
    };
  }
}

/** One building as five quads: used for the sky tower and by the demo. */
export function buildingPiece(x: number, y: number, z: number, w: number, h: number, d: number, yaw: number, seed: number, lit: number, tower: number, s: number): Piece {
  const b = new ConcreteBuilder();
  b.matrix.makeRotationY(yaw).setPosition(x, y, z);
  b.box(0, h / 2, 0, w, h, d);
  const p = b.piece(s)!;
  const n = p.position.length / 3;
  const data = new Float32Array(n * 4);
  for (let k = 0; k < n; k++) {
    data.set([seed, lit, tower, h], k * 4);
    p.uv[k * 2]! += 64;
  }
  return { ...p, slot: 'facade', extra: { aSeed: { size: 4, data } } };
}

export interface Joined {
  slot: Slot;
  geometry: BufferGeometry;
  pieces: number;
}

export function join(pieces: readonly Piece[]): Joined[] {
  const out: Joined[] = [];
  for (const slot of Object.keys(NEEDS) as Slot[]) {
    const list = pieces.filter((p) => p.slot === slot && p.index.length > 0).sort((a, b) => a.s - b.s);
    let group: Piece[] = [];
    let box = [Infinity, Infinity, -Infinity, -Infinity];
    const flush = (): void => {
      if (group.length) out.push({ slot, geometry: merge(group, slot), pieces: group.length });
      group = [];
      box = [Infinity, Infinity, -Infinity, -Infinity];
    };
    for (const p of list) {
      const own = plan(p.position);
      const all = [Math.min(box[0]!, own[0]!), Math.min(box[1]!, own[1]!), Math.max(box[2]!, own[2]!), Math.max(box[3]!, own[3]!)];
      if (group.length && Math.hypot(all[2]! - all[0]!, all[3]! - all[1]!) > SPAN[slot]) {
        flush();
        box = own;
      } else box = all;
      group.push(p);
    }
    flush();
  }
  return out;
}

function plan(p: Float32Array): number[] {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) {
    b[0] = Math.min(b[0]!, p[i]!);
    b[1] = Math.min(b[1]!, p[i + 2]!);
    b[2] = Math.max(b[2]!, p[i]!);
    b[3] = Math.max(b[3]!, p[i + 2]!);
  }
  return b;
}

function merge(list: readonly Piece[], slot: Slot): BufferGeometry {
  const nv = list.reduce((n, p) => n + p.position.length / 3, 0);
  const ni = list.reduce((n, p) => n + p.index.length, 0);
  const position = new Float32Array(nv * 3);
  const normal = new Float32Array(nv * 3);
  const uv = new Float32Array(nv * 2);
  const index = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni);
  const extra = NEEDS[slot].map(([name, size]) => ({ name, size, data: new Float32Array(nv * size) }));
  let v = 0;
  let i = 0;
  for (const p of list) {
    position.set(p.position, v * 3);
    normal.set(p.normal, v * 3);
    uv.set(p.uv, v * 2);
    for (const e of extra) e.data.set(p.extra[e.name]!.data, v * e.size);
    for (let k = 0; k < p.index.length; k++) index[i + k] = p.index[k]! + v;
    v += p.position.length / 3;
    i += p.index.length;
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(position, 3));
  g.setAttribute('normal', new BufferAttribute(normal, 3));
  g.setAttribute('uv', new BufferAttribute(uv, 2));
  for (const e of extra) g.setAttribute(e.name, new BufferAttribute(e.data, e.size));
  g.setIndex(new BufferAttribute(index, 1));
  g.computeBoundingSphere();
  return g;
}
