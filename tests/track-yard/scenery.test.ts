/** The yard's surroundings as other modules see them, and the things that stand on it. No graphics card needed. */
import { MeshBasicMaterial, Matrix4, Quaternion, Vector3 } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import type { FrameContext, LightInstance, TrackFrame } from '../../src/core/types';
import { createLampSelector } from '../../src/lighting';
import { buildLamps, shapeOf } from '../../src/lighting/lamps';
import { neutralFrame } from '../../src/render/neutralFrame';
import { createTrack } from '../../src/track';
import { createYardTrack, EDGE, MAST_FOOT, PAVED, type LaneFrame } from '../../src/track-yard';
import { buildStructures } from '../../src/world-yard/structures';
import { LightBuilder } from '../../src/world-yard/materials';
import { createThings } from '../../src/world-yard/things';

const track = createYardTrack();
const { bends } = track.yard;
const { props, lights } = track.buildGeometry();
const frame = (): TrackFrame => ({
  s: 0, position: [0, 0, 0], tangent: [0, 0, -1], right: [1, 0, 0], up: [0, 1, 0], halfWidth: 0,
  leftLimit: 0, rightLimit: 0, leftBarrier: 'none', rightBarrier: 'none', curvature: 0, grade: 0, bank: 0,
});

/** A frame with the car at x, z, pointing `heading` and moving that way at `speed`. */
function carAt(ctx: FrameContext, x: number, z: number, heading: number, speed: number): FrameContext {
  const v = ctx.vehicle;
  const q: [number, number, number, number] = [0, Math.sin(heading / 2), 0, Math.cos(heading / 2)];
  v.position = [x, 0.5, z];
  v.orientation = q;
  v.velocity = [-Math.sin(heading) * speed, 0, -Math.cos(heading) * speed];
  v.speed = speed;
  v.s = track.sampleSurface(x, z, { height: 0, normal: [0, 1, 0], kind: 'asphalt', wetness: 0, grip: 1, rollingResistance: 0, roughness: 0, s: 0, d: 0, onRoad: true }).s;
  ctx.pose.position = [x, 0.5, z];
  ctx.pose.orientation = q;
  ctx.dt = 1 / 60;
  return ctx;
}

describe('the course as seen from the car', () => {
  const ctx = neutralFrame();
  const around = track.surroundings(ctx.vehicle);
  const f = frame();

  it('goes straight on from the car in the open, whichever way it faces', () => {
    for (let k = 0; k < 12; k++) {
      const heading = (k / 6) * Math.PI;
      carAt(ctx, -60, 95, heading, 15);
      for (const on of [0, 10, 40]) {
        around.camera.frameAt((ctx.vehicle.s + on) % track.length, f);
        expect(f.position[0]).toBeCloseTo(-60 - Math.sin(heading) * on, 6);
        expect(f.position[2]).toBeCloseTo(95 - Math.cos(heading) * on, 6);
      }
    }
  });

  it('follows the bend in a marked lane, but only for a car that drives it the right way', () => {
    const at: LaneFrame = { x: 0, z: 0, tx: 0, tz: 0, curvature: 0 };
    for (const b of bends) {
      b.frameAt(-5, at);
      const heading = Math.atan2(-at.tx, -at.tz);
      carAt(ctx, at.x, at.z, heading, 12);
      around.camera.frameAt(ctx.vehicle.s + 30, f);
      b.frameAt(25, at);
      expect(Math.hypot(f.position[0] - at.x, f.position[2] - at.z), b.plan.id).toBeLessThan(0.3);
      // Pointing along the lane there, which has already begun to turn.
      expect(f.tangent[0]).toBeCloseTo(at.tx, 3);
      expect(f.tangent[2]).toBeCloseTo(at.tz, 3);
      expect(Math.abs(f.curvature)).toBeGreaterThan(0.01);
      carAt(ctx, ctx.vehicle.position[0], ctx.vehicle.position[2], heading + Math.PI, 12);
      around.camera.frameAt(ctx.vehicle.s + 30, f);
      expect(f.curvature).toBe(0);
    }
  });

  it('gives the rain a road that is always under the car, and a distance that always grows', () => {
    let before = -Infinity;
    for (let i = 0; i < 200; i++) {
      // Round a small circle: the yard's own s runs back and forth meanwhile.
      const a = i * 0.05;
      const view = around.frame(carAt(ctx, Math.sin(a) * 20, 90 + Math.cos(a) * 20, a + Math.PI / 2, 14));
      expect(view.vehicle.s).toBeGreaterThan(before);
      before = view.vehicle.s;
      around.weather.frameAt(view.vehicle.s, f);
      expect(f.position[0]).toBeCloseTo(ctx.vehicle.position[0], 6);
      expect(f.position[2]).toBeCloseTo(ctx.vehicle.position[2], 6);
      expect(f.halfWidth).toBeLessThan(10);
      // Everything else is the frame itself, live.
      expect(view.env).toBe(ctx.env);
      expect(view.vehicle.speed).toBe(14);
    }
    expect(ctx.vehicle.s).toBeLessThan(track.length);
  });
});

describe('the light of the masts', () => {
  it('knows a floodlight from a street lamp, and leaves the lamps of other maps as they were', () => {
    expect(shapeOf('flood_sodium')).toBe('pole');
    const [flood] = buildLamps(lights, track);
    expect(flood!.profile.range).toBeGreaterThan(150);
    const street: LightInstance = { kind: 'street_sodium', position: [0, 8, 0], color: [1, 0.4, 0], intensity: 2200, s: 0 };
    const [lamp] = buildLamps([street]);
    expect(lamp!.profile.range).toBe(46);
    expect(lamp!.core).toBe(0.12);
    const mountain = createTrack();
    const lamps = buildLamps(mountain.buildGeometry().lights, mountain);
    expect(lamps.some((l) => l.sight.some((v) => v < 1))).toBe(true);
  });

  it('is chosen by how far each mast is as the crow flies', () => {
    const lamps = buildLamps(lights, track);
    const far = new Float64Array(lamps.length);
    const selector = createLampSelector(lamps, 8, far);
    const slots = { array: Array.from({ length: 8 }, () => ({ x: 0, y: 0, z: 0, w: 0, set(x: number, y: number) { this.x = x; this.y = y; } })) };
    lamps.forEach((l, i) => (far[i] = Math.hypot(l.position[0], l.position[2] - 60) * (l.position[2] > 60 ? -1 : 1)));
    selector.select(100, track.length, 14, 420, 1 / 60, slots as never, null);
    const shown = slots.array.filter((q) => q.y > 0).map((q) => q.x).sort((a, b) => a - b);
    expect(shown).toEqual(lamps.map((_, i) => i).filter((i) => far[i]! > 14));
  });
});

describe('what stands on the yard', () => {
  const material = new MeshBasicMaterial();
  const upright = (m: Matrix4): number => new Vector3(0, 1, 0).applyQuaternion(new Quaternion().setFromRotationMatrix(m)).y;

  it('falls when it is driven into, and stands again when the car is put back', () => {
    const things = createThings(props, material);
    const ctx = neutralFrame();
    const cones = props.filter((p) => p.kind === 'cone');
    const [x, , z] = cones[0]!.position;
    const at = new Matrix4();
    // Past it at arm's length: nothing.
    for (let k = -6; k <= 6; k += 0.5) things.update(carAt(ctx, x + 1.6, z - k, 0, 10));
    expect(things.fallen()).toBe(0);
    things.update(carAt(ctx, x + 40, z + 40, 0, 10));
    for (let k = -6; k <= 6; k += 0.15) things.update(carAt(ctx, x, z - k, 0, 10));
    expect(things.fallen()).toBe(1);
    things.meshes[0]!.getMatrixAt(0, at);
    expect(upright(at)).toBeLessThan(0.3);
    // It went the way the car went, and it lies on the ground, not in it.
    expect(at.elements[14]).toBeLessThan(z - 0.5);
    expect(at.elements[13]).toBeGreaterThan(cones[0]!.position[1]);
    things.update(carAt(ctx, x, z + 60, 0, 10));
    expect(things.fallen()).toBe(0);
    things.meshes[0]!.getMatrixAt(0, at);
    expect(upright(at)).toBeCloseTo(1, 6);
  });

  it('includes the boards, hit anywhere along their width', () => {
    const board = props.find((p) => p.print?.number === 3)!;
    for (const off of [-1.8, 0, 1.8]) {
      const things = createThings(props, material);
      const ctx = neutralFrame();
      const [x, , z] = board.position;
      const back = [Math.sin(board.yaw), Math.cos(board.yaw)] as const;
      for (let k = 6; k > -4; k -= 0.15) {
        things.update(carAt(ctx, x + back[0] * k + back[1] * off, z + back[1] * k - back[0] * off, board.yaw, 8));
      }
      expect(things.fallen()).toBeGreaterThanOrEqual(1);
    }
  });

  it('is all that stands there: nothing fixed but the mast', () => {
    const g = { height: 0, normal: [0, 1, 0], kind: 'asphalt', wetness: 0, grip: 1, rollingResistance: 0, roughness: 0, s: 0, d: 0, onRoad: true } as Parameters<typeof track.sampleSurface>[2];
    const at = buildStructures(props, new LightBuilder(), (x, z) => track.sampleSurface(x, z, g).height).build().getAttribute('position');
    let foot = 0;
    for (let i = 0; i < at.count; i++) {
      const r = Math.hypot(at.getX(i), at.getZ(i));
      if (at.getY(i) > 3 || r > EDGE - 0.05) continue;
      expect(r).toBeLessThan(MAST_FOOT + 0.05);
      foot++;
    }
    expect(foot).toBeGreaterThan(50);
    expect(props.filter((p) => p.kind !== 'mast').every((p) => Math.hypot(p.position[0], p.position[2]) < PAVED)).toBe(true);
  });
});
