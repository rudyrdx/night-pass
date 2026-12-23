/** What is fixed to the ground: light masts, the blocks and fence round the edge, sheds and a tower far off. */
import { Vector3 } from 'three/webgpu';
import { EDGE, MAST_FOOT, MAST_HEIGHT, type YardProp } from '../track-yard';
import { DARK_STEEL, GALVANISED, PartBuilder, type Surf } from '../world-city/geo';
import { rng } from '../world-city/noise';
import type { LightBuilder } from './materials';

const CONCRETE: Surf = { tint: [0.24, 0.235, 0.22], metal: 0, rough: 0.85, grime: 0.9 };
const BAND_YELLOW: Surf = { tint: [0.42, 0.25, 0.03], metal: 0, rough: 0.6, grime: 0.7 };
const BAND_BLACK: Surf = { tint: [0.025, 0.025, 0.027], metal: 0, rough: 0.6, grime: 0.4 };
const RUBBER: Surf = { tint: [0.02, 0.02, 0.021], metal: 0, rough: 0.7, grime: 0.7 };
const SHEET: Surf = { tint: [0.085, 0.09, 0.092], metal: 0.2, rough: 0.6, grime: 0.9 };
const DOOR: Surf = { tint: [0.055, 0.065, 0.07], metal: 0.2, rough: 0.55, grime: 0.9 };

export const SODIUM: readonly [number, number, number] = [2.027, 0.791, 0.043];
/** Lit floodlight glass, cd/m2, seen from where its beam goes. */
const LENS = 26000;

function mast(b: PartBuilder, glow: LightBuilder, p: YardProp, middle: boolean): void {
  const [x, y, z] = p.position;
  const at = (dx: number, h: number, dz: number): Vector3 => new Vector3(x + dx, y + h, z + dz);
  const top = MAST_HEIGHT + 0.6;
  if (middle) {
    // The foot is what the car would hit: round concrete with a warning band and a row of old tyres on top.
    b.rod(at(0, -0.2, 0), at(0, 0.95, 0), MAST_FOOT, MAST_FOOT * 0.97, 28, CONCRETE, true);
    const n = 28;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * 2 * Math.PI;
      const c = ((i + 1) / n) * 2 * Math.PI;
      const r = MAST_FOOT + 0.006;
      const q = (t: number, h: number): Vector3 => at(Math.sin(t) * r, h, Math.cos(t) * r);
      b.quad(q(a, 0.5), q(c, 0.5), q(c, 0.86), q(a, 0.86), i % 4 < 2 ? BAND_YELLOW : BAND_BLACK);
    }
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * 2 * Math.PI;
      b.rod(at(Math.sin(a) * 1.05, 0.95, Math.cos(a) * 1.05), at(Math.sin(a) * 1.05, 1.17, Math.cos(a) * 1.05), 0.3, 0.3, 10, RUBBER, true);
    }
  } else {
    b.box(x, y + 0.35, z, 1.6, 0.9, 1.6, CONCRETE);
  }
  b.rod(at(0, 0, 0), at(0, top, 0), middle ? 0.36 : 0.3, 0.13, 12, GALVANISED);
  b.box(x, y + 1.9, z + 0.33, 0.4, 0.8, 0.16, DARK_STEEL);
  // The ring of floodlights: all round in the middle, a fan towards the apron at the edge.
  const lamps = middle ? 8 : 5;
  b.rod(at(0, MAST_HEIGHT - 0.1, 0), at(0, MAST_HEIGHT + 0.05, 0), 1.15, 1.15, 16, DARK_STEEL);
  const inwards = Math.atan2(-x, -z);
  for (let i = 0; i < lamps; i++) {
    const a = middle ? (i / lamps) * 2 * Math.PI : inwards + (i - (lamps - 1) / 2) * 0.55;
    const out = new Vector3(Math.sin(a), 0, Math.cos(a));
    const side = new Vector3(out.z, 0, -out.x);
    const c = at(out.x * 1.45, MAST_HEIGHT, out.z * 1.45);
    // The glass leans down by some thirty degrees.
    const face = (u: number, v: number, lift: number): Vector3 =>
      c.clone().addScaledVector(side, u).addScaledVector(out, 0.12 - v * 0.42 + lift * 0.8).add(new Vector3(0, v * 0.75 - lift * 0.45, 0));
    const h = 0.3;
    const w = 0.34;
    b.quad(face(-w - 0.05, -h - 0.05, -0.02), face(w + 0.05, -h - 0.05, -0.02), face(w + 0.05, h + 0.05, -0.02), face(-w - 0.05, h + 0.05, -0.02), DARK_STEEL);
    b.box(c.x - out.x * 0.14, c.y, c.z - out.z * 0.14, 0.5, 0.42, 0.5, DARK_STEEL, 0.7);
    glow.surface([face(-w, -h, 0.02), face(w, -h, 0.02), face(w, h, 0.02), face(-w, h, 0.02)], SODIUM, LENS);
  }
}

/** Concrete blocks set end to end along the edge, and posts for the fence on them. */
function edge(b: PartBuilder, heightAt: (x: number, z: number) => number): void {
  const n = 288;
  const r = EDGE + 0.32;
  const point = (i: number, out: number, h: number): Vector3 => {
    const a = (i / n) * 2 * Math.PI;
    const x = Math.sin(a) * (r + out);
    const z = -Math.cos(a) * (r + out);
    return new Vector3(x, heightAt(x, z) + h, z);
  };
  const rnd = rng(9);
  for (let i = 0; i < n; i++) {
    const tone = 0.75 + rnd() * 0.5;
    const s: Surf = { ...CONCRETE, tint: [0.2 * tone, 0.196 * tone, 0.184 * tone] };
    const a = i + 0.012;
    const c = i + 0.988;
    const slope = (k: number, h0: number, o0: number, h1: number, o1: number): void =>
      k > 0 ? b.quad(point(a, o0, h0), point(c, o0, h0), point(c, o1, h1), point(a, o1, h1), s) : b.quad(point(c, o0, h0), point(a, o0, h0), point(a, o1, h1), point(c, o1, h1), s);
    // Face towards the apron: a steep foot and a steeper wall, then the top.
    slope(-1, -0.1, -0.3, 0.3, -0.16);
    slope(-1, 0.3, -0.16, 0.85, -0.1);
    slope(-1, 0.85, -0.1, 0.85, 0.12);
    if (i % 2 === 0) b.rod(point(i, 0.45, -0.1), point(i, 0.45, 2.7), 0.035, 0.03, 5, GALVANISED);
  }
}

/** A long shed with a round roof: `yaw` turns its doors, which are on +z. */
function shed(b: PartBuilder, glow: LightBuilder, x: number, z: number, yaw: number, wide: number, deep: number, wall: number, rise: number, lit: number): void {
  b.matrix.makeRotationY(yaw).setPosition(x, -2, z);
  const w = wide / 2;
  const d = deep / 2;
  const n = 10;
  const V = (px: number, py: number, pz: number): Vector3 => new Vector3(px, py, pz);
  b.quad(V(-w, 0, d), V(w, 0, d), V(w, wall, d), V(-w, wall, d), SHEET);
  b.quad(V(w, 0, d), V(w, 0, -d), V(w, wall, -d), V(w, wall, d), SHEET);
  b.quad(V(-w, 0, -d), V(-w, 0, d), V(-w, wall, d), V(-w, wall, -d), SHEET);
  const arch = (i: number): [number, number] => {
    const a = Math.PI * (1 - i / n);
    return [Math.cos(a) * w, wall + Math.sin(a) * rise];
  };
  for (let i = 0; i < n; i++) {
    const [x0, y0] = arch(i);
    const [x1, y1] = arch(i + 1);
    b.quad(V(x0, y0, d), V(x1, y1, d), V(x1, y1, -d), V(x0, y0, -d), SHEET);
    b.quad(V(x0, wall, d), V(x1, wall, d), V(x1, y1, d), V(x0, y0, d), SHEET);
  }
  for (let i = -2; i < 2; i++) b.quad(V(i * w * 0.42 + 0.2, 0, d + 0.12), V((i + 1) * w * 0.42 - 0.2, 0, d + 0.12), V((i + 1) * w * 0.42 - 0.2, wall * 0.92, d + 0.12), V(i * w * 0.42 + 0.2, wall * 0.92, d + 0.12), DOOR);
  const at = (px: number, py: number, pz: number): Vector3 => V(px, py, pz).applyMatrix4(b.matrix);
  // One lamp over the doors, and a light somebody left on in the office.
  const lamp = at(-w * 0.55, wall * 0.98, d + 0.5);
  glow.point(lamp, 0.16, SODIUM, 7000);
  glow.spill([at(-w * 0.95, 0.2, d + 0.2), at(-w * 0.15, 0.2, d + 0.2), at(-w * 0.15, wall, d + 0.2), at(-w * 0.95, wall, d + 0.2)], SODIUM, 0.7);
  if (lit > 0) for (let i = 0; i < lit; i++) glow.surface([at(w * 0.6 + i * 2.1, 3.4, d + 0.14), at(w * 0.6 + i * 2.1 + 1.5, 3.4, d + 0.14), at(w * 0.6 + i * 2.1 + 1.5, 4.7, d + 0.14), at(w * 0.6 + i * 2.1, 4.7, d + 0.14)], [1.29, 0.96, 0.56], 9);
  b.matrix.identity();
}

function tower(b: PartBuilder, glow: LightBuilder, x: number, z: number): void {
  b.box(x, 9, z, 6, 22, 6, SHEET);
  b.box(x, 21.4, z, 9.4, 3.4, 9.4, DOOR);
  b.box(x, 23.5, z, 10.4, 0.6, 10.4, SHEET);
  b.rod(new Vector3(x, 23.5, z), new Vector3(x, 31, z), 0.1, 0.05, 6, GALVANISED);
  // A dim light in the cab, on the side towards the apron, and the red lamp nobody switched off.
  const n = new Vector3(-x, 0, -z).normalize();
  const s = new Vector3(n.z, 0, -n.x);
  const c = new Vector3(x, 21.5, z).addScaledVector(n, 6.8);
  const q = (u: number, v: number): Vector3 => c.clone().addScaledVector(s, u).add(new Vector3(0, v, 0));
  glow.surface([q(-3.6, -0.7), q(1.2, -0.7), q(1.2, 0.7), q(-3.6, 0.7)], [0.6, 1.1, 0.9], 1.6);
  glow.beacon(new Vector3(x, 31.2, z));
}

export function buildStructures(props: readonly YardProp[], glow: LightBuilder, heightAt: (x: number, z: number) => number): PartBuilder {
  const b = new PartBuilder();
  for (const p of props) if (p.kind === 'mast') mast(b, glow, p, Math.hypot(p.position[0], p.position[2]) < 1);
  edge(b, heightAt);
  const far = (compass: number, r: number): [number, number, number] => {
    const a = (compass * Math.PI) / 180;
    return [Math.sin(a) * r, -Math.cos(a) * r, Math.atan2(-Math.sin(a), Math.cos(a))];
  };
  const place = (compass: number, r: number, wide: number, deep: number, wall: number, rise: number, lit = 0): void => {
    const [x, z, yaw] = far(compass, r);
    shed(b, glow, x, z, yaw, wide, deep, wall, rise, lit);
  };
  place(343, 326, 52, 40, 8, 7, 3);
  place(357, 330, 52, 40, 8, 7);
  place(12, 336, 58, 44, 9, 8);
  place(96, 330, 40, 26, 6, 4, 2);
  place(236, 340, 64, 46, 10, 8);
  place(250, 334, 34, 24, 5, 3, 2);
  const [tx, tz] = far(28, 322);
  tower(b, glow, tx, tz);
  // Lights of houses and a road, a few kilometres off.
  const rnd = rng(71);
  for (let i = 0; i < 70; i++) {
    const cluster = [55, 60, 150, 190, 205, 290][Math.floor(rnd() * 6)]!;
    const [x, z] = far(cluster + (rnd() - 0.5) * 26, 900 + rnd() * 900);
    glow.point(new Vector3(x, 2 + rnd() * 26, z), 0.5, rnd() < 0.7 ? SODIUM : [0.95, 1, 1.1], 900 + rnd() * 2600);
  }
  return b;
}
