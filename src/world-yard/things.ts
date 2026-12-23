/**
 * Cones and boards: light things that stand on their own feet. Nothing here stops the car, so what it drives into
 * falls over and slides aside instead of passing through the cabin, and stands again as soon as the car is put back
 * or has gone far away.
 */
import { BufferAttribute, BufferGeometry, InstancedBufferAttribute, InstancedMesh, Matrix4, Quaternion, Vector3, type Material } from 'three/webgpu';
import type { FrameContext } from '../core/types';
import type { YardProp } from '../track-yard';
import { cellOf, CONE_CELL, type UvCell } from './boards';

/** Half the car, as wide as its mirrors. */
const CAR_HALF_WIDTH = 0.86;
const CAR_HALF_LENGTH = 2.15;
/** Farther than this in one frame the car was moved, not driven. */
const MOVED = 6;
/** What lies about stands again when nobody is this near, metres. */
const FORGET = 70;

const CONE_HEIGHT = 1;
/** Width and full height, metres; the panel takes the upper part of it. */
const BOARD_SIZE = [4.2, 3.35] as const;
const MARK_SIZE = [1.7, 2.4] as const;
const PANEL_FROM = 0.38;

class Shape {
  readonly pos: number[] = [];
  readonly nor: number[] = [];
  readonly uv: number[] = [];
  /** 1 where the uv runs over the instance's own print, 0 for bare metal. */
  readonly print: number[] = [];

  /** Corners counter-clockwise from outside, with their place on the print. */
  face(c: readonly (readonly number[])[], uv: readonly (readonly number[])[], print: number): void {
    const [a, b, , d] = c.map((p) => new Vector3(p[0], p[1], p[2])) as [Vector3, Vector3, Vector3, Vector3];
    const n = b.clone().sub(a).cross(d.clone().sub(a)).normalize();
    for (const i of [0, 1, 2, 0, 2, 3]) {
      this.pos.push(...c[i]!);
      this.nor.push(n.x, n.y, n.z);
      this.uv.push(...uv[i]!);
      this.print.push(print);
    }
  }

  box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, front = 0): void {
    const U = [[0, 0], [1, 0], [1, 1], [0, 1]];
    this.face([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], U, front);
    this.face([[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]], U, 0);
    this.face([[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]], U, 0);
    this.face([[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], U, 0);
    this.face([[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]], U, 0);
  }

  build(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.nor), 3));
    g.setAttribute('uv', new BufferAttribute(new Float32Array(this.uv), 2));
    g.setAttribute('aPrint', new BufferAttribute(new Float32Array(this.print), 1));
    return g;
  }
}

function coneShape(): BufferGeometry {
  const s = new Shape();
  const n = 12;
  const foot = 0.05;
  s.box(-0.25, 0.25, 0, foot, -0.25, 0.25);
  const ring = (i: number, r: number, y: number): number[] => {
    const a = (i / n) * 2 * Math.PI;
    return [Math.sin(a) * r, y, Math.cos(a) * r];
  };
  for (let i = 0; i < n; i++) {
    const U = [[i / n, 0.02], [(i + 1) / n, 0.02], [(i + 1) / n, 0.98], [i / n, 0.98]];
    s.face([ring(i, 0.19, foot), ring(i + 1, 0.19, foot), ring(i + 1, 0.035, CONE_HEIGHT), ring(i, 0.035, CONE_HEIGHT)], U, 1);
  }
  return s.build();
}

/** One wide and one high; every board stretches it to its own size. */
function boardShape(): BufferGeometry {
  const s = new Shape();
  s.box(-0.5, 0.5, PANEL_FROM, 1, -0.02, 0.02, 1);
  for (const x of [-0.36, 0.36]) s.box(x - 0.016, x + 0.016, 0, PANEL_FROM + 0.1, -0.075, -0.025);
  for (const x of [-0.36, 0.36]) s.box(x - 0.02, x + 0.02, 0, 0.02, -0.55, 0.4);
  return s.build();
}

interface Thing {
  mesh: InstancedMesh;
  index: number;
  at: Vector3;
  yaw: number;
  size: Vector3;
  /** Half its width across the ground: how near counts as a touch. */
  reach: number;
  /** A board falls on its face or back, a cone any way. */
  board: boolean;
  /** Seconds since it was hit, or -1 while it stands. */
  since: number;
  /** Way and speed it was knocked, m/s. */
  push: Vector3;
}

const matrix = new Matrix4();
const place = new Vector3();
const turn = new Quaternion();
const fall = new Quaternion();
const axis = new Vector3();
const UP = new Vector3(0, 1, 0);

export interface Things {
  readonly meshes: readonly InstancedMesh[];
  update(frame: FrameContext): void;
  /** How many are lying on the ground. */
  fallen(): number;
}

export function createThings(props: readonly YardProp[], material: Material): Things {
  const things: Thing[] = [];
  const meshes: InstancedMesh[] = [];
  const add = (name: string, list: readonly YardProp[], geometry: BufferGeometry, cell: (p: YardProp) => UvCell, size: (p: YardProp) => readonly [number, number] | null): void => {
    if (list.length === 0) return;
    geometry.setAttribute('iCell', new InstancedBufferAttribute(new Float32Array(list.flatMap(cell)), 4));
    const mesh = new InstancedMesh(geometry, material, list.length);
    mesh.name = name;
    mesh.frustumCulled = false; // all over the yard
    mesh.userData.headlightShadow = true;
    list.forEach((p, index) => {
      const s = size(p);
      things.push({
        mesh, index, board: s !== null, since: -1, yaw: p.yaw, reach: s ? s[0] / 2 : 0.24,
        at: new Vector3(...p.position), size: s ? new Vector3(s[0], s[1], 1) : new Vector3(1, 1, 1), push: new Vector3(),
      });
    });
    meshes.push(mesh);
  };
  add('cones', props.filter((p) => p.kind === 'cone'), coneShape(), () => CONE_CELL, () => null);
  add('boards', props.filter((p) => p.print), boardShape(), cellOf, (p) => (p.kind === 'board' ? BOARD_SIZE : MARK_SIZE));

  function pose(t: Thing): void {
    place.copy(t.at);
    turn.setFromAxisAngle(UP, t.yaw);
    if (t.since >= 0) {
      const down = Math.min(1, t.since / (t.board ? 0.45 : 0.22));
      // Over backwards or forwards, whichever way it was pushed; a cone also rolls on a little.
      axis.set(t.push.z, 0, -t.push.x).normalize();
      if (t.board) {
        const facing = Math.sin(t.yaw) * t.push.x + Math.cos(t.yaw) * t.push.z < 0 ? -1 : 1;
        axis.set(Math.cos(t.yaw) * facing, 0, -Math.sin(t.yaw) * facing);
      }
      fall.setFromAxisAngle(axis, down * down * (t.board ? 1.5 : 1.38));
      turn.premultiply(fall);
      const slid = (1 - Math.exp(-2.6 * t.since)) / 2.6;
      place.addScaledVector(t.push, slid);
      place.y += (t.board ? 0.04 : 0.17) * down;
    }
    matrix.compose(place, turn, t.size);
    t.mesh.setMatrixAt(t.index, matrix);
    t.mesh.instanceMatrix.needsUpdate = true;
  }
  for (const t of things) pose(t);

  const last = new Vector3(NaN, 0, 0);
  function touched(t: Thing, frame: FrameContext): boolean {
    const { position: p, orientation: q } = frame.pose;
    const dx = t.at.x - p[0];
    const dz = t.at.z - p[2];
    const nx = -2 * (q[0] * q[2] + q[3] * q[1]);
    const nz = 2 * (q[0] * q[0] + q[1] * q[1]) - 1;
    const along = dx * nx + dz * nz;
    const across = dz * nx - dx * nz;
    if (!t.board) return Math.abs(along) < CAR_HALF_LENGTH + t.reach && Math.abs(across) < CAR_HALF_WIDTH + t.reach;
    // A board is wide and thin: look at five points along it.
    const bx = Math.cos(t.yaw);
    const bz = -Math.sin(t.yaw);
    for (let k = -2; k <= 2; k++) {
      const o = (k / 2) * t.reach;
      if (Math.abs(along + (bx * nx + bz * nz) * o) < CAR_HALF_LENGTH && Math.abs(across + (bz * nx - bx * nz) * o) < CAR_HALF_WIDTH) return true;
    }
    return false;
  }

  return {
    meshes,
    update(frame) {
      const { position: p } = frame.pose;
      const moved = !(Math.hypot(p[0] - last.x, p[2] - last.z) < MOVED);
      last.set(p[0], 0, p[2]);
      const v = frame.vehicle.velocity;
      for (let i = 0; i < things.length; i++) {
        const t = things[i]!;
        const far = Math.hypot(t.at.x - p[0], t.at.z - p[2]);
        if (t.since >= 0) {
          if (moved || far > FORGET) {
            t.since = -1;
            pose(t);
          } else if (t.since < 3) {
            t.since += frame.dt;
            pose(t);
          }
          continue;
        }
        if (far > 5 || moved || !touched(t, frame)) continue;
        // Knocked the way the car goes and a little out to the side it was hit on.
        const pace = Math.hypot(v[0], v[2]);
        const side = 0.25 * pace;
        const out = Math.max(0.1, far);
        t.push.set(v[0] * 0.55 + ((t.at.x - p[0]) / out) * side, 0, v[2] * 0.55 + ((t.at.z - p[2]) / out) * side);
        if (t.board) t.push.multiplyScalar(0.35);
        t.push.clampLength(0.3, 9);
        t.since = 0;
        pose(t);
      }
    },
    fallen: () => things.reduce((n, t) => n + (t.since >= 0 ? 1 : 0), 0),
  };
}

