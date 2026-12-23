/** The five materials of the yard's scenery, and the builder for everything that gives light. Luminance in cd/m2. */
import {
  AdditiveBlending, BackSide, BufferAttribute, BufferGeometry, DoubleSide, MeshBasicNodeMaterial, MeshStandardNodeMaterial, type Texture, type Vector3,
} from 'three/webgpu';
import {
  Fn, attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, float, fract, fwidth, mix, normalWorldGeometry, positionWorld, renderGroup, screenSize,
  smoothstep, texture, uniform, uv, varying, vec2, vec3, vec4,
} from 'three/tsl';
import { headlightIlluminanceFrom, headlights } from '../lighting/shared';

// Checked by the shader compiler, as in src/road.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

// ---------------------------------------------------------------------------
// Lights that are only seen
// ---------------------------------------------------------------------------

const MODE = { steady: 0, beacon: 1, spill: 2 } as const;
type Rgb = readonly [number, number, number];

export class LightBuilder {
  private readonly pos: number[] = [];
  private readonly corner: number[] = [];
  private readonly light: number[] = [];
  private readonly idx: number[] = [];

  private quad(at: readonly Vector3[], radius: number, mode: number, [r, g, b]: Rgb, luminance: number): void {
    const i = this.pos.length / 3;
    const around = [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const;
    at.forEach((p, k) => {
      this.pos.push(p.x, p.y, p.z);
      this.corner.push(around[k]![0], around[k]![1], radius, mode);
      this.light.push(r * luminance, g * luminance, b * luminance);
    });
    this.idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }
  surface(corners: readonly Vector3[], colour: Rgb, luminance: number): void {
    this.quad(corners, 0, MODE.steady, colour, luminance);
  }
  /** Soft patch of light on a wall. */
  spill(corners: readonly Vector3[], colour: Rgb, luminance: number): void {
    this.quad(corners, 0, MODE.spill, colour, luminance);
  }
  /** Faces the camera and never gets smaller than a pixel; its light then stays the same. */
  point(p: Vector3, radius: number, colour: Rgb, luminance: number): void {
    this.quad([p, p, p, p], radius, MODE.steady, colour, luminance);
  }
  beacon(p: Vector3): void {
    this.quad([p, p, p, p], 0.3, MODE.beacon, [4.2, 0.13, 0.02], 60);
  }

  build(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('aCorner', new BufferAttribute(new Float32Array(this.corner), 4));
    g.setAttribute('aLight', new BufferAttribute(new Float32Array(this.light), 3));
    g.setIndex(new BufferAttribute(new Uint32Array(this.idx), 1));
    g.computeBoundingSphere();
    return g;
  }
}

export function createYardMaterials(noiseMap: Texture, prints: Texture) {
  const time = uniform(0).setGroup(renderGroup);
  const density = uniform(0.005).setGroup(renderGroup);
  const noise = (at: N): N => texture(noiseMap, at) as N;

  // --- painted and bare metal, concrete, sheet: colour and response per vertex
  const parts = new MeshStandardNodeMaterial();
  parts.name = 'yard parts';
  parts.side = DoubleSide;
  {
    const tint = attribute('aTint', 'vec3') as N;
    const s = attribute('aSurf', 'vec4') as N; // metal, roughness, grime
    const w = positionWorld as N;
    const cloud = noise(vec2(w.x.add(w.z).mul(0.21), w.y.mul(0.35))).toVar();
    const runs = noise(vec2(w.x.sub(w.z).mul(0.83), w.y.mul(0.09))).toVar();
    const dirt = smoothstep(0.35, 0.8, cloud.r.mul(0.5).add(runs.g.mul(0.5))).mul(s.z).toVar();
    parts.colorNode = mix(tint.mul(cloud.b.mul(0.4).add(0.8)), vec3(0.035, 0.032, 0.027), dirt.mul(0.7));
    parts.metalnessNode = s.x.mul(dirt.mul(0.7).oneMinus());
    parts.roughnessNode = s.y.add(dirt.mul(0.2)).sub(smoothstep(0.45, 0.7, runs.g).mul(0.25)).clamp(0.12, 1);
  }

  // --- boards and cones: one print sheet; white and yellow throw the headlights back
  const board = new MeshStandardNodeMaterial();
  board.name = 'yard boards';
  {
    const cell = attribute('iCell', 'vec4') as N;
    const own = varying(attribute('aPrint', 'float') as N) as N;
    const at = varying(cell.xy.add((uv() as N).mul(cell.zw))) as N;
    const ink = mix(vec3(0.09, 0.092, 0.095), (texture(prints, at) as N).rgb, own.greaterThan(0.5).select(float(1), float(0))).toVar();
    const wetDirt = noise(at.mul(7.3)).toVar();
    const lamp = (side: 'left' | 'right'): N => {
      const from = side === 'left' ? headlights.leftPosition : headlights.rightPosition;
      const toLamp = (from as N).sub(positionWorld).normalize().toVar();
      const toEye = (cameraPosition as N).sub(positionWorld).normalize();
      // Old sheeting sends light back over a wider angle than new, and less of it.
      const apart = toLamp.sub(toEye).length().mul(57.3);
      const cone = float(1).div(apart.div(1).pow(2).add(1));
      const facing = (normalWorldGeometry as N).dot(toLamp).max(0).toVar();
      return (headlightIlluminanceFrom(side, positionWorld as N) as N).mul(cone).mul(facing.pow(1.5));
    };
    const sheet = ink.sub(0.03).max(0).mul(own.greaterThan(0.5).select(float(1), float(0)));
    const back = lamp('left').add(lamp('right')).mul(60).toVar();
    // Kept under the camera's clip, or the print would drown in white.
    const level = back.g.max(1e-4).toVar();
    board.emissiveNode = sheet.mul(back.div(level)).mul(level.div(6.5).negate().exp().oneMinus().mul(6.5)).mul(wetDirt.g.mul(0.5).add(0.7));
    board.colorNode = ink.mul(wetDirt.r.mul(0.35).add(0.72));
    board.roughnessNode = float(0.6);
    board.metalnessNode = float(0);
  }

  // --- rough grass round the apron, dark and wet
  const field = new MeshStandardNodeMaterial();
  field.name = 'yard field';
  {
    const p = (positionWorld as N).xz.toVar();
    const wide = noise(p.div(41)).toVar();
    const tufts = noise(p.div(2.3)).toVar();
    const blades = noise(p.div(0.47)).toVar();
    const green = mix(vec3(0.03, 0.036, 0.014), vec3(0.075, 0.066, 0.034), smoothstep(0.35, 0.7, wide.r.mul(0.6).add(tufts.b.mul(0.4))));
    field.colorNode = green.mul(tufts.g.mul(0.9).add(0.45)).mul(blades.r.mul(0.8).add(0.5));
    field.roughnessNode = float(0.95);
    field.metalnessNode = float(0);
    // Shut in by its own blades: seen low, it shows no sheen.
    field.normalNode = (cameraViewMatrix as N).mul(vec4(tufts.r.sub(0.5).mul(0.7).add(blades.g.sub(0.5).mul(0.6)), 1, tufts.a.sub(0.5).mul(0.7), 0)).xyz.normalize();
  }

  // --- the wire of the fence: a grey veil, its mesh only seen from close by
  const fence = new MeshStandardNodeMaterial();
  fence.name = 'yard fence';
  fence.side = DoubleSide;
  fence.transparent = true;
  fence.depthWrite = false;
  {
    const m = (uv() as N).div(0.06).toVar();
    const a = fract(m.x.add(m.y)).sub(0.5).abs();
    const b = fract(m.x.sub(m.y)).sub(0.5).abs();
    const px = fwidth(m.x).max(fwidth(m.y)).toVar();
    const wire = smoothstep(0.38, 0.46, a.max(b));
    fence.colorNode = vec4(0.32, 0.33, 0.34, mix(wire, float(0.16), smoothstep(0.15, 0.5, px)));
    fence.roughnessNode = float(0.5);
    fence.metalnessNode = float(0.4);
  }

  // --- lamp glass, windows, far lights
  const glow = new MeshBasicNodeMaterial();
  glow.name = 'yard glow';
  glow.fog = false;
  glow.transparent = true;
  glow.blending = AdditiveBlending;
  glow.depthWrite = false;
  glow.side = DoubleSide;
  {
    const corner = attribute('aCorner', 'vec4') as N;
    const light = attribute('aLight', 'vec3') as N;
    const centre = attribute('position', 'vec3') as N;
    const view = (cameraViewMatrix as N).mul(vec4(centre, 1)).toVar();
    const clip = (cameraProjectionMatrix as N).mul(view).toVar();
    const focal = (cameraProjectionMatrix as N).mul(vec4(1, 1, 0, 0)).xy;
    const pixel = clip.w.div(focal.y).div(screenSize.y);
    const beacon = corner.w.sub(MODE.beacon).abs().lessThan(0.5);
    const size = corner.z.max(pixel.mul(beacon.select(float(3), float(1.5)))).toVar();
    const isPoint = corner.z.greaterThan(0);
    const share = beacon.select(float(1), corner.z.div(size).pow(2));
    glow.vertexNode = vec4(clip.xy.add(isPoint.select(corner.xy.mul(size).mul(focal), vec2(0))), clip.z, clip.w);
    // One second on, two off, with the soft rise and fall of a filament.
    const beat = fract(time.div(3)).mul(3);
    const blink = smoothstep(0, 0.28, beat).mul(smoothstep(1.45, 0.95, beat));
    // Far lights are seen through kilometres of rain: they fade, but not out of the picture.
    const clear = view.xyz.length().min(500).mul(density).negate().exp();
    const shown = varying(light.mul(isPoint.select(share, float(1))).mul(beacon.select(blink, float(1))).mul(clear)) as N;
    const c = varying(corner) as N;
    glow.colorNode = Fn(() => {
      const r = c.xy.length().toVar();
      const soft = smoothstep(1, 0.2, r).pow(2);
      const face = c.w.sub(MODE.spill).abs().lessThan(0.5).select(soft, float(1));
      return shown.mul(c.z.greaterThan(0).select(smoothstep(1, 0.5, r), face));
    })();
  }

  // --- low cloud over flat country, lit by the masts below and by two far towns
  const sky = new MeshBasicNodeMaterial();
  sky.name = 'yard sky';
  sky.side = BackSide;
  sky.depthTest = false;
  sky.depthWrite = false;
  sky.fog = false;
  {
    const d = (positionWorld as N).sub(cameraPosition).normalize().toVar();
    const flat = d.xz.div(d.xz.length().max(1e-4)).toVar();
    const el = d.y.toVar();
    const drift = time.mul(0.00025);
    const plane = d.xz.div(el.max(0).add(0.2)).mul(0.055).add(vec2(drift, drift.mul(0.4))).toVar();
    const cloud = noise(plane).r.mul(0.65).add(noise(plane.mul(2.7).add(0.31)).b.mul(0.35)).toVar();
    const town = (x: number, z: number, width: number): N => smoothstep(width, 1, flat.dot(vec2(x, z))).mul(smoothstep(0.34, 0.02, el));
    const glowing = town(0.87, -0.5, 0.55).mul(0.13).add(town(-0.36, 0.93, 0.7).mul(0.09)).toVar();
    const base = mix(float(0.075), float(0.045), smoothstep(0, 0.35, el));
    let c: N = vec3(1.62, 0.87, 0.46).mul(base).add(vec3(1.72, 0.84, 0.44).mul(glowing)).mul(cloud.sub(0.5).mul(1.1).add(1).clamp(0.6, 1.5));
    // A line of trees and low hills, never quite black: there is wet air in front of them.
    const trees = noise(flat.mul(0.31).add(0.2)).b.mul(0.02).add(noise(flat.mul(2.4)).g.mul(0.012)).add(0.004).toVar();
    const aa = fwidth(el).max(0.0006);
    c = mix(c, vec3(1.6, 0.9, 0.5).mul(glowing.mul(0.18).add(0.016)), smoothstep(trees.add(aa), trees.sub(aa), el));
    sky.colorNode = c.mul(smoothstep(-0.4, -0.05, el).mul(0.5).add(0.5));
  }

  return { parts, board, field, fence, glow, sky, time: time as unknown as { value: number }, density: density as unknown as { value: number } };
}
