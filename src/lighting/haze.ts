/**
 * Light made visible by mist and rain: the headlight beams and a soft glow
 * around every lamp. Two draw calls, two materials.
 *
 * BEAMS. No full-screen ray march. A coarse screen-space sheet (one vertex
 * every 15 pixels or so) does the marching in its VERTEX shader and stores how
 * much light is scattered towards the camera in four depth ranges. The pixel
 * shader only compares its own depth with those ranges. Mist is smooth, so
 * nothing is lost, and there is no noise to clean up.
 *
 * GLOW. The light a lamp scatters along a line of sight has a closed form,
 * intensity / b * (atan(..) - atan(..)) with b the distance at which the line
 * passes the lamp. One small quad per lamp evaluates it. The real scene depth
 * is the upper limit, so walls and hills cut the glow correctly.
 */
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Group,
  InstancedBufferGeometry,
  Mesh,
  MeshBasicNodeMaterial,
  PlaneGeometry,
  type Node,
} from 'three/webgpu';
import {
  Fn,
  cameraPosition,
  cameraProjectionMatrix,
  cameraProjectionMatrixInverse,
  cameraViewMatrix,
  cameraWorldMatrix,
  exp,
  float,
  instanceIndex,
  int,
  ivec2,
  mix,
  positionGeometry,
  renderGroup,
  textureLoad,
  uniform,
  varying,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import type { FrameContext } from '../core/types';
import type { Lamp } from './lamps';
import { candelaAlong, closenessOf, hazeDensity, headlights, lampAt, lampLevel, lampTables, surfaceDistance, type LampRay } from './shared';

const COLUMNS = 128;
const ROWS = 72;
/** View distances (metres) that bound the four depth ranges. The first lies just ahead of the nose. */
const SLICES = [2.0, 5, 11, 24, 70] as const;
/** Samples inside each range. Most of them where the line of sight passes the lamps, or main beam shows as blobs there. */
const STEPS = [10, 6, 4, 3] as const;

/** Squares along one side of the blocks the sheet is drawn in; see inBlocks(). */
const BLOCK = 4;

export { hazeDensity };

export interface Haze {
  readonly root: Group;
  /** Artistic trims; 1 = physical estimate. */
  readonly beamGain: { value: number };
  readonly glowGain: { value: number };
  update(frame: FrameContext): void;
  dispose(): void;
}

type F = Node<'float'>;
type V3 = Node<'vec3'>;

/**
 * The triangles of a PlaneGeometry in another order: in blocks of 4 x 4 squares, two abreast, down the sheet. Each
 * corner of the beam sheet costs 46 texture reads, and a graphics card keeps only the last few dozen it worked out, or
 * works in handfuls of 32. A whole row has 129, so in rows nearly every corner is worked out twice.
 */
export function inBlocks(index: ArrayLike<number>, columns: number, rows: number): number[] {
  const out: number[] = [];
  for (let strip = 0; strip < columns; strip += 2 * BLOCK) {
    for (let top = 0; top < rows; top += BLOCK) {
      for (let left = strip; left < Math.min(columns, strip + 2 * BLOCK); left += BLOCK) {
        for (let y = top; y < Math.min(rows, top + BLOCK); y++) {
          for (let x = left; x < Math.min(columns, left + BLOCK); x++) {
            for (let k = 0; k < 6; k++) out.push(index[(y * columns + x) * 6 + k]!);
          }
        }
      }
    }
  }
  return out;
}

export function createHaze(lamps: readonly Lamp[]): Haze {
  const root = new Group();
  root.name = 'haze';

  const density = uniform(0.003).setGroup(renderGroup);
  /** The same for a lamp in the open and one in a tunnel, wherever the car is. */
  const openDensity = uniform(0.003).setGroup(renderGroup);
  const closedDensity = uniform(0.003).setGroup(renderGroup);
  const drift = uniform(0).setGroup(renderGroup);
  const bank = uniform(0).setGroup(renderGroup);
  const beamGain = uniform(1).setGroup(renderGroup);
  const glowGain = uniform(1).setGroup(renderGroup);

  // Mist lies in banks 40 to 120 m long that drift across the road (the same ones as in src/weather/mist.ts, so the
  // beam brightens where the view closes in), with slow billows a few metres across inside them.
  const thickness = Fn(([p]: [V3]) => {
    const far = p.xz.add(vec2(drift.mul(0.9), drift.mul(0.5))).toVar();
    const a = far.x.mul(0.043).add(far.y.mul(0.021).sin().mul(1.7)).sin().toVar();
    const b = far.y.mul(0.057).add(far.x.mul(0.017).sin().mul(2.1)).sin().toVar();
    const patch = a.mul(b).add(a.add(b).mul(0.35)).smoothstep(0.1, 1.0);
    const q = p.mul(vec3(0.21, 0.6, 0.21)).add(vec3(drift.mul(0.35), drift.mul(0.12), drift.mul(-0.2))).toVar();
    const c = q.x.add(q.z.mul(1.3).sin().mul(0.9)).sin();
    const d = q.z.mul(1.7).add(q.x.mul(0.8).sin()).add(q.y).sin();
    return float(1).add(c.mul(0.22)).add(d.mul(0.18)).mul(patch.mul(bank).add(1));
  });

  // --- beams ---------------------------------------------------------------
  const beamMaterial = new MeshBasicNodeMaterial();
  beamMaterial.name = 'headlight haze';
  {
    // World-space step per metre of view depth, for this vertex.
    const ray = Fn(() => {
      const v = cameraProjectionMatrixInverse.mul(vec4(positionGeometry.xy, 0.5, 1)).toVar();
      const view = v.xyz.div(v.z.negate());
      return cameraWorldMatrix.mul(vec4(view, 0)).xyz;
    });
    const ranges = varying(
      Fn(() => {
        const step = ray().toVar();
        const metres = step.length().toVar();
        // All samples lie on one straight line, so its start and its direction are turned into the lamps' frame once,
        // here, and each sample only adds up.
        const inLampFrame = (v: V3): V3 => vec3(v.dot(headlights.right), v.dot(headlights.up), v.dot(headlights.forward)) as unknown as V3;
        const direction = inLampFrame(step as unknown as V3).toVar();
        const metres2 = step.dot(step).toVar();
        const perMetre = metres.reciprocal().toVar();
        const lamps = ([[headlights.leftPosition, headlights.leftAim], [headlights.rightPosition, headlights.rightAim]] as const).map(([position, aim]) => {
          const from = cameraPosition.sub(position).toVar() as unknown as V3;
          return { from: inLampFrame(from).toVar(), along: from.dot(step).toVar(), aim: aim as unknown as Node<'vec2'> };
        });
        const total: F[] = [];
        for (let k = 0; k < 4; k++) {
          const near = SLICES[k]!;
          const far = SLICES[k + 1]!;
          // Accumulate as we march so the shader can release each step's temporary values.
          const sum = float(0).toVar();
          const steps = STEPS[k]!;
          for (let i = 0; i < steps; i++) {
            const e0 = near * Math.pow(far / near, i / steps);
            const e1 = near * Math.pow(far / near, (i + 1) / steps);
            const t = Math.sqrt(e0 * e1);
            const p = cameraPosition.add(step.mul(t)).toVar() as unknown as V3;
            // The hot points right at the lamps are softened: a few samples cannot follow them.
            const [left, right] = lamps.map(({ from, along, aim }) => {
              const beam = from.add(direction.mul(t)).toVar();
              const d2 = beam.dot(beam).toVar();
              const closeness = closenessOf(d2 as unknown as F).toVar();
              // Droplets throw little light back, slightly more exactly along the beam.
              const offAxis = float(1).sub(along.add(metres2.mul(t)).mul(closeness).mul(perMetre)).max(0);
              const phase = exp(offAxis.mul(-1500)).mul(0.004).add(0.0045);
              const candela = candelaAlong({ forward: beam.z, right: beam.x, up: beam.y, closeness } as unknown as LampRay, aim);
              return { length: d2.mul(closeness), light: candela.mul(phase).div(d2.add(2.5)) as unknown as F };
            }) as unknown as [{ length: F; light: F }, { length: F; light: F }];
            const path = metres.mul(t).add(left.length);
            const lux = left.light.add(right.light).mul(exp(path.mul(density).negate()));
            sum.addAssign(lux.mul(thickness(p)).mul(metres.mul(e1 - e0)));
          }
          total.push(sum);
        }
        return vec4(total[0]!, total[1]!, total[2]!, total[3]!);
      })(),
    );
    const colour = Fn(() => {
      const d = surfaceDistance.toVar();
      const cover = vec4(
        d.sub(SLICES[0]).div(SLICES[1] - SLICES[0]),
        d.sub(SLICES[1]).div(SLICES[2] - SLICES[1]),
        d.sub(SLICES[2]).div(SLICES[3] - SLICES[2]),
        d.sub(SLICES[3]).div(SLICES[4] - SLICES[3]),
      ).clamp();
      // Dipped beam: a faint cone, brightest over the bonnet, gone at the horizon, always darker than the lit road
      // (visual director: about 0.09 cd/m2 or 45/255 in thin mist). That is a fifth of what the physics gives.
      // Main beam is held back less, so that it does light the mist up into a wall.
      const scattered = ranges.dot(cover).mul(density).mul(mix(1, MAIN_BEAM_WALL, headlights.highBeam)).mul(beamGain);
      return vec4(headlights.color.mul(scattered), 1);
    });
    // The sheet hangs just short of where the first range begins. A pixel that shows something nearer than that would
    // get exactly nothing, so the depth test can turn it away before it is shaded: from the driver's seat that is the
    // whole cabin, half the picture.
    const start = cameraProjectionMatrix.mul(vec4(0, 0, -(SLICES[0] - 0.01), 1));
    beamMaterial.vertexNode = vec4(positionGeometry.xy, start.z.div(start.w), 1);
    beamMaterial.colorNode = colour();
    additive(beamMaterial);
    beamMaterial.depthTest = true;
  }
  const sheet: BufferGeometry = new PlaneGeometry(2, 2, COLUMNS, ROWS);
  sheet.setIndex(inBlocks(sheet.index!.array, COLUMNS, ROWS));
  // (colorNode, not fragmentNode: only the former works when the scene pass also writes velocity.)
  const beams = new Mesh(sheet, beamMaterial);
  beams.name = 'headlight haze';
  beams.frustumCulled = false;
  beams.renderOrder = 40;
  root.add(beams);

  // --- lamp glow -----------------------------------------------------------
  const glowMaterial = new MeshBasicNodeMaterial();
  glowMaterial.name = 'lamp glow';
  const quads = new InstancedBufferGeometry();
  quads.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
  quads.setIndex([0, 1, 2, 0, 2, 3]);
  quads.instanceCount = Math.max(1, lamps.length);
  {
    const index = varying(int(instanceIndex)).setInterpolation('flat') as unknown as Node<'int'>;
    const centre = cameraPosition.sub(lampAt(int(instanceIndex) as unknown as Node<'int'>, cameraPosition as unknown as V3).toLamp.negate()) as unknown as V3;
    const world = varying(vec3(0)) as unknown as V3;
    const plane = varying(positionGeometry.xy);
    // The air around the LAMP, not around the car: from inside a tunnel, the lamp outside its mouth hangs in
    // open-air mist, and mist gathers at the mouths.
    const place = textureLoad(lampTables.data, ivec2(int(instanceIndex) as unknown as Node<'int'>, 3));
    // A lantern is a point, a sign is metres wide: its mist is a soft cloud without a hot core.
    const core = varying(place.z) as unknown as F;
    const air = varying(mix(openDensity.mul(place.y.add(1)), closedDensity, place.x)) as unknown as F;
    glowMaterial.vertexNode = Fn(() => {
      const c = centre.toVar();
      const view = cameraViewMatrix.mul(vec4(c, 1)).xyz.toVar();
      const far = view.length().toVar();
      // Lamps behind the camera or very far away get no quad at all.
      const keep = far.smoothstep(300, 420).oneMinus().mul(view.z.lessThan(4).select(1, 0));
      // A round halo of constant size in the picture, about 4 degrees to where it has gone; the camera effects
      // add the inner glow of the lens.
      const size = far.mul(0.075).clamp(0.5, 9).max(place.z.mul(4)).mul(keep.greaterThan(0.001).select(1, 0));
      const corner = view.add(vec3(positionGeometry.xy.mul(size), 0)).toVar();
      (world as unknown as { assign(n: V3): void }).assign(cameraWorldMatrix.mul(vec4(corner, 1)).xyz as unknown as V3);
      const clip = cameraProjectionMatrix.mul(vec4(corner, 1)).toVar();
      return clip;
    })();
    glowMaterial.colorNode = Fn(() => {
      const dir = world.sub(cameraPosition).toVar();
      const viewDepth = cameraViewMatrix.mul(vec4(dir, 0)).z.negate().toVar();
      const length = dir.length().toVar();
      dir.divAssign(length);
      const surface = surfaceDistance.mul(length).div(viewDepth.max(0.01));
      const toLamp = lampAt(index, cameraPosition as unknown as V3).toLamp.toVar();
      const t0 = toLamp.dot(dir).toVar();
      const nearest = cameraPosition.add(dir.mul(t0)).toVar() as unknown as V3;
      const b = nearest.sub(cameraPosition.add(toLamp)).length().add(core).toVar();
      const colour = textureLoad(lampTables.data, ivec2(index, 1));
      const line = surface.sub(t0).div(b).atan().add(t0.div(b).atan()).max(0);
      // Fades to nothing inside the quad, whatever the angle it is seen at.
      const edge = plane.length().oneMinus().max(0);
      const fog = air.mul(PHASE_FORWARD).mul(exp(t0.mul(density).negate()));
      const light = colour.rgb.mul(0.5).mul(lampLevel(colour as unknown as Node<'vec4'>)).div(b).mul(line).mul(fog).mul(edge.mul(edge).mul(edge)).mul(glowGain);
      return vec4(light.mul(t0.smoothstep(1.5, 8)), 1);
    })();
    additive(glowMaterial);
  }
  const glow = new Mesh(quads as unknown as BufferGeometry, glowMaterial);
  glow.name = 'lamp glow';
  glow.frustumCulled = false;
  glow.renderOrder = 41;
  glow.visible = lamps.length > 0;
  root.add(glow);

  let openMist = -1;
  let openRain = 0;

  return {
    root,
    beamGain: beamGain as unknown as { value: number },
    glowGain: glowGain as unknown as { value: number },
    update(frame): void {
      const { mist, rain, enclosed, time } = frame.env;
      // Tunnels keep some of the mist that drifts in and a little exhaust haze.
      density.value = hazeDensity(mist * (1 - 0.45 * enclosed), rain) + 0.0012 * enclosed;
      // Under a roof EnvState no longer says what it is like outside, so remember it.
      if (enclosed < 0.02 || openMist < 0) {
        openMist = mist;
        openRain = rain;
      }
      openDensity.value = hazeDensity(openMist, openRain);
      closedDensity.value = hazeDensity(openMist * 0.25, 0) + 0.0012;
      drift.value = time % 4000;
      bank.value = 2.2 * mist * (1 - enclosed);
    },
    dispose(): void {
      sheet.dispose();
      quads.dispose();
      beamMaterial.dispose();
      glowMaterial.dispose();
    },
  };
}

/**
 * Water droplets throw most light forward: averaged over all angles along the
 * line of sight, about 0.2 per steradian with the phase function of the visual
 * spec. A quarter of that here, because the camera effects add the
 * inner halo themselves and lamps in a row must stay separate lights, not melt
 * into one orange slab.
 */
const PHASE_FORWARD = 0.045;

/** Extra scatter of main beam over dipped beam, on top of its much stronger light at eye level. */
const MAIN_BEAM_WALL = 3;

function additive(material: MeshBasicNodeMaterial): void {
  material.transparent = true;
  material.blending = AdditiveBlending;
  material.depthTest = false;
  material.depthWrite = false;
  material.fog = false;
  material.lights = false;
  material.toneMapped = false;
}
