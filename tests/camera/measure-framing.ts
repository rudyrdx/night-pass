/**
 * What the driver sees of the road through the real cabin, in numbers.
 *
 *   npx tsx tests/camera/measure-framing.ts [--eye -0.36,0.7,0.2] [--pitch -6] [--fov 88] [--mount dash] [--png out.png]
 *
 * eye in the body frame (metres), pitch in degrees (+ up), fov horizontal at
 * 16:9 in degrees. What is left out is DRIVER_EYE and src/camera/params.ts. Draws
 * the cabin's own triangles (src/car) on a flat straight road, car at rest.
 */
import { pathToFileURL } from 'node:url';
import type { BufferGeometry, Matrix4 } from 'three/webgpu';
import { CAMERA } from '../../src/camera/params';
import { facing } from '../../src/car/geo';
import { CLUSTER, DASHCAM_MOUNT, DRIVER_EYE, INNER_MIRROR, WHEEL } from '../../src/car/layout';
import { buildSteeringWheel, CLUSTER_FRAME } from '../../src/car/parts';
import { buildShell, INNER_MIRROR_FRAME } from '../../src/car/shell';

export interface Framing {
  eye: readonly [number, number, number];
  /** Radians, + up. */
  pitch: number;
  /** Horizontal, radians, at 16:9. */
  fovX: number;
}

export interface FramingReport {
  /** All as a share of the frame height, 0..1, measured from the top where it is a position. */
  horizon: number;
  /** Straight ahead of the driver: where the opening starts and ends, its height, and the road in it. */
  top: number;
  bottom: number;
  opening: number;
  road: number;
  /** Road height averaged over the width of the windscreen. */
  roadMean: number;
  /** Top edge and centre line of the two main dials. */
  dialTop: number;
  dialCentre: number;
  /** Share of the dials' upper halves that is in frame and not hidden by the wheel or the hood. */
  dialsVisible: number;
  /** Share of the inner mirror's glass that is in frame. */
  mirrorVisible: number;
}

const W = 960;
const H = 540;
const triangles = (g: BufferGeometry): Float32Array => (g.index ? g.toNonIndexed() : g).getAttribute('position').array as Float32Array;
const shell = triangles(buildShell());
const wheel = triangles(buildSteeringWheel().applyMatrix4(facing(WHEEL.centre, 0, WHEEL.tilt)));

export function measureFraming(framing: Framing): FramingReport & { picture: Uint8Array } {
  const { eye, pitch, fovX } = framing;
  const scale = W / 2 / Math.tan(fovX / 2);
  const cos = Math.cos(pitch);
  const sin = Math.sin(pitch);
  /** Body frame to camera frame. */
  const see = (x: number, y: number, z: number): [number, number, number] => {
    const [dx, dy, dz] = [x - eye[0], y - eye[1], z - eye[2]];
    return [dx, dy * cos + dz * sin, dz * cos - dy * sin];
  };
  const project = (p: readonly [number, number, number]): [number, number] => [W / 2 - (p[0] / p[2]) * scale, H / 2 + (p[1] / p[2]) * scale];

  const depth = new Float32Array(W * H).fill(Infinity);
  const part = new Uint8Array(W * H);
  const fill = (source: Float32Array, id: number): void => {
    const near = -0.05;
    for (let i = 0; i < source.length; i += 9) {
      const corners = [0, 3, 6].map((k) => see(source[i + k]!, source[i + k + 1]!, source[i + k + 2]!));
      const kept: [number, number, number][] = [];
      corners.forEach((a, k) => {
        const b = corners[(k + 1) % 3]!;
        if (a[2] <= near) kept.push(a);
        if (a[2] <= near !== b[2] <= near) {
          const t = (near - a[2]) / (b[2] - a[2]);
          kept.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, near]);
        }
      });
      for (let k = 2; k < kept.length; k++) {
        const three = [kept[0]!, kept[k - 1]!, kept[k]!];
        const [a, b, c] = three.map(project) as [[number, number], [number, number], [number, number]];
        const area = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
        if (Math.abs(area) < 1e-9) continue;
        const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0])));
        const x1 = Math.min(W - 1, Math.ceil(Math.max(a[0], b[0], c[0])));
        const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1])));
        const y1 = Math.min(H - 1, Math.ceil(Math.max(a[1], b[1], c[1])));
        for (let y = y0; y <= y1; y++) {
          for (let x = x0; x <= x1; x++) {
            const [px, py] = [x + 0.5, y + 0.5];
            const u = ((b[0] - px) * (c[1] - py) - (c[0] - px) * (b[1] - py)) / area;
            const v = ((c[0] - px) * (a[1] - py) - (a[0] - px) * (c[1] - py)) / area;
            const w = 1 - u - v;
            if (u < 0 || v < 0 || w < 0) continue;
            const far = -1 / (u / three[0]![2] + v / three[1]![2] + w / three[2]![2]);
            if (far < depth[y * W + x]!) {
              depth[y * W + x] = far;
              part[y * W + x] = id;
            }
          }
        }
      }
    }
  };
  fill(shell, 1);
  fill(wheel, 2);

  const horizon = H / 2 + Math.tan(pitch) * scale;
  const open = (x: number): [number, number] | null => {
    let y0 = Math.round(horizon);
    let y1 = y0;
    if (part[y0 * W + x]) return null;
    while (y0 > 0 && !part[(y0 - 1) * W + x]) y0--;
    while (y1 < H - 1 && !part[(y1 + 1) * W + x]) y1++;
    return [y0, y1 + 1];
  };
  const ahead = open(W / 2);
  const roads: number[] = [];
  for (let x = 0; x < W; x += 4) {
    const o = open(x);
    // Columns whose line of sight at the horizon goes through the windscreen, not the side glass.
    const side = ((x - W / 2) / scale) * (eye[2] + 0.6) + eye[0];
    if (o && Math.abs(side) < 0.6) roads.push((o[1] - horizon) / H);
  }

  /** Share of a flat patch's points that are in frame, and not behind the shell or the wheel when `hidden` is set. */
  const visible = (frame: Matrix4, points: readonly (readonly [number, number])[], hidden: boolean): number => {
    const e = frame.elements;
    let seen = 0;
    for (const [u, v] of points) {
      const p = see(e[0]! * u + e[4]! * v + e[12]!, e[1]! * u + e[5]! * v + e[13]!, e[2]! * u + e[6]! * v + e[14]!);
      const [x, y] = project(p);
      if (p[2] >= 0 || x < 0 || x >= W || y < 0 || y >= H) continue;
      if (hidden && depth[Math.floor(y) * W + Math.floor(x)]! < -p[2] - 0.012) continue;
      seen++;
    }
    return seen / points.length;
  };
  const upperHalves: [number, number][] = [];
  for (const at of [-0.098, 0.098]) {
    for (let r = 0.01; r < 0.057; r += 0.0075) for (let k = 0; k <= 16; k++) {
      upperHalves.push([at + r * Math.cos((k / 16) * Math.PI), 0.008 + r * Math.sin((k / 16) * Math.PI)]);
    }
  }
  const glass: [number, number][] = [];
  for (let i = -4; i <= 4; i++) for (let j = -2; j <= 2; j++) glass.push([(i / 4) * INNER_MIRROR.halfWidth, (j / 2) * INNER_MIRROR.halfHeight]);
  const dialAt = (v: number): number => {
    const e = CLUSTER_FRAME.elements;
    return project(see(CLUSTER.centre[0] - 0.098, e[5]! * v + e[13]!, e[6]! * v + e[14]!))[1] / H;
  };
  const o = ahead ?? [horizon, horizon];
  return {
    horizon: horizon / H,
    top: o[0] / H,
    bottom: o[1] / H,
    opening: (o[1] - o[0]) / H,
    road: (o[1] - horizon) / H,
    roadMean: roads.reduce((a, b) => a + b, 0) / Math.max(1, roads.length),
    dialTop: dialAt(0.0645),
    dialCentre: dialAt(0.008),
    dialsVisible: visible(CLUSTER_FRAME, upperHalves, true),
    mirrorVisible: visible(INNER_MIRROR_FRAME, glass, false),
    picture: part,
  };
}

/** Where the camera is at rest: the cabin's point plus the camera's own offset. */
export const restEye = (mount: 'head' | 'dash'): [number, number, number] => {
  const at = mount === 'dash' ? DASHCAM_MOUNT : DRIVER_EYE;
  const by = CAMERA.mounts[mount].offset;
  return [at[0] + by[0], at[1] + by[1], at[2] + by[2]];
};

export const WIDTH = W;
export const HEIGHT = H;

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (name: string): string | undefined => {
    const i = process.argv.indexOf('--' + name);
    return i > 0 ? process.argv[i + 1] : undefined;
  };
  const DEG = Math.PI / 180;
  const mount = arg('mount') === 'dash' ? 'dash' : 'head';
  const eye = arg('eye')?.split(',').map(Number) as [number, number, number] | undefined;
  const framing: Framing = {
    eye: eye ?? restEye(mount),
    pitch: arg('pitch') ? Number(arg('pitch')) * DEG : CAMERA.mounts[mount].pitch,
    fovX: arg('fov') ? Number(arg('fov')) * DEG : CAMERA.mounts[mount].fovX,
  };
  const { picture, ...report } = measureFraming(framing);
  console.log(`eye ${framing.eye.join(', ')}  pitch ${(framing.pitch / DEG).toFixed(2)}  fov ${(framing.fovX / DEG).toFixed(1)}`);
  for (const [name, value] of Object.entries(report)) console.log(name.padEnd(14), (value * 100).toFixed(1).padStart(6), '%');
  const png = arg('png');
  if (png) {
    const { default: sharp } = await import('sharp');
    const pixels = Buffer.alloc(W * H * 3);
    for (let i = 0; i < W * H; i++) {
      const below = Math.floor(i / W) / H > report.horizon;
      const c = picture[i] === 1 ? [22, 22, 26] : picture[i] === 2 ? [70, 48, 24] : below ? [120, 120, 112] : [40, 52, 74];
      pixels.set(c, i * 3);
    }
    await sharp(pixels, { raw: { width: W, height: H, channels: 3 } }).png().toFile(png);
  }
}
