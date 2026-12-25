/**
 * Rain in the air, splashes on the road and the spray haze above it.
 * One draw call, one material; positions are computed in the vertex shader.
 *
 * Nothing here has a brightness of its own. Every drop asks the lighting module
 * how much light reaches it and scatters a little of that towards the camera,
 * so rain exists only inside the headlight beams and around lamps.
 *
 * A streak is what a drop draws on the sensor during the exposure: its path
 * relative to the camera times the shutter time. Its light is spread over that
 * length, so faster means longer but fainter, as in real footage.
 */
import {
  CustomBlending,
  DoubleSide,
  Float32BufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  NodeMaterial,
  OneFactor,
  Vector2,
  Vector3,
  Vector4,
  ZeroFactor,
  type Node,
} from 'three/webgpu';
import {
  Discard,
  Fn,
  If,
  attribute,
  cameraProjectionMatrix,
  cameraViewMatrix,
  float,
  hash,
  instanceIndex,
  mix,
  renderGroup,
  screenSize,
  screenUV,
  select,
  uniform,
  uniformArray,
  varying,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import type { FrameContext, Track, TrackFrame } from '../core/types';
import { hazeDensity } from '../lighting/haze';
import { NEAR_LAMPS, headlightIlluminance, nearLamps } from '../lighting/shared';
import type { SceneNodes } from '../render/api';

/** Drops close to the car, drops farther out, splashes, puffs of spray. */
const NEAR_DROPS = 6000;
const FAR_DROPS = 13000;
const SPLASHES = 2200;
const PUFFS = 70;
const KINDS = [NEAR_DROPS, FAR_DROPS, SPLASHES, PUFFS] as const;
const TOTAL = NEAR_DROPS + FAR_DROPS + SPLASHES + PUFFS;

/**
 * How many of each kind fall at this much rain, 0..1. Drop number i of n is there while i / n < 1.05 * rain. One more
 * than that is counted, as the graphics card works with rounded numbers: a drop too many is invisible, see `alive`.
 */
export function falling(rain: number, counts: number[] = []): number[] {
  KINDS.forEach((n, i) => { counts[i] = Math.max(0, Math.min(n, Math.ceil(1.05 * rain * n) + 1)); });
  return counts;
}

const NEAR_BOX: [number, number, number] = [14, 7, 14];
const FAR_BOX: [number, number, number] = [36, 20, 44];

/** Road cross-sections handed to the shader, so splashes sit on the real road. */
const STATIONS = 22;
const STATION_STEP = 2;
const ROAD_AHEAD = (STATIONS - 2) * STATION_STEP;

/** Extra brightness of the rain hanging outside a tunnel mouth, seen from inside. */
const CURTAIN = 7;

export interface Air {
  readonly mesh: Mesh;
  /** Exposure time used for streaks, seconds. */
  readonly exposure: { value: number };
  /** Overall trim; 1 = physical estimate. */
  readonly gain: { value: number };
  update(frame: FrameContext): void;
  dispose(): void;
}

export function createAir(track: Track, nodes: SceneNodes | null): Air {
  const g = new InstancedBufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  g.instanceCount = TOTAL;

  const eye = uniform(new Vector3()).setGroup(renderGroup);
  const forward = uniform(new Vector3(0, 0, -1)).setGroup(renderGroup);
  const eyeVelocity = uniform(new Vector3()).setGroup(renderGroup);
  const wind = uniform(new Vector3(1.1, 0, 0.6)).setGroup(renderGroup);
  const time = uniform(0).setGroup(renderGroup);
  const exposure = uniform(0.014).setGroup(renderGroup);
  const gain = uniform(1).setGroup(renderGroup);
  /** Brightest a streak can get, cd/m2: below a lamp's halo on the open road, more for the bright exposure in a tunnel. */
  const ceiling = uniform(0.8).setGroup(renderGroup);
  /** How hard it rains outside, also while the car is still under a roof. */
  const sky = uniform(0.5).setGroup(renderGroup);
  /** Stretch of road under a roof, metres ahead of the car: start, end. */
  const roof = uniform(new Vector2(1e6, 1e6)).setGroup(renderGroup);
  /**
   * The first lamp outside the tunnel the car is in: xyz, w = weight. The near list is full of tunnel
   * lamps at that point, and this is the one that lights the rain hanging across the exit.
   */
  const mouth = uniform(new Vector4()).setGroup(renderGroup);
  const mouthColor = uniform(new Vector3()).setGroup(renderGroup);
  /** Metres from the car to the end of the roof above it: the far drops wait there, outside. */
  const toExit = uniform(0).setGroup(renderGroup);
  const density = uniform(0.003).setGroup(renderGroup);
  const speed = uniform(0).setGroup(renderGroup);
  /** The car body, to keep rain out of the cabin. */
  const bodyPosition = uniform(new Vector3()).setGroup(renderGroup);
  const bodyRight = uniform(new Vector3(1, 0, 0)).setGroup(renderGroup);
  const bodyUp = uniform(new Vector3(0, 1, 0)).setGroup(renderGroup);
  const bodyBack = uniform(new Vector3(0, 0, 1)).setGroup(renderGroup);
  const firstStation = uniform(0).setGroup(renderGroup);
  const carS = uniform(0).setGroup(renderGroup);
  /** Only the drops that fall are drawn, one kind after the other: where each kind ends in the draw, and how far its numbers are off. */
  const ends = uniform(new Vector3()).setGroup(renderGroup);
  const skipped = uniform(new Vector3()).setGroup(renderGroup);

  /** xyz = centreline point, w = half width; and the road's right vector. */
  const roadPoint = uniformArray(Array.from({ length: STATIONS }, () => new Vector4()), 'vec4').setGroup(renderGroup);
  const roadRight = uniformArray(Array.from({ length: STATIONS }, () => new Vector4(1, 0, 0, 0)), 'vec4').setGroup(renderGroup);

  const material = new NodeMaterial();
  material.name = 'rain';
  material.transparent = true;
  material.side = DoubleSide;
  // Streaks and splashes add light without writing depth. Both windings can share one draw.
  material.forceSinglePass = true;
  material.depthTest = false;
  material.depthWrite = false;
  material.fog = false;
  material.blending = CustomBlending;
  material.blendSrc = OneFactor;
  material.blendDst = OneFactor;
  material.blendSrcAlpha = ZeroFactor;
  material.blendDstAlpha = OneFactor;

  const light = varying(vec3(0), 'vRainLight');
  /** x across -1..1, y along -1..1. */
  const shape = varying(vec2(0), 'vRainShape');
  /** x = distance along the view axis, y = kind, z = seed, w = age. */
  const info = varying(vec4(0), 'vRainInfo');

  /** 1 / tan(half the vertical field of view). */
  const focalScale = (cameraProjectionMatrix as unknown as { element(i: number): Node<'vec4'> }).element(1).y;

  type V3 = Node<'vec3'>;
  type F = Node<'float'>;

  /** Light a drop throws towards the camera per unit of its cross-section, from all lamps. */
  const scattered = (p: V3, streaks: boolean): V3 =>
    Fn(() => {
      const toEye = eye.sub(p).normalize().toVar();
      // The car's own beams come from behind the camera: only the weak backward lobe is seen.
      const sum = headlightIlluminance(p).mul(0.09).toVar();
      for (let i = 0; i < NEAR_LAMPS + (streaks ? 1 : 0); i++) {
        const lamp = (i < NEAR_LAMPS ? nearLamps.position.element(i) : mouth) as unknown as Node<'vec4'>;
        const color = (i < NEAR_LAMPS ? nearLamps.color.element(i).rgb : mouthColor) as unknown as V3;
        const ray = p.sub(lamp.xyz).toVar();
        const d2 = ray.dot(ray).add(0.3).toVar();
        const c = ray.div(d2.sqrt()).dot(toEye).toVar();
        // Drops between the camera and a lamp light up: refraction bends light forward by up to 40 degrees or so.
        // Beyond about 30 degrees nothing is left of it: no light, no rain.
        const ahead = c.max(0).pow(50).mul(90).add(c.smoothstep(0.86, 0.97).mul(16));
        // The lamp over a tunnel mouth is hidden by the roof and lights its rain from the side.
        const lobe = i < NEAR_LAMPS ? ahead : ahead.add(9);
        const down = ray.y.negate().div(d2.sqrt()).smoothstep(-0.35, 0.35).mul(0.85).add(0.15);
        sum.addAssign(color.mul(lamp.w).mul(lobe.mul(down).div(d2)));
      }
      const far = eye.sub(p).length();
      return sum.mul(far.mul(density).negate().exp());
    })() as unknown as V3;

  material.vertexNode = Fn(() => {
    const corner = attribute<'vec3'>('position', 'vec3').xy;
    const id = float(instanceIndex).toVar();
    id.addAssign(id.lessThan(ends.x).select(0, id.lessThan(ends.y).select(skipped.x, id.lessThan(ends.z).select(skipped.y, skipped.z))));
    const clip = vec4(2, 2, 2, 1).toVar();
    const r0 = hash(id).toVar();
    const r1 = hash(id.add(31337)).toVar();
    const r2 = hash(id.add(91813)).toVar();
    const r3 = hash(id.add(57731)).toVar();

    If(id.lessThan(NEAR_DROPS + FAR_DROPS), () => {
      const near = id.lessThan(NEAR_DROPS);
      const local = near.select(id, id.sub(NEAR_DROPS)).div(near.select(float(NEAR_DROPS), float(FAR_DROPS)));
      // The number of drops follows the rain; the last ones fade so that nothing pops.
      const alive = sky.mul(1.05).sub(local).mul(12).clamp().toVar();
      const box = near.select(vec3(...NEAR_BOX), vec3(...FAR_BOX)).toVar();
      const radius = r3.mul(0.4).add(0.7).mul(near.select(float(1), float(1.4))).toVar(); // mm
      const fall = vec3(wind.x, radius.mul(1.9).add(3.6).negate(), wind.z).add(vec3(r1.sub(0.5), 0, r2.sub(0.5)).mul(0.9)).toVar();
      const centre = eye.add(forward.mul(near.select(box.z.mul(0.42), box.z.mul(0.42).add(toExit)))).add(vec3(0, box.y.mul(0.2), 0)).toVar();
      const p = vec3(r0, r1, r2).mul(box).add(fall.mul(time)).sub(centre).toVar();
      p.assign(p.div(box).fract().sub(0.5).mul(box));
      const edge = p.abs().div(box.mul(0.5)).toVar();
      const inside = edge.x.max(edge.y).max(edge.z).smoothstep(1, 0.75);
      p.addAssign(centre);

      const path = fall.sub(eyeVelocity).mul(exposure).toVar();
      const a = p.sub(path.mul(0.5)).toVar();
      const b = p.add(path.mul(0.5)).toVar();

      // Not inside the car, not under a roof.
      const q = p.sub(bodyPosition).toVar();
      const bx = q.dot(bodyRight).abs();
      const by = q.dot(bodyUp);
      const bz = q.dot(bodyBack).toVar();
      const cabin = bx.lessThan(0.9).and(by.lessThan(0.95)).and(bz.greaterThan(-1.25)).and(bz.lessThan(2.1)).or(bx.lessThan(0.85).and(by.lessThan(0.45)).and(bz.greaterThan(-2.2)).and(bz.lessThan(2.1)));
      const ahead = bz.negate();
      const covered = ahead.greaterThan(roof.x).and(ahead.lessThan(roof.y));

      const va = cameraViewMatrix.mul(vec4(a, 1)).xyz.toVar();
      const vb = cameraViewMatrix.mul(vec4(b, 1)).xyz.toVar();
      // Cut the part behind the camera off.
      const limit = float(-0.45);
      const t0 = limit.sub(va.z).div(vb.z.sub(va.z).abs().max(1e-4).mul(vb.z.greaterThan(va.z).select(1, -1))).toVar();
      If(va.z.greaterThan(limit), () => {
        va.assign(mix(va, vb, t0.clamp()));
      });
      If(vb.z.greaterThan(limit), () => {
        vb.assign(mix(va, vb, t0.clamp()));
      });
      const visible = va.z.lessThanEqual(-0.449).and(vb.z.lessThanEqual(-0.449)).and(cabin.not()).and(covered.not()).and(alive.greaterThan(0)).and(inside.greaterThan(0));
      If(visible, () => {
        const ca = cameraProjectionMatrix.mul(vec4(va, 1)).toVar();
        const cb = cameraProjectionMatrix.mul(vec4(vb, 1)).toVar();
        const sa = ca.xy.div(ca.w).mul(screenSize).mul(0.5).toVar();
        const sb = cb.xy.div(cb.w).mul(screenSize).mul(0.5).toVar();
        const along = sb.sub(sa).toVar();
        const pixels = along.length().toVar();
        // A streak is at most 1.3 pixels wider than its middle line. Beside the picture there is no need to know its light.
        const side = screenSize.mul(0.5).add(2).toVar();
        const low = sa.min(sb);
        const high = sa.max(sb);
        If(low.x.lessThan(side.x).and(high.x.greaterThan(side.x.negate())).and(low.y.lessThan(side.y)).and(high.y.greaterThan(side.y.negate())), () => {
          const dir = select(pixels.greaterThan(0.01), along.div(pixels.max(0.01)), vec2(0, 1)).toVar();
          const depth = va.z.add(vb.z).mul(-0.5).toVar();
          // Pixels per metre at that distance.
          const focal = focalScale.mul(screenSize.y).mul(0.5).div(depth).toVar();
          const real = radius.mul(2e-3).mul(focal).toVar();
          const width = real.clamp(1, 1.4).toVar();
          const end = corner.y.greaterThan(0);
          const base = end.select(cb, ca).toVar();
          const offset = vec2(dir.y.negate(), dir.x).mul(corner.x).mul(width.mul(0.5).add(0.45)).add(dir.mul(corner.y).mul(0.6));
          clip.assign(vec4(base.xy.add(offset.mul(2).div(screenSize).mul(base.w)), base.zw));
          const world = end.select(b, a) as unknown as V3;
          // Energy: cross-section of the drop over the area it is smeared across.
          const area = pixels.add(width).mul(width).div(focal.mul(focal));
          const strength = radius.mul(radius).mul(3.1416e-6).div(area.max(1e-9));
          // Many faint lines, not a few sparks: however close to the lamp it falls, no streak outshines the
          // lamp's own halo. The colour is the lamp's, washed out by the white of the overcast air.
          const raw = scattered(world, true).mul(strength).mul(gain).toVar();
          const level = raw.dot(vec3(0.2126, 0.7152, 0.0722)).max(1e-6).toVar();
          const shown = level.div(ceiling).negate().exp().oneMinus().mul(ceiling);
          const tint = mix(raw.div(level), vec3(1), 0.4);
          light.assign(tint.mul(shown).mul(alive).mul(inside).mul(depth.smoothstep(0.5, 1.6)));
          shape.assign(corner);
          info.assign(vec4(depth, 0, r3, pixels));
        });
      });
    }).Else(() => {
      const splash = id.lessThan(NEAR_DROPS + FAR_DROPS + SPLASHES);
      const life = splash.select(r3.mul(0.07).add(0.09), r3.mul(0.7).add(0.8)).toVar();
      const clock = time.div(life).add(r0.mul(17)).toVar();
      const turn = clock.floor().toVar();
      const age = clock.fract().toVar();
      const h0 = hash(id.mul(3).add(turn.mul(7.13))).toVar();
      const h1 = hash(id.mul(5).add(turn.mul(3.77)).add(1234)).toVar();
      const h2 = hash(id.mul(7).add(turn.mul(9.31)).add(4321)).toVar();
      // A place on the road that stays put in the world while the splash lives.
      const start = carS.add(2.2);
      const along = h0.mul(ROAD_AHEAD).sub(start).div(ROAD_AHEAD).fract().mul(ROAD_AHEAD).toVar();
      const s = start.add(along).sub(firstStation).div(STATION_STEP).toVar();
      const i0 = s.floor().clamp(0, STATIONS - 2).toVar();
      const f = s.sub(i0).clamp();
      const c0 = roadPoint.element(i0.toInt()) as unknown as Node<'vec4'>;
      const c1 = roadPoint.element(i0.toInt().add(1)) as unknown as Node<'vec4'>;
      const right = roadRight.element(i0.toInt()) as unknown as Node<'vec4'>;
      const mid = mix(c0, c1, f).toVar();
      const p = mid.xyz.add(right.xyz.mul(h1.mul(2).sub(1).mul(mid.w))).toVar();
      const count = splash.select(id.sub(NEAR_DROPS + FAR_DROPS).div(SPLASHES), id.sub(NEAR_DROPS + FAR_DROPS + SPLASHES).div(PUFFS));
      const alive = sky.mul(1.05).sub(count).mul(8).clamp().toVar();
      const covered = along.add(2.2).greaterThan(roof.x).and(along.add(2.2).lessThan(roof.y));
      If(alive.greaterThan(0).and(covered.not()), () => {
        const v = cameraViewMatrix.mul(vec4(p, 1)).xyz.toVar();
        const rise = age.mul(3.1416).sin();
        const w = splash.select(h2.mul(0.008).add(0.005).mul(age.add(0.6)), h2.mul(0.9).add(0.7).mul(age.mul(0.5).add(0.8)));
        const h = splash.select(h2.mul(0.012).add(0.004).mul(rise.mul(0.7).add(0.3)), h2.mul(0.1).add(0.13).mul(age.mul(0.5).add(0.7)));
        const px = focalScale.mul(screenSize.y).mul(0.5).div(v.z.negate().max(0.5)).toVar();
        const wide = w.max(float(0.9).div(px)).toVar();
        const tall = h.max(float(0.9).div(px)).toVar();
        v.x.addAssign(corner.x.mul(wide));
        v.y.addAssign(corner.y.add(splash.select(1, 0.7)).mul(tall));
        const lit = scattered(p.add(vec3(0, 0.05, 0)) as unknown as V3, false).toVar();
        const shrink = w.mul(h).div(wide.mul(tall));
        const fade = splash.select(rise.mul(0.3).mul(shrink), rise.mul(rise).mul(0.02).mul(speed.mul(0.02).add(0.8)));
        // Spray is a breath of haze, a splash a flick of light: neither may ever glow like a patch of paint.
        const level = lit.dot(vec3(0.2126, 0.7152, 0.0722)).mul(fade).max(1e-6).toVar();
        const cap = splash.select(ceiling, ceiling.mul(0.04)).toVar();
        const kept = level.div(cap).negate().exp().oneMinus().mul(cap).div(level);
        light.assign(lit.mul(fade).mul(kept).mul(v.z.negate().smoothstep(1.5, 5)).mul(alive).mul(gain).mul(along.smoothstep(ROAD_AHEAD, ROAD_AHEAD * 0.7)));
        shape.assign(corner);
        info.assign(vec4(v.z.negate(), splash.select(1, 2), h2, age));
        clip.assign(cameraProjectionMatrix.mul(vec4(v, 1)));
        If(v.z.greaterThan(-0.6), () => {
          clip.assign(vec4(2, 2, 2, 1));
        });
      });
    });
    return clip;
  })();

  material.fragmentNode = Fn(() => {
    const kind = info.y;
    const a = float(0).toVar();
    If(kind.lessThan(0.5), () => {
      const x = shape.x;
      a.assign(x.mul(x).oneMinus().max(0));
      a.mulAssign(shape.y.abs().smoothstep(1, 0.55));
    })
      .ElseIf(kind.lessThan(1.5), () => {
        // From a car a splash is only a flick of light: a soft foot and a thinner spray above it.
        const foot = vec2(shape.x, shape.y.add(0.35).mul(1.7)).length().smoothstep(1, 0);
        const spray = vec2(shape.x.sub(info.z.sub(0.5)).mul(2.6), shape.y.sub(0.1).mul(1.3)).length().smoothstep(1, 0);
        a.assign(foot.mul(foot).add(spray.mul(0.3)));
      })
      .Else(() => {
        const d = vec2(shape.x, shape.y.mul(shape.y.lessThan(0).select(1.4, 1))).length();
        const soft = d.smoothstep(1, 0).toVar();
        a.assign(soft.mul(soft));
      });
    if (nodes) {
      const behind = nodes.viewDistance(screenUV as unknown as Node<'vec2'>).sub(info.x);
      // Spray melts into the road; drops are simply hidden by what is in front of them.
      a.mulAssign(kind.greaterThan(1.5).select(behind.add(0.35).div(0.8).clamp(), behind.greaterThan(-0.06).select(1, 0)));
    }
    Discard(a.lessThan(0.002));
    return vec4(light.mul(a), 0);
  })() as unknown as Node<'vec4'>;

  const mesh = new Mesh(g, material);
  mesh.name = 'rain and splashes';
  mesh.frustumCulled = false;
  mesh.renderOrder = 50;

  const frameAt: TrackFrame = {
    s: 0,
    position: [0, 0, 0],
    tangent: [0, 0, -1],
    right: [1, 0, 0],
    up: [0, 1, 0],
    halfWidth: 4,
    leftLimit: -5,
    rightLimit: 5,
    leftBarrier: 'none',
    rightBarrier: 'none',
    curvature: 0,
    grade: 0,
    bank: 0,
  };
  const wrap = (s: number): number => (track.closed ? ((s % track.length) + track.length) % track.length : Math.min(track.length, Math.max(0, s)));
  let station = Number.NaN;
  const counts: number[] = [];
  const cover = track.zones.filter((z) => z.kind !== 'bridge');
  const street = track
    .buildGeometry()
    .lights.filter((l) => !l.kind.startsWith('beacon') && !cover.some((z) => l.s > z.startS && l.s < z.endS))
    .sort((a, b) => a.s - b.s);

  return {
    mesh,
    exposure,
    gain,
    update(frame): void {
      const { camera, env, pose, vehicle } = frame;
      eye.value.fromArray(camera.position);
      // The car's true path through the air, not where it points: in a slide the rain comes in at an angle.
      rotate(eyeVelocity.value.fromArray(vehicle.localVelocity), pose.orientation);
      const q = camera.orientation;
      rotate(forward.value.set(0, 0, -1), q);
      // Stay level: looking down must not push the rain into the ground.
      forward.value.y = 0;
      forward.value.normalize();
      time.value = env.time % 600;
      density.value = hazeDensity(env.mist, env.rain);
      speed.value = Math.abs(vehicle.speed);
      exposure.value = streakTime(camera.shutter, frame.dt);

      // The rain outside, remembered while under a roof.
      const open = 1 - env.enclosed;
      if (open > 0.98) sky.value += (env.rain - sky.value) * Math.min(1, frame.dt * 3);

      bodyPosition.value.fromArray(pose.position);
      rotate(bodyRight.value.set(1, 0, 0), pose.orientation);
      rotate(bodyUp.value.set(0, 1, 0), pose.orientation);
      rotate(bodyBack.value.set(0, 0, 1), pose.orientation);

      const s = vehicle.s;
      roof.value.set(1e6, 1e6);
      let best = 1e9;
      for (let i = 0; i < cover.length; i++) {
        const z = cover[i]!;
        let from = z.startS - s;
        let to = z.endS - s;
        if (track.closed) {
          if (to < -60) {
            from += track.length;
            to += track.length;
          }
        }
        if (to < -60 || from >= best) continue;
        best = from;
        roof.value.set(from, to);
      }

      const under = roof.value.x < 0 && roof.value.y > 0;
      ceiling.value = 0.8 + 7 * env.enclosed;
      toExit.value = under ? Math.min(140, roof.value.y) : 0;
      mouth.value.w = 0;
      if (under) {
        const exit = wrap(s + roof.value.y);
        for (let i = 0; i < street.length; i++) {
          const lamp = street[i]!;
          const beyond = lamp.s - exit;
          if (beyond < -4 || beyond > 45) continue;
          // Gone by the time the car drives into it.
          const w = Math.min(1, Math.max(0, (roof.value.y - 2) / 10));
          mouth.value.set(lamp.position[0], lamp.position[1], lamp.position[2], w);
          const [r, gr, b] = lamp.color;
          // The eye of the camera is set for the bright tunnel: lift this rain so that it still reads as a curtain.
          mouthColor.value.set(r, gr, b).multiplyScalar((CURTAIN * lamp.intensity) / Math.max(1e-3, 0.2126 * r + 0.7152 * gr + 0.0722 * b));
          break;
        }
      }

      const first = Math.floor(s / STATION_STEP) * STATION_STEP;
      carS.value = s % 1000;
      firstStation.value = first - s + carS.value;
      if (first !== station) {
        station = first;
        for (let i = 0; i < STATIONS; i++) {
          track.frameAt(wrap(first + i * STATION_STEP), frameAt);
          const p = frameAt.position;
          const r = frameAt.right;
          (roadPoint.array![i] as Vector4).set(p[0], p[1], p[2], frameAt.halfWidth);
          (roadRight.array![i] as Vector4).set(r[0], r[1], r[2], 0);
        }
      }
      mesh.visible = sky.value > 0.004;
      falling(sky.value, counts);
      g.instanceCount = counts[0]! + counts[1]! + counts[2]! + counts[3]!;
      ends.value.set(counts[0]!, counts[0]! + counts[1]!, counts[0]! + counts[1]! + counts[2]!);
      skipped.value.set(NEAR_DROPS, NEAR_DROPS + FAR_DROPS, NEAR_DROPS + FAR_DROPS + SPLASHES).sub(ends.value);
    },
    dispose(): void {
      g.dispose();
      material.dispose();
    },
  };
}

/** The camera module works with an exposure of 1/72 s, see src/camera/params.ts. */
const CAMERA_EXPOSURE = 1 / 72;

/**
 * Exposure time that a streak is drawn with, seconds: the same at every frame rate.
 *
 * `shutter` is a share of the frame interval (src/core/types.ts), so it gets smaller by itself when
 * frames get longer: times `dt` it is a time again. Used as if it were one, streaks shrank with the
 * frame rate, to half their length at 36 frames a second. As in blurFrames() of src/post/params.ts.
 */
export function streakTime(shutter: number, dt: number): number {
  const opening = shutter >= 1 ? 1 : Math.min(1, (shutter * dt) / CAMERA_EXPOSURE);
  // A little longer than the true exposure: rain is read by its direction, and a short dash has none.
  return 1.5 * Math.max(0.35, opening) * CAMERA_EXPOSURE;
}

/** v rotated by the quaternion, in place. */
function rotate(v: Vector3, q: readonly [number, number, number, number]): Vector3 {
  const [qx, qy, qz, qw] = q;
  const { x, y, z } = v;
  const tx = 2 * (qy * z - qz * y);
  const ty = 2 * (qz * x - qx * z);
  const tz = 2 * (qx * y - qy * x);
  return v.set(x + qw * tx + qy * tz - qz * ty, y + qw * ty + qz * tx - qx * tz, z + qw * tz + qx * ty - qy * tx);
}
