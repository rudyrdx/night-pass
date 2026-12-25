/**
 * Light values that other modules' shaders may read. Owner: lighting.
 *
 *   import { headlights, headlightIlluminance, headlightDirection } from '../lighting/shared';
 *
 * Importing this file is enough: it has no side effects beyond creating one
 * small texture, and it works (with the lamps parked at the world origin,
 * facing -Z) even if the lighting module was never created. The lighting
 * module moves the lamps once per frame in its update().
 *
 * UNITS. Photometric: intensity in candela, illuminance in lux. A white
 * diffuse surface under E lux has luminance E / PI, which is exactly what a
 * three.js material outputs for a light of that strength. Exposure belongs to
 * the camera / post chain, not to the lights.
 *
 * COST. headlightIlluminance() is two texture reads and about 40 instructions.
 * Everything here may be used in a vertex or a fragment shader. For small
 * things (studs, marker posts, rain drops) evaluate it per vertex.
 *
 * MATERIALS THAT USE NORMAL three.js LIGHTING NEED NOTHING FROM HERE: the
 * lighting module adds a light to the scene that already carries the beam
 * pattern and all lamps. Use this file for what a normal material cannot do:
 * retroreflectors, glow, unlit materials, particles.
 *
 * RETROREFLECTORS send light back towards the lamps, so what the driver sees is
 *   E  = headlightIlluminance(positionWorld)      // lux at the reflector
 *   L  = E * RA                                   // cd per m2, RA in cd/(lx m2)
 * with RA about 70 for white sign sheeting, 250 and more for glass-bead studs
 * (multiply by the cosine between the reflector's normal and
 * headlightDirection(), and fade it out beyond about 40 degrees).
 */
import {
  ClampToEdgeWrapping,
  Color,
  DataTexture,
  DataUtils,
  FloatType,
  HalfFloatType,
  LinearFilter,
  NearestFilter,
  NoColorSpace,
  RGBAFormat,
  Vector2,
  Vector3,
  Vector4,
  type Node,
} from 'three/webgpu';
import {
  Break, Fn, If, Loop, cameraFar, cameraNear, float, int, ivec2, mix, perspectiveDepthToViewZ, renderGroup, step, texture, textureLoad, uniform,
  uniformArray, vec2, vec3, vec4,
} from 'three/tsl';
import { computeHeadlights, createHeadlightState } from '../core/headlights';
import type { HeadlightState, Pose, VehicleInfo } from '../core/types';
import { depthBehind } from './behind';
import { CELL_LAMPS, CELL_TEXELS, GRID, LAMP_ROWS, MAX_LAMPS } from './lamps';
import { buildPattern, PATTERN_HEIGHT, PATTERN_K_H, PATTERN_K_V, PATTERN_WIDTH } from './pattern';

/** Light colours, linear RGB with luminance 1 (so intensities stay in candela). Visual spec, section 3. */
export const HALOGEN_RGB: readonly [number, number, number] = [1.292, 0.958, 0.56];
export const SODIUM_RGB: readonly [number, number, number] = [2.027, 0.791, 0.043];
export const LED_RGB: readonly [number, number, number] = [0.887, 1.009, 1.244];

/**
 * How much the air scatters, per metre (visibility is roughly 3.9 / this), from
 * the two numbers in EnvState. Beams and lamp glow use it here; the weather
 * module uses the same function for what the mist takes away.
 */
export function hazeDensity(mist: number, rain: number): number {
  return 0.003 + 0.027 * Math.pow(Math.max(0, mist), 1.5) + 0.0012 * rain;
}

/** Uniforms, refreshed by the lighting module once per frame before drawing. */
export const headlights = {
  /** World position of each lamp. */
  leftPosition: uniform(new Vector3(-0.56, 0.64, 0)).setGroup(renderGroup),
  rightPosition: uniform(new Vector3(0.56, 0.64, 0)).setGroup(renderGroup),
  /** Unit world vectors of the lamps' common frame. `forward` is the aim direction (already dipped by 1 %). */
  forward: uniform(new Vector3(0, 0, -1)).setGroup(renderGroup),
  right: uniform(new Vector3(1, 0, 0)).setGroup(renderGroup),
  up: uniform(new Vector3(0, 1, 0)).setGroup(renderGroup),
  /**
   * The one multiplier on everything the headlights do: 0 = off, 1 = on. They
   * do not dim while the starter turns. headlightIlluminance() includes it.
   */
  intensity: uniform(1).setGroup(renderGroup),
  /** 0 = low beam, 1 = high beam. Glides between the two in about 0.15 s, as the filaments do. */
  highBeam: uniform(0).setGroup(renderGroup),
  /** Linear RGB with luminance 1. */
  color: uniform(new Color(...HALOGEN_RGB)).setGroup(renderGroup),
  /** Small aiming errors per lamp, in tangents (x = right, y = up). An old car never has both lamps true. */
  leftAim: uniform(new Vector2(-0.007, 0.0004)).setGroup(renderGroup),
  rightAim: uniform(new Vector2(0.005, -0.0026)).setGroup(renderGroup),
  /** How much of the weak light beside the beam reaches surfaces: 1 = an old lamp on an unlit road, 0 = none. See sideSpillCandela(). */
  sideSpill: uniform(1).setGroup(renderGroup),
};

export type HeadlightSide = 'left' | 'right';

let patternTexture: DataTexture | null = null;

/** [low, high, side spill, unused] intensity in candela; see pattern.ts for the mapping. */
export function getPatternTexture(): DataTexture {
  if (patternTexture) return patternTexture;
  const src = buildPattern();
  const half = new Uint16Array(src.length);
  for (let i = 0; i < src.length; i++) half[i] = DataUtils.toHalfFloat(src[i]!);
  const t = new DataTexture(half, PATTERN_WIDTH, PATTERN_HEIGHT, RGBAFormat, HalfFloatType);
  t.name = 'headlight pattern';
  t.colorSpace = NoColorSpace;
  t.minFilter = LinearFilter;
  t.magFilter = LinearFilter;
  t.wrapS = ClampToEdgeWrapping;
  t.wrapT = ClampToEdgeWrapping;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  patternTexture = t;
  return t;
}

/** One ray in the lamps' common frame: metres forward, to the right and up, and 1 / its length (see closenessOf). */
export interface LampRay {
  forward: Node<'float'>;
  right: Node<'float'>;
  up: Node<'float'>;
  closeness: Node<'float'>;
}

/** 1 / distance from its square, and never more than 1000. */
export const closenessOf = (d2: Node<'float'>): Node<'float'> => d2.max(1e-6).inverseSqrt() as unknown as Node<'float'>;

/**
 * The intensity of the beam along such a ray: headlightCandela() for a caller that has the ray in the lamps' frame
 * already. `withSpill` adds the weak light beside the beam, which surfaces receive (RigLight) and nothing else does.
 */
export const candelaAlong = (ray: LampRay, aim: Node<'vec2'>, withSpill = false): Node<'float'> => {
  const z = ray.forward.toVar();
  const inv = z.max(1e-3).reciprocal();
  const t = vec2(ray.right, ray.up).mul(inv).sub(aim).toVar();
  const uv = t.div(t.abs().add(vec2(PATTERN_K_H, PATTERN_K_V))).mul(0.5).add(0.5);
  const cd = texture(getPatternTexture(), uv, 0);
  // Nothing goes backwards; the housing hides the last few degrees to the side.
  const beam = mix(cd.r, cd.g, headlights.highBeam);
  return (withSpill ? beam.add(cd.b.mul(headlights.sideSpill)) : beam)
    .mul(headlights.intensity)
    .mul(z.mul(ray.closeness).smoothstep(0.0, 0.12)) as unknown as Node<'float'>;
};

/** Intensity in candela that one lamp sends along `ray` (world, any length, pointing away from the lamp). The beam only, without the side spill. */
export const headlightCandela = /*@__PURE__*/ Fn(([ray, aim]: [Node<'vec3'>, Node<'vec2'>]) =>
  candelaAlong({ forward: ray.dot(headlights.forward), right: ray.dot(headlights.right), up: ray.dot(headlights.up), closeness: closenessOf(ray.dot(ray) as Node<'float'>) } as unknown as LampRay, aim));

/** Lux per channel from `candela` at the squared distance `d2`. The right-hand reflector is a little more tarnished than the left. */
export const headlightLuxAt = (side: HeadlightSide, candela: Node<'float'>, d2: Node<'float'>): Node<'vec3'> =>
  // The lamp face is 16 cm across: do not let the inverse square run away right in front of it.
  headlights.color.mul(candela.mul(side === 'left' ? 1 : 0.9).div(d2.add(0.02))) as unknown as Node<'vec3'>;

/**
 * Illuminance in lux, as linear RGB, that ONE lamp delivers to a surface at
 * `worldPosition` which faces it: the beam only, for reflectors, rain and mist.
 * No shadowing.
 */
export function headlightIlluminanceFrom(side: HeadlightSide, worldPosition: Node<'vec3'>): Node<'vec3'> {
  const position = side === 'left' ? headlights.leftPosition : headlights.rightPosition;
  const aim = side === 'left' ? headlights.leftAim : headlights.rightAim;
  const ray = worldPosition.sub(position);
  return headlightLuxAt(side, headlightCandela(ray, aim) as unknown as Node<'float'>, ray.dot(ray) as Node<'float'>);
}

/**
 * Illuminance in lux, as linear RGB, from both headlamps at `worldPosition`,
 * for a surface facing the car. No shadowing. This is the one most shaders want.
 */
export const headlightIlluminance = /*@__PURE__*/ Fn(([worldPosition]: [Node<'vec3'>]) => {
  return vec3(headlightIlluminanceFrom('left', worldPosition).add(headlightIlluminanceFrom('right', worldPosition)));
});

/** Unit vector from `worldPosition` towards the midpoint between the lamps. */
export const headlightDirection = /*@__PURE__*/ Fn(([worldPosition]: [Node<'vec3'>]) => {
  return headlights.leftPosition.add(headlights.rightPosition).mul(0.5).sub(worldPosition).normalize();
});

/** The same illuminance as a plain number (luminance), for code that applies its own colour. */
export const headlightLux = /*@__PURE__*/ Fn(([worldPosition]: [Node<'vec3'>]) => {
  return float(headlightIlluminance(worldPosition).dot(vec3(0.2126, 0.7152, 0.0722)));
});

// ---------------------------------------------------------------------------
// Street and tunnel lamps
// ---------------------------------------------------------------------------

/** How many lamps the "near" list holds. */
export const NEAR_LAMPS = 8;

const lampData = new DataTexture(new Float32Array(MAX_LAMPS * LAMP_ROWS * 4), MAX_LAMPS, LAMP_ROWS, RGBAFormat, FloatType);
const lampGrid = new DataTexture(new Float32Array(GRID * CELL_TEXELS * GRID * 4), GRID * CELL_TEXELS, GRID, RGBAFormat, FloatType);
for (const t of [lampData, lampGrid]) {
  t.minFilter = NearestFilter;
  t.magFilter = NearestFilter;
  t.generateMipmaps = false;
  t.colorSpace = NoColorSpace;
  t.needsUpdate = true;
}
lampData.name = 'lamp data';
lampGrid.name = 'lamp grid';

/** Tables behind lampIlluminance(); filled by createLighting(). All zero (no lamps) until then. */
export const lampTables = {
  data: lampData,
  grid: lampGrid,
  /** World x, z of the grid corner, and 1 / cell size. */
  origin: uniform(new Vector3(0, 0, 1)).setGroup(renderGroup),
  /** Brightness right now of steady lights (always 1) and of the two groups of blinking signals. */
  blink: uniform(new Vector3(1, 1, 1)).setGroup(renderGroup),
};

/** Brightness right now of the light whose colour row (row 1 of the table) is `row`. */
export const lampLevel = (row: Node<'vec4'>): Node<'float'> => {
  // One of the three, picked by weights of 0 and 1: a choice would become two branches for every lamp of every pixel.
  const blinks = step(1, row.w).toVar() as unknown as Node<'float'>;
  const second = step(2, row.w).toVar() as unknown as Node<'float'>;
  return lampTables.blink.dot(vec3(blinks.oneMinus(), blinks.sub(second), second)) as unknown as Node<'float'>;
};

/**
 * The few lamps that matter most around the car right now, refreshed every
 * frame. A lamp keeps its slot, and its weight glides to 0 before the slot
 * changes owner, so nothing pops. For effects that need single lamps (a streak
 * on the windscreen, light sweeping through the cabin).
 */
export const nearLamps = {
  /** xyz = world position, w = weight 0..1 (0 = slot unused). */
  position: uniformArray(Array.from({ length: NEAR_LAMPS }, () => new Vector4()), 'vec4').setGroup(renderGroup) as unknown as UniformVec4Array,
  /** rgb = candela per channel in the brightest direction. */
  color: uniformArray(Array.from({ length: NEAR_LAMPS }, () => new Vector4()), 'vec4').setGroup(renderGroup) as unknown as UniformVec4Array,
};

/** How many lamps `carLamps` holds. */
export const CAR_LAMPS = 8;

/**
 * The eight lamps nearest the car along the road, BEHIND it as well as ahead
 * (up to 170 m), relative to the car: made for the driver's mirrors. Refreshed
 * every frame without allocation; hand-over glides as in `nearLamps`, and a
 * lamp hidden round a corner has weight 0.
 *
 *   for (let i = 0; i < CAR_LAMPS; i++) {
 *     const lamp = carLamps.position.element(i);  // xyz, w
 *     const light = carLamps.color.element(i);    // rgb
 *   }
 *
 * On the CPU: carLamps.position.array[i] and carLamps.color.array[i] (Vector4).
 */
export const carLamps = {
  /** xyz = metres from the body origin in the BODY frame (+X right, +Y up, -Z forward, so z > 0 is behind). w = weight 0..1. */
  position: uniformArray(Array.from({ length: CAR_LAMPS }, () => new Vector4()), 'vec4').setGroup(renderGroup) as unknown as UniformVec4Array,
  /** rgb = candela per channel in the lamp's brightest direction. Divide by its area (0.18 m2) for the luminance of the glass. */
  color: uniformArray(Array.from({ length: CAR_LAMPS }, () => new Vector4()), 'vec4').setGroup(renderGroup) as unknown as UniformVec4Array,
};

export { blinkLevel } from './lamps';

export interface UniformVec4Array {
  array: Vector4[];
  element(index: Node | number): Node<'vec4'>;
}

export interface LampSample {
  /** World vector from the point to the lamp, not normalised, and the same with length 1. */
  toLamp: Node<'vec3'>;
  direction: Node<'vec3'>;
  /** Lux per channel arriving at the point on a surface facing the lamp, faded to 0 at the lamp's range. */
  lux: Node<'vec3'>;
  /** The same without the range fade: the lamp's colour times `strength`. */
  unfaded: Node<'vec3'>;
  strength: Node<'float'>;
  /** The range fade: 1 at the lamp, 0 at its range. */
  fade: Node<'float'>;
}

/** The curve of smoothstep() for a share that is already 0 at one edge and 1 at the other. */
const eased = (share: Node): Node<'float'> => {
  const t = (share as Node<'float'>).clamp().toVar();
  return t.mul(t).mul(float(3).sub(t.mul(2))) as unknown as Node<'float'>;
};

/** Reads lamp number `index` (0-based) as seen from `worldPosition`. */
export function lampAt(index: Node<'int'>, worldPosition: Node<'vec3'>): LampSample {
  const a = textureLoad(lampData, ivec2(index, 0)).toVar() as unknown as Node<'vec4'>;
  const b = textureLoad(lampData, ivec2(index, 1)).toVar() as unknown as Node<'vec4'>;
  const c = textureLoad(lampData, ivec2(index, 2)).toVar() as unknown as Node<'vec4'>;
  const toLamp = a.xyz.sub(worldPosition).toVar() as unknown as Node<'vec3'>;
  return lampSeen(toLamp, toLamp.y, a.w, b, c, lampLevel(b));
}

/**
 * The light of one lamp at a point. `toLamp` in any frame, `above` = metres the lamp hangs above the point. The rest is
 * its row of the table (see LampField.data): `reach` = 1 / range^2, `color` = rgb and light above the horizontal,
 * `shape`. `level` = its brightness right now, if `color` does not hold it already.
 */
export function lampSeen(toLamp: Node<'vec3'>, above: Node<'float'>, reach: Node<'float'>, color: Node<'vec4'>, shape: Node<'vec4'>, level?: Node<'float'>): LampSample {
  const d2 = toLamp.dot(toLamp).toVar();
  const closeness = closenessOf(d2 as unknown as Node<'float'>).toVar();
  const cosDown = above.mul(closeness).toVar();
  // The table holds the slopes of these steps, so that nothing is divided here.
  const beam = eased(cosDown.sub(shape.x).mul(shape.y)).mul(mix(float(1), shape.z, eased(cosDown.mul(2).sub(1)))).max(color.w.fract());
  const below = eased(above.negate().mul(shape.w).sub(1)).oneMinus();
  const t = d2.mul(reach).toVar();
  const window = t.mul(t).oneMinus().clamp();
  const fade = window.mul(window).toVar();
  const lit = beam.mul(below);
  const strength = (level ? lit.mul(level) : lit).div(d2.add(0.1)).toVar();
  const unfaded = color.rgb.mul(strength);
  return {
    toLamp,
    direction: toLamp.mul(closeness).toVar() as unknown as Node<'vec3'>,
    lux: unfaded.mul(fade) as unknown as Node<'vec3'>,
    unfaded: unfaded as unknown as Node<'vec3'>,
    strength: strength as unknown as Node<'float'>,
    fade: fade as unknown as Node<'float'>,
  };
}

/**
 * Runs `body` for every lamp that reaches `worldPosition`, but for those whose number `skip` says yes to. Must be
 * called inside a TSL Fn or a light's setup.
 */
export function forEachLamp(worldPosition: Node<'vec3'>, body: (lamp: LampSample) => void, skip?: (index: Node<'float'>) => Node<'bool'>): void {
  const cell = worldPosition.xz.sub(lampTables.origin.xy).mul(lampTables.origin.z).floor().clamp(0, GRID - 1);
  const base = ivec2(int(cell.x).mul(CELL_TEXELS), int(cell.y)).toVar();
  // A texel lists four lamps. It is read once and then shifted along: picking component `i % 4` instead would make the
  // compiler keep the vector in indexable memory, which is slow.
  const four = vec4(0).toVar();
  Loop({ start: int(0), end: int(CELL_LAMPS), type: 'int', condition: '<' }, ({ i }: { i: Node<'int'> }) => {
    If(i.mod(4).equal(0), () => {
      four.assign(textureLoad(lampGrid, base.add(ivec2(i.div(4), 0))));
    }).Else(() => {
      four.assign(four.yzwx);
    });
    const entry = int(four.x).toVar();
    If(entry.lessThanEqual(0), () => {
      Break();
    });
    const each = (): void => body(lampAt(entry.sub(1) as unknown as Node<'int'>, worldPosition));
    if (skip) If(skip(four.x.sub(1) as unknown as Node<'float'>).not(), each);
    else each();
  });
}

/**
 * Illuminance in lux, linear RGB, from all street and tunnel lamps at
 * `worldPosition`, for something that takes light from every side (a rain drop,
 * a bit of spray, a rough estimate for an unlit material). No shadowing.
 */
export const lampIlluminance = /*@__PURE__*/ Fn(([worldPosition]: [Node<'vec3'>]) => {
  const sum = vec3(0).toVar();
  forEachLamp(worldPosition, (lamp) => {
    sum.addAssign(lamp.lux);
  });
  return sum;
});

// ---------------------------------------------------------------------------
// What is behind a see-through pixel
// ---------------------------------------------------------------------------

/**
 * Metres along the view axis to the nearest OPAQUE surface behind this pixel.
 * Only for transparent materials in the scene pass, in the fragment stage, with
 * a renderer created with reversedDepthBuffer: true.
 */
export const surfaceDistance = perspectiveDepthToViewZ(depthBehind, cameraNear, cameraFar).negate() as unknown as Node<'float'>;

// ---------------------------------------------------------------------------
// Moving the headlights (CPU side)
// ---------------------------------------------------------------------------

/** Downward aim of the dipped beam, tangent: the usual 1 %. */
export const DIP = 0.0105;

/**
 * Copies a HeadlightState (see src/core/types.ts) into the uniforms. The
 * lighting module calls this every frame with FrameContext.headlights. A
 * stand-alone demo of another module can call it, or poseHeadlights(), itself.
 */
export function applyHeadlights(state: HeadlightState): void {
  const { forward, right, up, leftPosition, rightPosition } = headlights;
  leftPosition.value.fromArray(state.left);
  rightPosition.value.fromArray(state.right);
  const u = up.value.fromArray(state.up);
  forward.value.fromArray(state.direction).addScaledVector(u, -DIP).normalize();
  right.value.crossVectors(forward.value, u).normalize();
  u.crossVectors(right.value, forward.value);
  headlights.highBeam.value = state.highBeam;
  headlights.intensity.value = state.on ? 1 : 0;
}

const scratch = createHeadlightState();

/** For stand-alone demos: work out where the lamps are from a body pose, and apply it. */
export function poseHeadlights(pose: Pose, info: VehicleInfo, highBeam = 0, on = true): void {
  scratch.highBeam = highBeam;
  scratch.on = on;
  applyHeadlights(computeHeadlights(pose, info, scratch));
}
