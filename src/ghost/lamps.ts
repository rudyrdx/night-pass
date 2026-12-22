/**
 * The two lamps as the camera sees them, with the few things on the back of a
 * car that throw our own headlights back: a number plate and two reflectors.
 * One draw call, one material, three quads.
 *
 * Each lamp is a rectangle of lit lens blurred by the camera's own softness,
 * worked out exactly per pixel. The same formula gives a lamp with a shape and
 * a bulb in it at 15 m and a small point of the right brightness at 300 m, so
 * nothing pops and nothing flickers. The lamps have real intensities; the size
 * of their glow comes from the camera effects, as for every other light.
 */
import {
  BufferAttribute, BufferGeometry, CustomBlending, Mesh, MeshBasicNodeMaterial, OneFactor, OneMinusSrcAlphaFactor, Vector3, Vector4, ZeroFactor,
} from 'three/webgpu';
import {
  Fn, cameraProjectionMatrix, exp, float, modelViewMatrix, modelWorldMatrix, positionGeometry, screenSize, sin, smoothstep, uniform, varying, vec3, vec4,
} from 'three/tsl';
import { headlightLux } from '../lighting';
import type { N } from './light';

const ROWS = 14;

export interface LampLook {
  /** Red-channel luminance of the tail lens and of the stop lens, cd/m². */
  tail: number;
  stop: number;
  /** Lens colours relative to red. */
  tailTint: Vector3;
  stopTint: Vector3;
}

export function createLamps(halfSpacing: number, heightAboveRoad: number) {
  /** x, y = tail brightness left and right, z, w = stop brightness left and right (red channel, cd/m²). */
  const level = uniform(new Vector4());
  const tailTint = uniform(new Vector3(1, 0.018, 0.012));
  // (Deep red, with the trace of green and blue that turns an overexposed lamp pink-white on a real sensor.)
  const stopTint = uniform(new Vector3(1, 0.026, 0.02));
  // Numbers that change every frame are packed in vectors: a plain number in a uniform is a small allocation each time.
  /** x extinction of the air per metre, y rain on the glass 0..1, z seconds, w is the line of sight clear 0..1. */
  const air = uniform(new Vector4(0.003, 0, 0, 1));
  /** Trims: x flare of the wet lens, y glow in the mist, z light spilling over the lens edge; w = how solid the lenses are (follows the fade). */
  const trim = uniform(new Vector4(1, 1, 1, 1));
  const [haze, rain, time, clear] = [(air as N).x, (air as N).y, (air as N).z, (air as N).w];
  const [flare, aureole, softness, cover] = [(trim as N).x, (trim as N).y, (trim as N).z, (trim as N).w];

  const geometry = new BufferGeometry();
  {
    const points: number[] = [];
    const index: number[] = [];
    for (const side of [-1, 0, 1]) {
      for (let r = 0; r <= ROWS; r++) {
        const y = -1 + (2 * r) / ROWS;
        if (r > 0) {
          const o = points.length / 3;
          index.push(o - 2, o - 1, o, o - 1, o + 1, o);
        }
        points.push(-1, y, side, 1, y, side);
      }
    }
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(points), 3));
    geometry.setIndex(index);
  }

  const side = positionGeometry.z as N; // -1 left lamp, 0 number plate, +1 right lamp
  const isPlate = side.abs().lessThan(0.5);
  const lens = varying(vec3(0), 'ghostLens') as N; // offset from the lamp in metres, and its divisor
  const axes = varying(vec4(0), 'ghostAxes') as N; // the lamp's right and up on the screen
  const info = varying(vec4(0), 'ghostInfo') as N; // side, distance, size of a pixel at the lamp, light our headlamps put there

  const material = new MeshBasicNodeMaterial();
  material.name = 'ghost tail-lights';
  material.vertexNode = Fn(() => {
    const at0 = vec4(side.mul(halfSpacing), isPlate.select(PLATE.up, 0), 0, 1).toVar();
    const centre = (modelViewMatrix as N).mul(at0).xyz.toVar();
    const right = (modelViewMatrix as N).mul(vec4(1, 0, 0, 0)).xyz.toVar();
    const up = (modelViewMatrix as N).mul(vec4(0, 1, 0, 0)).xyz.toVar();
    const z = centre.z.negate().max(0.2).toVar();
    const size = z.mul(0.055).add(0.3).toVar();
    const corner = (positionGeometry as N).xy.mul(size).toVar();
    const at = centre.add(vec3(corner, 0)).toVar();
    // The glow hangs in the air between us and the car. Below the lamps the flat quad would be cut off
    // along a hard line where it meets the road, so there it is folded well forward (the road
    // in between is not flat). Corners and crests do not matter here: `clear` puts the glow out behind them.
    const road = centre.sub(up.mul(float(heightAboveRoad).add(at0.y))).dot(up);
    const down = at.dot(up).toVar();
    const pull = down.lessThan(-0.02).select(road.div(down.min(-0.02)).mul(0.6).clamp(0.12, 1), 1).toVar();
    lens.assign(vec3(corner.mul(pull), pull));
    axes.assign(vec4(right.xy, up.xy));
    // What a reflector gives back depends on the angle between lamp, reflector and eye (visual spec, section 8).
    const world = (modelWorldMatrix as N).mul(at0).xyz;
    const angle = float(0.53).div(z).div(0.00785);
    const lux = headlightLux(world).mul(float(1.17).div(angle.pow(2.2).add(1)));
    info.assign(vec4(side, z, z.mul(2).div((cameraProjectionMatrix as N).element(1).y.mul((screenSize as N).y)), lux));
    return (cameraProjectionMatrix as N).mul(vec4(at.mul(pull), 1));
  })() as N;

  /** Mean of a box over a Gaussian: how much of a lit strip of half width h this pixel sees. */
  const strip = (x: N, h: N, sigma: N): N => {
    const k = float(0.85).div(sigma);
    return x.add(h).mul(k).clamp(-5, 5).tanh().sub(x.sub(h).mul(k).clamp(-5, 5).tanh()).mul(0.5);
  };

  material.colorNode = Fn(() => {
    const q = lens.xy.div(lens.z).toVar();
    const s = info.x.lessThan(0).select(-1, 1).toVar(); // -1 left, +1 right
    const isRight = s.mul(0.5).add(0.5).toVar();
    const z = info.y;
    // Softness of the lens: about one pixel of a 1080-line picture, and never finer than the pixels we have.
    // Close up, the moulded corners of the lens and the film of water on it keep the outline soft.
    const sigma = z.mul(0.0014).max(info.z.mul(0.85)).max(0.0065).toVar();

    // Screen offset -> metres on the lens, so that a turned car shows a narrower lamp.
    const a = axes.xy;
    const b = axes.zw;
    const det = a.x.mul(b.y).sub(a.y.mul(b.x)).toVar();
    const safe = det.abs().max(0.12).mul(det.lessThan(0).select(-1, 1)).toVar();
    const u = q.x.mul(b.y).sub(q.y.mul(b.x)).div(safe).mul(s).toVar(); // + = outwards
    const v = a.x.mul(q.y).sub(a.y.mul(q.x)).div(safe).toVar();
    const su = sigma.div(safe.abs()).toVar();
    const sv = sigma;

    const tailLevel = isRight.mix(level.x, level.y).toVar();
    const stopLevel = isRight.mix(level.z, level.w).toVar();

    // Bulbs never sit in the same place twice.
    const bulb = (cu: N, cv: N, radius: number): N => {
      const wide = float(radius * radius).add(su.mul(sv)).toVar();
      const du = u.sub(cu);
      const dv = v.sub(cv);
      return exp(du.mul(du).add(dv.mul(dv)).div(wide).mul(-0.5)).mul(float(radius * radius).div(wide));
    };
    const box = (part: typeof TAIL, k: number): N =>
      strip(u.sub(part.centre), float(part.halfWidth), su.mul(k)).mul(strip(v, float(part.halfHeight), sv.mul(k)));
    // No camera, and no wet windscreen, keeps a lamp's edge: part of the light lands several pixels outside it.
    // The bulb lights the middle of its lens far more than the corners, through moulded ribs.
    const lensGlow = (cu: N, cv: N): N => {
      const du = u.sub(cu).div(0.05);
      const dv = v.sub(cv).div(0.035);
      return float(1.25).div(du.mul(du).add(dv.mul(dv)).add(1)).add(0.12);
    };
    const ribs = sin(u.mul((2 * Math.PI) / 0.019)).mul(0.16).mul(float(1).sub(su.div(0.0065).sub(1).div(1.4).clamp())).add(1).toVar();
    const tailShape = box(TAIL, 1)
      .mul(lensGlow(isRight.mix(0.075, 0.05), isRight.mix(-0.008, 0.012)).mul(ribs))
      .mul(0.62)
      .add(bulb(isRight.mix(0.075, 0.05), isRight.mix(-0.008, 0.012), 0.034).mul(1.5))
      .add(box(TAIL, 2.6).mul(0.1).add(box(TAIL, 5).mul(0.02)).mul(softness));
    const stopShape = box(STOP, 1)
      .mul(lensGlow(isRight.mix(-0.125, -0.112), isRight.mix(0.006, -0.01)).mul(ribs))
      .mul(0.75)
      .add(bulb(isRight.mix(-0.125, -0.112), isRight.mix(0.006, -0.01), 0.036).mul(1.4))
      .add(box(STOP, 2.6).mul(0.08).add(box(STOP, 5).mul(0.012)).mul(softness));

    // Total light, for everything that is spread wider than the lamp itself.
    const energy = tailLevel.mul(tailTint).mul(TAIL.area).add(stopLevel.mul(stopTint).mul(STOP.area)).mul(safe.abs()).toVar();
    const r2 = q.dot(q).toVar();
    const r = r2.sqrt().toVar();
    const angle = q.y.atan(q.x.add(1e-5)).toVar();

    // Flare of wet glass and a cheap lens: brighter along a few directions, different for each lamp, slowly moving.
    const seed = isRight.mul(2.1).add(0.7);
    const spokes = float(1)
      .add(sin(angle.mul(2).add(seed).add(time.mul(0.31))).mul(rain.mul(0.3).add(0.15)))
      .add(sin(angle.mul(5).add(seed.mul(3)).sub(time.mul(0.7))).mul(rain.mul(0.22)))
      .max(0);
    const r0 = z.mul(0.0036);
    const core2 = r2.add(r0.mul(r0));
    const spread = r0.div(core2.mul(core2.sqrt()).mul(2 * Math.PI)).mul(spokes).mul(0.03).mul(flare);
    // Droplets in the air throw light mostly forward: a soft disc about 1.2 degrees wide.
    const lost = float(1).sub(exp(haze.negate().mul(z))).toVar();
    const ra = z.mul(0.013);
    const mist = exp(r.div(ra).negate()).div(ra.mul(ra).mul(2 * Math.PI)).mul(lost).mul(aureole).mul(0.5);
    const edge = float(1).sub(r.div(z.mul(0.055).add(0.3))).clamp();
    const around = energy.mul(spread.add(mist)).mul(edge.mul(edge)).mul(clear);

    const face = tailTint.mul(tailShape).mul(tailLevel).add(stopTint.mul(stopShape).mul(stopLevel));
    // A round reflector under each lamp: a point of red that our own headlamps light up.
    const rr = float(REFLECTOR.radius * REFLECTOR.radius).add(su.mul(sv)).toVar();
    const ru = u.sub(REFLECTOR.out);
    const rv = v.sub(REFLECTOR.up);
    const reflector = exp(ru.mul(ru).add(rv.mul(rv)).div(rr).mul(-0.5)).div(rr.mul(2 * Math.PI)).mul(info.w).mul(REFLECTOR.candelaPerLux * shine).toVar();
    reflector.divAssign(reflector.div(z.mul(0.055).clamp(0.3, 12)).add(1)); // like the plate: dimmer than the lamps when close
    // The lens is solid: road markings and studs behind it must not shine through. Everything around it is only light.
    const solid = box(TAIL, 1).add(box(STOP, 1)).clamp().mul(cover);
    const lamp = vec4(face.add(vec3(4, 0.2, 0.02).mul(reflector).mul(cover)).mul(float(1).sub(lost)).add(around), solid);

    // The number plate: a bar of white sheeting with dark characters, never perfectly clean.
    const bar = strip(u, float(PLATE.halfWidth), su).mul(strip(v, float(PLATE.halfHeight), sv)).toVar();
    // Characters of uneven weight with a gap after the third: enough to say "plate", nothing to read.
    const uneven = sin(u.mul(61).add(1.1)).mul(0.5).add(sin(u.mul(173).add(v.mul(70))).mul(0.45)).add(0.62).clamp();
    const gap = smoothstep(0.012, 0.03, u.add(0.045).abs());
    const marks = sin(u.mul((2 * Math.PI) / 0.066)).mul(0.5).add(0.5).mul(uneven).mul(gap).mul(strip(v, float(0.035), sv)).mul(strip(u, float(0.21), su));
    const print = float(1).sub(marks.mul(0.55).mul(float(1).sub(su.div(0.02).clamp()).add(0.35).min(1)));
    // A glint, not a second headlight: close up it stays below white, so that it can be read as a plate.
    const returned = info.w.mul(PLATE.reflectance * shine).toVar();
    const most = z.mul(0.22).clamp(1.2, 30);
    const plate = vec4(vec3(1.18, 0.97, 0.68).mul(returned.div(returned.div(most).add(1))).mul(bar).mul(print).mul(cover).mul(float(1).sub(lost)), bar.mul(cover));
    return info.x.abs().lessThan(0.5).select(plate, lamp);
  })() as N;
  material.transparent = true;
  // result = light + what is behind * (1 - solid)
  material.blending = CustomBlending;
  material.blendSrc = OneFactor;
  material.blendDst = OneMinusSrcAlphaFactor;
  material.blendSrcAlpha = ZeroFactor;
  material.blendDstAlpha = OneFactor;
  material.depthTest = true;
  material.depthWrite = false;
  material.fog = false;
  material.lights = false;
  material.toneMapped = false;

  const mesh = new Mesh(geometry, material);
  mesh.name = 'ghost tail-lights';
  mesh.frustumCulled = false;
  mesh.renderOrder = 42;

  return { mesh, geometry, material, level, tailTint, stopTint, air, trim };
}

const lensOf = (centre: number, halfWidth: number, halfHeight: number) => ({ centre, halfWidth, halfHeight, area: 4 * halfWidth * halfHeight });
/** Number plate: centre below the lamps, half size (metres), and how strongly it returns light (cd per lux per m²). */
const PLATE = { up: -0.27, halfWidth: 0.26, halfHeight: 0.055, reflectance: 60 };
/** Red reflector in the bumper under each lamp: offset from the lamp's middle, radius (metres), strength. */
const REFLECTOR = { out: 0.05, up: -0.24, radius: 0.022, candelaPerLux: 0.4 };
/** Wet and dirty from the road. */
const shine = 0.6;
/** Lit parts of one lamp cluster, metres from its middle, + = towards the outside of the car. */
export const TAIL = lensOf(0.075, 0.1, 0.055);
export const STOP = lensOf(-0.115, 0.075, 0.055);

export type Lamps = ReturnType<typeof createLamps>;
