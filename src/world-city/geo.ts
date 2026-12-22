/**
 * Small mesh builder for man-made parts. Everything it makes goes to the one
 * "metal" material, which reads colour and surface response per vertex.
 */
import { BufferAttribute, BufferGeometry, Matrix4, Vector3 } from 'three/webgpu';

/** What a part is made of. `rail` marks W-beam sheet, which gets joints and bolts in the shader. */
export interface Surf {
  tint: [number, number, number];
  metal: number;
  rough: number;
  /** 0 clean .. 1 heavily soiled. */
  grime: number;
  rail?: number;
}

export const GALVANISED: Surf = { tint: [0.4, 0.41, 0.42], metal: 0.55, rough: 0.5, grime: 0.55 };
export const DARK_STEEL: Surf = { tint: [0.07, 0.075, 0.08], metal: 0.3, rough: 0.55, grime: 0.5 };
export const WHITE_PLASTIC: Surf = { tint: [0.62, 0.62, 0.6], metal: 0, rough: 0.42, grime: 0.75 };
export const BLACK_PLASTIC: Surf = { tint: [0.02, 0.02, 0.022], metal: 0, rough: 0.4, grime: 0.3 };
export const TIMBER: Surf = { tint: [0.12, 0.085, 0.055], metal: 0, rough: 0.75, grime: 0.6 };

const a = new Vector3();
const b = new Vector3();
const c = new Vector3();
const n = new Vector3();

export class PartBuilder {
  private pos: number[] = [];
  private nor: number[] = [];
  private uv: number[] = [];
  private tint: number[] = [];
  private surf: number[] = [];
  private idx: number[] = [];
  /** Applied to everything added after it is set. */
  readonly matrix = new Matrix4();

  get vertexCount(): number {
    return this.pos.length / 3;
  }

  private vertex(p: Vector3, normal: Vector3, u: number, v: number, s: Surf): number {
    const i = this.pos.length / 3;
    a.copy(p).applyMatrix4(this.matrix);
    b.copy(normal).transformDirection(this.matrix);
    this.pos.push(a.x, a.y, a.z);
    this.nor.push(b.x, b.y, b.z);
    this.uv.push(u, v);
    this.tint.push(...s.tint);
    this.surf.push(s.metal, s.rough, s.grime, s.rail ?? 0);
    return i;
  }

  /** Corners counter-clockwise seen from the front. */
  quad(p0: Vector3, p1: Vector3, p2: Vector3, p3: Vector3, s: Surf): void {
    const w = p0.distanceTo(p1);
    const h = p1.distanceTo(p2);
    const nn = new Vector3().subVectors(p1, p0).cross(c.subVectors(p2, p0)).normalize();
    const i0 = this.vertex(p0, nn, 0, 0, s);
    const i1 = this.vertex(p1, nn, w, 0, s);
    const i2 = this.vertex(p2, nn, w, h, s);
    const i3 = this.vertex(p3, nn, 0, h, s);
    this.idx.push(i0, i1, i2, i0, i2, i3);
  }

  /** Axis-aligned box given by its centre and full size, optionally tapered towards the top. */
  box(cx: number, cy: number, cz: number, w: number, h: number, d: number, s: Surf, taper = 1): void {
    const x = w / 2;
    const y = h / 2;
    const z = d / 2;
    const P = (sx: number, sy: number, sz: number): Vector3 => {
      const k = sy > 0 ? taper : 1;
      return new Vector3(cx + sx * x * k, cy + sy * y, cz + sz * z * k);
    };
    this.quad(P(-1, -1, 1), P(1, -1, 1), P(1, 1, 1), P(-1, 1, 1), s);
    this.quad(P(1, -1, -1), P(-1, -1, -1), P(-1, 1, -1), P(1, 1, -1), s);
    this.quad(P(1, -1, 1), P(1, -1, -1), P(1, 1, -1), P(1, 1, 1), s);
    this.quad(P(-1, -1, -1), P(-1, -1, 1), P(-1, 1, 1), P(-1, 1, -1), s);
    this.quad(P(-1, 1, 1), P(1, 1, 1), P(1, 1, -1), P(-1, 1, -1), s);
    this.quad(P(-1, -1, -1), P(1, -1, -1), P(1, -1, 1), P(-1, -1, 1), s);
  }

  /** Round bar between two points. */
  rod(p0: Vector3, p1: Vector3, r0: number, r1: number, seg: number, s: Surf, cap = false): void {
    const axis = new Vector3().subVectors(p1, p0);
    const len = axis.length();
    axis.normalize();
    const u = new Vector3(0, 1, 0);
    if (Math.abs(axis.y) > 0.9) u.set(1, 0, 0);
    const e1 = new Vector3().crossVectors(axis, u).normalize();
    const e2 = new Vector3().crossVectors(axis, e1).normalize();
    const start = this.vertexCount;
    const p = new Vector3();
    for (let i = 0; i <= seg; i++) {
      const t = (i / seg) * Math.PI * 2;
      n.set(0, 0, 0).addScaledVector(e1, Math.cos(t)).addScaledVector(e2, Math.sin(t));
      const nn = n.clone();
      p.copy(p0).addScaledVector(nn, r0);
      this.vertex(p, nn, t * r0, 0, s);
      p.copy(p1).addScaledVector(nn, r1);
      this.vertex(p, nn, t * r0, len, s);
    }
    for (let i = 0; i < seg; i++) {
      const k = start + i * 2;
      this.idx.push(k, k + 2, k + 1, k + 1, k + 2, k + 3);
    }
    if (cap) {
      const centre = this.vertex(p1, axis, 0, 0, s);
      const ring = this.vertexCount;
      for (let i = 0; i <= seg; i++) {
        const t = (i / seg) * Math.PI * 2;
        p.copy(p1)
          .addScaledVector(e1, Math.cos(t) * r1)
          .addScaledVector(e2, Math.sin(t) * r1);
        this.vertex(p, axis, 0, 0, s);
      }
      for (let i = 0; i < seg; i++) this.idx.push(centre, ring + i, ring + i + 1);
    }
  }

  build(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.nor), 3));
    g.setAttribute('uv', new BufferAttribute(new Float32Array(this.uv), 2));
    g.setAttribute('aTint', new BufferAttribute(new Float32Array(this.tint), 3));
    g.setAttribute('aSurf', new BufferAttribute(new Float32Array(this.surf), 4));
    g.setIndex(new BufferAttribute(new Uint32Array(this.idx), 1));
    g.computeBoundingSphere();
    return g;
  }
}

const CABLE: Surf = { tint: [0.012, 0.012, 0.013], metal: 0, rough: 0.6, grime: 0 };

/** A cable between two points of the plane z = 0, hanging through by `sag` metres. */
export function wire(b: PartBuilder, x0: number, y0: number, x1: number, y1: number, sag: number, radius: number): void {
  const n = 7;
  const at = (i: number): Vector3 => {
    const t = i / n;
    return new Vector3(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t - 4 * sag * t * (1 - t), 0);
  };
  for (let i = 0; i < n; i++) b.rod(at(i), at(i + 1), radius, radius, 4, CABLE);
}
