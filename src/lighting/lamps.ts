/**
 * Turns the course's lamps into two small tables the shaders read.
 *
 * The lamps never move, so instead of sorting them into screen tiles every
 * frame (three's ClusteredLighting: one compute pass per frame, and it would
 * have to be installed on the renderer) the world is cut into a fixed grid seen
 * from above. Each cell lists the lamps that reach it. A pixel looks up its cell
 * and adds up those lamps. Built once at load; nothing to update, nothing that
 * can pop, any number of lamps up to MAX_LAMPS.
 *
 * Pure data, no three.js.
 */
import type { LightInstance, Track, TrackFrame, Vec3 } from '../core/types';

/** Linear RGB, luminance 1 (visual spec, section 3). */
const SODIUM: Vec3 = [2.027, 0.791, 0.043];

/** Lights on one map. If a map has more, the weakest are left out (see `ignored`). */
export const MAX_LAMPS = 1024;
export const GRID = 128;
/** Texels per cell, four light slots each: up to 32 lights reach any one spot. */
export const CELL_TEXELS = 8;
export const CELL_LAMPS = CELL_TEXELS * 4;
export const LAMP_ROWS = 4;
/** Back-distance samples of the line-of-sight table, and their spacing in metres. */
export const SIGHT_STEPS = 26;
export const SIGHT_SPACING = 10;

export interface LampProfile {
  /** Where the light has faded to nothing, metres. */
  range: number;
  /** Cosine from straight down at which the light starts and is at full strength. */
  cut: [number, number];
  /** Strength straight down relative to the brightest direction. */
  down: number;
  /** Strength above the horizontal (wall and ceiling wash). */
  up: number;
  /** Nothing is lit higher than this above the lamp (a tunnel lamp must not light the hill on top). */
  ceiling: number;
}

/** Street lantern: a wide "batwing" throwing light along the road, nearly nothing above 80 degrees. */
export const STREET: LampProfile = { range: 46, cut: [0.03, 0.5], down: 0.55, up: 0.012, ceiling: 30 };
/** Tunnel luminaire: broad, washes the walls and a little of the ceiling. */
export const TUNNEL: LampProfile = { range: 28, cut: [-0.25, 0.45], down: 0.8, up: 0.1, ceiling: 1.6 };
/**
 * A ring of floodlights on a mast some 25 m high: aimed outwards, little straight down, a clean cut near the
 * horizontal. Its intensity is given for the brightest direction.
 */
export const FLOOD: LampProfile = { range: 200, cut: [0.03, 0.2], down: 0.45, up: 0, ceiling: 40 };
/** A ring of lamps is metres wide: its glow in the mist has no hot core. */
const FLOOD_CORE = 1.4;
const isFlood = (kind: string): boolean => /flood/i.test(kind);

/** A light of any other kind shines all round, until it gives only this many lux. */
const LAST_LUX = 1.2;
const openProfile = (candela: number): LampProfile => ({
  range: Math.min(120, Math.max(4, Math.sqrt(candela / LAST_LUX))), cut: [-2, -1.9], down: 1, up: 0, ceiling: 1e4,
});

export type LampShape = 'pole' | 'tunnel' | 'open';

export interface Lamp {
  position: Vec3;
  /** Candela per channel in the brightest direction. */
  rgb: Vec3;
  profile: LampProfile;
  shape: LampShape;
  tunnel: boolean;
  /** 0 = steady, 1 or 2 = blinking signal; see blinkLevel(). */
  blink: number;
  /** Open-air lamp close to a tunnel mouth, where mist gathers. */
  mouth: boolean;
  /** Size of the core of its glow in mist, metres. */
  core: number;
  s: number;
  /** Line of sight from points on the road i * SIGHT_SPACING metres before the lamp, 0..1. */
  sight: Float32Array;
  /** The same for points after the lamp: what a mirror shows. */
  sightBack: Float32Array;
}

export interface LampField {
  lamps: Lamp[];
  /**
   * RGBA32F, MAX_LAMPS x LAMP_ROWS: [xyz, 1 / range^2] [rgb, up + blink group]
   * [cut0, 1 / (cut1 - cut0), down, 2 / ceiling] [in a tunnel, near a mouth, size of its glow's core in metres, -].
   */
  data: Float32Array;
  /** RGBA32F, GRID * CELL_TEXELS x GRID: lamp index + 1, 0 = end of list. */
  grid: Float32Array;
  originX: number;
  originZ: number;
  cell: number;
  /** Diagnostics. */
  maxPerCell: number;
  droppedFromCells: number;
  /** Lights whose reach was cut because too many overlapped, and the shortest reach left, metres. */
  shortened: number;
}

function hash(n: number): number {
  const s = Math.sin(n * 91.7 + 3.3) * 43758.5453;
  return s - Math.floor(s);
}

/**
 * How a light is shaped, from its kind and nothing else: a cyan sign is a cyan
 * sign, an amber one is amber. A kind nobody has heard of is a plain point
 * light in its own colour. Underpass lamps count as tunnel lamps; street,
 * portal and bridge lamps hang on poles; signs, screens and signals are open.
 */
export function shapeOf(kind: string): LampShape {
  if (/tunnel|gallery|underpass/i.test(kind)) return 'tunnel';
  if (/street|portal|bridge|pole|mast|flood/i.test(kind)) return 'pole';
  return 'open';
}

/** False for a dead lamp and for a warning beacon, which is only there to be seen (the world module draws it). */
function usable(light: LightInstance): boolean {
  return light.intensity > 20 && !/dead|beacon/i.test(light.kind);
}

/**
 * Brightness of a blinking signal, 0..1: 1 Hz, on for half of it, with the soft
 * edges of a filament. `group` 1 and 2 alternate, 0 is a steady light. The
 * signals of a course are dealt out in the order they are listed: 1st, 3rd ..
 * in group 1, 2nd, 4th .. in group 2. Whoever draws the lens uses this too,
 * with env.time.
 */
export function blinkLevel(time: number, group: number): number {
  if (group === 0) return 1;
  const t = (((time + (group === 2 ? 0.5 : 0)) % 1) + 1) % 1;
  return t < 0.5 ? Math.min(1, t / 0.07) : Math.max(0, 1 - (t - 0.5) / 0.09);
}

/** Metres outside a tunnel mouth within which mist hangs (visual spec, section 9). */
const MOUTH = 50;

function nearMouth(s: number, track?: Track | null): boolean {
  const apart = (a: number, b: number): number => {
    const d = Math.abs(a - b);
    return track!.closed ? Math.min(d, track!.length - d) : d;
  };
  return track?.zones.some((z) => z.kind === 'tunnel' && (apart(s, z.startS) < MOUTH || apart(s, z.endS) < MOUTH)) ?? false;
}

export function buildLamps(lights: readonly LightInstance[], track?: Track | null): Lamp[] {
  const out: Lamp[] = [];
  let signals = 0;
  let chosen = lights.filter(usable);
  if (chosen.length > MAX_LAMPS) {
    const least = [...chosen].sort((a, b) => b.intensity - a.intensity)[MAX_LAMPS - 1]!.intensity;
    chosen = chosen.filter((l) => l.intensity >= least).slice(0, MAX_LAMPS);
  }
  for (const light of chosen) {
    const shape = shapeOf(light.kind);
    const lantern = shape !== 'open';
    const flood = isFlood(light.kind);
    const sodium = lantern && /sodium/i.test(light.kind);
    const [r, g, b] = sodium ? SODIUM : light.color;
    // Candela measure brightness to the eye, whatever the colour. The floor keeps pure blue from exploding.
    const lum = Math.max(0.1, 0.2126 * r + 0.7152 * g + 0.0722 * b);
    // Street and tunnel lamps are never equal: some tired and redder, some fresh and yellower, and one sodium lamp
    // in ten near its end, dimmer and pinker. Signs keep the colour and strength they were given.
    const n = out.length;
    const age = hash(n);
    const worn = sodium && hash(n + 71.3) < 0.1;
    const level = lantern ? (0.85 + 0.25 * hash(n + 40.5)) * (worn ? 0.62 : 1) : 1;
    // The course gives a sodium street lamp's intensity straight down (visual spec: 2,200 cd);
    // its brightest direction, 60 degrees up the road, is 1 / STREET.down times that.
    const peak = sodium && shape === 'pole' && !flood ? light.intensity / STREET.down : light.intensity;
    const k = (peak / lum) * level;
    out.push({
      position: [light.position[0], light.position[1], light.position[2]],
      rgb: lantern
        ? [r * k, g * k * (0.92 + 0.14 * age) * (worn ? 0.82 : 1), b * k * (0.7 + 0.7 * age) * (worn ? 5 : 1)]
        : [r * k, g * k, b * k],
      profile: flood ? { ...FLOOD } : shape === 'pole' ? { ...STREET } : shape === 'tunnel' ? { ...TUNNEL } : openProfile(light.intensity),
      shape,
      tunnel: shape === 'tunnel',
      blink: /signal|flash|blink/i.test(light.kind) ? 1 + (signals++ % 2) : 0,
      mouth: shape === 'pole' && nearMouth(light.s, track),
      core: flood ? FLOOD_CORE : shape === 'open' ? 1.8 : 0.12,
      s: light.s,
      sight: new Float32Array(SIGHT_STEPS).fill(1),
      sightBack: new Float32Array(SIGHT_STEPS).fill(1),
    });
  }
  // On an open yard nothing stands between the car and a lamp.
  if (track && !isOpenYard(track)) {
    for (const lamp of out) {
      fillSight(lamp, track, lamp.sight, 1);
      fillSight(lamp, track, lamp.sightBack, -1);
    }
  }
  return out;
}

/** True for a map without a road to follow (src/track-yard): there lamps are near or far as the crow flies, not along `s`. */
export const isOpenYard = (track: object | null | undefined): boolean => !!track && 'yard' in track;

/**
 * A lamp round the corner must not shine in the wet road through a hillside.
 * Walk the straight line from the driver's eye to the lamp and see whether it
 * leaves the corridor between the barriers where those are rock or wall.
 */
function fillSight(lamp: Lamp, track: Track, out: Float32Array, side: 1 | -1): void {
  const eye: TrackFrame = blankFrame();
  const mid: TrackFrame = blankFrame();
  track.frameAt(lamp.s, mid);
  const aside = (lamp.position[0] - mid.position[0]) * mid.right[0] + (lamp.position[2] - mid.position[2]) * mid.right[2];
  const outside = lamp.shape === 'open' && (aside > mid.rightLimit || aside < mid.leftLimit) ? aside : 0;
  const wrap = (s: number) => (track.closed ? ((s % track.length) + track.length) % track.length : Math.min(track.length, Math.max(0, s)));
  for (let i = 1; i < SIGHT_STEPS; i++) {
    const back = i * SIGHT_SPACING;
    track.frameAt(wrap(lamp.s - side * back), eye);
    let clear = 1;
    const steps = Math.max(3, Math.min(12, Math.round(back / 18)));
    for (let k = 1; k < steps && clear > 0; k++) {
      const f = k / steps;
      const x = eye.position[0] + (lamp.position[0] - eye.position[0]) * f;
      const y = eye.position[1] + 1.1 + (lamp.position[1] - eye.position[1] - 1.1) * f;
      const z = eye.position[2] + (lamp.position[2] - eye.position[2]) * f;
      // The nearest road point is close to the same fraction of the way along.
      let bestD = Infinity;
      for (let j = -2; j <= 2; j++) {
        track.frameAt(wrap(lamp.s - side * back * (1 - f) + j * back * 0.04), mid);
        const dx = x - mid.position[0];
        const dz = z - mid.position[2];
        const d2 = dx * dx + dz * dz;
        if (d2 >= bestD) continue;
        bestD = d2;
        const lateral = dx * mid.right[0] + dz * mid.right[2];
        const above = y - mid.position[1];
        let over = lateral > 0 ? lateral - mid.rightLimit : mid.leftLimit - lateral;
        // A sign stands behind the barrier: the way out to it is clear, only a bend hides it.
        if (outside * lateral > 0) over = Math.min(over, Math.abs(lateral) - Math.abs(outside) * f - 1);
        const kind = lateral > 0 ? mid.rightBarrier : mid.leftBarrier;
        const solid = kind === 'rock' || kind === 'bank' || lamp.tunnel ? 12 : kind === 'wall' ? 2.5 : 0;
        const hidden = over > 0 && above < solid + over * 0.6 ? Math.min(1, over / 2.5) : 0;
        const crest = above < 0 ? Math.min(1, -above / 0.8) : 0;
        clear = Math.min(clear, 1 - Math.max(hidden, crest));
      }
    }
    out[i] = Math.max(0, clear);
  }
}

function blankFrame(): TrackFrame {
  return {
    s: 0, position: [0, 0, 0], tangent: [0, 0, -1], right: [1, 0, 0], up: [0, 1, 0], halfWidth: 4, leftLimit: -5, rightLimit: 5,
    leftBarrier: 'none', rightBarrier: 'none', curvature: 0, grade: 0, bank: 0,
  };
}

interface CellList {
  lamps: number[];
  weights: number[];
}

/**
 * If more lights overlap in a cell than it can list, the ones that matter least
 * there get a shorter reach, a little at a time, until everything fits. So a
 * crowded street loses faint light far from the weakest signs, evenly, and
 * never shows a cell border where a light was dropped.
 */
export function buildLampField(lamps: Lamp[]): LampField {
  const field: LampField = {
    lamps, data: new Float32Array(MAX_LAMPS * LAMP_ROWS * 4), grid: new Float32Array(GRID * CELL_TEXELS * GRID * 4),
    originX: 0, originZ: 0, cell: 1, maxPerCell: 0, droppedFromCells: 0, shortened: 0,
  };
  if (lamps.length === 0) return field;
  const shortened = new Set<number>();
  let cells = listLamps(field);
  for (let round = 0; round < 40; round++) {
    const cut = new Set<number>();
    for (const c of cells) {
      if (!c || c.lamps.length <= CELL_LAMPS) continue;
      const order = c.lamps.map((lamp, i) => ({ lamp, w: c.weights[i]! })).sort((a, b) => b.w - a.w);
      for (const { lamp } of order.slice(CELL_LAMPS)) cut.add(lamp);
    }
    if (cut.size === 0) break;
    for (const i of cut) {
      lamps[i]!.profile.range *= 0.9;
      shortened.add(i);
    }
    cells = listLamps(field);
  }
  field.shortened = shortened.size;

  lamps.forEach((lamp, i) => {
    const { position: p, profile: f, rgb } = lamp;
    field.data.set([p[0], p[1], p[2], 1 / (f.range * f.range)], i * 4);
    field.data.set([rgb[0], rgb[1], rgb[2], f.up + lamp.blink], (MAX_LAMPS + i) * 4);
    field.data.set([f.cut[0], 1 / (f.cut[1] - f.cut[0]), f.down, 2 / f.ceiling], (MAX_LAMPS * 2 + i) * 4);
    field.data.set([lamp.tunnel ? 1 : 0, lamp.mouth ? 1 : 0, lamp.core, 0], (MAX_LAMPS * 3 + i) * 4);
  });
  cells.forEach((c, i) => {
    if (!c) return;
    field.maxPerCell = Math.max(field.maxPerCell, c.lamps.length);
    field.droppedFromCells += Math.max(0, c.lamps.length - CELL_LAMPS);
    const order = c.lamps.map((lamp, k) => ({ lamp, w: c.weights[k]! })).sort((a, b) => b.w - a.w).slice(0, CELL_LAMPS);
    order.forEach(({ lamp }, k) => (field.grid[i * CELL_LAMPS + k] = lamp + 1));
  });
  return field;
}

/** Which lamps reach which cell, for their present ranges. Also sets the grid's place and cell size. */
function listLamps(field: LampField): (CellList | undefined)[] {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const { position: p, profile: f } of field.lamps) {
    x0 = Math.min(x0, p[0] - f.range);
    x1 = Math.max(x1, p[0] + f.range);
    z0 = Math.min(z0, p[2] - f.range);
    z1 = Math.max(z1, p[2] + f.range);
  }
  // One spare cell all round, so that clamping at the border reads empty cells.
  const cell = (field.cell = Math.max(4, Math.max(x1 - x0, z1 - z0) / (GRID - 2)));
  field.originX = x0 - cell;
  field.originZ = z0 - cell;
  const cells: (CellList | undefined)[] = new Array(GRID * GRID);
  field.lamps.forEach((lamp, index) => {
    const px = lamp.position[0] - field.originX;
    const pz = lamp.position[2] - field.originZ;
    const { range } = lamp.profile;
    const strength = lamp.rgb[0] + lamp.rgb[1] + lamp.rgb[2];
    for (let cz = Math.floor((pz - range) / cell); cz <= Math.floor((pz + range) / cell); cz++) {
      for (let cx = Math.floor((px - range) / cell); cx <= Math.floor((px + range) / cell); cx++) {
        if (cx < 0 || cz < 0 || cx >= GRID || cz >= GRID) continue;
        const dx = Math.max(cx * cell - px, 0, px - (cx + 1) * cell);
        const dz = Math.max(cz * cell - pz, 0, pz - (cz + 1) * cell);
        const d = Math.hypot(dx, dz);
        if (d >= range) continue;
        const window = 1 - (d / range) ** 4;
        const list = (cells[cz * GRID + cx] ??= { lamps: [], weights: [] });
        list.lamps.push(index);
        list.weights.push((strength * window * window) / (d * d + 16));
      }
    }
  });
  return cells;
}
