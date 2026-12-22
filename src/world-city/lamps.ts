/** Fittings, poles and glass for `geometry.lights`. The light they throw is the lighting module's. */
import { Matrix4, Vector3 } from 'three/webgpu';
import type { LightInstance, PropInstance, Track, TrackFrame, Vec3 } from '../core/types';
import { DARK_STEEL, GALVANISED, wire, type PartBuilder, type Surf } from './geo';
import { GLOW, type GlowBuilder } from './glow';
import { COLOURS, LENS, luminance, scaled } from './palette';

export const blankFrame = (): TrackFrame => ({
  s: 0, position: [0, 0, 0], tangent: [0, 0, -1], right: [1, 0, 0], up: [0, 1, 0], halfWidth: 4, leftLimit: -5, rightLimit: 5,
  leftBarrier: 'none', rightBarrier: 'none', curvature: 0, grade: 0, bank: 0,
});

const DEAD_GLASS: Surf = { tint: [0.1, 0.095, 0.08], metal: 0, rough: 0.25, grime: 0.9 };
const LAMP_BODY: Surf = { tint: [0.16, 0.165, 0.17], metal: 0.35, rough: 0.5, grime: 0.8 };
const POLE: Surf = { ...DARK_STEEL, tint: [0.13, 0.135, 0.14], grime: 0.8 };
const BEACON_RED: Vec3 = [4.2, 0.13, 0.02];

/** Hero signs, the screen and signals have a face of their own among the props. */
const drawnElsewhere = (kind: string): boolean => /^sign_|screen|^signal/i.test(kind);

/** Length of the arm between a lamp post's foot and its light, as src/track-city places them. */
const ARM = 3.4;

export function buildLamps(lights: readonly LightInstance[], props: readonly PropInstance[], track: Track, glow: GlowBuilder, partAt: (s: number) => PartBuilder, report: Record<string, number>): void {
  const f = blankFrame();
  const m = new Matrix4();
  const right = new Vector3();
  const up = new Vector3(0, 1, 0);
  const back = new Vector3();
  const at = new Vector3();
  const posts = props.filter((p) => p.kind === 'lampPost');
  const wires = props.filter((p) => p.kind === 'lamp_wire');
  const near = (list: readonly PropInstance[], p: Vec3, reach: number): PropInstance | undefined =>
    list.find((q) => Math.hypot(q.position[0] - p[0], q.position[2] - p[2]) < reach);
  for (const light of lights) {
    if (drawnElsewhere(light.kind)) continue;
    report[light.kind] = (report[light.kind] ?? 0) + 1;
    at.set(...light.position);
    if (/beacon/i.test(light.kind)) {
      const red = (k: number): Vec3 => [BEACON_RED[0] * k, BEACON_RED[1] * k, BEACON_RED[2] * k];
      glow.point(at.x, at.y + 0.5, at.z, 0.35, red(90), GLOW.beacon);
      glow.point(at.x, at.y + 0.5, at.z, 3.5, red(1.6), GLOW.beaconHalo);
      continue;
    }
    const b = partAt(light.s);
    const dead = light.intensity <= 0 || /dead|broken/i.test(light.kind);
    track.frameAt(light.s, f);
    const sodium = light.color[2] < 0.35 * light.color[0] && light.color[1] > 0.2 * light.color[0];
    const tone: Vec3 = sodium ? [...COLOURS.sodium] : light.color;
    const tunnel = /tunnel|gallery/i.test(light.kind);
    const lum = tunnel ? LENS.tunnel : sodium ? LENS.sodium : LENS.led;
    right.set(f.right[0], 0, f.right[2]).normalize();
    const d = (at.x - f.position[0]) * right.x + (at.z - f.position[2]) * right.z;
    const side = Math.sign(d) || 1;
    if (tunnel) {
      back.set(-f.tangent[0], -f.tangent[1], -f.tangent[2]).normalize();
      m.makeBasis(right, new Vector3().crossVectors(back, right), back).setPosition(at);
      b.matrix.copy(m);
      b.box(0, 0.1, 0, 0.3, 0.14, 1.25, LAMP_BODY, 0.8);
      b.box(-0.155, 0.02, 0, 0.014, 0.07, 1.25, LAMP_BODY);
      b.box(0.155, 0.02, 0, 0.014, 0.07, 1.25, LAMP_BODY);
      for (const z of [-0.42, 0.42]) b.box(0, 0.46, z, 0.03, 0.66, 0.05, DARK_STEEL);
      const quad = (x: number, y0: number, y1: number, z0: number, z1: number): Vector3[] =>
        [new Vector3(-x, y0, z0), new Vector3(x, y0, z0), new Vector3(x, y1, z1), new Vector3(-x, y1, z1)];
      const lens = [quad(0.13, 0.018, 0.018, -0.58, 0.58), quad(0.12, -0.015, 0.03, -0.59, -0.59), quad(0.12, -0.015, 0.03, 0.59, 0.59)];
      if (dead) for (const c of lens) b.quad(c[0]!, c[1]!, c[2]!, c[3]!, DEAD_GLASS);
      else lens.forEach((c, k) => glow.surface(c.map((p) => p.applyMatrix4(m)), scaled(tone, k ? lum * 0.5 : lum)));
    } else {
      // Local frame: +x points from the pole towards the road.
      const x = right.clone().multiplyScalar(-side);
      m.makeBasis(x, up, new Vector3().crossVectors(x, up)).setPosition(at);
      b.matrix.copy(m);
      b.box(-0.02, 0.09, 0, 0.72, 0.09, 0.26, LAMP_BODY, 0.8);
      const post = near(posts, light.position, ARM + 0.6);
      const hung = near(wires, light.position, 0.5);
      if (post) {
        const height = at.y - post.position[1];
        b.rod(new Vector3(-0.35, 0.11, 0), new Vector3(-ARM, -0.25, 0), 0.032, 0.045, 7, POLE);
        b.rod(new Vector3(-ARM, -height, 0), new Vector3(-ARM, -0.2, 0), 0.1, 0.055, 8, POLE);
        b.box(-ARM, -height + 1.9, 0.1, 0.14, 0.5, 0.05, DARK_STEEL);
        b.box(-ARM, -height + 0.1, 0, 0.34, 0.2, 0.34, { ...GALVANISED, tint: [0.12, 0.12, 0.12] });
        // Bills and stickers at hand height: a pole in a city is never bare.
        b.box(-ARM, -height + 2.6, 0, 0.18, 0.5, 0.18, { tint: [0.24, 0.22, 0.19], metal: 0, rough: 0.8, grime: 1 });
      } else if (hung) {
        b.rod(new Vector3(0, 0.12, 0), new Vector3(0, 0.55, 0), 0.02, 0.02, 5, DARK_STEEL);
        wire(b, f.leftLimit - 0.3 - d, 0.95, f.rightLimit + 0.3 - d, 0.95, 0.4, 0.014);
      }
      const lens = (y: number, hx: number, hz: number): Vector3[] =>
        [new Vector3(-hx, y, -hz), new Vector3(hx, y, -hz), new Vector3(hx, y, hz), new Vector3(-hx, y, hz)].map((p) => p.applyMatrix4(m));
      const low = lens(-0.01, 0.22, 0.08);
      const top = lens(0.045, 0.3, 0.11);
      if (dead) {
        b.matrix.identity();
        b.quad(low[0]!, low[1]!, low[2]!, low[3]!, DEAD_GLASS);
        continue;
      }
      const rgb = scaled(tone, lum);
      glow.surface(low, rgb);
      for (let k = 0; k < 4; k++) glow.surface([low[k]!, low[(k + 1) % 4]!, top[(k + 1) % 4]!, top[k]!], rgb);
    }
    if (!dead) glow.point(at.x, at.y - 0.03, at.z, tunnel ? 0.07 : 0.11, scaled(tone, lum * 0.6 * Math.max(0.2, luminance(scaled(tone, 1)))));
  }
}
