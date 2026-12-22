/**
 * What the headlights find beside the road.
 *
 * Wet asphalt throws the light of the beam away from the camera; rough, matt,
 * upright things throw it back. On an unlit road the verge is therefore
 * brighter than the road. This file plants it: a rough strip of grass and weeds
 * along both edges, scrub and trunks behind the rails, growth on the ledges of
 * rock faces and over the tops of walls, leaves and stones at their feet.
 *
 * Everything goes into one mesh per stretch of road, all with the "card"
 * material: one draw each, culled by stretch. Nothing here is solid: the car
 * can only reach the grass, never what stands behind a barrier.
 */
import { BufferAttribute, BufferGeometry, IcosahedronGeometry, Matrix4, Quaternion, Vector3 } from 'three/webgpu';
import type { MeshBuffers, SurfaceSample, Track, TrackFrame, TrackGeometry, Vec3 } from '../core/types';
import { cardAspect, cardCell, type CardShape } from './cards';
import { blankFrame } from './lamps';
import { rng } from './noise';
import { blankSurface } from './prepare';

/** Length of one mesh along the road, metres (the last one takes what is left over). */
const STRETCH = 166;

type Side = -1 | 1;
type Rgb = readonly [number, number, number];

/** Ground height from the track's own triangles, looked up in plan. */
class Ground {
  private static readonly CELL = 4;
  private readonly cells = new Map<number, number[]>();
  private readonly tri: number[] = [];

  constructor(meshes: readonly MeshBuffers[]) {
    for (const m of meshes) {
      if (m.material !== 'terrain') continue;
      const { positions: p, indices } = m;
      for (let i = 0; i < indices.length; i += 3) {
        const a = indices[i]! * 3;
        const b = indices[i + 1]! * 3;
        const c = indices[i + 2]! * 3;
        const area = (p[b]! - p[a]!) * (p[c + 2]! - p[a + 2]!) - (p[c]! - p[a]!) * (p[b + 2]! - p[a + 2]!);
        if (Math.abs(area) < 1e-4) continue; // the upright pieces that close a step
        const t = this.tri.length;
        this.tri.push(p[a]!, p[a + 1]!, p[a + 2]!, p[b]!, p[b + 1]!, p[b + 2]!, p[c]!, p[c + 1]!, p[c + 2]!);
        const x0 = Math.floor(Math.min(p[a]!, p[b]!, p[c]!) / Ground.CELL);
        const x1 = Math.floor(Math.max(p[a]!, p[b]!, p[c]!) / Ground.CELL);
        const z0 = Math.floor(Math.min(p[a + 2]!, p[b + 2]!, p[c + 2]!) / Ground.CELL);
        const z1 = Math.floor(Math.max(p[a + 2]!, p[b + 2]!, p[c + 2]!) / Ground.CELL);
        for (let x = x0; x <= x1; x++) {
          for (let z = z0; z <= z1; z++) {
            const k = (x + 4096) * 8192 + z + 4096;
            const list = this.cells.get(k);
            if (list) list.push(t);
            else this.cells.set(k, [t]);
          }
        }
      }
    }
  }

  /** Height at (x, z), the surface nearest to `near` where there are several; null where there is no ground. */
  at(x: number, z: number, near: number): number | null {
    const list = this.cells.get((Math.floor(x / Ground.CELL) + 4096) * 8192 + Math.floor(z / Ground.CELL) + 4096);
    if (!list) return null;
    const { tri } = this;
    let best: number | null = null;
    for (const t of list) {
      const ax = tri[t]!, az = tri[t + 2]!;
      const ux = tri[t + 3]! - ax, uz = tri[t + 5]! - az;
      const vx = tri[t + 6]! - ax, vz = tri[t + 8]! - az;
      const px = x - ax, pz = z - az;
      const det = ux * vz - vx * uz;
      const u = (px * vz - vx * pz) / det;
      const v = (ux * pz - px * uz) / det;
      if (u < -0.001 || v < -0.001 || u + v > 1.001) continue;
      const y = tri[t + 1]! + u * (tri[t + 4]! - tri[t + 1]!) + v * (tri[t + 7]! - tri[t + 1]!);
      if (best === null || Math.abs(y - near) < Math.abs(best - near)) best = y;
    }
    return best;
  }
}

/** Collects cards, trunks and stones with the attributes of the card material. */
class Plants {
  private readonly pos: number[] = [];
  private readonly nor: number[] = [];
  private readonly uv: number[] = [];
  private readonly cell: number[] = [];
  private readonly tone: number[] = [];
  private readonly idx: number[] = [];

  get empty(): boolean {
    return this.idx.length === 0;
  }

  private vertex(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number, cell: readonly number[], tone: Rgb, solid: number): void {
    this.pos.push(x, y, z);
    this.nor.push(nx, ny, nz);
    this.uv.push(u, v);
    this.cell.push(cell[0]!, cell[1]!, cell[2]!, cell[3]!);
    this.tone.push(tone[0], tone[1], tone[2], solid);
  }

  /**
   * One upright card with its foot at (x, y, z). `yaw` 0 faces +Z. `lean` tips the top
   * forward along the card's own facing, `slope` shears it sideways to follow the ground.
   */
  card(shape: CardShape, x: number, y: number, z: number, yaw: number, w: number, h: number, tone: Rgb, lean = 0, slope = 0, flip = false): void {
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    const cell = cardCell(shape);
    const i = this.pos.length / 3;
    const tx = s * lean * h;
    const tz = c * lean * h;
    for (const [a, b] of [[-0.5, 0], [0.5, 0], [0.5, 1], [-0.5, 1]] as const) {
      this.vertex(x + c * a * w + tx * b, y + b * h + a * w * slope, z - s * a * w + tz * b, s, 0, c, flip ? 0.5 - a : 0.5 + a, b, cell, tone, 0);
    }
    this.idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }

  /** Two cards through one foot. */
  cross(shape: CardShape, x: number, y: number, z: number, yaw: number, h: number, tone: Rgb, wide = 1): void {
    const w = h * cardAspect(shape) * wide;
    this.card(shape, x, y, z, yaw, w, h, tone);
    this.card(shape, x, y, z, yaw + 1.35, w * 0.9, h * 0.94, tone, 0, 0, true);
  }

  /** A card whose left edge middle sits at `from` and that points along `dir`; used for dead branches. */
  branch(from: Vector3, dir: Vector3, long: number, tone: Rgb): void {
    const cell = cardCell('branch');
    const high = long * (256 / 384);
    const up = new Vector3(0, 1, 0).addScaledVector(dir, -dir.y).normalize().multiplyScalar(high);
    const n = new Vector3().crossVectors(dir, up).normalize();
    const i = this.pos.length / 3;
    for (const [a, b] of [[0, 0], [1, 0], [1, 1], [0, 1]] as const) {
      const p = from.clone().addScaledVector(dir, a * long).addScaledVector(up, b - 0.5);
      this.vertex(p.x, p.y, p.z, n.x, n.y, n.z, a, b, cell, tone, 0);
    }
    this.idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }

  /** Tapered, slightly crooked trunk of six sides. Returns the points of its axis. */
  trunk(shape: CardShape, x: number, y: number, z: number, radius: number, h: number, lean: Vector3, tone: Rgb, r: () => number): Vector3[] {
    const SIDES = 6;
    const cell = cardCell(shape);
    const rings = [0, 0.09, 0.4, 0.72, 1];
    const axis: Vector3[] = [];
    const start = this.pos.length / 3;
    const turn = r() * 6.28;
    rings.forEach((t, k) => {
      const p = new Vector3(x + lean.x * t * h + (k > 1 ? (r() - 0.5) * 0.14 : 0), y - 0.25 + t * h, z + lean.z * t * h + (k > 1 ? (r() - 0.5) * 0.14 : 0));
      axis.push(p);
      // Flared at the root.
      const rad = radius * (k === 0 ? 1.45 : 1.05 - 0.72 * t);
      for (let i = 0; i <= SIDES; i++) {
        const a = turn + (i / SIDES) * Math.PI * 2;
        const c = Math.cos(a);
        const s = Math.sin(a);
        // The bark covers half a turn and runs back again: no seam.
        const u = i <= SIDES / 2 ? i / (SIDES / 2) : 2 - i / (SIDES / 2);
        this.vertex(p.x + c * rad, p.y, p.z + s * rad, c, 0, s, u, t, cell, tone, 1);
      }
    });
    for (let k = 0; k < rings.length - 1; k++) {
      for (let i = 0; i < SIDES; i++) {
        const a = start + k * (SIDES + 1) + i;
        const b = a + SIDES + 1;
        this.idx.push(a, b, b + 1, a, b + 1, a + 1);
      }
    }
    return axis;
  }

  stone(m: Matrix4, tone: Rgb): void {
    const cell = cardCell('stone');
    const p = STONE.getAttribute('position');
    const n = STONE.getAttribute('normal');
    const start = this.pos.length / 3;
    const v = new Vector3();
    const w = new Vector3();
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p as BufferAttribute, i).applyMatrix4(m);
      w.fromBufferAttribute(n as BufferAttribute, i).transformDirection(m);
      this.vertex(v.x, v.y, v.z, w.x, w.y, w.z, 0.2 + ((i * 0.37) % 0.6), 0.2 + ((i * 0.61) % 0.6), cell, tone, 1);
      this.idx.push(start + i);
    }
  }

  build(): BufferGeometry {
    const g = new BufferGeometry();
    const n = this.pos.length / 3;
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.nor), 3));
    g.setAttribute('uv', new BufferAttribute(new Float32Array(this.uv), 2));
    g.setAttribute('iCell', new BufferAttribute(new Float32Array(this.cell), 4));
    g.setAttribute('iTone', new BufferAttribute(new Float32Array(this.tone), 4));
    g.setIndex(new BufferAttribute(n > 65535 ? new Uint32Array(this.idx) : new Uint16Array(this.idx), 1));
    g.computeBoundingSphere();
    return g;
  }
}

/** Twenty flat faces: enough for a stone the size of a fist. */
const STONE = new IcosahedronGeometry(0.5, 0);

/** One mesh per stretch of road. Everything is placed from fixed random numbers: the same verge every time. */
export function buildVerge(track: Track, geometry: TrackGeometry, seed = 29): BufferGeometry[] {
  const ground = new Ground(geometry.meshes);
  const f = blankFrame();
  const surface: SurfaceSample = blankSurface();
  const p: Vec3 = [0, 0, 0];
  const L = track.length;
  const count = Math.max(1, Math.floor(L / STRETCH));
  const plants = Array.from({ length: count }, () => new Plants());
  const at = (s: number): Plants => plants[Math.min(count - 1, Math.floor((s / L) * count))]!;

  /** Slow, smooth random number along the road, 0..1. */
  const waves = [rng(seed), rng(seed + 1), rng(seed + 2), rng(seed + 3)].map((r) => Array.from({ length: 512 }, r));
  const wave = (which: number, s: number, period: number): number => {
    const n = Math.max(4, Math.round(L / period));
    const x = (((s / L) % 1) + 1) * n;
    const i = Math.floor(x);
    const t = x - i;
    const u = t * t * (3 - 2 * t);
    const w = waves[which]!;
    return w[(i % n) % 512]! * (1 - u) + w[((i + 1) % n) % 512]! * u;
  };
  const underRoof = (s: number, pad: number): boolean => track.zones.some((z) => s > z.startS - pad && s < z.endS + pad);
  const limitOf = (side: Side): number => (side < 0 ? -f.leftLimit : f.rightLimit);
  const barrierOf = (side: Side): TrackFrame['leftBarrier'] => (side < 0 ? f.leftBarrier : f.rightBarrier);
  /** Yaw of something that faces the driver who is arriving. */
  const facing = (): number => Math.atan2(-f.tangent[0], -f.tangent[2]);
  /** Point `off` metres outside the barrier; null where there is no ground. */
  const outside = (s: number, side: Side, off: number): Vec3 | null => {
    track.toWorld(s, side * (limitOf(side) + off), p);
    const y = ground.at(p[0], p[2], f.position[1]);
    return y === null ? null : [p[0], y, p[2]];
  };

  /** Colour of living and dead growth: grey-green to straw, changing along the road. The texture already carries the yellow. */
  const growth = (r: () => number, s: number, strength: number): Rgb => {
    const dead = wave(3, s, 23) * 0.6 + r() * 0.4;
    const k = strength * (0.92 + 0.6 * r());
    return [k * (0.84 + 0.26 * dead), k, k * (0.96 - 0.1 * dead)];
  };

  for (const side of [-1, 1] as const) {
    const r = rng(seed * 31 + side);

    // ---------------------------------------------- the strip along the edge
    for (let s = 0.4; s < L; s += 0.2 + r() * 0.17) {
      if (underRoof(s, 3)) continue;
      track.frameAt(s, f);
      const limit = limitOf(side);
      const kind = barrierOf(side);
      const rail = kind === 'guardrail';
      // Thick in places, worn down to the gravel in others.
      const thick = wave(0, s, 9) * 0.6 + wave(1, s, 31) * 0.6;
      if (r() > (rail ? 0.62 : 0.34) + thick * 0.75) continue;
      const q = side * (f.halfWidth + 0.25);
      track.toWorld(s, q, p);
      const kerb = track.sampleSurface(p[0], p[2], surface, s).kind === 'kerb';
      const inner = f.halfWidth + (kerb ? 0.78 : 0.3 + 0.3 * wave(2, s, 13));
      const w = Math.min(0.38 + 0.62 * r(), Math.max(0.35, limit + (rail ? 0.35 : -0.05) - inner));
      const d = limit + (rail ? 0.3 : -0.04) - w / 2 - r() * r() * 0.5;
      if (d - w / 2 < inner - 0.1) continue;
      track.toWorld(s, side * d, p);
      const h = 0.17 + 0.42 * r() * (0.35 + thick);
      const shape: CardShape = r() < 0.62 ? 'verge-a' : 'verge-b';
      // Follows the fall of the shoulder, so neither end hangs in the air.
      at(s).card(shape, p[0], p[1] - 0.035, p[2], facing() + (r() - 0.5) * (r() < 0.7 ? 1.3 : 3), w * 1.2, h, growth(r, s, 1), (r() - 0.5) * 0.4, 0, r() < 0.5);
    }

    // ------------------------------------ leaves, stones and weeds at the foot of walls and rails
    for (let s = 1; s < L; s += 0.5 + r() * 1.5) {
      if (underRoof(s, 1)) continue;
      track.frameAt(s, f);
      const kind = barrierOf(side);
      const rail = kind === 'guardrail';
      const what = r();
      const d = side * (limitOf(side) + (rail ? 0.2 : kind === 'rock' ? 0.12 : -0.08) - r() * r() * 0.5);
      track.toWorld(s, d, p);
      if (what < 0.45) {
        const w = 0.5 + r() * 0.7;
        const k = 0.75 + r() * 0.5;
        at(s).card('litter', p[0], p[1] - 0.02, p[2], facing() + (r() - 0.5) * 1.2, w, w * (0.16 + 0.14 * r()), [k, k, k], 0, 0, r() < 0.5);
      } else if (what < 0.75) {
        const k = 0.07 + 0.22 * r() * r();
        const tone = 0.7 + r() * 0.5;
        at(s).stone(
          new Matrix4().compose(new Vector3(p[0], p[1] + k * 0.18, p[2]), new Quaternion().setFromAxisAngle(new Vector3(r() - 0.5, r() + 0.2, r() - 0.5).normalize(), r() * 6.28), new Vector3(k * (0.8 + r() * 0.7), k * (0.6 + r() * 0.4), k)),
          [tone, tone * 0.98, tone * 0.9],
        );
      } else {
        const h = 0.22 + 0.4 * r() * wave(0, s, 17);
        at(s).cross(r() < 0.6 ? 'weeds' : 'fern', p[0], p[1] - 0.02, p[2], facing() + (r() - 0.5), h, growth(r, s, 0.95));
      }
    }

    // ------------------------------------------- behind the barrier: tall grass, weeds, bracken
    for (let s = 0.7; s < L; s += 0.3 + r() * 0.42) {
      if (underRoof(s, 6)) continue;
      track.frameAt(s, f);
      const kind = barrierOf(side);
      const rail = kind === 'guardrail';
      const off = rail ? 0.4 + 3.6 * r() * r() : kind === 'wall' ? 0.45 + 1.3 * r() * r() : 1.6 + r();
      if (!rail && r() < 0.35) continue;
      const o = outside(s, side, off);
      if (!o) continue;
      const lush = 0.35 + 0.9 * wave(1, s, 27);
      // Reflectors and signs stand 0.4 m behind the rail: nothing close to them may cover them.
      const h = Math.min(off < 1.1 ? 0.66 : 1.5, (0.34 + 0.72 * r()) * lush + 0.14 + (rail ? 0.3 * Math.min(1, off - 0.4) : 0));
      const pick = r();
      const shape: CardShape = pick < 0.55 ? 'verge-a' : pick < 0.72 ? 'verge-b' : pick < 0.86 ? 'weeds' : 'fern';
      const w = h * cardAspect(shape) * (0.8 + 0.4 * r());
      at(s).card(shape, o[0], o[1] - 0.06, o[2], facing() + (r() - 0.5) * 1.1, w, h, growth(r, s, 1), (r() - 0.5) * 0.3, 0, r() < 0.5);
    }

    // ---------------------------------------------------------------- scrub
    for (let s = 2; s < L; s += 0.8 + 2.6 * r()) {
      if (underRoof(s, 8)) continue;
      const grove = wave(2, s, 44);
      if (r() > 0.36 + grove * 1.1) continue;
      track.frameAt(s, f);
      const kind = barrierOf(side);
      // Low on the inside of a bend, where the driver looks across it for the exit.
      const inside = f.curvature * side > 1 / 220;
      const off = (kind === 'guardrail' ? 1.1 : kind === 'wall' ? 0.6 : 1.7) + 3.2 * r() * r();
      const o = outside(s, side, off);
      if (!o) continue;
      const h = Math.min(inside ? 1.3 : 4, (1 + 2 * r() * r()) * (kind === 'guardrail' ? 1.3 : 0.7) + (kind === 'guardrail' ? 0.18 * off : 0));
      at(s).cross(r() < 0.75 ? 'bush' : 'fern', o[0], o[1] - 0.1 * h, o[2], facing() + (r() - 0.5) * 1.4, h, growth(r, s, 1.05), 0.9 + r() * 0.3);
    }

    // --------------------------------------------------------------- trunks
    for (let s = 3; s < L; s += 1 + 6 * r() * r()) {
      if (underRoof(s, 9)) continue;
      const wood = wave(2, s + 700, 58);
      if (r() > wood * 1.8 + 0.12) continue;
      track.frameAt(s, f);
      const kind = barrierOf(side);
      const off = (kind === 'guardrail' ? 1.1 : kind === 'wall' ? 0.8 : 1.8) + 5 * r() * (0.35 + 0.65 * r());
      const o = outside(s, side, off);
      if (!o) continue;
      const pick = wave(3, s, 90) + (r() - 0.5) * 0.4;
      const shape: CardShape = pick < 0.36 ? 'birch' : pick < 0.72 ? 'bark-a' : 'bark-b';
      const slim = shape === 'birch' || r() < 0.35;
      const radius = slim ? 0.05 + 0.07 * r() : 0.12 + 0.17 * r();
      const h = slim ? 4 + 3 * r() : 6 + 3.5 * r();
      const lean = new Vector3((r() - 0.5) * 0.16, 0, (r() - 0.5) * 0.16);
      const k = 1.25 + 0.4 * r();
      const tone: Rgb = [k * 0.95, k, k * 0.92];
      const axis = at(s).trunk(shape, o[0], o[1], o[2], radius, h, lean, tone, r);
      // Birch and alder come up several from one root, leaning apart.
      for (let i = slim ? Math.floor(r() * 3.4) : 0; i > 0; i--) {
        const a = r() * 6.28;
        const apart = new Vector3(Math.cos(a) * 0.13, 0, Math.sin(a) * 0.13);
        const x = o[0] + Math.cos(a) * (0.2 + 0.4 * r());
        const z = o[2] + Math.sin(a) * (0.2 + 0.4 * r());
        at(s).trunk(shape, x, o[1], z, radius * (0.6 + 0.4 * r()), h * (0.7 + 0.35 * r()), apart, tone, r);
      }
      // A crown, mostly above the light: without it the trunk ends in the sky like a pole.
      const crown = axis[slim ? 2 : 3]!;
      const top = h * (slim ? 0.75 : 0.5);
      const dim = 0.42 * k;
      if (shape === 'bark-a' && !slim) at(s).cross('pine-a', crown.x, crown.y - h * 0.34, crown.z, facing() + r(), h * 0.78, [dim, dim, dim]);
      else at(s).cross('bare', crown.x, crown.y - top * 0.12, crown.z, facing() + r(), top, [k, k, k], 0.9 + r() * 0.5);
      // Dead low branches, most of them where the beam still reaches.
      const n = slim ? 1 + Math.floor(r() * 3) : 3 + Math.floor(r() * 5);
      for (let i = 0; i < n; i++) {
        const t = 0.14 + 0.55 * r();
        const k1 = t < 0.4 ? 1 : 2;
        const [t0, t1] = k1 === 1 ? [0.09, 0.4] : [0.4, 0.72];
        const from = axis[k1]!.clone().lerp(axis[k1 + 1]!, (t - t0) / (t1 - t0));
        const a = r() * Math.PI * 2;
        const dir = new Vector3(Math.cos(a), (r() - 0.55) * 0.7, Math.sin(a)).normalize();
        at(s).branch(from, dir, (slim ? 0.5 : 0.7) + 1.1 * r(), tone);
      }
    }
  }

  growOnRock(track, geometry, at, growth, underRoof, rng(seed + 977));
  return plants.filter((g) => !g.empty).map((g) => g.build());
}

/** Tufts, ferns and hanging grass on the ledges of the rock faces: they stand out from the face into the beam. */
function growOnRock(
  track: Track,
  geometry: TrackGeometry,
  at: (s: number) => Plants,
  growth: (r: () => number, s: number, strength: number) => Rgb,
  underRoof: (s: number, pad: number) => boolean,
  r: () => number,
): void {
  const f = blankFrame();
  const surface = blankSurface();
  let hint: number | undefined;
  for (const m of geometry.meshes) {
    if (m.material !== 'rock') continue;
    const { positions: p, normals: n, uvs, indices } = m;
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i]! * 3;
      const b = indices[i + 1]! * 3;
      const c = indices[i + 2]! * 3;
      const up = (n[a + 1]! + n[b + 1]! + n[c + 1]!) / 3;
      const high = (uvs[(a / 3) * 2 + 1]! + uvs[(b / 3) * 2 + 1]! + uvs[(c / 3) * 2 + 1]!) / 3;
      // Thick low down and on ledges, hardly any on overhangs and out of the light.
      if (high > 4 || r() > (0.09 + Math.max(0, up) * 0.32) * (high < 1.4 ? 1.5 : 1)) continue;
      const u = r();
      const v = r() * (1 - u);
      const x = p[a]! + u * (p[b]! - p[a]!) + v * (p[c]! - p[a]!);
      const y = p[a + 1]! + u * (p[b + 1]! - p[a + 1]!) + v * (p[c + 1]! - p[a + 1]!);
      const z = p[a + 2]! + u * (p[b + 2]! - p[a + 2]!) + v * (p[c + 2]! - p[a + 2]!);
      const s = track.sampleSurface(x, z, surface, hint).s;
      hint = s;
      if (underRoof(s, 2)) continue;
      track.frameAt(s, f);
      const pick = r();
      const shape: CardShape = pick < 0.55 ? 'tuft' : pick < 0.8 ? 'fern' : 'weeds';
      const h = 0.22 + 0.46 * r() * r();
      const yaw = Math.atan2(-f.tangent[0], -f.tangent[2]) + (r() - 0.5) * 0.9;
      at(s).card(shape, x, y - 0.08, z, yaw, h * cardAspect(shape), h, growth(r, s, 0.9), (r() - 0.5) * 0.5, 0, r() < 0.5);
    }
  }
}
