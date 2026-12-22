import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/core/types';
import { createTrack } from '../../src/track';

/**
 * Look out from the driver's eye all round the lap. The first thing any line of
 * sight meets must be the front of a surface: meeting the back of one means
 * looking through an open edge into the ground, behind a wall or into a tunnel lining.
 */
describe('openings', () => {
  const track = createTrack();
  const geo = track.buildGeometry();
  const solid = geo.meshes.filter((m) => /^(terrain|concrete|rock|tunnel|shoulder|road|kerb)$/.test(m.material));
  const count = solid.reduce((n, m) => n + m.indices.length / 3, 0);
  const T = new Float64Array(count * 9);
  const owner = new Uint16Array(count);
  const CELL = 4;
  const W = 512;
  const cells = new Map<number, number[]>();
  const key = (cx: number, cz: number): number => (cz + W) * 2 * W + cx + W;
  let k = 0;
  solid.forEach((m, mi) => {
    for (let i = 0; i < m.indices.length; i += 3, k++) {
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (let j = 0; j < 3; j++) {
        const v = m.indices[i + j]! * 3;
        for (let a = 0; a < 3; a++) T[k * 9 + j * 3 + a] = m.positions[v + a]!;
        x0 = Math.min(x0, m.positions[v]!);
        x1 = Math.max(x1, m.positions[v]!);
        z0 = Math.min(z0, m.positions[v + 2]!);
        z1 = Math.max(z1, m.positions[v + 2]!);
      }
      owner[k] = mi;
      for (let cz = Math.floor(z0 / CELL); cz <= Math.floor(z1 / CELL); cz++) {
        for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL); cx++) {
          const q = key(cx, cz);
          const list = cells.get(q);
          if (list) list.push(k);
          else cells.set(q, [k]);
        }
      }
    }
  });

  /**
   * Nearest hit within `reach`: distance, and whether a front face lies there or
   * less than a metre on (the ground folds over itself by a few centimetres in
   * the middle of a bend; culling the fold shows the same ground just behind it).
   */
  function look(eye: Vec3, dir: Vec3, reach: number): { t: number; front: boolean; tri: number; next: number } {
    let back = Infinity;
    let front = Infinity;
    let tri = -1;
    let cx = Math.floor(eye[0] / CELL);
    let cz = Math.floor(eye[2] / CELL);
    const sx = dir[0] > 0 ? 1 : -1;
    const sz = dir[2] > 0 ? 1 : -1;
    const dx = Math.abs(CELL / (dir[0] || 1e-12));
    const dz = Math.abs(CELL / (dir[2] || 1e-12));
    let nx = ((sx > 0 ? cx + 1 : cx) * CELL - eye[0]) / (dir[0] || 1e-12);
    let nz = ((sz > 0 ? cz + 1 : cz) * CELL - eye[2]) / (dir[2] || 1e-12);
    let t = 0;
    while (t < reach) {
      for (const q of cells.get(key(cx, cz)) ?? []) {
        const o = q * 9;
        const ax = T[o]!, ay = T[o + 1]!, az = T[o + 2]!;
        const e1x = T[o + 3]! - ax, e1y = T[o + 4]! - ay, e1z = T[o + 5]! - az;
        const e2x = T[o + 6]! - ax, e2y = T[o + 7]! - ay, e2z = T[o + 8]! - az;
        const px = dir[1] * e2z - dir[2] * e2y, py = dir[2] * e2x - dir[0] * e2z, pz = dir[0] * e2y - dir[1] * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (Math.abs(det) < 1e-10) continue;
        const sxx = eye[0] - ax, syy = eye[1] - ay, szz = eye[2] - az;
        const u = (sxx * px + syy * py + szz * pz) / det;
        if (u < 0 || u > 1) continue;
        const qx = syy * e1z - szz * e1y, qy = szz * e1x - sxx * e1z, qz = sxx * e1y - syy * e1x;
        const v = (dir[0] * qx + dir[1] * qy + dir[2] * qz) / det;
        if (v < 0 || u + v > 1) continue;
        const h = (e2x * qx + e2y * qy + e2z * qz) / det;
        if (h < 0.05 || h > reach) continue;
        if (det > 0) front = Math.min(front, h);
        else if (h < back) {
          back = h;
          tri = q;
        }
      }
      if (Math.min(front, back) < t) break;
      if (nx < nz) {
        t = nx;
        nx += dx;
        cx += sx;
      } else {
        t = nz;
        nz += dz;
        cz += sz;
      }
    }
    return { t: Math.min(front, back), front: front <= back + 1, tri, next: front };
  }

  it('shows no open edge of ground, wall, rock or tunnel from the road', () => {
    const bad = new Map<string, number>();
    const detail: string[] = [];
    let rays = 0;
    const eye: Vec3 = [0, 0, 0];
    const ahead: Vec3 = [0, 0, 0];
    for (let s = 0; s < track.length; s += 5) {
      for (const d of [-1.8, 1.8]) {
        track.toWorld(s, d, eye);
        track.toWorld(s + 2, d, ahead);
        eye[1] += 1.15;
        const heading = Math.atan2(ahead[2] - eye[2], ahead[0] - eye[0]);
        for (let a = -170; a <= 170; a += 6.8) {
          for (const pitch of [-6, -2, 0.5, 4, 8, 13, 19, 27]) {
            const h = heading + (a * Math.PI) / 180;
            const e = (pitch * Math.PI) / 180;
            const hit = look(eye, [Math.cos(h) * Math.cos(e), Math.sin(e), Math.sin(h) * Math.cos(e)], 55);
            rays++;
            if (hit.front || hit.t === Infinity) continue;
            const x = eye[0] + Math.cos(h) * Math.cos(e) * hit.t;
            const z = eye[2] + Math.sin(h) * Math.cos(e) * hit.t;
            const o = track.sampleSurface(x, z, { height: 0, normal: [0, 1, 0], kind: 'asphalt', wetness: 0, grip: 1, rollingResistance: 0, roughness: 0, s: 0, d: 0, onRoad: false });
            const where = `${solid[owner[hit.tri]!]!.material} near s ${(Math.round(o.s / 4) * 4).toFixed(0)} ${o.d < 0 ? 'left' : 'right'}`;
            bad.set(where, (bad.get(where) ?? 0) + 1);
            if (detail.length < 40) detail.push(`${where}: from s ${s} d ${d}, ${a.toFixed(0)} deg, pitch ${pitch}: back at ${hit.t.toFixed(2)} m (d ${o.d.toFixed(2)}), front at ${hit.next.toFixed(2)} m`);
          }
        }
      }
    }
    const list = [...bad].sort((p, q) => q[1] - p[1]);
    console.log(`${rays} lines of sight, ${list.reduce((n, p) => n + p[1], 0)} meet the back of something${list.length ? `:\n${list.slice(0, 40).map(([w, n]) => `  ${w}: ${n}`).join('\n')}\n${detail.join('\n')}` : ''}`);
    expect(list.length).toBe(0);
  }, 60_000);
});
