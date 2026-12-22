/**
 * What makes a bare lining a road tunnel: a cast rim round each mouth, a kerb
 * at the foot of both walls and a cable tray above the painted band.
 */
import { Vector3, type BufferGeometry } from 'three/webgpu';
import type { MeshBuffers, Track, TrackGeometry } from '../core/types';
import { DARK_STEEL, GALVANISED, PartBuilder, type Surf } from './geo';
import { blankFrame } from './lamps';

const RIM = 0.32;
const KERB_HEIGHT = 0.25;
const KERB_DEPTH = 0.2;
const TRAY_HEIGHT = 2.8;

export interface TunnelDressing {
  /** To be drawn with the concrete, named so that they group with their neighbours. */
  concrete: MeshBuffers[];
  /** One mesh per tunnel, metal. */
  trays: BufferGeometry[];
}

/** Flat-shaded quads as a raw mesh. */
class Slabs {
  private p: number[] = [];
  private n: number[] = [];
  private uv: number[] = [];
  private i: number[] = [];
  /** Corners counter-clockwise from the front; each with its texture position. */
  quad(c: readonly [Vector3, Vector3, Vector3, Vector3], uv: readonly [number, number][], front: Vector3): void {
    const n = new Vector3().subVectors(c[1], c[0]).cross(new Vector3().subVectors(c[3], c[0])).normalize();
    const turned = n.dot(front) < 0;
    if (turned) n.negate();
    const base = this.p.length / 3;
    c.forEach((v, k) => {
      this.p.push(v.x, v.y, v.z);
      this.n.push(n.x, n.y, n.z);
      this.uv.push(...uv[k]!);
    });
    if (turned) this.i.push(base, base + 2, base + 1, base, base + 3, base + 2);
    else this.i.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  build(name: string): MeshBuffers {
    return {
      name,
      material: 'concrete',
      positions: Float32Array.from(this.p),
      normals: Float32Array.from(this.n),
      uvs: Float32Array.from(this.uv),
      indices: Uint32Array.from(this.i),
    };
  }
}

export function dressTunnels(track: Track, geometry: TrackGeometry): TunnelDressing {
  const out: TunnelDressing = { concrete: [], trays: [] };
  const f = blankFrame();
  // Concrete meshes end in their chunk's number; ours take the number of the nearest one.
  const chunks = Math.max(1, ...geometry.meshes.map((m) => Number(/(\d+)$/.exec(m.name)?.[1] ?? 0) + 1));
  const chunkOf = (s: number): number => Math.min(chunks - 1, Math.floor((s / track.length) * chunks));

  for (const z of track.zones) {
    if (z.kind !== 'tunnel') continue;

    for (const [s, dir] of [
      [z.startS, -1],
      [z.endS, 1],
    ] as const) {
      const ring = mouth(geometry, s);
      if (ring.length < 4) continue;
      track.frameAt(s, f);
      const ahead = new Vector3(f.tangent[0], 0, f.tangent[2]).normalize().multiplyScalar(dir);
      const centre = ring.reduce((a, p) => a.add(p), new Vector3()).divideScalar(ring.length);
      // Outward direction at each point, in the plane of the mouth.
      const outward = ring.map((_, k) => {
        const t = new Vector3().subVectors(ring[Math.min(ring.length - 1, k + 1)]!, ring[Math.max(0, k - 1)]!);
        const o = t.cross(ahead).normalize();
        return o.dot(new Vector3().subVectors(ring[k]!, centre)) < 0 ? o.negate() : o;
      });
      const slab = new Slabs();
      let u = 0;
      for (let k = 0; k + 1 < ring.length; k++) {
        const a = ring[k]!;
        const b = ring[k + 1]!;
        const step = a.distanceTo(b);
        const at = (p: Vector3, j: number, wide: number, proud: number): Vector3 =>
          p.clone().addScaledVector(outward[j]!, wide).addScaledVector(ahead, proud);
        const u1 = u + step;
        slab.quad(
          [at(a, k, 0, RIM), at(b, k + 1, 0, RIM), at(b, k + 1, RIM, RIM), at(a, k, RIM, RIM)],
          [[u, 0], [u1, 0], [u1, RIM], [u, RIM]],
          ahead,
        );
        slab.quad(
          [at(a, k, RIM, RIM), at(b, k + 1, RIM, RIM), at(b, k + 1, RIM, -0.1), at(a, k, RIM, -0.1)],
          [[u, RIM], [u1, RIM], [u1, RIM * 2 + 0.1], [u, RIM * 2 + 0.1]],
          outward[k]!,
        );
        slab.quad(
          [at(a, k, 0, RIM), at(b, k + 1, 0, RIM), at(b, k + 1, 0, 0), at(a, k, 0, 0)],
          [[u, 0], [u1, 0], [u1, -RIM], [u, -RIM]],
          outward[k]!.clone().negate(),
        );
        u = u1;
      }
      out.concrete.push(slab.build(`portal_rim_${chunkOf(s)}`));
    }

    const kerb = new Slabs();
    const tray = new PartBuilder();
    const zinc: Surf = { ...GALVANISED, tint: [0.3, 0.31, 0.32], grime: 1 };
    const cable: Surf = { ...DARK_STEEL, tint: [0.015, 0.015, 0.016], metal: 0, rough: 0.6 };
    const n = Math.ceil((z.endS - z.startS) / 3);
    const place = (s: number, side: 1 | -1, off: number, h: number): Vector3 => {
      track.frameAt(s, f);
      const d = (side < 0 ? f.leftLimit : f.rightLimit) - side * off;
      const flat = Math.hypot(f.right[0], f.right[2]);
      return new Vector3(f.position[0] + (f.right[0] / flat) * d, f.position[1] + f.right[1] * d + h, f.position[2] + (f.right[2] / flat) * d);
    };
    for (const side of [-1, 1] as const) {
      for (let k = 0; k < n; k++) {
        const s0 = z.startS + ((z.endS - z.startS) * k) / n;
        const s1 = z.startS + ((z.endS - z.startS) * (k + 1)) / n;
        const band = (add: (c: [Vector3, Vector3, Vector3, Vector3], toRoad: Vector3) => void, o0: number, h0: number, o1: number, h1: number): void => {
          const c: [Vector3, Vector3, Vector3, Vector3] = [place(s0, side, o0, h0), place(s1, side, o0, h0), place(s1, side, o1, h1), place(s0, side, o1, h1)];
          add(c, new Vector3().subVectors(place(s0, side, 1, h0), place(s0, side, 0, h0)));
        };
        band((c, road) => kerb.quad(c, [[s0, 0], [s1, 0], [s1, KERB_HEIGHT], [s0, KERB_HEIGHT]], road), KERB_DEPTH, -0.05, KERB_DEPTH, KERB_HEIGHT);
        band((c) => kerb.quad(c, [[0.1, s0], [0.1, s1], [0.3, s1], [0.3, s0]], new Vector3(0, 1, 0)), KERB_DEPTH, KERB_HEIGHT, 0, KERB_HEIGHT);
        const metal = (surf: Surf) => (c: [Vector3, Vector3, Vector3, Vector3], road: Vector3): void => {
          // PartBuilder takes corners counter-clockwise from the front.
          const front = new Vector3().subVectors(c[1], c[0]).cross(new Vector3().subVectors(c[3], c[0])).dot(road) > 0;
          if (front) tray.quad(c[0], c[1], c[2], c[3], surf);
          else tray.quad(c[1], c[0], c[3], c[2], surf);
        };
        band(metal(zinc), 0.2, TRAY_HEIGHT, 0.2, TRAY_HEIGHT + 0.07);
        band(metal(zinc), 0.0, TRAY_HEIGHT, 0.2, TRAY_HEIGHT);
        band(metal(cable), 0.12, TRAY_HEIGHT + 0.02, 0.12, TRAY_HEIGHT + 0.11);
      }
    }
    out.concrete.push(kerb.build(`tunnel_kerb_${chunkOf((z.startS + z.endS) / 2)}`));
    out.trays.push(tray.build());
  }
  return out;
}

/** The lining's edge at one mouth, from one foot over the crown to the other. */
function mouth(geometry: TrackGeometry, s: number): Vector3[] {
  const found = new Map<number, Vector3>();
  for (const m of geometry.meshes) {
    if (m.material !== 'tunnel') continue;
    for (let k = 0; k < m.uvs.length / 2; k++) {
      // The track gives the lining as u across, v along.
      if (Math.abs(m.uvs[k * 2 + 1]! - s) > 1e-2) continue;
      found.set(Math.round(m.uvs[k * 2]! * 1000), new Vector3().fromArray(m.positions, k * 3));
    }
  }
  return [...found.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]);
}
