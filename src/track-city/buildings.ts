/** Where the buildings stand: street fronts, towers beside the expressway, and more towers behind them. */
import type { Vec3 } from '../core/types';
import { hash2, makeRng } from '../track/math';
import { Area } from './course';
import { Edge, GROUND, type Shape } from './shape';

export interface Building {
  /** Centre of the footprint, and its base. */
  x: number;
  y: number;
  z: number;
  /** Local +Z of the building faces the road. Rotation about world +Y. */
  yaw: number;
  /** Along local x and z, and up, metres. */
  width: number;
  depth: number;
  height: number;
  tower: boolean;
  /** 0..1, one per building. */
  seed: number;
  /** Share of windows lit. */
  lit: number;
  /** Nearest place on the course, and the side of it: -1 left, 1 right. */
  s: number;
  side: number;
  /** In the first row beside the road, with its front to it. */
  front: boolean;
  /** Carries something of its own. */
  role?: 'screen';
}

/** Ground something else needs: a rectangle no building may touch. */
export interface Reserved {
  x: number;
  z: number;
  yaw: number;
  width: number;
  depth: number;
}

const overlaps = (a: Reserved, b: Reserved): boolean => {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  for (const yaw of [a.yaw, a.yaw + Math.PI / 2, b.yaw, b.yaw + Math.PI / 2]) {
    const ux = Math.cos(yaw);
    const uz = -Math.sin(yaw);
    const reach = (r: Reserved): number =>
      (Math.abs(ux * Math.cos(r.yaw) - uz * Math.sin(r.yaw)) * r.width + Math.abs(ux * Math.sin(r.yaw) + uz * Math.cos(r.yaw)) * r.depth) / 2;
    if (Math.abs(dx * ux + dz * uz) > reach(a) + reach(b)) return false;
  }
  return true;
};

/** Yaw that turns local +Z towards the road from one side of it. */
export function facingRoad(shape: Shape, s: number, side: number): number {
  return shape.yawAt(s) + (side < 0 ? Math.PI / 2 : -Math.PI / 2);
}

export function placeBuildings(shape: Shape, reserved: readonly Reserved[]): Building[] {
  const { length: L } = shape;
  const rng = makeRng(shape.seed * 613 + 11);
  const out: Building[] = [];
  const p: Vec3 = [0, 0, 0];
  const near = (r: Reserved, list: readonly Reserved[]): boolean =>
    list.some((o) => Math.hypot(o.x - r.x, o.z - r.z) < 0.72 * (Math.hypot(o.width, o.depth) + Math.hypot(r.width, r.depth)) && overlaps(o, r));
  /** Smallest distance between a footprint and any road, sampled every few metres. */
  const gap = (r: Reserved): number => {
    let least = Infinity;
    const nx = Math.ceil(r.width / 4);
    const nz = Math.ceil(r.depth / 4);
    const c = Math.cos(r.yaw);
    const s = Math.sin(r.yaw);
    for (let i = 0; i <= nx; i++) {
      for (let j = 0; j <= nz; j++) {
        const lx = (i / nx - 0.5) * r.width;
        const lz = (j / nz - 0.5) * r.depth;
        const x = r.x + lx * c + lz * s;
        const z = r.z - lx * s + lz * c;
        if (shape.inCanal(x, z, 0.7)) return -1;
        least = Math.min(least, shape.clearance(x, z));
        if (least < 0) return least;
      }
    }
    return least;
  };
  const build = (r: Reserved, height: number, tower: boolean, s: number, side: number, front: boolean, lit: number, role?: 'screen'): Building => {
    const b: Building = {
      ...r,
      y: GROUND,
      height,
      tower,
      seed: hash2(out.length, 5, shape.seed + 19),
      lit,
      s: shape.q.wrap(s),
      side,
      front,
    };
    if (role) b.role = role;
    out.push(b);
    return b;
  };
  /** A building with its front `offset` metres behind the limit, pushed back until it stands clear. */
  const row = (s: number, side: number, width: number, depth: number, offset: number, slack: number, room: number): Reserved | null => {
    const yaw = facingRoad(shape, s, side);
    for (let push = 0; push <= slack; push += 0.6) {
      shape.place(s, side * (shape.limit(side, s) + offset + push + depth / 2), 0, p);
      const r: Reserved = { x: p[0], z: p[2], yaw, width, depth };
      if (gap(r) < room) continue;
      return near(r, out) || near(r, reserved) ? null : r;
    }
    return null;
  };

  // The tower with the screen stands on the outside of the second kink, straight ahead of the driver.
  const kink = shape.segment('tower kink 2');
  const at = kink.startS + 68;
  const screen = row(at, -1, 34, 30, 13, 12, 6);
  if (!screen) throw new Error('no room for the screen tower');
  build(screen, 168, true, at, -1, false, 0.14, 'screen');

  // Street fronts, shoulder to shoulder.
  for (const side of [-1, 1]) {
    let s = 2;
    while (s < L) {
      const area = shape.area(s);
      const canyon = shape.edge(s) === Edge.Front;
      if (area === Area.Deck || area === Area.Ramp) {
        s += 6;
        continue;
      }
      const width = 12 + 14 * rng();
      const depth = 12 + 12 * rng();
      const height = canyon ? 14 + 26 * rng() * rng() + (rng() < 0.2 ? 14 : 0) : 9 + 21 * rng();
      const offset = canyon ? 0.35 : area === Area.Boulevard ? 1.2 + 2 * rng() : 2.2 + 3 * rng();
      const r = row(s + width / 2, side, width, depth, offset, canyon ? 4 : 7, canyon ? 0.3 : 1);
      if (r) {
        build(r, height, false, s + width / 2, side, true, 0.12 + 0.13 * rng());
        s += width + (canyon ? 0.4 : rng() < 0.25 ? 3 + 6 * rng() : 0.6);
      } else s += 3;
    }
  }
  // Towers beside the expressway and the ramps.
  for (const side of [-1, 1]) {
    let s = 8;
    while (s < L) {
      const area = shape.area(s);
      if (area !== Area.Deck && area !== Area.Ramp) {
        s += 6;
        continue;
      }
      const width = 20 + 20 * rng();
      const depth = 20 + 18 * rng();
      const r = row(s + width / 2, side, width, depth, 5 + 14 * rng() * rng(), 12, 4);
      if (r) {
        const tall = rng() < 0.72;
        build(r, tall ? 60 + 120 * rng() * rng() : 16 + 16 * rng(), tall, s + width / 2, side, true, 0.12 + 0.1 * rng());
        s += width + 4 + 16 * rng();
      } else s += 5;
    }
  }
  // Behind the first row: older blocks low between tall towers, out to where the painted skyline takes over.
  for (let n = 0; n < 2600; n++) {
    const s = rng() * L;
    const side = rng() < 0.5 ? -1 : 1;
    const dist = 22 + 125 * Math.pow(rng(), 0.8);
    const tall = rng() < 0.45;
    const size = tall ? 20 + 25 * rng() : 13 + 17 * rng();
    const width = size * (0.8 + 0.4 * rng());
    const depth = size * (0.8 + 0.4 * rng());
    const height = tall ? 60 + 160 * Math.pow(rng(), 1.8) : 12 + 18 * rng();
    const lit = 0.12 + 0.1 * rng();
    const r = row(s, side, width, depth, dist, 0, 10);
    // Streets between them.
    if (!r || near({ ...r, width: width + 7, depth: depth + 7 }, out)) continue;
    build(r, height, tall, s, side, false, lit);
  }
  return out;
}
