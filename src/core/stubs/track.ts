/**
 * Stand-in track: a flat oval with walls and one tunnel. Used until
 * src/track/index.ts exists, and by anyone who wants a tiny Track to test
 * against. Left-hand bends (curvature negative), about 980 m.
 */
import type {
  LightInstance,
  MeshBuffers,
  PropInstance,
  SurfaceSample,
  Track,
  TrackFrame,
  TrackGeometry,
  TrackZone,
  Vec3,
} from '../types';

const STRAIGHT = 300;
const RADIUS = 60;
const HALF_WIDTH = 4;
const LIMIT = 6;
const ARC = Math.PI * RADIUS;
const LENGTH = 2 * STRAIGHT + 2 * ARC;
const TUNNEL_START = STRAIGHT + ARC + 80;
const TUNNEL_END = STRAIGHT + ARC + 200;

const wrap = (s: number): number => ((s % LENGTH) + LENGTH) % LENGTH;

/** Centreline point and tangent at s. */
function centre(s: number, pos: Vec3, tan: Vec3): void {
  s = wrap(s);
  if (s < STRAIGHT) {
    pos[0] = RADIUS; pos[1] = 0; pos[2] = STRAIGHT / 2 - s;
    tan[0] = 0; tan[1] = 0; tan[2] = -1;
  } else if (s < STRAIGHT + ARC) {
    const th = (s - STRAIGHT) / RADIUS;
    pos[0] = RADIUS * Math.cos(th); pos[1] = 0; pos[2] = -STRAIGHT / 2 - RADIUS * Math.sin(th);
    tan[0] = -Math.sin(th); tan[1] = 0; tan[2] = -Math.cos(th);
  } else if (s < 2 * STRAIGHT + ARC) {
    pos[0] = -RADIUS; pos[1] = 0; pos[2] = -STRAIGHT / 2 + (s - STRAIGHT - ARC);
    tan[0] = 0; tan[1] = 0; tan[2] = 1;
  } else {
    const th = Math.PI + (s - 2 * STRAIGHT - ARC) / RADIUS;
    pos[0] = RADIUS * Math.cos(th); pos[1] = 0; pos[2] = STRAIGHT / 2 - RADIUS * Math.sin(th);
    tan[0] = -Math.sin(th); tan[1] = 0; tan[2] = -Math.cos(th);
  }
}

class MeshBuilder {
  private p: number[] = [];
  private n: number[] = [];
  private uv: number[] = [];
  private idx: number[] = [];
  constructor(private name: string, private material: string) {}

  /** Quad p0-p1-p2-p3 (around the perimeter). Winding is fixed up so the face normal matches `normal`. */
  quad(p0: Vec3, p1: Vec3, p2: Vec3, p3: Vec3, normal: Vec3, uv0: [number, number], uv1: [number, number], uv2: [number, number], uv3: [number, number]): void {
    const ax = p1[0] - p0[0], ay = p1[1] - p0[1], az = p1[2] - p0[2];
    const bx = p2[0] - p0[0], by = p2[1] - p0[1], bz = p2[2] - p0[2];
    const gx = ay * bz - az * by, gy = az * bx - ax * bz, gz = ax * by - ay * bx;
    const flip = gx * normal[0] + gy * normal[1] + gz * normal[2] < 0;
    const base = this.p.length / 3;
    for (const v of [p0, p1, p2, p3]) {
      this.p.push(v[0], v[1], v[2]);
      this.n.push(normal[0], normal[1], normal[2]);
    }
    this.uv.push(uv0[0], uv0[1], uv1[0], uv1[1], uv2[0], uv2[1], uv3[0], uv3[1]);
    if (flip) this.idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
    else this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  build(): MeshBuffers {
    return {
      name: this.name,
      material: this.material,
      positions: new Float32Array(this.p),
      normals: new Float32Array(this.n),
      uvs: new Float32Array(this.uv),
      indices: new Uint32Array(this.idx),
    };
  }
}

export function createStubTrack(opts: { wetness?: number } = {}): Track {
  const wetness = opts.wetness ?? 0.5;
  const cp: Vec3 = [0, 0, 0];
  const ct: Vec3 = [0, 0, 0];

  const zones: TrackZone[] = [{ kind: 'tunnel', startS: TUNNEL_START, endS: TUNNEL_END }];

  function sampleSurface(x: number, z: number, out: SurfaceSample): SurfaceSample {
    let s: number;
    let d: number;
    if (z >= -STRAIGHT / 2 && z <= STRAIGHT / 2) {
      if (x >= 0) { s = STRAIGHT / 2 - z; d = x - RADIUS; }
      else { s = STRAIGHT + ARC + (z + STRAIGHT / 2); d = -(x + RADIUS); }
    } else if (z < -STRAIGHT / 2) {
      const vx = x, vz = z + STRAIGHT / 2;
      const th = Math.atan2(-vz, vx);
      s = STRAIGHT + RADIUS * th;
      d = Math.hypot(vx, vz) - RADIUS;
    } else {
      const vx = x, vz = z - STRAIGHT / 2;
      let th = Math.atan2(-vz, vx);
      if (th < 0) th += 2 * Math.PI;
      s = 2 * STRAIGHT + ARC + RADIUS * (th - Math.PI);
      d = Math.hypot(vx, vz) - RADIUS;
    }
    const onRoad = Math.abs(d) <= HALF_WIDTH;
    out.height = 0;
    out.normal[0] = 0; out.normal[1] = 1; out.normal[2] = 0;
    out.kind = onRoad ? 'asphalt' : 'gravel';
    out.wetness = s >= TUNNEL_START && s <= TUNNEL_END ? 0 : wetness;
    out.grip = onRoad ? 1 - 0.4 * out.wetness : 0.55;
    out.rollingResistance = onRoad ? 0.012 : 0.05;
    out.roughness = onRoad ? 0.15 : 0.7;
    out.s = wrap(s);
    out.d = d;
    out.onRoad = onRoad;
    return out;
  }

  function frameAt(s: number, out: TrackFrame): TrackFrame {
    s = wrap(s);
    centre(s, out.position, out.tangent);
    // right = tangent x up
    out.right[0] = -out.tangent[2]; out.right[1] = 0; out.right[2] = out.tangent[0];
    out.up[0] = 0; out.up[1] = 1; out.up[2] = 0;
    out.s = s;
    out.halfWidth = HALF_WIDTH;
    out.leftLimit = -LIMIT;
    out.rightLimit = LIMIT;
    out.leftBarrier = 'wall';
    out.rightBarrier = 'wall';
    const inTurn = (s >= STRAIGHT && s < STRAIGHT + ARC) || s >= 2 * STRAIGHT + ARC;
    out.curvature = inTurn ? -1 / RADIUS : 0;
    out.grade = 0;
    out.bank = 0;
    return out;
  }

  function toWorld(s: number, d: number, out: Vec3): Vec3 {
    centre(s, cp, ct);
    out[0] = cp[0] - ct[2] * d;
    out[1] = 0;
    out[2] = cp[2] + ct[0] * d;
    return out;
  }

  function buildGeometry(): TrackGeometry {
    const road = new MeshBuilder('road', 'road');
    const shoulder = new MeshBuilder('shoulder', 'shoulder');
    const wall = new MeshBuilder('wall', 'concrete');
    const tunnel = new MeshBuilder('tunnel', 'tunnel');
    const terrain = new MeshBuilder('ground', 'terrain');
    const UPN: Vec3 = [0, 1, 0];
    const DOWN: Vec3 = [0, -1, 0];
    const at = (s: number, d: number, y: number): Vec3 => {
      const v: Vec3 = [0, 0, 0];
      toWorld(s, d, v);
      v[1] = y;
      return v;
    };
    const rightAt = (s: number): Vec3 => {
      centre(s, cp, ct);
      return [-ct[2], 0, ct[0]];
    };
    const step = 2;
    const n = Math.ceil(LENGTH / step);
    for (let i = 0; i < n; i++) {
      const s0 = (i * LENGTH) / n;
      const s1 = ((i + 1) * LENGTH) / n;
      // Road, in four lateral strips. u = 0 at the left paved edge, 1 at the right; v = metres along.
      for (let k = 0; k < 4; k++) {
        const d0 = -HALF_WIDTH + (k * 2 * HALF_WIDTH) / 4;
        const d1 = -HALF_WIDTH + ((k + 1) * 2 * HALF_WIDTH) / 4;
        const u0 = k / 4, u1 = (k + 1) / 4;
        road.quad(at(s0, d0, 0), at(s0, d1, 0), at(s1, d1, 0), at(s1, d0, 0), UPN, [u0, s0], [u1, s0], [u1, s1], [u0, s1]);
      }
      shoulder.quad(at(s0, -LIMIT, 0), at(s0, -HALF_WIDTH, 0), at(s1, -HALF_WIDTH, 0), at(s1, -LIMIT, 0), UPN, [0, s0], [2, s0], [2, s1], [0, s1]);
      shoulder.quad(at(s0, HALF_WIDTH, 0), at(s0, LIMIT, 0), at(s1, LIMIT, 0), at(s1, HALF_WIDTH, 0), UPN, [0, s0], [2, s0], [2, s1], [0, s1]);
      const r = rightAt((s0 + s1) / 2);
      const inward: Vec3 = [r[0], 0, r[2]];
      const outward: Vec3 = [-r[0], 0, -r[2]];
      const inTunnel = s0 >= TUNNEL_START && s1 <= TUNNEL_END;
      const h = inTunnel ? 4.6 : 1.0;
      const m = inTunnel ? tunnel : wall;
      // Left wall faces +right (toward the road); right wall faces -right.
      m.quad(at(s0, -LIMIT, 0), at(s1, -LIMIT, 0), at(s1, -LIMIT, h), at(s0, -LIMIT, h), inward, [s0, 0], [s1, 0], [s1, h], [s0, h]);
      m.quad(at(s0, LIMIT, 0), at(s1, LIMIT, 0), at(s1, LIMIT, h), at(s0, LIMIT, h), outward, [s0, 0], [s1, 0], [s1, h], [s0, h]);
      if (inTunnel) {
        tunnel.quad(at(s0, -LIMIT, h), at(s0, LIMIT, h), at(s1, LIMIT, h), at(s1, -LIMIT, h), DOWN, [0, s0], [12, s0], [12, s1], [0, s1]);
      }
    }
    const E = 260;
    const Z = STRAIGHT / 2 + RADIUS + 200;
    terrain.quad([-E, -0.05, -Z], [E, -0.05, -Z], [E, -0.05, Z], [-E, -0.05, Z], UPN, [0, 0], [2 * E, 0], [2 * E, 2 * Z], [0, 2 * Z]);

    const props: PropInstance[] = [];
    const lights: LightInstance[] = [];
    const p: Vec3 = [0, 0, 0];
    for (let s = 0; s < LENGTH; s += 25) {
      for (const d of [-HALF_WIDTH - 0.6, HALF_WIDTH + 0.6]) {
        toWorld(s, d, p);
        props.push({ kind: 'delineator', position: [p[0], 0, p[2]], yaw: 0, scale: 1, s, d });
      }
    }
    for (let s = 30; s < LENGTH; s += 70) {
      const inTunnel = s >= TUNNEL_START && s <= TUNNEL_END;
      if (inTunnel) continue;
      toWorld(s, -LIMIT - 0.5, p);
      lights.push({ kind: 'sodium', position: [p[0], 8, p[2]], color: [1, 0.55, 0.16], intensity: 9000, s });
    }
    for (let s = TUNNEL_START + 6; s < TUNNEL_END; s += 12) {
      toWorld(s, 0, p);
      lights.push({ kind: 'tunnel', position: [p[0], 4.4, p[2]], color: [1, 0.55, 0.16], intensity: 2500, s });
    }
    return { meshes: [road.build(), shoulder.build(), wall.build(), tunnel.build(), terrain.build()], props, lights };
  }

  return {
    id: 'stub-oval',
    name: 'Stand-in oval',
    length: LENGTH,
    closed: true,
    gridS: 80,
    startS: 200,
    finishS: 200,
    sectorS: [STRAIGHT + ARC, 2 * STRAIGHT + ARC],
    zones,
    sampleSurface,
    frameAt,
    toWorld,
    buildGeometry,
  };
}
