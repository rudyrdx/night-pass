/**
 * Everything that stands beside the road, placed by instancing: marker posts,
 * signs, rail posts, reflectors, scrub, trees and loose rocks.
 *
 * Prop kinds are free text from the track. `classify` maps a kind to something
 * we can draw; unknown kinds are counted and reported, never guessed.
 */
import {
  BufferAttribute,
  BufferGeometry,
  IcosahedronGeometry,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  PlaneGeometry,
  Quaternion,
  Vector3,
  type Object3D,
} from 'three/webgpu';
import type { PropInstance, Track, Vec3 } from '../core/types';
import { cardAspect, cardCell, type CardShape } from './cards';
import { BLACK_PLASTIC, DARK_STEEL, GALVANISED, PartBuilder, WHITE_PLASTIC, type Surf } from './geo';
import { blankFrame, type GlowBuilder } from './lamps';
import type { WorldMaterials } from './materials';
import { rng } from './noise';
import { signCell, type SignFace } from './signs';

const UP = new Vector3(0, 1, 0);
const NO_TURN = new Quaternion();

type PropClass =
  | { type: 'marker' }
  | { type: 'sign'; face: SignFace; size: number; height: number; posts: 1 | 2 }
  | { type: 'exitSign' }
  | { type: 'phone' }
  | { type: 'fan' }
  | { type: 'railReflector' }
  | { type: 'card'; shape: CardShape; height: number }
  | { type: 'rock' }
  | { type: 'ignored' };

const sign = (face: SignFace, size: number, height: number, posts: 1 | 2 = 1): PropClass => ({
  type: 'sign',
  face,
  size,
  height,
  posts,
});

/** `turn` is the signed curvature near the prop (+ right), used when a kind does not name a side. */
export function classify(kind: string, turn: number, pick: number): PropClass | null {
  const k = kind.toLowerCase();
  const left = /left/.test(k) || (!/right/.test(k) && turn < 0);
  if (/^stud|timing.?loop/.test(k)) return { type: 'ignored' }; // in the asphalt: the road module's
  if (/fan$/.test(k)) return { type: 'fan' };
  if (/lamp|beacon|^mast/.test(k)) return { type: 'ignored' }; // drawn from geometry.lights
  if (/exit/.test(k)) return { type: 'exitSign' };
  if (/phone|sos/.test(k)) return { type: 'phone' };
  if (/chevron/.test(k)) return sign(left ? 'chevron-left' : 'chevron-right', 0.72, 1.25);
  if (/brak|countdown|distance/.test(k)) {
    const face: SignFace = /150|3/.test(k) ? 'brake-150' : /100|2/.test(k) ? 'brake-100' : 'brake-50';
    return sign(face, 0.8, 1.55);
  }
  if (/hairpin/.test(k)) return sign(left ? 'hairpin-left' : 'hairpin-right', 0.95, 1.9);
  if (/curve|bend|corner/.test(k)) return sign(left ? 'curve-left' : 'curve-right', 0.95, 1.9);
  if (/tunnel/.test(k) && /sign/.test(k)) return sign('tunnel', 0.95, 2.0);
  if (/slip/.test(k)) return sign('slippery', 0.95, 1.9);
  if (/rock.?fall|falling/.test(k)) return sign('rockfall', 0.95, 1.9);
  if (/hazard|portal.?(marker|board)/.test(k)) return sign('hazard', 0.5, 1.0);
  if (/rail.?(reflector|marker|stud)/.test(k) || k === 'reflector') return { type: 'railReflector' };
  if (/marker|delineat|post/.test(k)) return { type: 'marker' };
  if (/sign/.test(k)) return sign('slippery', 0.95, 1.9);
  if (/pine|fir|conifer/.test(k)) return { type: 'card', shape: pick < 0.5 ? 'pine-a' : 'pine-b', height: 9.5 };
  if (/tree/.test(k)) {
    return pick < 0.42
      ? { type: 'card', shape: 'pine-a', height: 9.5 }
      : pick < 0.76
        ? { type: 'card', shape: 'pine-b', height: 8.5 }
        : pick < 0.92
          ? { type: 'card', shape: 'broadleaf', height: 6.5 }
          : { type: 'card', shape: 'bare', height: 4.8 };
  }
  if (/grass|tuft/.test(k)) return { type: 'card', shape: 'grass', height: 0.55 };
  if (/scrub|bush|shrub|plant/.test(k)) return { type: 'card', shape: pick < 0.55 ? 'scrub-a' : pick < 0.85 ? 'scrub-b' : 'grass', height: pick < 0.85 ? 1.5 : 0.6 };
  if (/rock|boulder|stone/.test(k)) return { type: 'rock' };
  return null;
}

// --------------------------------------------------------------------------- parts

/** Plastic edge post, 1.05 m: white, dark band with the reflector, sloped top. Faces +Z. */
function markerPostGeometry(): BufferGeometry {
  const b = new PartBuilder();
  b.box(0, 0.35, 0, 0.12, 0.74, 0.07, WHITE_PLASTIC);
  b.box(0, 0.835, 0, 0.12, 0.23, 0.07, BLACK_PLASTIC);
  b.box(0, 0.995, 0, 0.12, 0.09, 0.07, WHITE_PLASTIC, 0.82);
  return b.build();
}

/** Back plate, frame, clamps and post(s) of a sign whose square face is 1 m wide, centred at the origin, +Z. */
function signBackGeometry(posts: 1 | 2): BufferGeometry {
  const b = new PartBuilder();
  b.box(0, 0, -0.016, 0.985, 0.985, 0.012, { ...GALVANISED, tint: [0.3, 0.305, 0.31], rough: 0.6 });
  b.box(0, 0.27, -0.045, 0.8, 0.045, 0.035, DARK_STEEL);
  b.box(0, -0.27, -0.045, 0.8, 0.045, 0.035, DARK_STEEL);
  const xs = posts === 1 ? [0] : [-0.36, 0.36];
  for (const x of xs) b.rod(new Vector3(x, -3.2, -0.1), new Vector3(x, 0.44, -0.1), 0.034, 0.034, 8, GALVANISED, true);
  return b.build();
}

/** Lit sign box on a wall bracket; faces +Z and -Z, bracket towards +X. 0.6 x 0.3 m. */
function exitBoxGeometry(): BufferGeometry {
  const b = new PartBuilder();
  const grey = { ...DARK_STEEL, tint: [0.12, 0.125, 0.13] as [number, number, number], grime: 0.7 };
  b.box(0, 0.165, 0, 0.64, 0.03, 0.13, grey);
  b.box(0, -0.165, 0, 0.64, 0.03, 0.13, grey);
  b.box(-0.31, 0, 0, 0.02, 0.3, 0.13, grey);
  b.box(0.31, 0, 0, 0.02, 0.3, 0.13, grey);
  b.box(0.37, 0, 0, 0.12, 0.05, 0.06, grey);
  b.box(0.425, 0, 0, 0.02, 0.34, 0.16, grey);
  return b.build();
}

/** Jet fan: 0.7 m tube, 3 m long, axis along Z, hung from a ceiling at y = 0. Dark steel, open ends. */
function fanGeometry(): BufferGeometry {
  const b = new PartBuilder();
  const shell: Surf = { tint: [0.075, 0.077, 0.08], metal: 0.35, rough: 0.5, grime: 1 };
  const dark: Surf = { tint: [0.012, 0.012, 0.013], metal: 0, rough: 0.7, grime: 0 };
  const y = FAN_DROP;
  const p = (z: number, dx = 0, dy = 0): Vector3 => new Vector3(dx, y + dy, z);
  b.rod(p(-1.5), p(1.5), 0.33, 0.33, 20, shell);
  for (const e of [-1, 1]) {
    // Bell mouth: a flared rim that catches the light.
    b.rod(p(e * 1.36), p(e * 1.5), 0.335, 0.39, 20, GALVANISED);
    b.rod(p(e * 1.5), p(e * 1.52), 0.39, 0.33, 20, GALVANISED);
    b.rod(p(e * 0.6), p(e * 0.95), 0.13, 0.05, 10, shell, true);
    for (const a of [0, Math.PI / 3, (Math.PI * 2) / 3]) {
      const x = Math.cos(a) * 0.33;
      const h = Math.sin(a) * 0.33;
      b.rod(p(e * 1.44, -x, -h), p(e * 1.44, x, h), 0.008, 0.008, 4, dark);
    }
    b.box(0, y / 2 + 0.05, e * 0.95, 0.05, -y - 0.2, 0.09, shell);
    b.box(0, 0, e * 0.95, 0.34, 0.03, 0.16, shell);
    b.box(0.2, y / 2 + 0.03, e * 0.95, 0.025, -y - 0.12, 0.05, shell);
    b.box(-0.2, y / 2 + 0.03, e * 0.95, 0.025, -y - 0.12, 0.05, shell);
  }
  // Blades: black, seen only as something that closes the tube.
  b.rod(p(-0.02), p(0.02), 0.325, 0.325, 16, dark, true);
  b.rod(p(0.02), p(-0.02), 0.325, 0.325, 16, dark, true);
  // Housing of the red lamp under the front rim.
  b.box(0, y - 0.4, 1.4, 0.07, 0.07, 0.09, shell);
  return b.build();
}

/** Emergency phone: orange cabinet in a dark frame on the wall (+X), under its own lit box. */
function phoneGeometry(): BufferGeometry {
  const b = new PartBuilder();
  const orange: Surf = { tint: [0.52, 0.13, 0.008], metal: 0, rough: 0.45, grime: 0.6 };
  b.box(0.36, 0, 0, 0.12, 1.3, 0.86, { ...DARK_STEEL, tint: [0.03, 0.03, 0.032] });
  b.box(0.24, 0, 0, 0.2, 1.02, 0.6, orange);
  b.box(0.2, 0.56, 0, 0.36, 0.05, 0.74, orange);
  b.box(0.134, 0.16, 0, 0.012, 0.42, 0.42, BLACK_PLASTIC);
  b.box(0.13, -0.26, 0.17, 0.03, 0.14, 0.04, GALVANISED);
  // Box of the lit sign above.
  b.box(0.12, 1.005, 0, 0.44, 0.03, 0.13, DARK_STEEL);
  b.box(0.12, 0.595, 0, 0.44, 0.03, 0.13, DARK_STEEL);
  b.box(-0.09, 0.8, 0, 0.02, 0.4, 0.13, DARK_STEEL);
  b.box(0.38, 0.8, 0, 0.1, 0.44, 0.13, DARK_STEEL);
  return b.build();
}

/** Rough boulder: a displaced icosphere with planar-ish uvs in metres. */
function boulderGeometry(seed: number): BufferGeometry {
  const src = new IcosahedronGeometry(0.5, 2);
  const p = src.getAttribute('position');
  const r = rng(seed);
  const axes = Array.from({ length: 9 }, () => ({
    n: new Vector3(r() - 0.5, (r() - 0.5) * 0.8, r() - 0.5).normalize(),
    d: 0.3 + r() * 0.17,
  }));
  const v = new Vector3();
  const uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p as BufferAttribute, i);
    // Cut by random planes: gives facets with edges instead of a potato.
    for (const a of axes) {
      const over = v.dot(a.n) - a.d;
      if (over > 0) v.addScaledVector(a.n, -over * 0.92);
    }
    v.y *= 0.78;
    p.setXYZ(i, v.x, v.y, v.z);
    uv[i * 2] = v.x * 1.5 + v.z * 0.9 + seed;
    uv[i * 2 + 1] = v.y * 1.5 + v.z * 0.6;
  }
  src.setAttribute('uv', new BufferAttribute(uv, 2));
  src.computeVertexNormals();
  return src;
}

/** Two crossed quads, 1 m high and 1 m wide, standing on y = 0. */
function cardGeometry(): BufferGeometry {
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (const a of [0.35, 0.35 + Math.PI / 2]) {
    const i = pos.length / 3;
    const c = Math.cos(a) * 0.5;
    const s = Math.sin(a) * 0.5;
    pos.push(-c, 0, -s, c, 0, s, c, 1, s, -c, 1, -s);
    for (let k = 0; k < 4; k++) nor.push(-Math.sin(a), 0, Math.cos(a));
    uv.push(0, 0, 1, 0, 1, 1, 0, 1);
    idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nor), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
  g.setIndex(idx);
  return g;
}

// --------------------------------------------------------------------------- placing

/** Growing list of instances for one geometry. */
class Batch {
  readonly matrices: number[] = [];
  readonly extra: Record<string, { size: number; data: number[] }> = {};
  add(m: Matrix4, extra: Record<string, readonly number[]> = {}): void {
    this.matrices.push(...m.elements);
    for (const [name, values] of Object.entries(extra)) {
      const slot = (this.extra[name] ??= { size: values.length, data: [] });
      slot.data.push(...values);
    }
  }
  get count(): number {
    return this.matrices.length / 16;
  }
  mesh(name: string, geometry: BufferGeometry, material: WorldMaterials[keyof WorldMaterials]): InstancedMesh | null {
    if (this.count === 0) return null;
    const mesh = new InstancedMesh(geometry, material as never, this.count);
    mesh.name = name;
    mesh.instanceMatrix = new InstancedBufferAttribute(new Float32Array(this.matrices), 16);
    for (const [key, slot] of Object.entries(this.extra)) {
      geometry.setAttribute(key, new InstancedBufferAttribute(new Float32Array(slot.data), slot.size));
    }
    mesh.computeBoundingSphere();
    mesh.matrixAutoUpdate = false;
    return mesh;
  }
}

export interface PropReport {
  /** Instances drawn per track kind. */
  drawn: Record<string, number>;
  /** Kinds we do not know how to draw. */
  unknown: Record<string, number>;
}

export interface PropMeshes {
  objects: Object3D[];
  report: PropReport;
}

/** Height of a fan's axis relative to the ceiling it hangs from, metres. */
const FAN_DROP = -0.56;

/** Luminance of signs lit from inside (their white parts), cd/m2. */
const EXIT_LIGHT = 90;
const PHONE_LIGHT = 70;
/** Status lamp of a fan, cd/m2, linear RGB. */
const FAN_LAMP: Vec3 = [1700, 40, 8];

/** Retroreflection when new, at 0.2 degrees, cd/(lx m2) of the white parts. How much is left of it: RETRO in materials.ts. */
const RA_CHEVRON = 120;
const RA_BOARD = 100;
const RA_SIGN = 70;
/** 2.0 cd/lx over a 5 x 18 cm patch. */
const RA_POST = 222;
/** 0.4 cd/lx over 4 x 8 cm. */
const RA_RAIL = 125;

export function buildProps(
  props: readonly PropInstance[],
  track: Track,
  materials: WorldMaterials,
  glow: GlowBuilder,
  seed = 3,
): PropMeshes {
  const r = rng(seed);
  const frame = blankFrame();
  const markers = new Batch();
  const backs1 = new Batch();
  const backs2 = new Batch();
  const exits = new Batch();
  const phones = new Batch();
  const fans = new Batch();
  const cards = new Batch();
  const rocks = [new Batch(), new Batch()];
  const retro = new Batch();
  const drawn: Record<string, number> = {};
  const unknown: Record<string, number> = {};

  const base = new Matrix4();
  const local = new Matrix4();
  const q = new Quaternion();
  const pos = new Vector3();
  const size = new Vector3();

  const HALF_TURN = new Quaternion().setFromAxisAngle(UP, Math.PI);
  const plate = (parent: Matrix4, turn: Quaternion, x: number, y: number, z: number, w: number, h: number, f: SignFace, ra: number, soil: number): void => {
    local.compose(pos.set(x, y, z), turn, size.set(w, h, 1)).premultiply(parent);
    pos.setFromMatrixPosition(local);
    // Columns 0 and 1 of the matrix are the plate's width and height vectors.
    const e = local.elements;
    const width = Math.hypot(e[0]!, e[1]!, e[2]!);
    const height = Math.hypot(e[4]!, e[5]!, e[6]!);
    retro.add(local, { iCell: signCell(f), iKind: [ra, soil, width, height], iPos: [pos.x, pos.y, pos.z] });
  };
  const face = (parent: Matrix4, x: number, y: number, z: number, w: number, h: number, f: SignFace, ra: number, soil: number): void =>
    plate(parent, NO_TURN, x, y, z, w, h, f, ra, soil);
  const backFace = (x: number, y: number, z: number, w: number, h: number, f: SignFace, ra: number, soil: number): void =>
    plate(base, HALF_TURN, x, y, z, w, h, f, ra, soil);

  const turnAt = (s: number): number => {
    // The bend may start a little after the sign: look ahead.
    let k = 0;
    for (const ds of [0, 20, 45, 80]) {
      track.frameAt((s + ds) % track.length, frame);
      if (Math.abs(frame.curvature) > Math.abs(k)) k = frame.curvature;
    }
    return k;
  };

  /**
   * Fitting on a tunnel wall. The frame it is built in has +X towards the wall
   * and +Z towards the driver; the origin is 0.43 m off the wall, at `height`
   * above the road unless the track already lifted the prop off the ground.
   */
  const onWall = (p: PropInstance, height: number): void => {
    track.frameAt(p.s, frame);
    const wall = p.d < 0 ? -1 : 1;
    const limit = wall < 0 ? frame.leftLimit : frame.rightLimit;
    const above = p.position[1] - (frame.position[1] + frame.right[1] * p.d);
    const y = above > 0.6 ? p.position[1] : p.position[1] + height;
    const d = limit - wall * 0.435;
    const flat = Math.hypot(frame.right[0], frame.right[2]);
    pos.set(frame.position[0] + (frame.right[0] / flat) * d, y, frame.position[2] + (frame.right[2] / flat) * d);
    const heading = Math.atan2(-frame.tangent[0], -frame.tangent[2]);
    // On the left wall the fitting is turned about: its +X must still meet the wall.
    base.compose(pos, q.setFromAxisAngle(UP, wall > 0 ? heading : heading + Math.PI), size.set(1, 1, 1));
  };
  /** Light the fitting throws on the wall beside it: `long` metres each way along the tunnel. */
  const spillOnWall = (long: number, up: number, y: number, rgb: Vec3): void => {
    const c = ([z, h]: readonly [number, number]): Vector3 => new Vector3(0.415, y + h, z).applyMatrix4(base);
    glow.spill([c([-long, -up]), c([long, -up]), c([long, up]), c([-long, up])], rgb);
  };

  for (const p of props) {
    const c = classify(p.kind, turnAt(p.s), r());
    if (!c) {
      unknown[p.kind] = (unknown[p.kind] ?? 0) + 1;
      continue;
    }
    if (c.type === 'ignored') continue;
    drawn[p.kind] = (drawn[p.kind] ?? 0) + 1;
    const [x, y, z] = p.position;
    const k = p.scale || 1;
    const wobble = (r() - 0.5) * 0.09;
    switch (c.type) {
      case 'marker': {
        // Nothing beside a road stands quite straight for long.
        q.setFromAxisAngle(UP, p.yaw + wobble);
        q.multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), (r() - 0.5) * 0.08));
        base.compose(pos.set(x, y, z), q, size.set(k, k, k));
        markers.add(base);
        face(base, 0, 0.835, 0.0365, 0.05, 0.18, p.d > 0 ? 'reflector-red' : 'reflector-white', RA_POST, 0.5);
        break;
      }
      case 'sign': {
        const w = c.size * k;
        q.setFromAxisAngle(UP, p.yaw + wobble * 0.5);
        q.multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), (r() - 0.5) * 0.035));
        base.compose(pos.set(x, y + c.height * k, z), q, size.set(w, w, w));
        (c.posts === 1 ? backs1 : backs2).add(base);
        face(base, 0, 0, 0, 1, 1, c.face, c.face.startsWith('chevron') ? RA_CHEVRON : /brake|hazard/.test(c.face) ? RA_BOARD : RA_SIGN, 0.75);
        break;
      }
      case 'exitSign': {
        onWall(p, 2.3);
        exits.add(base);
        // The runner heads for the wall the door is in, whichever side you come from.
        face(base, 0, 0, 0.062, 0.6, 0.3, 'exit-right', -EXIT_LIGHT, 0.35);
        backFace(0, 0, -0.062, 0.6, 0.3, 'exit-left', -EXIT_LIGHT, 0.35);
        spillOnWall(1.5, 1.1, 0, [0.1, 8, 1.4]);
        break;
      }
      case 'phone':
        onWall(p, 1.35);
        phones.add(base);
        face(base, 0.12, 0.8, 0.062, 0.4, 0.38, 'phone', -PHONE_LIGHT, 0.35);
        backFace(0.12, 0.8, -0.062, 0.4, 0.38, 'phone', -PHONE_LIGHT, 0.35);
        spillOnWall(1.7, 1.3, 0.6, [8, 2.1, 0.03]);
        break;
      case 'fan': {
        base.compose(pos.set(x, y, z), q.setFromAxisAngle(UP, p.yaw), size.set(k, k, k));
        fans.add(base);
        const lamp = new Vector3(0, FAN_DROP - 0.4, 1.46).applyMatrix4(base);
        glow.point(lamp.x, lamp.y, lamp.z, 0.032, FAN_LAMP);
        break;
      }
      case 'railReflector':
        // The track puts one every 12 m. On a real rail many are gone, so what is left is uneven.
        if (r() < 0.55) break;
        base.compose(pos.set(x, y, z), q.setFromAxisAngle(UP, p.yaw), size.set(1, 1, 1));
        face(base, 0, 0, 0, 0.04, 0.08, p.d > 0 ? 'reflector-red' : 'reflector-white', RA_RAIL, 0.5);
        break;
      case 'card': {
        const h = c.height * k * (0.75 + r() * 0.55);
        const w = h * cardAspect(c.shape);
        q.setFromAxisAngle(UP, p.yaw + r() * 6.28);
        base.compose(pos.set(x, y - 0.08 * h * r() - 0.04, z), q, size.set(w, h, w));
        // Drawn dark for the slopes; what stands low and near the road is meant to answer the headlights.
        const tone = /pine|broadleaf/.test(c.shape) ? 0.5 + r() * 0.45 : 0.95 + r() * 0.6;
        cards.add(base, { iCell: cardCell(c.shape), iTone: [tone * (0.9 + r() * 0.35), tone, tone * (0.7 + r() * 0.3), 0] });
        break;
      }
      case 'rock':
        q.setFromAxisAngle(UP, p.yaw + r() * 6.28);
        q.multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), (r() - 0.5) * 0.7));
        base.compose(pos.set(x, y + 0.1 * k, z), q, size.set(k * (0.8 + r() * 0.5), k * (0.7 + r() * 0.4), k * (0.8 + r() * 0.5)));
        rocks[r() < 0.5 ? 0 : 1]!.add(base);
        break;
    }
  }

  const quad = new PlaneGeometry(1, 1);
  const objects = [
    markers.mesh('marker posts', markerPostGeometry(), materials.metal),
    backs1.mesh('sign posts', signBackGeometry(1), materials.metal),
    backs2.mesh('sign frames', signBackGeometry(2), materials.metal),
    exits.mesh('exit signs', exitBoxGeometry(), materials.metal),
    fans.mesh('jet fans', fanGeometry(), materials.metal),
    phones.mesh('emergency phones', phoneGeometry(), materials.metal),
    retro.mesh('signs and reflectors', quad, materials.retro),
    cards.mesh('scrub and trees', cardGeometry(), materials.card),
    rocks[0]!.mesh('rocks a', boulderGeometry(4), materials.rock),
    rocks[1]!.mesh('rocks b', boulderGeometry(9), materials.rock),
  ].filter((o): o is InstancedMesh => o !== null);
  return { objects, report: { drawn, unknown } };
}
