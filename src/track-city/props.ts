/**
 * Things the renderer places by instancing, and the lamps.
 *
 * Kinds shared with the mountain keep its conventions (src/track/props.ts):
 * local +Z points back along the road at the arriving driver. The city's own
 * kinds are in CITY_PROP_KINDS. Signs carry three numbers packed in `variant`.
 */
import type { LightInstance, PropInstance, Vec3 } from '../core/types';
import { DEG, hash2, makeRng } from '../track/math';
import { facingRoad, type Building, type Reserved } from './buildings';
import { Area } from './course';
import { Edge, GROUND, PARAPET_HEIGHT, type Shape } from './shape';
import { GRID_S, ROAD_MARKINGS, START_S, lanesAt, wrapDelta } from './surface';

/** Linear RGB of luminance 1, from the city map document. A light's colour is the same triple scaled to a peak of 1. */
export const SIGN_COLOURS = [
  ['magenta', [3.47, 0.17, 1.91]],
  ['cyan', [0.07, 1.23, 1.45]],
  ['blue', [0.3, 0.93, 3.73]],
  ['violet', [2.11, 0.38, 3.84]],
  ['red', [4.11, 0.16, 0.12]],
  ['orange', [3.2, 0.42, 0.05]],
  ['green', [0.07, 1.33, 0.47]],
  ['white_warm', [1.29, 0.96, 0.56]],
  ['white_cold', [0.89, 1.01, 1.24]],
] as const satisfies readonly (readonly [string, Vec3])[];

const enum Hue { Magenta, Cyan, Blue, Violet, Red, Orange, Green, Warm, Cold }

/** Lettering cells per kind of sign: rows of the shared atlas. */
export const SIGN_CELLS = { sign_blade: 16, sign_tube: 8, sign_box: 12, sign_stack: 4, shop_window: 1, screen: 1 } as const;
export type SignKind = keyof typeof SIGN_CELLS;

export interface CityProp extends PropInstance {
  /** Width (local x), height and depth (local z) in metres, `scale` already applied. */
  size: Vec3;
  /** Signs only: cell + 32 * colour + 512 when a light belongs to it. Colour is an index into SIGN_COLOURS. */
  variant?: number;
}

export function packSign(cell: number, colour: number, hero: boolean): number {
  return cell + 32 * colour + (hero ? 512 : 0);
}

export function unpackSign(variant: number): { cell: number; colour: number; hero: boolean } {
  return { cell: variant & 31, colour: (variant >> 5) & 15, hero: (variant & 512) !== 0 };
}

/** The city's own kinds: size at scale 1 and what they are. Position is the middle of the foot unless noted. */
export const CITY_PROP_KINDS: Readonly<Record<string, { size: Vec3; note: string }>> = {
  sign_blade: { size: [1.2, 6, 0.3], note: 'upright sign on a bracket, both faces lit, +Z at the arriving driver; position is the middle of its lower edge' },
  sign_tube: { size: [2, 4, 0.15], note: 'neon tubes on a frame; position is the middle of its lower edge' },
  sign_box: { size: [3, 1, 0.3], note: 'shop fascia, +Z into the street; position is the middle of its lower edge' },
  sign_stack: { size: [5, 1.2, 0.3], note: 'hung across the canyon on wires; position is the middle of its lower edge' },
  shop_window: { size: [4, 2.5, 0.05], note: 'lit window flush in a front, +Z into the street; position is the middle of its lower edge' },
  screen: { size: [12, 18, 0.4], note: 'the tower screen; position is the middle of its lower edge' },
  gantry: { size: [12, 6.5, 0.6], note: 'frame over the road, 6.5 clear; size[0] is the distance between its legs; position is the road under its middle' },
  signal: { size: [0.4, 5.5, 0.4], note: 'traffic signal on a pole; its light is signal_flash' },
  lampPost: { size: [0.2, 8, 0.2], note: 'as on the mountain: +X points to the road, arm 3.4 long to the matching light' },
  lamp_wire: { size: [11, 0.4, 0.4], note: 'street lamp hung in the middle of a wire between two fronts; position is the lamp, size[0] the wire' },
  pillar: { size: [1.5, 6.1, 1.5], note: 'round or square concrete column under the flyover or the viaduct; size[1] reaches the deck' },
  flyover: { size: [30, 1.2, 12], note: 'one span of the scenery flyover: 30 along local x, 12 wide; position is the middle of the ground under it, deck underside 6.1 up, top 7.3' },
  viaduct: { size: [30, 1.2, 9], note: 'one span of the scenery viaduct over the underpass, same layout as flyover' },
  tram_stop: { size: [12, 2.8, 2], note: 'shelter behind the pavement, open side +Z to the road; its light is street_led' },
  pedestrian_bridge: { size: [15, 1.4, 3], note: 'footbridge, 5.5 clear; size[0] is the span between its towers; position is the road under its middle' },
  steam_vent: { size: [0.8, 0.02, 0.8], note: 'grate set flush in the pavement; the plume rises from it' },
  bollard: { size: [0.2, 0.9, 0.2], note: 'post with a reflector, standing on the barrier' },
  sky_tower: { size: [46, 320, 46], note: 'the landmark: violet strip up one corner, red lamps on top' },
};

/** Kinds that src/world and src/road already know, and their face size. */
const SHARED: Readonly<Record<string, Vec3>> = {
  studWhite: [0.11, 0.02, 0.1],
  studAmber: [0.11, 0.02, 0.1],
  railReflectorLeft: [0.07, 0.09, 0.02],
  railReflectorRight: [0.07, 0.09, 0.02],
  chevronLeft: [0.72, 0.72, 0.03],
  chevronRight: [0.72, 0.72, 0.03],
  brakeBoard150: [0.8, 0.8, 0.03],
  brakeBoard100: [0.8, 0.8, 0.03],
  brakeBoard50: [0.8, 0.8, 0.03],
  tunnel_exit_sign: [0.6, 0.3, 0.05],
};

const SODIUM: Vec3 = [1, 0.39, 0.02];
const LED: Vec3 = [0.71, 0.81, 1];
const LAMP_HEIGHT = 8;
const LAMP_ARM = 3.4;
export const SKY_TOWER = { x: 90, z: -20 };
/** Most lamps within 40 m of any point of the road, tunnel lamps aside. */
const CROWD = 6;
const CROWD_RADIUS = 40;

/** Candela a lit sign of each kind throws at the road. */
const THROW: Record<SignKind, number> = { sign_blade: 1800, sign_tube: 2400, sign_box: 450, sign_stack: 1200, shop_window: 500, screen: 32000 };

const peak = (c: Vec3): Vec3 => {
  const m = Math.max(...c);
  return [c[0] / m, c[1] / m, c[2] / m];
};

export interface CityFurniture {
  props: CityProp[];
  lights: LightInstance[];
}

/** Spans of the two scenery bridges: middle of each, and the way they run. */
interface Bridge {
  kind: 'flyover' | 'viaduct';
  yaw: number;
  spans: { x: number; z: number }[];
}

function bridges(shape: Shape): Bridge[] {
  const p: Vec3 = [0, 0, 0];
  const out: Bridge[] = [];
  const lay = (kind: Bridge['kind'], x: number, z: number, yaw: number, from: number, to: number): void => {
    const spans: { x: number; z: number }[] = [];
    for (let k = from; k <= to; k++) spans.push({ x: x + 30 * k * Math.cos(yaw), z: z - 30 * k * Math.sin(yaw) });
    out.push({ kind, yaw, spans });
  };
  // Across both legs of the hairpin, square to them, over the middle of the turn.
  const mid = shape.middle('flyover hairpin');
  shape.place(mid, -11.5, 0, p);
  lay('flyover', p[0], p[2], shape.yawAt(mid - 40), -2, 3);
  const under = (shape.marks.tunnel.startS + shape.marks.tunnel.endS) / 2;
  shape.place(under, 0, 0, p);
  lay('viaduct', p[0], p[2], shape.yawAt(under) + Math.PI / 2 + 0.25, -2, 2);
  return out;
}

const tramStop = (shape: Shape): { s: number; d: number } => {
  const s = shape.segment('boulevard').startS + 105;
  return { s, d: -(shape.limit(-1, s) + 1.6) };
};

/** Ground the buildings must leave free. */
export function reservedGround(shape: Shape): Reserved[] {
  const out: Reserved[] = [{ ...SKY_TOWER, yaw: 0, width: 56, depth: 56 }];
  for (const b of bridges(shape)) {
    for (const q of b.spans) out.push({ ...q, yaw: b.yaw, width: 31, depth: b.kind === 'flyover' ? 14 : 11 });
  }
  const p: Vec3 = [0, 0, 0];
  const t = tramStop(shape);
  shape.place(t.s, t.d, 0, p);
  out.push({ x: p[0], z: p[2], yaw: facingRoad(shape, t.s, -1), width: 14, depth: 3 });
  return out;
}

export function furnish(shape: Shape, buildings: readonly Building[]): CityFurniture {
  const { t, q, length: L, marks } = shape;
  const rng = makeRng(shape.seed * 331 + 7);
  const props: CityProp[] = [];
  const lights: LightInstance[] = [];
  const p: Vec3 = [0, 0, 0];

  const add = (kind: string, s: number, d: number, y: number, turn = 0, scale = 1, size?: Vec3): CityProp => {
    const w = q.wrap(s);
    shape.place(w, d, y, p);
    const base = size ?? CITY_PROP_KINDS[kind]?.size ?? SHARED[kind];
    if (!base) throw new Error(`prop kind ${kind} has no size`);
    const prop: CityProp = {
      kind,
      position: [p[0], p[1], p[2]],
      yaw: shape.yawAt(w) + turn,
      scale,
      s: w,
      d,
      size: size ? size : [base[0] * scale, base[1] * scale, base[2] * scale],
    };
    props.push(prop);
    return prop;
  };
  /** Same, for something placed in the world and not from the road. */
  const stand = (kind: string, x: number, y: number, z: number, yaw: number, scale = 1, size?: Vec3): CityProp => {
    q.project(x, z);
    const { s, d } = q;
    const prop = add(kind, s, d, y, 0, scale, size);
    prop.position = [x, y, z];
    prop.yaw = yaw;
    return prop;
  };
  const foot = (s: number, side: number): number => shape.surfaceY(s, side * shape.limit(side, s));

  // ---------------------------------------------------------------- lamps
  const crowded = (x: number, z: number): boolean => {
    const close = lights.filter((l) => !/tunnel|beacon|dead/.test(l.kind) && Math.hypot(l.position[0] - x, l.position[2] - z) < 2 * CROWD_RADIUS);
    if (close.length < CROWD) return false;
    // Any point of the road that would then see one too many.
    q.project(x, z);
    const s0 = q.s;
    for (let ds = -1.5 * CROWD_RADIUS; ds <= 1.5 * CROWD_RADIUS; ds += 2) {
      shape.place(s0 + ds, 0, 0, p);
      if (Math.hypot(p[0] - x, p[2] - z) > CROWD_RADIUS) continue;
      if (close.filter((l) => Math.hypot(l.position[0] - p[0], l.position[2] - p[2]) <= CROWD_RADIUS).length >= CROWD) return true;
    }
    return false;
  };
  const light = (kind: string, position: Vec3, color: Vec3, intensity: number, s: number): void => {
    lights.push({ kind, position: [...position], color: [...color], intensity, s: q.wrap(s) });
  };
  const lampPost = (s: number, side: number, kind: string, intensity: number, color: Vec3): void => {
    const y = shape.surfaceY(s, 0);
    const onDeck = shape.edge(s) === Edge.Parapet;
    const d = side * (shape.limit(side, s) + (onDeck ? 0.31 : 0.75));
    add('lampPost', s, d, y - 0.1, side > 0 ? Math.PI : 0);
    shape.place(s, d - side * LAMP_ARM, y + LAMP_HEIGHT, p);
    light(kind, p, color, intensity, s);
  };

  // Expressway: one side only, every 40 m.
  for (let s = 24; s < marks.bridge.endS - 20; s += 40) lampPost(s, -1, 'bridge_sodium', 2200, SODIUM);
  // The ramp is dark: the one lamp on it is dead.
  lampPost(shape.middle('ramp down') + 12, -1, 'bridge_sodium_dead', 0, SODIUM);
  // Boulevard: both sides, staggered.
  const bv = shape.segment('boulevard');
  let side = 1;
  for (let s = bv.startS + 12; s < bv.endS - 14; s += 26) {
    lampPost(s, side, 'street_sodium', 2200, SODIUM);
    side = -side;
  }
  // Canyon: hung on wires over the middle of the street.
  const canyonFrom = shape.segment('canyon 1').startS + 24;
  const canyonTo = shape.segment('market corner').endS;
  for (let s = canyonFrom; s < canyonTo; s += 36) {
    const y = shape.surfaceY(s, 0) + 7.6;
    add('lamp_wire', s, 0, y, 0, 1, [shape.limit(-1, s) + shape.limit(1, s), 0.4, 0.4]);
    shape.place(s, 0, y, p);
    light('street_sodium', p, SODIUM, 2200, s);
  }
  // Depot street is lit in its first half only; a cold pool under the flyover, then dark to the gate corner.
  const depot = shape.segment('depot street');
  for (const s of [depot.startS + 30, depot.startS + 78]) lampPost(s, 1, 'street_led', 3500, LED);
  const hairpin = shape.segment('flyover hairpin');
  const hairpinMid = shape.middle('flyover hairpin');
  shape.place(hairpinMid, -9.5, shape.surfaceY(hairpinMid, 0) + 5.6, p);
  light('street_led', p, LED, 3500, hairpinMid);
  lampPost(shape.segment('gate corner').startS - 4, 1, 'street_sodium', 2200, SODIUM);
  // Underpass: every 10 to 12 m, one dead.
  const { startS: t0, endS: t1 } = marks.tunnel;
  const tubes = Math.floor((t1 - t0) / 10.5);
  for (let k = 0; k < tubes; k++) {
    const s = t0 + ((k + 0.5) * (t1 - t0)) / tubes;
    shape.place(s, -1.2, shape.surfaceY(s, 0) + 4.7, p);
    const dead = k === Math.round(tubes * 0.6);
    light(dead ? 'tunnel_sodium_dead' : 'tunnel_sodium', p, SODIUM, dead ? 0 : 2000, s);
  }
  // The tram stop.
  const stop = tramStop(shape);
  add('tram_stop', stop.s, stop.d, foot(stop.s, -1), Math.PI / 2);
  shape.place(stop.s, -(shape.limit(-1, stop.s) + 0.9), foot(stop.s, -1) + 2.7, p);
  light('street_led', p, LED, 900, stop.s);

  // ---------------------------------------------------------------- the crossing, gantries, bridges
  const corner = shape.segment('depot corner');
  for (const [s, sd] of [[corner.startS - 11, -1], [corner.startS - 11, 1], [corner.endS + 10, -1], [corner.endS + 10, 1]] as const) {
    const d = sd * (shape.limit(sd, s) + 0.55);
    const y = foot(s, sd);
    add('signal', s, d, y);
    shape.place(s, d - sd * 0.3, y + 5, p);
    light('signal_flash', p, peak([3.2, 0.42, 0.05]), 300, s);
  }
  const gantry = (s: number): void => {
    const span = shape.limit(-1, s) + shape.limit(1, s) + 0.6;
    add('gantry', s, (shape.limit(1, s) - shape.limit(-1, s)) / 2, shape.surfaceY(s, 0), 0, 1, [span, 6.5, 0.6]);
  };
  gantry(START_S);
  gantry(shape.segment('tower kink 1').startS + 20);
  gantry(shape.middle('tower gap'));
  gantry(shape.segment('deck end').startS + 10);
  const footbridge = depot.startS + 118;
  add('pedestrian_bridge', footbridge, 0, shape.surfaceY(footbridge, 0), 0, 1, [shape.limit(-1, footbridge) + shape.limit(1, footbridge) + 1.6, 1.4, 3]);

  for (const b of bridges(shape)) {
    const depth = CITY_PROP_KINDS[b.kind]!.size[2];
    const column = (x: number, z: number): void => {
      if (shape.clearance(x, z) < 1.1 || shape.inCanal(x, z, 1.2)) return;
      stand('pillar', x, GROUND, z, b.yaw, 1, [1.5, 6.1, 1.5]);
    };
    b.spans.forEach((span, k) => {
      stand(b.kind, span.x, GROUND, span.z, b.yaw);
      for (const end of k === b.spans.length - 1 ? [-15, 15] : [-15]) {
        for (const off of [-depth * 0.3, depth * 0.3]) {
          column(span.x + end * Math.cos(b.yaw) + off * Math.sin(b.yaw), span.z - end * Math.sin(b.yaw) + off * Math.cos(b.yaw));
        }
      }
    });
  }
  // A row of pillars on the island of the hairpin: the tight line has to go round them.
  for (const k of [-1, 0, 1]) {
    shape.place(hairpinMid, -11.5, 0, p);
    const [x, , z] = p;
    const yaw = shape.yawAt(hairpinMid - 40);
    stand('pillar', x + 4.4 * k * Math.cos(yaw), GROUND, z - 4.4 * k * Math.sin(yaw), yaw, 1, [1.5, 6.1, 1.5]);
  }
  stand('sky_tower', SKY_TOWER.x, GROUND, SKY_TOWER.z, 0);
  lights.push({ kind: 'beacon_red', position: [SKY_TOWER.x, GROUND + 321, SKY_TOWER.z], color: [1, 0.05, 0.02], intensity: 2000, s: props[props.length - 1]!.s });
  for (const b of [...buildings].sort((m, n) => n.height - m.height).slice(0, 2)) {
    lights.push({ kind: 'beacon_red', position: [b.x, b.y + b.height + 1, b.z], color: [1, 0.05, 0.02], intensity: 2000, s: b.s });
  }

  // ---------------------------------------------------------------- signs
  /** Two colours rule each stretch; the rest are accents. */
  const palette = (s: number): readonly Hue[] => {
    if (Math.abs(wrapDelta(s, corner.startS, L)) < 70) return [Hue.Magenta, Hue.Orange, Hue.Magenta, Hue.Warm];
    switch (shape.area(s)) {
      case Area.Deck:
        return [Hue.Cyan, Hue.Blue, Hue.Cyan, Hue.Cold, Hue.Magenta];
      case Area.Canyon:
        return [Hue.Magenta, Hue.Cyan, Hue.Magenta, Hue.Cyan, Hue.Red, Hue.Warm, Hue.Green];
      case Area.Street:
        return [Hue.Violet, Hue.Cold, Hue.Violet];
      default:
        return [Hue.Red, Hue.Warm, Hue.Cyan, Hue.Magenta, Hue.Cold, Hue.Green, Hue.Orange];
    }
  };
  const pick = <T>(list: readonly T[]): T => list[Math.floor(rng() * list.length)]!;
  /** `hero`: may it be a real light? It still is not when enough lamps are near already. */
  const sign = (kind: SignKind, prop: CityProp, hue: Hue, hero: boolean): void => {
    const [name, triple] = SIGN_COLOURS[hue]!;
    const { position: o, size, yaw } = prop;
    const x = o[0] + Math.sin(yaw) * (size[2] / 2 + 0.5);
    const z = o[2] + Math.cos(yaw) * (size[2] / 2 + 0.5);
    const real = hero && !crowded(x, z);
    prop.variant = packSign(Math.floor(rng() * SIGN_CELLS[kind]), hue, real);
    if (real) light(kind === 'screen' ? 'screen_wall' : `sign_${name === 'orange' ? 'red' : name}`, [x, o[1] + size[1] / 2, z], peak(triple), THROW[kind], prop.s);
  };

  // The screen, turned to the driver coming out of the first kink.
  const tower = buildings.find((b) => b.role === 'screen')!;
  {
    const w = CITY_PROP_KINDS.screen!.size;
    const face = tower.depth / 2 + w[2] / 2;
    const y = shape.surfaceY(tower.s, 0) + 8;
    const prop = stand('screen', tower.x + Math.sin(tower.yaw) * face, y, tower.z + Math.cos(tower.yaw) * face, tower.yaw);
    sign('screen', prop, Hue.Cyan, true);
  }
  // Signs over the street, blades and fascias on the canyon's fronts.
  const stackAt = [canyonFrom + 18, shape.segment('canyon 3').startS + 20, shape.segment('sign street').startS + 40, shape.segment('sign street').startS + 98];
  for (const [k, s] of stackAt.entries()) sign('sign_stack', add('sign_stack', s, 0, shape.surfaceY(s, 0) + 5.5), k % 2 ? Hue.Cyan : Hue.Magenta, true);
  for (const sd of [-1, 1]) {
    let s = shape.segment('canyon 1').startS + 6 + 5 * rng();
    let k = sd > 0 ? 1 : 0;
    while (s < shape.segment('market corner').endS + 2) {
      if (shape.edge(s) !== Edge.Front) {
        s += 3;
        continue;
      }
      const y = foot(s, sd);
      const lim = shape.limit(sd, s);
      const hue = pick(palette(s));
      const toStreet = sd < 0 ? Math.PI / 2 : -Math.PI / 2;
      const what = k++ % 5;
      if (what === 0 || what === 3) sign('sign_blade', add('sign_blade', s, sd * (lim - 0.75), y + 4 + 1.6 * rng(), 0), hue, true);
      else if (what === 1) sign('sign_box', add('sign_box', s, sd * (lim - 0.17), y + 3, toStreet), hue, rng() < 0.4);
      else if (what === 2) sign('sign_tube', add('sign_tube', s, sd * (lim - 0.6), y + 4.6 + 2 * rng(), toStreet * 0.55), hue, true);
      else {
        sign('shop_window', add('shop_window', s, sd * (lim - 0.03), y + 0.5, toStreet), rng() < 0.7 ? Hue.Warm : Hue.Cold, rng() < 0.4);
        sign('sign_box', add('sign_box', s, sd * (lim - 0.17), y + 3.05, toStreet), hue, false);
      }
      s += 5.5 + 5 * rng();
    }
  }
  // A tall magenta blade marks the corner of the crossing.
  {
    const s = corner.startS + 2;
    const sd = 1;
    const y = foot(s, sd);
    const b = add('sign_blade', s, -(shape.limit(-1, s) + 1.4), y + 4, 0, 1.7);
    sign('sign_blade', b, Hue.Magenta, true);
  }
  // Elsewhere signs hang on the buildings that front the road.
  for (const b of buildings) {
    if (!b.front || shape.edge(b.s) === Edge.Front) continue;
    const area = shape.area(b.s);
    const chance = area === Area.Ramp ? 0.05 : area === Area.Deck ? 0.62 : area === Area.Boulevard ? 0.6 : area === Area.Underpass ? 0.4 : 0.3;
    if (rng() > chance) continue;
    const deck = area === Area.Deck || area === Area.Ramp;
    const road = shape.surfaceY(b.s, 0);
    const kind: SignKind = deck ? (rng() < 0.55 ? 'sign_tube' : 'sign_blade') : pick(['sign_box', 'sign_tube', 'sign_blade', 'sign_box'] as const);
    const scale = deck ? 1.6 + 1.2 * rng() : 1;
    const size = CITY_PROP_KINDS[kind]!.size;
    const y = deck ? road + 1.5 + 7 * rng() : foot(b.s, b.side) + (kind === 'sign_box' ? 3 : 4 + rng());
    if (y + size[1] * scale > b.y + b.height - 0.5) continue;
    // Near the corner the driver reaches first, on the front; blades stick out from it and face him.
    const blade = kind === 'sign_blade';
    const toDriver = b.side < 0 ? 1 : -1;
    const lx = toDriver * (b.width / 2 - (size[0] * scale) / 2 - 0.4) * (0.55 + 0.45 * rng());
    const out = b.depth / 2 + (blade ? (size[0] * scale) / 2 + 0.15 : (size[2] * scale) / 2);
    const c = Math.cos(b.yaw);
    const sn = Math.sin(b.yaw);
    const x = b.x + lx * c + out * sn;
    const z = b.z - lx * sn + out * c;
    const prop = stand(kind, x, y, z, b.yaw + (blade ? (toDriver * Math.PI) / 2 : 0), scale);
    // A blade needs air: not one that would hang over the road.
    if (shape.clearance(x, z) < (blade ? size[0] * scale * 0.6 : 0.1)) {
      props.pop();
      continue;
    }
    sign(kind, prop, pick(palette(b.s)), true);
    if (!deck && rng() < 0.3 && area === Area.Boulevard) {
      const wx = b.x - lx * 0.6 * c + (b.depth / 2 + 0.03) * sn;
      const wz = b.z + lx * 0.6 * sn + (b.depth / 2 + 0.03) * c;
      sign('shop_window', stand('shop_window', wx, foot(b.s, b.side) + 0.5, wz, b.yaw), rng() < 0.7 ? Hue.Warm : Hue.Cold, false);
    }
  }

  // ---------------------------------------------------------------- what the headlights pick out
  const gap = (ROAD_MARKINGS.centreDash + ROAD_MARKINGS.centrePeriod) / 2;
  for (let s = 0; s < L - 1; s += ROAD_MARKINGS.centrePeriod) {
    const at = q.wrap(s + gap);
    const area = shape.area(at);
    if (area !== Area.Deck && area !== Area.Ramp && area !== Area.Underpass) continue;
    const hw = shape.at(t.halfWidth, at);
    for (const d of lanesAt(hw) === 3 ? [-hw / 3, hw / 3] : [0]) add('studWhite', at, d, shape.surfaceY(at, d));
    const d = hw - ROAD_MARKINGS.edgeOuter * hw;
    add('studAmber', at, -d, shape.surfaceY(at, -d));
    add('studAmber', at, d, shape.surfaceY(at, d));
  }
  for (const sd of [-1, 1]) {
    const word = sd < 0 ? 'Left' : 'Right';
    for (let s = 3; s < L - 2; s += 12) {
      if (shape.edge(s) === Edge.Front) continue;
      const y = shape.edge(s) === Edge.Barrier ? Math.min(0.62, shape.barrierHeight(sd, s) - 0.1) : 0.62;
      add(`railReflector${word}`, s, sd * (shape.limit(sd, s) - 0.02), foot(s, sd) + y);
    }
  }
  /** Foot of a post for a road sign: on top of the parapet or barrier, on a bracket on a canyon front. */
  const post = (kind: string, s: number, sd: number): CityProp => {
    const e = shape.edge(s);
    const y = foot(s, sd);
    if (e === Edge.Front || e === Edge.Tube) return add(kind, s, sd * (shape.limit(sd, s) - 0.45), y + 0.9);
    const h = e === Edge.Barrier ? shape.barrierHeight(sd, s) : e === Edge.Cutting ? Math.max(0, GROUND - y) + 1 : PARAPET_HEIGHT;
    return add(kind, s, sd * (shape.limit(sd, s) + 0.2), y + h - 0.35);
  };
  for (const name of ['expressway sweep', 'canyon 1', 'canyon 2', 'canyon 3', 'market corner', 'depot corner', 'flyover hairpin', 'gate corner', 'climb loop']) {
    const seg = shape.segment(name);
    if (seg.seg.kind !== 'bend') continue;
    const { angle, radius } = seg.seg;
    const sd = angle > 0 ? -1 : 1;
    const len = seg.endS - seg.startS;
    const n = Math.max(2, Math.round((len * 0.6) / (radius < 25 ? 6 : radius < 70 ? 10 : 22)));
    for (let k = 0; k <= n; k++) {
      const s = seg.startS + len * (0.22 + (0.6 * k) / n);
      const sign = post(angle > 0 ? 'chevronRight' : 'chevronLeft', s, sd);
      // Turned to face the driver some way before it.
      shape.place(s - Math.min(25, radius * 1.1), 0, 0, p);
      sign.yaw = Math.atan2(p[0] - sign.position[0], p[2] - sign.position[2]);
    }
  }
  const boards = (name: string, list: readonly number[]): void => {
    const seg = shape.segment(name);
    const sd = seg.seg.kind === 'bend' && seg.seg.angle > 0 ? -1 : 1;
    for (const m of list) post(`brakeBoard${m}`, seg.startS - m, sd);
  };
  boards('expressway sweep', [150, 100, 50]);
  boards('canyon 1', [150, 100, 50]);
  boards('market corner', [150, 100, 50]);
  boards('depot corner', [150, 100, 50]);
  boards('flyover hairpin', [150, 100, 50]);
  boards('gate corner', [50]);
  for (let s = t1 - 30; s > t0 + 12; s -= 50) {
    add('tunnel_exit_sign', s, shape.limit(1, s) - 0.02, foot(s, 1) + 2.2, -Math.PI / 2);
  }
  const gate = shape.segment('gate corner');
  for (let k = 0; k <= 5; k++) {
    const s = gate.startS - 4 + ((gate.endS - gate.startS + 8) * k) / 5;
    add('bollard', s, shape.limit(1, s) + 0.15, foot(s, 1) + shape.barrierHeight(1, s) - 0.02);
  }

  // ---------------------------------------------------------------- steam
  for (const [s, sd] of [
    [canyonFrom + 8, 1],
    [shape.middle('canyon 2') + 6, 1],
    [shape.segment('sign street').startS + 24, -1],
    [shape.segment('sign street').startS + 82, 1],
    [hairpin.endS + 6, -1],
    [depot.startS + 100, 1],
  ] as const) {
    const d = sd * (shape.at(t.halfWidth, s) + 1);
    add('steam_vent', s, d, shape.surfaceY(s, d) + 0.005, 0);
  }

  lights.sort((a, b) => a.s - b.s);
  return { props, lights };
}
