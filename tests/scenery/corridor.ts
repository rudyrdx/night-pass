/** Finds what stands where the car drives: between the track's limits, above the road and below the car's roof. */
import type { BufferGeometry, InstancedMesh, Matrix4, Object3D } from 'three/webgpu';
import { Matrix4 as M4, Vector3 } from 'three/webgpu';
import type { Track, TrackFrame, Vec3 } from '../../src/core/types';

/** The car is lower; a hand's width is added, for the camera at a bump. */
const ROOF = 1.6;
/** Gratings and paint lie flush with the road. */
const FLUSH = 0.1;
/** Distance between the points a surface is looked at, metres: less than the thickness of anything worth hitting. */
const STEP = 0.1;
/** Distance between the cross sections of the road that a point is compared with. */
const ALONG = 0.5;
const CELL = 4;

export interface Hit {
  name: string;
  s: number;
  /** Metres right of the centre line, and in from the nearer limit, where it reaches in furthest. */
  d: number;
  in: number;
  /** Its lowest point above the road. */
  high: number;
  position: Vec3;
}

/** A point of a surface that is inside. */
export interface Point {
  x: number;
  z: number;
  s: number;
  d: number;
  high: number;
}

interface Section {
  s: number;
  x: number;
  z: number;
  rx: number;
  rz: number;
  tx: number;
  tz: number;
  left: number;
  right: number;
  low: number;
  top: number;
}

/** `margin`: this much in front of each barrier belongs to the barrier, metres. */
export function createCorridor(track: Track, margin: number) {
  const cells = new Map<number, Section[]>();
  const key = (cx: number, cz: number): number => (cz + 2048) * 4096 + cx + 2048;
  const f: TrackFrame = {
    s: 0, position: [0, 0, 0], tangent: [0, 0, -1], right: [1, 0, 0], up: [0, 1, 0], halfWidth: 4, leftLimit: -5, rightLimit: 5,
    leftBarrier: 'none', rightBarrier: 'none', curvature: 0, grade: 0, bank: 0,
  };
  const p: Vec3 = [0, 0, 0];
  for (let s = 0; s < track.length; s += ALONG) {
    track.frameAt(s, f);
    const r = Math.hypot(f.right[0], f.right[2]);
    const t = Math.hypot(f.tangent[0], f.tangent[2]);
    const heights = [f.leftLimit, 0, f.rightLimit].map((d) => track.toWorld(s, d, p)[1]);
    const section: Section = {
      s, x: f.position[0], z: f.position[2], rx: f.right[0] / r, rz: f.right[2] / r, tx: f.tangent[0] / t, tz: f.tangent[2] / t,
      left: f.leftLimit + margin, right: f.rightLimit - margin, low: Math.min(...heights), top: Math.max(...heights) + ROOF,
    };
    const reach = Math.max(-f.leftLimit, f.rightLimit) + 1;
    for (let cx = Math.floor((section.x - reach) / CELL); cx <= Math.floor((section.x + reach) / CELL); cx++) {
      for (let cz = Math.floor((section.z - reach) / CELL); cz <= Math.floor((section.z + reach) / CELL); cz++) {
        const list = cells.get(key(cx, cz));
        if (list) list.push(section);
        else cells.set(key(cx, cz), [section]);
      }
    }
  }

  /** Where in the corridor a point is, or null. The road may pass over itself: every level is asked. */
  function inside(x: number, y: number, z: number): { s: number; d: number; in: number; high: number } | null {
    for (const c of cells.get(key(Math.floor(x / CELL), Math.floor(z / CELL))) ?? []) {
      if (y < c.low || y > c.top) continue;
      const dx = x - c.x;
      const dz = z - c.z;
      if (Math.abs(dx * c.tx + dz * c.tz) > ALONG) continue;
      const d = dx * c.rx + dz * c.rz;
      if (d < c.left || d > c.right) continue;
      const high = y - track.toWorld(c.s, d, p)[1];
      if (high > FLUSH && high < ROOF) return { s: c.s, d, in: Math.min(d - c.left, c.right - d) + margin, high };
    }
    return null;
  }

  const a = new Vector3();
  const b = new Vector3();
  const c = new Vector3();
  /** Every place where a mesh is inside, a metre or more apart. `allowed` may excuse a point. */
  function look(name: string, g: BufferGeometry, matrix: Matrix4 | null, hits: Hit[], allowed?: (at: Point) => boolean): void {
    const pos = g.getAttribute('position');
    const { index } = g;
    const n = index ? index.count : pos.count;
    for (let i = 0; i < n; i += 3) {
      [a, b, c].forEach((v, k) => {
        v.fromBufferAttribute(pos as never, index ? index.getX(i + k) : i + k);
        if (matrix) v.applyMatrix4(matrix);
      });
      const [x0, x1] = [Math.min(a.x, b.x, c.x), Math.max(a.x, b.x, c.x)];
      const [z0, z1] = [Math.min(a.z, b.z, c.z), Math.max(a.z, b.z, c.z)];
      let near = false;
      for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL) && !near; cx++) {
        for (let cz = Math.floor(z0 / CELL); cz <= Math.floor(z1 / CELL) && !near; cz++) near = cells.has(key(cx, cz));
      }
      if (!near) continue;
      const m = Math.max(1, Math.ceil(Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a)) / STEP));
      for (let u = 0; u <= m; u++) {
        for (let v = 0; v <= m - u; v++) {
          const w = m - u - v;
          const x = (a.x * w + b.x * u + c.x * v) / m;
          const y = (a.y * w + b.y * u + c.y * v) / m;
          const z = (a.z * w + b.z * u + c.z * v) / m;
          const at = inside(x, y, z);
          if (!at || allowed?.({ ...at, x, z })) continue;
          const known = hits.find((h) => h.name === name && Math.hypot(h.position[0] - x, h.position[2] - z) < 1);
          const high = Math.min(known?.high ?? ROOF, at.high);
          if (known && known.in >= at.in) known.high = high;
          else Object.assign(known ?? (hits[hits.length] = { name } as Hit), { s: at.s, d: at.d, in: at.in, high, position: [x, y, z] });
        }
      }
    }
  }

  return {
    look,
    /** The same for a finished object, instances one by one. */
    lookAt(name: string, object: Object3D, hits: Hit[], allowed?: (at: Point) => boolean): void {
      const m = new M4();
      object.updateMatrixWorld(true);
      object.traverse((o) => {
        const mesh = o as InstancedMesh;
        if (!(mesh as { isMesh?: boolean }).isMesh) return;
        const label = `${name}: ${mesh.name}`;
        if (!mesh.isInstancedMesh) return look(label, mesh.geometry, mesh.matrixWorld, hits, allowed);
        for (let i = 0; i < mesh.count; i++) {
          mesh.getMatrixAt(i, m);
          look(label, mesh.geometry, m.premultiply(mesh.matrixWorld), hits, allowed);
        }
      });
    },
  };
}

/** One line per place, for the message of a failed test. */
export const tell = (hits: readonly Hit[]): string[] =>
  [...hits]
    .sort((x, y) => y.in - x.in)
    .map((h) => `${h.in.toFixed(2)} m inside the limit at s ${h.s.toFixed(0)}, ${h.d.toFixed(2)} m from the centre line, from ${h.high.toFixed(2)} m up: ${h.name} at ${h.position.map((v) => v.toFixed(1)).join(', ')}`);
