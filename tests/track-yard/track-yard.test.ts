import { describe, expect, it } from 'vitest';
import type { SurfaceSample, Track, TrackFrame, Vec3 } from '../../src/core/types';
import { buildLampField, buildLamps } from '../../src/lighting/lamps';
import { createVehicleSim } from '../../src/sim';
import { createTrack } from '../../src/track';
import { buildCentreline } from '../../src/track/course';
import { createCityTrack } from '../../src/track-city';
import { buildCourse } from '../../src/track-city/course';
import { createYardTrack, EDGE, LANE_IN, PAVED, YARD_PROP_KINDS, type LaneFrame } from '../../src/track-yard';
import { BENDS } from '../../src/track-yard/plan';

const sample = (): SurfaceSample => ({
  height: 0, normal: [0, 1, 0], kind: 'asphalt', wetness: 0, grip: 1, rollingResistance: 0, roughness: 0, s: 0, d: 0, onRoad: false,
});
const frame = (): TrackFrame => ({
  s: 0, position: [0, 0, 0], tangent: [0, 0, -1], right: [1, 0, 0], up: [0, 1, 0], halfWidth: 0,
  leftLimit: 0, rightLimit: 0, leftBarrier: 'none', rightBarrier: 'none', curvature: 0, grade: 0, bank: 0,
});
const lane = (): LaneFrame => ({ x: 0, z: 0, tx: 0, tz: 0, curvature: 0 });

const track = createYardTrack();
const { yard } = track;
const L = track.length;
/** Points all over the yard, the mast's foot and the edge included. */
const everywhere = Array.from({ length: 6000 }, (_, i) => {
  const r = Math.sqrt((i + 0.5) / 6000) * (EDGE + 3);
  const a = i * 2.399963;
  return [Math.sin(a) * r, Math.cos(a) * r] as const;
});

describe('course', () => {
  it('is a closed loop without a gap', () => {
    expect(track.id).toBe('yard');
    expect(track.closed).toBe(true);
    const a = frame();
    const b = frame();
    let gap = 0;
    for (let s = 0; s < L; s += 0.25) {
      track.frameAt(s, a);
      track.frameAt(s + 0.25, b); // comes round at the end
      gap = Math.max(gap, Math.hypot(b.position[0] - a.position[0], b.position[2] - a.position[2]));
      expect(Math.hypot(...a.tangent)).toBeCloseTo(1, 9);
      expect(a.tangent[0] * a.right[0] + a.tangent[1] * a.right[1] + a.tangent[2] * a.right[2]).toBeCloseTo(0, 9);
    }
    expect(gap).toBeLessThan(0.2501);
  });

  it('gives every place one s and d, and finds the way back', () => {
    const g = sample();
    const p: Vec3 = [0, 0, 0];
    let worst = 0;
    for (const [x, z] of everywhere) {
      track.sampleSurface(x, z, g);
      expect(g.s).toBeGreaterThanOrEqual(0);
      expect(g.s).toBeLessThan(L);
      track.toWorld(g.s, g.d, p);
      worst = Math.max(worst, Math.hypot(p[0] - x, p[2] - z), Math.abs(p[1] - g.height));
    }
    expect(worst).toBeLessThan(1e-9);
  });

  it('is an open disc of 275 m radius with nothing solid on it but the foot of the mast', () => {
    const g = sample();
    const f = frame();
    for (const [x, z] of everywhere) {
      const r = Math.hypot(x, z);
      if (r > EDGE || r < 1.6) continue;
      track.sampleSurface(x, z, g);
      track.frameAt(g.s, f);
      const gap = Math.min(f.rightLimit - g.d, g.d - f.leftLimit);
      // The simulation looks for a barrier only to the side of the course: it must never miss one that is near.
      const solid = Math.min(EDGE - r, r - 1.5);
      if (solid < 4) expect(gap).toBeCloseTo(solid, 6);
      else expect(gap).toBeGreaterThan(3.9);
    }
    expect(EDGE).toBe(275);
  });

  it('is flat', () => {
    const g = sample();
    let slope = 0;
    for (const [x, z] of everywhere) if (Math.hypot(x, z) < PAVED) slope = Math.max(slope, 1 - track.sampleSurface(x, z, g).normal[1]);
    // One in a hundred: rain runs off, nobody feels it.
    expect(Math.acos(1 - slope)).toBeLessThan(0.01);
  });
});

describe('room to slide', () => {
  const f = lane();
  /** Every line that is meant to be driven: circles, the eight, the lanes. */
  const driven = (): [number, number][] => {
    const out: [number, number][] = [];
    for (let a = 0; a < 360; a += 5) out.push([30 * Math.sin(a), 30 * Math.cos(a)], [-122 + 22 * Math.sin(a), 6 + 52 * Math.cos(a)]);
    for (const b of yard.bends) for (let u = b.from; u <= b.to; u += 2) out.push((b.frameAt(u, f), [f.x, f.z]));
    return out;
  };

  it('leaves at least 70 m from every marked line to the edge', () => {
    const clear = Math.min(...driven().map(([x, z]) => EDGE - Math.hypot(x, z)));
    expect(clear).toBeGreaterThan(70);
  });

  it('has more than 150 m straight on after every turn-in line, for whoever does not turn', () => {
    for (const b of yard.bends) {
      b.frameAt(0, f);
      const along = f.x * f.tx + f.z * f.tz;
      const beside = f.x * f.x + f.z * f.z - along * along;
      expect(Math.sqrt(EDGE * EDGE - beside) - along, b.plan.id).toBeGreaterThan(150);
    }
  });

  it('keeps a circle of 50 m radius free of cones and boards, 7 m to each side', () => {
    for (const p of track.buildGeometry().props) {
      const r = Math.hypot(p.position[0], p.position[2]);
      expect(r < 43 || r > 57, `${p.kind} at ${r.toFixed(1)} m`).toBe(true);
    }
  });

  it('stops a car that slides off at 100 km/h well before the edge', () => {
    const sim = createVehicleSim(track);
    const p = sample();
    track.sampleSurface(152, -60, p);
    yard.facing(Math.PI, () => sim.reset({ s: p.s, d: p.d, speed: 100 / 3.6 }));
    const from = [...sim.state.position];
    const spin = { steer: 1, throttle: 0, brake: 0, handbrake: 1, shiftUp: false, shiftDown: false, analog: false };
    for (let i = 0; i < 120 * 12 && Math.hypot(...sim.state.velocity) > 0.5; i++) sim.step(spin);
    const gone = Math.hypot(sim.state.position[0] - from[0]!, sim.state.position[2] - from[2]!);
    expect(gone).toBeGreaterThan(30);
    expect(gone).toBeLessThan(80);
    expect(sim.state.scrape).toBe(0);
  });
});

describe('surface', () => {
  it('has the grip of the real roads on every practised line, and no puddle there', () => {
    const f = lane();
    const g = sample();
    const grips: number[] = [];
    const look = (x: number, z: number): void => {
      track.sampleSurface(x, z, g);
      grips.push(g.grip);
      expect(g.wetness).toBeLessThan(0.6);
      expect(g.onRoad).toBe(true);
    };
    for (let a = 0; a < 6.28; a += 0.05) for (const r of [15, 30]) look(Math.sin(a) * r, Math.cos(a) * r);
    for (const b of yard.bends) for (let u = b.from; u <= b.to; u += 1) for (const d of [-8, -4, 0, 4, 8]) {
      b.frameAt(u, f);
      look(f.x - f.tz * d, f.z + f.tx * d);
    }
    grips.sort((a, b) => a - b);
    // The median of the mountain is 0.75, of the city 0.72 (reference/drift-research.md).
    expect(grips[grips.length >> 1]).toBeGreaterThan(0.73);
    expect(grips[grips.length >> 1]).toBeLessThan(0.77);
    expect(grips[0]).toBeGreaterThan(0.7);
    expect(grips.at(-1)).toBeLessThan(0.8);
  });

  it('has standing water elsewhere', () => {
    const g = sample();
    let pools = 0;
    let all = 0;
    for (const [x, z] of everywhere) {
      if (Math.hypot(x, z) > PAVED) continue;
      all++;
      if (track.sampleSurface(x, z, g).wetness > 0.6) pools++;
    }
    expect(pools / all).toBeGreaterThan(0.02);
    expect(pools / all).toBeLessThan(0.15);
  });

  it('is drawn where the car drives', () => {
    const [paint, apron] = track.buildGeometry().meshes;
    const g = sample();
    const at = (m: typeof apron, i: number): Vec3 => [m!.positions[i * 3]!, m!.positions[i * 3 + 1]!, m!.positions[i * 3 + 2]!];
    let worst = 0;
    // In the middle of the triangles, where a flat mesh is furthest from a curved surface.
    for (let t = 0; t < apron!.indices.length; t += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => at(apron, apron!.indices[t + k]!)) as [Vec3, Vec3, Vec3];
      const mid = [0, 1, 2].map((k) => (a[k]! + b[k]! + c[k]!) / 3) as Vec3;
      worst = Math.max(worst, Math.abs(track.sampleSurface(mid[0], mid[2], g).height - mid[1]));
    }
    expect(worst).toBeLessThan(0.003);
    for (let i = 0; i < paint!.positions.length / 3; i++) {
      const p = at(paint, i);
      const lift = p[1] - track.sampleSurface(p[0], p[2], g).height;
      expect(lift).toBeGreaterThan(0.0055);
      expect(lift).toBeLessThan(0.0125);
    }
  });

  it('turns every triangle upwards', () => {
    for (const m of track.buildGeometry().meshes) {
      let down = 0;
      for (let t = 0; t < m.indices.length; t += 3) {
        const [a, b, c] = [0, 1, 2].map((k) => m.indices[t + k]! * 3) as [number, number, number];
        const P = m.positions;
        const up = (P[b + 2]! - P[a + 2]!) * (P[c]! - P[a]!) - (P[b]! - P[a]!) * (P[c + 2]! - P[a + 2]!);
        if (up < -1e-6) down++;
      }
      expect(down, m.name).toBe(0);
    }
  });
});

describe('the bends copied from the real maps', () => {
  const real: Record<string, { map: Track; c: ReturnType<typeof buildCentreline> }> = {
    mountain: { map: createTrack(), c: buildCentreline() },
    city: { map: createCityTrack(), c: buildCourse().c },
  };

  it.each(BENDS.map((b) => [b.id, b] as const))('%s has the same plan', (id, plan) => {
    const { map, c } = real[plan.map]!;
    const seg = c.segments.find((q) => q.seg.name === plan.segment)!;
    const bend = yard.bends.find((b) => b.plan.id === id)!;
    const f = frame();
    const g = lane();
    const h = lane();
    // Distances between points of the bend are the same in both, whichever way it has been turned.
    const points = [0, 0.2, 0.4, 0.6, 0.8, 1].map((t) => t * bend.length);
    for (const u of points) {
      for (const v of points) {
        const a = map.frameAt(seg.startS + u, f).position.slice() as Vec3;
        const b = map.frameAt(seg.startS + v, f).position;
        bend.frameAt(u, g);
        bend.frameAt(v, h);
        expect(Math.hypot(g.x - h.x, g.z - h.z)).toBeCloseTo(Math.hypot(a[0] - b[0], a[2] - b[2]), 0);
      }
      map.frameAt(seg.startS + u, f);
      bend.frameAt(u, g);
      expect(g.curvature).toBeCloseTo(f.curvature, 2);
    }
    expect(bend.from).toBe(-LANE_IN);
  });

  it.each(BENDS.map((b) => [b.id, b] as const))('%s has the real walls painted in the right place', (id, plan) => {
    const { map, c } = real[plan.map]!;
    const seg = c.segments.find((q) => q.seg.name === plan.segment)!;
    const bend = yard.bends.find((b) => b.plan.id === id)!;
    const f = frame();
    for (let u = plan.wallsFrom; u <= bend.length + 30; u += 2) {
      map.frameAt(seg.startS + u, f);
      expect(Math.abs(bend.wall(-1, u) + f.leftLimit), `left at ${u}`).toBeLessThan(0.3);
      expect(Math.abs(bend.wall(1, u) - f.rightLimit), `right at ${u}`).toBeLessThan(0.3);
    }
  });

  it('finds the place in a lane, and nothing outside', () => {
    const f = lane();
    const p = { u: 0, d: 0 };
    for (const b of yard.bends) {
      for (let u = b.from + 1; u < b.to - 1; u += 3.3) {
        for (const d of [-9, -3, 0, 4, 9]) {
          b.frameAt(u, f);
          if (Math.abs(f.curvature * d) > 0.5) continue; // Near the centre of the bend many places are one.
          expect(b.project(f.x - f.tz * d, f.z + f.tx * d, 11, p)).not.toBeNull();
          expect(Math.abs(p.u - u)).toBeLessThan(0.15);
          expect(Math.abs(p.d - d)).toBeLessThan(0.05);
        }
      }
      expect(b.project(0, 0, 11, p)).toBeNull();
    }
  });
});

describe('stations', () => {
  it('are five, on the concrete, off all cones and boards, facing the way their board is read', () => {
    expect(yard.stations.map((s) => s.id)).toEqual(['circle', 'eight', 'hairpin', 'sweeper', 'corner']);
    const { props } = track.buildGeometry();
    yard.stations.forEach(({ start }, i) => {
      expect(Math.hypot(start.x, start.z)).toBeLessThan(PAVED - 40);
      const board = props.find((p) => p.print?.number === i + 1)!;
      const dx = board.position[0] - start.x;
      const dz = board.position[2] - start.z;
      const ahead = -Math.sin(start.heading) * dx - Math.cos(start.heading) * dz;
      expect(ahead).toBeGreaterThan(20);
      expect(ahead).toBeLessThan(50);
      // To the left, clear of the pillar and of the mirror.
      const left = -Math.cos(start.heading) * dx + Math.sin(start.heading) * dz;
      expect(Math.atan2(left, ahead) * (180 / Math.PI)).toBeGreaterThan(8);
      expect(Math.atan2(left, ahead) * (180 / Math.PI)).toBeLessThan(18);
      // A prop's own +z comes towards the driver.
      expect(Math.cos(board.yaw - start.heading)).toBeCloseTo(1, 6);
      for (const p of props) expect(Math.hypot(p.position[0] - start.x, p.position[2] - start.z)).toBeGreaterThan(6);
    });
  });

  it('put the car down facing any way', () => {
    const sim = createVehicleSim(track);
    for (const { start } of yard.stations) {
      yard.facing(start.heading, () => sim.reset(yard.poseOf(start)));
      const { position, velocity } = sim.state;
      expect(position[0]).toBeCloseTo(start.x, 2);
      expect(position[2]).toBeCloseTo(start.z, 2);
      expect(velocity[0]).toBeCloseTo(-Math.sin(start.heading) * start.speed, 1);
      expect(velocity[2]).toBeCloseTo(-Math.cos(start.heading) * start.speed, 1);
    }
    // And the course is itself again.
    expect(track.frameAt(100, frame()).tangent[0]).toBeCloseTo(Math.sin((37 * Math.PI) / 180), 3);
  });

  it('stops the car at the mast, and nowhere else inside the edge', () => {
    const sim = createVehicleSim(track);
    for (const kmh of [30, 70]) {
      yard.facing(0, () => sim.reset(yard.poseOf({ x: 0.3, z: 25, heading: 0, speed: kmh / 3.6 })));
      for (let i = 0; i < 120 * 6; i++) sim.step({ steer: 0, throttle: 0.4, brake: 0, handbrake: 0, shiftUp: false, shiftDown: false, analog: true });
      const [x, , z] = sim.state.position;
      expect(Number.isFinite(x + z)).toBe(true);
      const events: { type: string }[] = [];
      sim.drainEvents(events as never);
      expect(events.some((e) => e.type === 'impact')).toBe(true);
      expect(Math.hypot(x, z)).toBeGreaterThan(1.9);
    }
  });
});

describe('scenery handed over', () => {
  const { props, lights } = track.buildGeometry();
  it('uses only the kinds it names', () => {
    expect(new Set(props.map((p) => p.kind))).toEqual(new Set(YARD_PROP_KINDS));
  });
  it('is lit by one mast in the middle and seven round the edge, every one of them everywhere it reaches', () => {
    expect(lights).toHaveLength(8);
    const field = buildLampField(buildLamps(lights, track));
    expect(field.droppedFromCells).toBe(0);
    expect(field.shortened).toBe(0);
    expect(field.lamps.every((l) => l.sight.every((v) => v === 1))).toBe(true);
  });
});
