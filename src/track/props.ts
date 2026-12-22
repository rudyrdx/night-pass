/**
 * Things the renderer places by instancing, and the lamps.
 *
 * Every prop faces the driver who is arriving: its local +Z points back along
 * the road (signs are turned a little towards the lane). `position` is the foot
 * on the ground unless noted. See PROP_KINDS for sizes at scale 1.
 */
import type { LightInstance, PropInstance, TrackZone, Vec3 } from '../core/types';
import type { PlacedSegment } from './course';
import { TAU, clamp, makeRng, noise2 } from './math';
import type { Shape } from './shape';
import { Barrier, ROAD_MARKINGS } from './tables';
import type { Side } from './terrain';

/** Every kind this module emits: what it is and its size at scale 1, metres. */
export const PROP_KINDS: Readonly<Record<string, string>> = {
  studWhite: 'road stud on the centre line, 0.11 wide, set in the asphalt',
  studAmber: 'road stud outside the edge line, 0.11 wide, set in the asphalt',
  markerPostLeft: 'edge post 1.05 tall, white reflector',
  markerPostRight: 'edge post 1.05 tall, red reflector',
  railReflectorLeft: 'reflector 0.07 x 0.09 on a rail or wall, white; position is its centre',
  railReflectorRight: 'reflector 0.07 x 0.09 on a rail or wall, red; position is its centre',
  chevronLeft: 'chevron board 0.72 square, centre 1.25 above the foot, arrow to the left',
  chevronRight: 'chevron board 0.72 square, centre 1.25 above the foot, arrow to the right',
  brakeBoard150: 'countdown board 0.8, centre 1.55 above the foot, 150 m to the bend',
  brakeBoard100: 'countdown board 0.8, 100 m to the bend',
  brakeBoard50: 'countdown board 0.8, 50 m to the bend',
  hairpinSignLeft: 'warning sign 0.95, centre 1.9 above the foot',
  hairpinSignRight: 'warning sign 0.95, centre 1.9 above the foot',
  curveSignLeft: 'warning sign 0.95, centre 1.9 above the foot',
  curveSignRight: 'warning sign 0.95, centre 1.9 above the foot',
  tunnelSign: 'warning sign 0.95, centre 2.0 above the foot',
  slipperySign: 'warning sign 0.95, centre 1.9 above the foot',
  tunnel_exit_sign: 'emergency exit sign on the right-hand tunnel wall, about 0.6 x 0.3; position is its centre, 2.2 up; +Z points into the road',
  tunnel_phone: 'emergency phone niche in the left-hand tunnel wall, about 0.9 wide and 2 tall; +Z points into the road',
  lampPost: 'foot of a street lamp column 8 tall; +X points to the road, arm 3.4 long to the matching light',
  mast: 'lattice mast 64 tall carrying the beacon_red light at its top',
  pine: 'conifer card, 9.5 tall',
  tree: 'mixed tree card, 5 to 9.5 tall',
  scrub: 'bush card, 1.5 tall',
  grass: 'grass tuft card, 0.55 tall',
  rock: 'loose rock, about 1 across',
};

export const SODIUM: Vec3 = [1, 0.39, 0.02];
export const LED: Vec3 = [0.71, 0.81, 1];
/** Tall enough to be seen over the hillside from most of the lap. */
export const MAST_HEIGHT = 64;
const LAMP_HEIGHT = 8;
const LAMP_ARM = 3.4;

/** Where the mast stands and the blind crest is: the start of the fast right-hander after the upper straight. */
export const CREST_BEND = 'top sweeper 1';

interface Lamp {
  s: number;
  side: 1 | -1;
  kind: 'street_sodium' | 'street_led' | 'portal_sodium';
}

function segment(shape: Shape, name: string): PlacedSegment {
  const p = shape.t.c.segments.find((q) => q.seg.name === name);
  if (!p) throw new Error(`no segment called ${name}`);
  return p;
}

/** Lamps at the start, at two hairpins and outside the tunnel mouths; everything else is dark. */
function lamps(shape: Shape): Lamp[] {
  const out: Lamp[] = [];
  for (let k = 0; k < 5; k++) out.push({ s: 116 + 32 * k, side: -1, kind: 'street_sodium' });
  const h2 = segment(shape, 'hairpin 2');
  out.push({ s: h2.startS + 6, side: 1, kind: 'street_led' }, { s: h2.endS - 6, side: 1, kind: 'street_led' });
  const h3 = segment(shape, 'hairpin 3');
  const mid = (h3.startS + h3.endS) / 2;
  for (const ds of [-34, 0, 34]) out.push({ s: mid + ds, side: -1, kind: 'street_sodium' });
  // One just outside each mouth: from inside, the rain ahead is a lit curtain across the opening.
  for (const z of shape.t.zones) {
    out.push({ s: z.endS + 7, side: -1, kind: 'portal_sodium' }, { s: z.startS - 7, side: -1, kind: 'portal_sodium' });
  }
  return out;
}

function mastFoot(shape: Shape, out: Vec3): { s: number; d: number } {
  const s = segment(shape, CREST_BEND).startS + 4;
  const side = shape.right;
  const dist = shape.at(side.limit, s) + 7.5;
  shape.terrainPoint(side, s, dist, out);
  return { s, d: dist };
}

/** Lamps of one tunnel, 10 to 11 m apart. In the bending tunnel one is dead: a dark beat in the rhythm. */
function tunnelLamps(shape: Shape, z: TrackZone): { s: number; kind: string }[] {
  const n = Math.floor((z.endS - z.startS) / 10);
  const step = (z.endS - z.startS) / n;
  const dead = isBending(shape, z) ? Math.round(n * 0.62) : -1;
  return Array.from({ length: n }, (_, k) => ({
    s: z.startS + (k + 0.5) * step,
    kind: k === dead ? 'tunnel_sodium_dead' : 'tunnel_sodium',
  }));
}

function isBending(shape: Shape, z: TrackZone): boolean {
  return Math.abs(shape.t.c.curvature[shape.row((z.startS + z.endS) / 2)]!) > 1 / 400;
}

export function buildLights(shape: Shape): LightInstance[] {
  const { t, q } = shape;
  const lights: LightInstance[] = [];
  const p: Vec3 = [0, 0, 0];
  for (const z of t.zones) {
    for (const { s, kind } of tunnelLamps(shape, z)) {
      shape.place(s, -1.3, shape.surfaceY(s, 0) + 5, p);
      const intensity = kind === 'tunnel_sodium_dead' ? 0 : 2000;
      lights.push({ kind, position: [p[0], p[1], p[2]], color: [...SODIUM], intensity, s });
    }
  }
  for (const l of lamps(shape)) {
    const side = l.side < 0 ? shape.left : shape.right;
    const d = l.side * (shape.at(side.limit, l.s) + 0.75 - LAMP_ARM);
    shape.place(l.s, d, shape.surfaceY(l.s, 0) + LAMP_HEIGHT, p);
    const led = l.kind === 'street_led';
    lights.push({
      kind: l.kind,
      position: [p[0], p[1], p[2]],
      color: led ? [...LED] : [...SODIUM],
      intensity: led ? 3500 : 2200,
      s: q.wrap(l.s),
    });
  }
  const m = mastFoot(shape, p);
  lights.push({ kind: 'beacon_red', position: [p[0], p[1] + MAST_HEIGHT, p[2]], color: [1, 0.05, 0.02], intensity: 2000, s: m.s });
  return lights.sort((a, b) => a.s - b.s);
}

export function buildProps(shape: Shape): PropInstance[] {
  const { t, q } = shape;
  const L = t.c.length;
  const props: PropInstance[] = [];
  const p: Vec3 = [0, 0, 0];

  const add = (kind: string, s: number, d: number, y: number, turn = 0, scale = 1): void => {
    const w = q.wrap(s);
    shape.place(w, d, y, p);
    props.push({
      kind,
      position: [p[0], p[1], p[2]],
      yaw: Math.atan2(-q.tx, -q.tz) + turn,
      scale,
      s: w,
      d,
    });
  };
  const both = [shape.left, shape.right];

  /** Foot of a post beside the road: behind a rail, in front of a rock face, or on top of a wall. */
  const beside = (side: Side, s: number): { d: number; y: number } => {
    const i = shape.row(s);
    const lim = shape.at(side.limit, s);
    const kind = side.barrier[i]!;
    const foot = shape.surfaceY(s, side.sign * lim);
    if (kind === Barrier.Guardrail) return { d: side.sign * (lim + 0.42), y: shape.surfaceY(s, side.sign * (lim + 0.42)) };
    if (kind === Barrier.Rock) return { d: side.sign * (lim + 0.1), y: foot };
    return { d: side.sign * (lim + 0.17), y: foot + shape.at(side.faceHeight, s) - 0.35 };
  };
  /** On top of a tall wall a sign is above the headlights: use the other side of the road if that is lower. */
  const mount = (side: Side, s: number): number => {
    const wall = side.barrier[shape.row(s)] === Barrier.Wall;
    return wall ? Math.max(0, shape.at(side.faceHeight, s) - 1.3) : 0;
  };
  const signAt = (kind: string, s: number, side: Side): void => {
    const other = side === shape.left ? shape.right : shape.left;
    const at = beside(mount(side, s) > mount(other, s) + 0.3 ? other : side, s);
    add(kind, s, at.d, at.y);
  };
  const inTunnel = (s: number, pad = 0): boolean =>
    t.zones.some((z) => q.wrap(s) > z.startS - pad && q.wrap(s) < z.endS + pad);

  // Studs: centre line in the gaps between dashes, amber outside the edge lines. Twice as many in bends.
  const { centrePeriod, centreDash, edgeOuter } = ROAD_MARKINGS;
  const gap = (centreDash + centrePeriod) / 2;
  for (let s = 0; s < L - 1; s += centrePeriod / 2) {
    const main = Math.round(s / (centrePeriod / 2)) % 2 === 0;
    const at = q.wrap(s + gap);
    const bend = Math.abs(t.c.curvature[shape.row(at)]!) > 1 / 90;
    if (!main && !bend) continue;
    add('studWhite', at, 0, shape.surfaceY(at, 0));
    const hw = shape.at(t.halfWidth, at);
    const d = hw - edgeOuter * hw;
    add('studAmber', at, -d, shape.surfaceY(at, -d));
    add('studAmber', at, d, shape.surfaceY(at, d));
  }

  for (const side of both) {
    const word = side.sign < 0 ? 'Left' : 'Right';
    // Marker posts on open ground, reflectors on rails, walls and tunnel sides.
    let s = 6;
    while (s < L - 4) {
      const i = shape.row(s);
      const k = Math.abs(t.c.curvature[i]!);
      const kind = side.barrier[i]!;
      const step = k > 1 / 25 ? 8 : k > 1 / 150 ? 12.5 : 25;
      if (!inTunnel(s) && (kind === Barrier.Guardrail || kind === Barrier.Rock)) signAt(`markerPost${word}`, s, side);
      s += step;
    }
    for (s = 3; s < L - 2; s += 12) {
      const i = shape.row(s);
      const kind = side.barrier[i]!;
      if (kind === Barrier.Rock) continue;
      const lim = shape.at(side.limit, s);
      const foot = shape.surfaceY(s, side.sign * lim);
      const rail = kind === Barrier.Guardrail;
      add(`railReflector${word}`, s, side.sign * (lim + (rail ? 0.045 : -0.04)), foot + (rail ? 0.605 : 0.8));
    }
  }

  // Signs. The outside of a right-hand bend is the left side.
  const outside = (angle: number): Side => (angle > 0 ? shape.left : shape.right);
  for (const seg of t.c.segments) {
    if (seg.seg.kind !== 'bend' || seg.seg.radius > 62) continue;
    const { angle, radius } = seg.seg;
    const len = seg.endS - seg.startS;
    const spacing = radius < 25 ? 6.5 : 10;
    const a = seg.startS + len * 0.22;
    const n = Math.max(3, Math.round((len * 0.62) / spacing));
    for (let k = 0; k <= n; k++) {
      const s = a + (len * 0.62 * k) / n;
      const side = outside(angle);
      if (inTunnel(s, 1) || mount(side, s) > 0.8) continue;
      const at = beside(side, s);
      // Turned to face the driver some 25 m before it.
      shape.place(s, at.d, 0, p);
      const x = p[0];
      const z = p[2];
      shape.place(q.wrap(s - Math.min(25, radius * 1.1)), 0, 0, p);
      const yaw = Math.atan2(p[0] - x, p[2] - z);
      add(angle > 0 ? 'chevronRight' : 'chevronLeft', s, at.d, at.y);
      props[props.length - 1]!.yaw = yaw;
    }
  }
  const boards = (name: string, list: readonly number[]): void => {
    const seg = segment(shape, name);
    const angle = seg.seg.kind === 'bend' ? seg.seg.angle : 1;
    for (const m of list) {
      const s = seg.startS - m;
      if (!inTunnel(s, 1)) signAt(`brakeBoard${m}`, s, outside(angle));
    }
  };
  // Hairpin 1 and the 150 m mark of T11 lie in tunnels: exit signs on the wall do the same job there.
  boards('T1', [150, 100, 50]);
  boards('esses A1', [100, 50]);
  boards('T5', [50]);
  boards('hairpin 2', [150, 100, 50]);
  boards(CREST_BEND, [150, 100, 50]);
  boards('T11', [150, 100, 50]);
  boards('hairpin 3', [150, 100, 50]);
  boards('T13', [100, 50]);
  boards('T14', [100, 50]);
  const warn = (word: string, name: string, before: number): void => {
    const seg = segment(shape, name);
    const angle = seg.seg.kind === 'bend' ? seg.seg.angle : 1;
    signAt(`${word}${angle > 0 ? 'Right' : 'Left'}`, seg.startS - before, shape.right);
  };
  warn('curveSign', 'T1', 200);
  warn('curveSign', 'esses A1', 130);
  warn('hairpinSign', 'hairpin 1', 194);
  warn('hairpinSign', 'hairpin 2', 130);
  warn('curveSign', CREST_BEND, 200);
  warn('hairpinSign', 'hairpin 3', 195);
  warn('curveSign', 'T13', 80);
  signAt('slipperySign', segment(shape, 'hairpin 2').endS + 40, shape.right);
  for (const z of t.zones) signAt('tunnelSign', z.startS - 48, shape.right);

  // Inside the tunnels: exit signs on the right wall, one phone niche on the left.
  const exits = (z: { startS: number; endS: number }): number[] => {
    // Where a slow bend follows, the last signs stand exactly 150, 100 and 50 m before it, to brake by.
    const bend = t.c.segments.find((g) => g.seg.kind === 'bend' && g.seg.radius < 60 && g.startS > z.endS);
    const out: number[] = [];
    for (const m of [50, 100, 150]) {
      const s = bend ? bend.startS - m : z.endS - m;
      if (s > z.startS + 5 && s < z.endS - 5) out.push(s);
    }
    for (let s = Math.min(z.endS, ...out) - 70; s > z.startS + 12; s -= 70) out.push(s);
    return out;
  };
  for (const z of t.zones) {
    for (const s of exits(z)) {
      add('tunnel_exit_sign', s, shape.at(t.rightLimit, s) - 0.02, shape.surfaceY(s, shape.at(t.rightLimit, s)) + 2.2, -Math.PI / 2);
    }
    const s = z.startS + (z.endS - z.startS) * 0.42;
    const d = shape.at(t.leftLimit, s);
    add('tunnel_phone', s, d + 0.02, shape.surfaceY(s, d), Math.PI / 2);
  }

  for (const l of lamps(shape)) {
    const side = l.side < 0 ? shape.left : shape.right;
    const d = l.side * (shape.at(side.limit, l.s) + 0.75);
    add('lampPost', l.s, d, shape.surfaceY(l.s, 0) - 0.1, l.side > 0 ? Math.PI : 0);
  }
  const foot: Vec3 = [0, 0, 0];
  const mast = mastFoot(shape, foot);
  add('mast', mast.s, mast.d, foot[1]);

  scatter(shape, foot, add);
  return props;
}

/** Trees, scrub, grass and loose rock on the slopes. */
function scatter(
  shape: Shape,
  mast: Vec3,
  add: (kind: string, s: number, d: number, y: number, turn?: number, scale?: number) => void,
): void {
  const { t } = shape;
  const L = t.c.length;
  const rng = makeRng(shape.seed * 977 + 5);
  const p: Vec3 = [0, 0, 0];
  const sow = (tries: number, clear: number, bias: number, pick: () => { kind: string; scale: number }, wood: number): void => {
    for (let n = 0; n < tries; n++) {
      const s = rng() * L;
      const side = rng() < 0.5 ? shape.left : shape.right;
      const u = rng();
      const chance = rng();
      const what = pick();
      const turn = rng() * TAU;
      const reach = Math.min(shape.at(side.reach, s), shape.outer(side, s)) - 0.6;
      const covered = t.tunnel[shape.row(s)] === 1;
      const from = covered ? 8 : shape.at(side.limit, s) + shape.inner(side, s) + clear;
      if (reach <= from) continue;
      const dist = from + (reach - from) * Math.pow(u, bias);
      if (covered) shape.coverPoint(side, s, dist, p);
      else shape.terrainPoint(side, s, dist, p);
      // Groves and clearings.
      const grove = 0.5 + 0.5 * noise2(p[0] / 38, p[2] / 38, shape.seed + 131);
      // Inside a bend the same metre of road covers less ground: thin out to keep the density even.
      const area = clamp(1 - t.c.curvature[shape.row(s)]! * side.sign * dist, 0, 1);
      if (chance > area * clamp(1 - wood + wood * (grove * 2 - 0.45), 0, 1)) continue;
      if (Math.hypot(p[0] - mast[0], p[2] - mast[2]) < 5) continue;
      add(what.kind, s, side.sign * dist, p[1], turn, what.scale);
    }
  };
  sow(2600, 2.6, 1.25, () => ({ kind: rng() < 0.7 ? 'pine' : 'tree', scale: 0.65 + 0.6 * rng() }), 1);
  sow(2200, 0.7, 1.7, () => ({ kind: 'scrub', scale: 0.5 + 0.8 * rng() }), 0.6);
  sow(1500, 0.35, 2.4, () => ({ kind: 'grass', scale: 0.6 + 0.8 * rng() }), 0.2);
  sow(520, 0.7, 1.6, () => ({ kind: 'rock', scale: 0.2 + 1.1 * rng() * rng() }), 0.3);
}
