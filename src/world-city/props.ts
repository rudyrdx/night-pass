/**
 * Everything the track places as a prop. Lit faces go to the sign material,
 * boards to the retro material, and all bodies, frames and poles are built into
 * the joined metal and concrete meshes.
 *
 * Kinds, sizes and the packing of signs: src/track-city/props.ts. +Z of a prop
 * is its face and `size` is final: `scale` is already in it.
 */
import { BufferGeometry, InstancedBufferAttribute, InstancedMesh, Matrix4, PlaneGeometry, Quaternion, Vector3, type Material } from 'three/webgpu';
import type { LightInstance, PropInstance, Track, Vec3 } from '../core/types';
import { SIGN_COLOURS, unpackSign, type CityProp } from '../track-city';
import { boardCell, cellOf, type Board, type Cell } from './atlas';
import { DARK_STEEL, GALVANISED, wire, type PartBuilder, type Surf } from './geo';
import { GLOW, type GlowBuilder } from './glow';
import { blankFrame } from './lamps';
import { rng } from './noise';
import { COLOURS, FACE, scaled, type ColourName } from './palette';
import type { ConcreteBuilder } from './pieces';
import { METAL_FORM } from './surfaces';
import { FAULT, SIGN_MODE } from './signs';
import type { SignSource } from './signlight';

const UP = new Vector3(0, 1, 0);

const HOUSING: Surf = { tint: [0.05, 0.05, 0.054], metal: 0.2, rough: 0.5, grime: 0.7 };
const FRAME: Surf = { ...DARK_STEEL, tint: [0.09, 0.092, 0.095], grime: 0.9 };
const TRUSS: Surf = { ...GALVANISED, tint: [0.3, 0.305, 0.31], metal: 0.4, grime: 0.9 };
const GRATE: Surf = { tint: [0.12, 0.115, 0.11], metal: 0.7, rough: 0.35, grime: 0.8, rail: METAL_FORM.grate };

/** Growing list of instances for one shared quad. */
class Batch {
  private readonly matrices: number[] = [];
  private readonly extra: Record<string, { size: number; data: number[] }> = {};
  add(m: Matrix4, extra: Record<string, readonly number[]>): void {
    this.matrices.push(...m.elements);
    for (const [name, values] of Object.entries(extra)) (this.extra[name] ??= { size: values.length, data: [] }).data.push(...values);
  }
  get count(): number {
    return this.matrices.length / 16;
  }
  mesh(name: string, material: Material): InstancedMesh {
    const g: BufferGeometry = new PlaneGeometry(1, 1);
    const mesh = new InstancedMesh(g, material, this.count);
    mesh.name = name;
    mesh.instanceMatrix = new InstancedBufferAttribute(new Float32Array(this.matrices), 16);
    for (const [key, slot] of Object.entries(this.extra)) g.setAttribute(key, new InstancedBufferAttribute(new Float32Array(slot.data), slot.size));
    mesh.computeBoundingSphere();
    mesh.matrixAutoUpdate = false;
    return mesh;
  }
}

export interface PropReport {
  drawn: Record<string, number>;
  unknown: Record<string, number>;
  signs: number;
}

export interface PropContext {
  track: Track;
  glow: GlowBuilder;
  /** The course's blinking lights, in the order the lighting module counts them. */
  signals: readonly LightInstance[];
  partAt(s: number): PartBuilder;
  concreteAt(s: number): ConcreteBuilder;
  sectors: number;
}

export interface BuiltProps {
  /** The materials need the light of the signs, which is only known once every sign is placed: hence a second step. */
  meshes(sign: Material, retro: Material): InstancedMesh[];
  report: PropReport;
  sources: SignSource[];
}

/** One lit face. */
interface Face {
  w: number;
  h: number;
  cell: Cell;
  mode: number;
  luminance: number;
  color: ColourName;
  second: ColourName;
  fault: number;
}

/** The track's colour index in our own names. */
const COLOUR_OF = SIGN_COLOURS.map(([name]) => name.replace('white_', '') as ColourName);

/** The second colour of a sign: small print, frame, pictogram. */
const PARTNER: Record<ColourName, ColourName> = {
  magenta: 'cyan', cyan: 'magenta', blue: 'cold', violet: 'cold', red: 'warm', orange: 'cyan', green: 'cold', warm: 'red', cold: 'blue', sodium: 'cold',
};

export function buildProps(props: readonly (PropInstance & Partial<CityProp>)[], cx: PropContext): BuiltProps {
  const { track, glow } = cx;
  const r = rng(977);
  const f = blankFrame();
  const signs = Array.from({ length: cx.sectors }, () => new Batch());
  const boards = [new Batch(), new Batch(), new Batch(), new Batch()];
  const drawn: Record<string, number> = {};
  const unknown: Record<string, number> = {};
  const sources: SignSource[] = [];
  const base = new Matrix4();
  const local = new Matrix4();
  const q = new Quaternion();
  const pos = new Vector3();
  const size = new Vector3();
  const sector = (s: number, n: number): number => Math.min(n - 1, Math.max(0, Math.floor((s / track.length) * n)));

  /** A dead shop sign is part of the street; a dead board of 60 m2 is only a black slab. */
  const fault = (area: number): number => {
    const k = area > 14 ? r() * 0.19 : r();
    if (area > 14) return k < 0.012 ? FAULT.flicker : k < 0.024 ? FAULT.halfDead : FAULT.none;
    return k < 0.09 ? FAULT.flicker : k < 0.19 ? FAULT.halfDead : k < 0.25 ? FAULT.dead : FAULT.none;
  };
  /** Adds a lit face; `turn` about the prop's own Y, position of its centre in the prop's frame. */
  const lit = (s: number, x: number, y: number, z: number, turn: number, face: Face, hero: boolean, lights = true): void => {
    local.compose(pos.set(x, y, z), q.setFromAxisAngle(UP, turn), size.set(face.w, face.h, 1)).premultiply(base);
    const seed = r();
    signs[sector(s, cx.sectors)]!.add(local, {
      iCell: face.cell,
      iColor: COLOURS[face.color],
      iColor2: COLOURS[face.second],
      iData: [face.luminance, face.mode, seed, face.fault],
      iSize: [face.w, face.h],
    });
    if (!lights || hero || face.fault === FAULT.dead) return;
    const e = local.elements;
    const l = Math.hypot(e[8]!, e[10]!) || 1;
    sources.push({
      position: [e[12]!, e[13]!, e[14]!],
      facing: [e[8]! / l, e[10]! / l],
      color: [...COLOURS[face.color]],
      intensity: face.luminance * face.w * face.h * (face.fault === FAULT.halfDead ? 0.5 : 1),
    });
  };

  /** Light lying on the wall behind a sign: what makes it hang on the building instead of floating. */
  const wash = (x: number, y: number, z: number, w: number, h: number, color: ColourName, level: number): void => {
    const c = ([a, b]: readonly [number, number]): Vector3 => new Vector3(x + (a * w) / 2, y + (b * h) / 2, z).applyMatrix4(base);
    glow.spill([c([-1, -1]), c([1, -1]), c([1, 1]), c([-1, 1])], scaled([...COLOURS[color]], level), r());
  };

  const board = (s: number, x: number, y: number, z: number, w: number, h: number, what: Board, ink: Vec3, paper: Vec3, ra: number): void => {
    local.compose(pos.set(x, y, z), q.identity(), size.set(w, h, 1)).premultiply(base);
    pos.setFromMatrixPosition(local);
    boards[sector(s, boards.length)]!.add(local, { iCell: boardCell(what), iColor: ink, iColor2: paper, iKind: [ra, 0.7, w, h], iPos: [pos.x, pos.y, pos.z] });
  };

  /** Where the course has put columns. It leaves out those that would stand in the road or in the canal. */
  const pillars = props.filter((p) => p.kind === 'pillar');
  const pillarAt = (x: number, z: number): boolean => pillars.some((p) => Math.hypot(p.position[0] - x, p.position[2] - z) < 0.5);

  const headingAt = (s: number): number => {
    track.frameAt(s, f);
    return Math.atan2(-f.tangent[0], -f.tangent[2]);
  };
  const spanAt = (s: number): { left: number; right: number } => {
    track.frameAt(s, f);
    return { left: f.leftLimit, right: f.rightLimit };
  };

  overheadWires();
  /** Slack cables from front to front, at every height, as in any street that grew by itself. */
  function overheadWires(): void {
    const hung = props.filter((p) => p.kind === 'lamp_wire').map((p) => p.s);
    if (hung.length < 2) return;
    const [from, to] = [Math.min(...hung) - 14, Math.max(...hung) + 10];
    for (let s = from; s < to; s += 4 + r() * 13) {
      const part = cx.partAt(s);
      const yaw = headingAt(s);
      const { left, right } = spanAt(s);
      part.matrix.compose(new Vector3(...f.position), new Quaternion().setFromAxisAngle(UP, yaw + (r() - 0.5) * 0.5), new Vector3(1, 1, 1));
      const high = 7.2 + r() * 6.5;
      for (let n = 1 + Math.floor(r() * 3); n > 0; n--) wire(part, left - 0.6, high + r() * 0.8, right + 0.6, high + (r() - 0.5) * 1.6, 0.25 + r() * 0.7, 0.011 + r() * 0.014);
    }
  }

  for (const p of props) {
    const k = p.kind.toLowerCase();
    // Studs are the road's; posts and wires are drawn with their lamp (lamps.ts).
    if (/^stud|^lamp|^mast|timing/.test(k)) continue;
    const [x, y, z] = p.position;
    const [w, h, depth] = p.size ?? [1, 1, 1];
    const part = cx.partAt(p.s);
    base.compose(new Vector3(x, y, z), new Quaternion().setFromAxisAngle(UP, p.yaw), new Vector3(1, 1, 1));
    part.matrix.copy(base);
    const { cell, colour, hero } = unpackSign(p.variant ?? 0);
    const tone = COLOUR_OF[colour] ?? 'cold';
    const broken = hero ? FAULT.none : fault(w * h);
    /** A board of 100 m2 run as bright as a shop sign would blind the street. */
    const dim = Math.min(1, Math.sqrt(9 / Math.max(1, w * h)));
    const seen = (): void => void (drawn[p.kind] = (drawn[p.kind] ?? 0) + 1);

    if (k === 'sign_blade') {
      seen();
      const mode = r() < 0.36 ? SIGN_MODE.face : r() < 0.72 ? SIGN_MODE.letters : SIGN_MODE.led;
      const face: Face = { w, h, cell: cellOf('blade', cell), mode, luminance: FACE.blade * dim, color: tone, second: PARTNER[tone], fault: broken };
      part.box(0, h / 2, 0, w + 0.06, h + 0.06, depth, HOUSING);
      // The bracket goes to the wall on its own side of the road.
      const wall = Math.sign(p.d) * -Math.sign(Math.cos(p.yaw - headingAt(p.s))) || 1;
      for (const f of [0.14, 0.5, 0.86]) part.box(-wall * (w / 2 + 0.3), h * f, 0, 0.62, 0.07, 0.07, FRAME);
      lit(p.s, 0, h / 2, depth / 2 + 0.004, 0, face, hero);
      lit(p.s, 0, h / 2, -depth / 2 - 0.004, Math.PI, face, hero);
    } else if (k === 'sign_tube') {
      seen();
      part.box(0, h / 2, -0.02, w + 0.06, h + 0.06, depth, HOUSING);
      lit(p.s, 0, h / 2, depth / 2 + 0.004, 0, { w, h, cell: cellOf('tube', cell), mode: SIGN_MODE.tube, luminance: FACE.tube * dim, color: tone, second: PARTNER[tone], fault: broken }, hero);
      if (broken !== FAULT.dead) wash(0, h / 2, -depth / 2 - 0.03, w * 2.8, h * 1.9, tone, 3);
    } else if (k === 'sign_box') {
      seen();
      const mode = r() < 0.38 ? SIGN_MODE.face : r() < 0.8 ? SIGN_MODE.letters : SIGN_MODE.led;
      part.box(0, h / 2, 0, w + 0.06, h + 0.06, depth, HOUSING);
      lit(p.s, 0, h / 2, depth / 2 + 0.004, 0, { w, h, cell: cellOf('box', cell), mode, luminance: FACE.box, color: tone, second: PARTNER[tone], fault: broken }, hero);
      if (broken !== FAULT.dead) wash(0, h * 0.2, -depth / 2 + 0.03, w * 1.8, h * 3.6, tone, 1.2);
    } else if (k === 'sign_roof') {
      seen();
      for (const u of [-0.42, -0.14, 0.14, 0.42]) {
        part.box(w * u, h / 2 - 0.3, -0.35, 0.09, h + 0.6, 0.09, FRAME);
        part.rod(new Vector3(w * u, h * 0.8, -0.35), new Vector3(w * u, -0.4, -1.5), 0.04, 0.04, 4, FRAME);
      }
      lit(p.s, 0, h / 2, 0, 0, { w, h, cell: cellOf('stack', cell), mode: SIGN_MODE.letters, luminance: 130, color: tone, second: PARTNER[tone], fault: broken }, false, false);
    } else if (k === 'panel') {
      seen();
      const c = ([a, b]: readonly [number, number]): Vector3 => new Vector3((a * w) / 2, h / 2 + (b * h) / 2, 0).applyMatrix4(base);
      glow.panel([c([-1, -1]), c([1, -1]), c([1, 1]), c([-1, 1])], scaled([...COLOURS[tone]], 24), w, h, r());
      for (const u of [-1, 1]) part.box((u * w) / 2, h / 2, -0.8, 0.12, h, 1.6, FRAME);
    } else if (k === 'sign_stack') {
      seen();
      part.box(0, h / 2, 0, w + 0.08, h + 0.08, depth, HOUSING);
      const span = spanAt(p.s);
      wire(part, span.left, h + 1.3, span.right, h + 1.3, 0.5, 0.022);
      for (const u of [-0.42, 0, 0.42]) part.box(w * u, h + 0.42, 0, 0.03, 0.85, 0.03, FRAME);
      const face: Face = { w, h, cell: cellOf('stack', cell), mode: r() < 0.5 ? SIGN_MODE.letters : SIGN_MODE.led, luminance: FACE.stack, color: tone, second: PARTNER[tone], fault: broken };
      lit(p.s, 0, h / 2, depth / 2 + 0.004, 0, face, hero);
      lit(p.s, 0, h / 2, -depth / 2 - 0.004, Math.PI, face, hero);
    } else if (k === 'shop_window') {
      seen();
      lit(p.s, 0, h / 2, 0.035, 0, { w, h, cell: cellOf('box', cell), mode: SIGN_MODE.shop, luminance: FACE.window, color: tone, second: 'cold', fault: r() < 0.08 ? FAULT.flicker : FAULT.none }, hero);
    } else if (k === 'screen') {
      seen();
      part.box(0, h / 2, -0.25, w + 0.6, h + 0.6, depth + 0.4, HOUSING);
      lit(p.s, 0, h / 2, depth / 2 + 0.01, 0, { w, h, cell: cellOf('box', 0), mode: SIGN_MODE.screen, luminance: FACE.screen, color: 'cyan', second: 'blue', fault: FAULT.none }, true);
    } else if (k === 'gantry') {
      seen();
      const [a, b] = [-w / 2, w / 2];
      const mid = 0;
      for (const px of [a, b]) {
        part.box(px, 3.7, 0, 0.34, 7.8, 0.34, TRUSS);
        part.box(px, 0.15, 0, 0.7, 0.5, 0.7, { ...TRUSS, metal: 0, rough: 0.9, tint: [0.2, 0.195, 0.185] });
      }
      for (const [top, dz] of [[6.7, -0.4], [6.7, 0.4], [7.6, -0.4], [7.6, 0.4]] as const) part.box(mid, top, dz, b - a, 0.09, 0.09, TRUSS);
      const bays = Math.max(4, Math.round((b - a) / 1.1));
      for (let i = 0; i <= bays; i++) {
        const px = a + ((b - a) * i) / bays;
        for (const dz of [-0.4, 0.4]) part.rod(new Vector3(px, 6.7, dz), new Vector3(Math.min(b, px + (b - a) / bays), 7.6, dz), 0.022, 0.022, 4, TRUSS);
        part.box(px, 6.7, 0, 0.05, 0.05, 0.8, TRUSS);
      }
      // Lane boards: one per lane, one bigger with the invented place names.
      const boardsAt: [number, number, number, Face][] = [
        [mid - w * 0.2, 7.35, 1.5, { w: 1.5, h: 1.5, cell: boardCell('ahead'), mode: SIGN_MODE.letters, luminance: FACE.gantry, color: 'green', second: 'red', fault: FAULT.none }],
        [mid + w * 0.2, 7.35, 1.5, { w: 1.5, h: 1.5, cell: boardCell(r() < 0.5 ? 'split' : 'limit'), mode: SIGN_MODE.letters, luminance: FACE.gantry, color: 'cold', second: 'red', fault: r() < 0.3 ? FAULT.flicker : FAULT.none }],
        [mid, 9.0, 5.4, { w: 5.4, h: 1.3, cell: cellOf('stack', Math.floor(r() * 4)), mode: SIGN_MODE.letters, luminance: FACE.gantry * 0.8, color: 'cold', second: 'cyan', fault: FAULT.none }],
      ];
      for (const [px, top, wide, face] of boardsAt) {
        part.box(px, top, 0.52, wide + 0.1, face.h + 0.1, 0.16, HOUSING);
        lit(p.s, px, top, 0.603, 0, face, false);
      }
    } else if (k === 'signal') {
      seen();
      part.rod(new Vector3(0, 0, 0), new Vector3(0, 5.5, 0), 0.08, 0.06, 8, FRAME);
      part.box(0, 5, 0.05, 0.34, 1.05, 0.28, HOUSING);
      part.box(0, 5, 0.02, 0.6, 1.3, 0.02, { ...HOUSING, tint: [0.012, 0.012, 0.012] });
      const c = new Vector3(0, 5, 0.22).applyMatrix4(base);
      const ring = Array.from({ length: 4 }, (_, i) => new Vector3(Math.cos((i * Math.PI) / 2 + Math.PI / 4) * 0.13, 5 + Math.sin((i * Math.PI) / 2 + Math.PI / 4) * 0.13, 0.2).applyMatrix4(base));
      // The lens belongs to the light in front of it, so that both blink together.
      const own = cx.signals.findIndex((l) => Math.hypot(l.position[0] - x, l.position[2] - z) < 1);
      const pair = own % 2 === 1 ? 1 : 0;
      glow.surface(ring, scaled([...COLOURS.orange], 9000), GLOW.signal, pair);
      glow.point(c.x, c.y, c.z, 0.12, scaled([...COLOURS.orange], 5000), GLOW.signal, [pair, 0, 0, 0]);
    } else if (k === 'pillar') {
      seen();
      const c = cx.concreteAt(p.s);
      c.matrix.copy(base);
      c.box(0, h / 2, 0, w, h, depth);
      c.box(0, h - 0.4, 0, w * 1.5, 0.8, depth * 1.3);
      // Hazard paint at bumper height, half gone, and a reflector on each side.
      part.box(0, 1.1, 0, w + 0.03, 0.9, depth + 0.03, { tint: [0.26, 0.17, 0.02], metal: 0, rough: 0.5, grime: 1 });
      for (const turn of [0, 1, 2, 3]) {
        base.compose(new Vector3(x, y, z), new Quaternion().setFromAxisAngle(UP, p.yaw + (turn * Math.PI) / 2), new Vector3(1, 1, 1));
        board(p.s, 0, 1.75, w / 2 + 0.03, 0.12, 0.2, 'reflector', [1, 0.35, 0], [0.3, 0.1, 0], 120);
      }
    } else if (k === 'flyover' || k === 'viaduct') {
      seen();
      // One span: `w` long along local x, `depth` wide, underside 6.1 m up.
      const c = cx.concreteAt(p.s);
      c.matrix.copy(base);
      c.box(0, 7.0, 0, w + 0.05, 0.5, depth);
      for (const at of [-0.37, -0.13, 0.13, 0.37]) c.box(0, 6.45, depth * at, w + 0.05, 0.7, 0.6);
      for (const at of [-0.49, 0, 0.49]) c.box(w * at, 6.4, 0, 0.5, 0.65, depth * 0.86);
      for (const side of [-1, 1]) {
        c.box(0, 7.7, side * (depth / 2 - 0.12), w + 0.05, 1.0, 0.24);
        part.rod(new Vector3(-w / 2, 6.65, side * (depth / 2 + 0.12)), new Vector3(w / 2, 6.65, side * (depth / 2 + 0.12)), 0.09, 0.09, 6, TRUSS);
        // The down-pipe is clamped to the column under this end of the span. No column, no pipe: the road goes through there.
        const column = new Vector3(-w / 2, 0, side * depth * 0.3).applyMatrix4(base);
        if (pillarAt(column.x, column.z)) part.box(-w / 2 + 0.6, 3.3, side * (depth * 0.3 + 0.82), 0.12, 6.4, 0.12, TRUSS);
      }
    } else if (k === 'tram_stop') {
      seen();
      part.box(0, 2.72, 0, 12, 0.12, 2.1, TRUSS);
      for (const px of [-5.7, -1.9, 1.9, 5.7]) part.box(px, 1.35, -0.85, 0.09, 2.7, 0.09, FRAME);
      part.box(0, 0.06, 0, 12.4, 0.16, 2.4, { tint: [0.16, 0.155, 0.15], metal: 0, rough: 0.6, grime: 0.8 });
      for (const px of [-3.4, 3.4]) part.box(px, 0.5, -0.55, 2.6, 0.06, 0.4, FRAME);
      const tube = (px: number): Vector3[] => [[-1.1, -0.06], [1.1, -0.06], [1.1, 0.06], [-1.1, 0.06]].map(([a, b]) => new Vector3(px + a!, 2.64, 0.1 + b!).applyMatrix4(base));
      for (const px of [-4, 0, 4]) glow.surface(tube(px), scaled([...COLOURS.cold], px === 4 ? 1200 : 5200));
      lit(p.s, -5.2, 1.5, 0.2, 0, { w: 1.1, h: 1.7, cell: boardCell('limit'), mode: SIGN_MODE.screen, luminance: 110, color: 'violet', second: 'cold', fault: FAULT.none }, false);
      lit(p.s, 1.8, 2.95, 0.98, 0, { w: 3.4, h: 0.36, cell: cellOf('stack', 1), mode: SIGN_MODE.led, luminance: 120, color: 'orange', second: 'cold', fault: FAULT.none }, false, false);
    } else if (k === 'pedestrian_bridge') {
      seen();
      const c = cx.concreteAt(p.s);
      c.matrix.copy(base);
      const reach = w / 2 + 1.2;
      c.box(0, 5.75, 0, reach * 2, 0.5, depth);
      for (const side of [-1, 1]) c.box(side * reach, 2.9, 0, 1.1, 6.2, depth * 0.8);
      for (const dz of [-depth / 2 + 0.06, depth / 2 - 0.06]) {
        for (const top of [6.4, 6.75, 7.1]) part.box(0, top, dz, reach * 2, 0.05, 0.05, TRUSS);
        for (let px = -reach; px <= reach; px += 1.6) part.box(px, 6.55, dz, 0.05, 1.15, 0.05, TRUSS);
      }
      for (const px of [-reach * 0.6, 0, reach * 0.6]) {
        glow.surface([[-0.6, -0.05], [0.6, -0.05], [0.6, 0.05], [-0.6, 0.05]].map(([u, v]) => new Vector3(px + u!, 5.48, v!).applyMatrix4(base)), scaled([...COLOURS.cold], px === 0 ? 700 : 3600));
      }
    } else if (k === 'steam_vent') {
      seen();
      part.box(0, 0.012, 0, 0.8, 0.02, 0.8, GRATE);
      glow.steam(x, y + 0.05, z, 5, 1.15, r());
    } else if (k === 'bollard') {
      seen();
      part.rod(new Vector3(0, 0, 0), new Vector3(0, 0.9, 0), 0.1, 0.09, 10, { tint: [0.2, 0.2, 0.2], metal: 0.4, rough: 0.4, grime: 0.8 }, true);
      board(p.s, 0, 0.76, 0.104, 0.14, 0.1, 'reflector', [1, 1, 0.95], [0.4, 0.4, 0.4], 160);
    } else if (/chevron/.test(k)) {
      seen();
      const mirrored = /left/.test(k);
      part.box(0, 1.25, -0.02, 0.74, 0.74, 0.02, FRAME);
      part.rod(new Vector3(0, 0, -0.08), new Vector3(0, 1.6, -0.08), 0.034, 0.034, 6, TRUSS);
      if (mirrored) base.multiply(new Matrix4().makeRotationZ(Math.PI));
      board(p.s, 0, mirrored ? -1.25 : 1.25, 0, 0.72, 0.72, 'chevron', [0.9, 0.9, 0.86], [0.012, 0.012, 0.012], 250);
    } else if (k === 'tunnel_exit_sign') {
      seen();
      // Sticks out from the wall and is lit both ways: a flat one cannot be read at speed.
      part.box(0, 0, w / 2 + 0.05, 0.12, h + 0.06, w + 0.06, HOUSING);
      const face: Face = { w, h, cell: boardCell('ahead'), mode: SIGN_MODE.face, luminance: 90, color: 'green', second: 'cold', fault: FAULT.none };
      lit(p.s, 0.064, 0, w / 2 + 0.05, Math.PI / 2, face, true);
      lit(p.s, -0.064, 0, w / 2 + 0.05, -Math.PI / 2, face, true);
    } else if (/^brakeboard/.test(k)) {
      seen();
      const what: Board = /150/.test(k) ? 'n150' : /100/.test(k) ? 'n100' : 'n50';
      part.box(0, 1.55, -0.02, 0.84, 0.84, 0.02, FRAME);
      part.rod(new Vector3(0, 0, -0.08), new Vector3(0, 1.95, -0.08), 0.034, 0.034, 6, TRUSS);
      board(p.s, 0, 1.55, 0, 0.8, 0.8, what, [0.9, 0.9, 0.86], [0.012, 0.012, 0.012], 110);
    } else if (/reflector|markerpost|delineat/.test(k)) {
      seen();
      const post = /markerpost/.test(k);
      const red = /right/.test(k) || (!/left/.test(k) && p.d > 0);
      if (post) part.box(0, 0.5, 0, 0.12, 1.0, 0.06, { tint: [0.55, 0.55, 0.53], metal: 0, rough: 0.45, grime: 0.9 });
      board(p.s, 0, post ? 0.83 : 0, post ? 0.034 : 0.01, post ? 0.05 : 0.06, post ? 0.18 : 0.09, 'reflector', red ? [1, 0.05, 0.02] : [1, 1, 0.95], red ? [0.35, 0.01, 0.01] : [0.5, 0.5, 0.5], post ? 222 : 125);
    } else if (k === 'sky_tower') {
      seen(); // body and lights: index.ts
    } else {
      unknown[p.kind] = (unknown[p.kind] ?? 0) + 1;
    }
  }

  const meshes = (sign: Material, retro: Material): InstancedMesh[] => [
    ...signs.filter((b) => b.count).map((b, i) => b.mesh(`signs ${i}`, sign)),
    ...boards.filter((b) => b.count).map((b, i) => b.mesh(`boards ${i}`, retro)),
  ];
  return { meshes, sources, report: { drawn, unknown, signs: signs.reduce((n, b) => n + b.count, 0) } };
}
