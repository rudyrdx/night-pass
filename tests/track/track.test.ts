import { describe, expect, it, vi } from 'vitest';
import type { MeshBuffers, SurfaceSample, TrackFrame, Vec3 } from '../../src/core/types';
import { LANE_CENTRE, PROP_KINDS, ROAD_MARKINGS, type SurfaceCondition, createTrack } from '../../src/track';
import { buildCentreline, closestApproach } from '../../src/track/course';

// These walk the whole lap; on a busy machine that can take a while.
vi.setConfig({ testTimeout: 60_000 });

const DEG = Math.PI / 180;
const sample = (): SurfaceSample => ({
  height: 0, normal: [0, 1, 0], kind: 'asphalt', wetness: 0, grip: 1,
  rollingResistance: 0, roughness: 0, s: 0, d: 0, onRoad: false,
});
const frame = (): TrackFrame => ({
  s: 0, position: [0, 0, 0], tangent: [0, 0, -1], right: [1, 0, 0], up: [0, 1, 0], halfWidth: 0,
  leftLimit: 0, rightLimit: 0, leftBarrier: 'none', rightBarrier: 'none', curvature: 0, grade: 0, bank: 0,
});
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const lapGap = (a: number, b: number, L: number): number => {
  const d = Math.abs(a - b) % L;
  return Math.min(d, L - d);
};

const track = createTrack();
const geo = track.buildGeometry();
const L = track.length;
const of = (material: string): MeshBuffers[] => geo.meshes.filter((m) => m.material === material);
const inTunnel = (s: number, pad = 0): boolean => track.zones.some((z) => s > z.startS - pad && s < z.endS + pad);

describe('course', () => {
  const c = buildCentreline();
  const bends = c.segments.filter((p) => p.seg.kind === 'bend').map((p) => ({ ...p, radius: (p.seg as { radius: number }).radius }));
  const straights = c.segments.filter((p) => p.seg.kind === 'straight').map((p) => p.endS - p.startS);

  it('has the agreed length and mix of corners', () => {
    expect(L).toBeGreaterThanOrEqual(3200);
    expect(L).toBeLessThanOrEqual(3400);
    expect(bends.filter((b) => b.radius >= 14 && b.radius <= 20).length).toBeGreaterThanOrEqual(3);
    expect(bends.filter((b) => b.radius >= 25 && b.radius <= 60).length).toBeGreaterThanOrEqual(6);
    expect(bends.filter((b) => b.radius >= 90 && b.radius <= 250).length).toBeGreaterThanOrEqual(4);
    expect(straights.filter((l) => l >= 200).length).toBeGreaterThanOrEqual(3);
    expect(Math.max(...straights)).toBeGreaterThan(400);
    expect(Math.max(...straights)).toBeLessThan(480);
  });

  it('closes, with continuous tangent and curvature', () => {
    const a = frame();
    const b = frame();
    let turn = 0;
    let bend = 0;
    let jump = 0;
    for (let s = 0; s < L; s += 0.25) {
      track.frameAt(s, a);
      track.frameAt(s + 0.25, b); // wraps at the end of the lap
      turn = Math.max(turn, Math.acos(Math.min(1, dot(a.tangent, b.tangent))));
      bend = Math.max(bend, Math.abs(a.curvature - b.curvature));
      jump = Math.max(jump, Math.abs(Math.hypot(b.position[0] - a.position[0], b.position[2] - a.position[2]) - 0.25));
    }
    expect(turn).toBeLessThan((0.25 / 14) * 1.15);
    expect(bend).toBeLessThan(0.0022); // tightest clothoid: 1/15 over 12 m
    expect(jump).toBeLessThan(0.002);
  });

  it('keeps grade, bank, width and limits in range', () => {
    const f = frame();
    let lo = Infinity;
    let hi = -Infinity;
    for (let s = 0; s < L; s += 0.5) {
      track.frameAt(s, f);
      lo = Math.min(lo, f.position[1]);
      hi = Math.max(hi, f.position[1]);
      expect(Math.abs(f.grade)).toBeLessThan(0.11);
      expect(Math.abs(f.bank)).toBeLessThan(4 * DEG);
      expect(f.halfWidth).toBeGreaterThanOrEqual(3.5);
      expect(f.halfWidth).toBeLessThanOrEqual(4);
      for (const m of [f.rightLimit - f.halfWidth, -f.leftLimit - f.halfWidth]) {
        expect(m).toBeGreaterThanOrEqual(0.6);
        expect(m).toBeLessThanOrEqual(2);
      }
      if (inTunnel(s)) expect([f.leftBarrier, f.rightBarrier]).toEqual(['wall', 'wall']);
      expect(f.leftBarrier === 'none' || f.rightBarrier === 'none').toBe(false);
    }
    expect(hi - lo).toBeGreaterThan(100);
    expect(hi - lo).toBeLessThan(220);
  });

  it('banks into the corners', () => {
    const f = frame();
    for (const b of bends.filter((q) => q.radius < 60)) {
      track.frameAt((b.startS + b.endS) / 2, f);
      expect(Math.sign(f.bank)).toBe(Math.sign(f.curvature));
      expect(Math.abs(f.bank)).toBeGreaterThan(1.5 * DEG);
    }
  });

  it('never comes near itself in plan view', () => {
    const near = closestApproach(c, 50);
    expect(near.distance).toBeGreaterThan(24); // two half widths, verges and room for ground between
  });

  it('has a frame that is orthonormal and matches toWorld', () => {
    const f = frame();
    const p: Vec3 = [0, 0, 0];
    for (let s = 1.3; s < L; s += 17.7) {
      track.frameAt(s, f);
      track.toWorld(s, 0, p);
      for (let i = 0; i < 3; i++) expect(f.position[i]!).toBeCloseTo(p[i]!, 9);
      for (const [a, b] of [[f.tangent, f.right], [f.tangent, f.up], [f.right, f.up]] as const) expect(Math.abs(dot(a, b))).toBeLessThan(1e-9);
      expect(f.up[1]).toBeGreaterThan(0.98);
      track.toWorld(s, 1, p);
      expect(dot([p[0] - f.position[0], p[1] - f.position[1], p[2] - f.position[2]], f.right)).toBeGreaterThan(0.99);
    }
  });

  it('puts the timing lines, tunnels and landmarks where they belong', () => {
    expect(track.startS).toBe(track.finishS);
    expect(track.gridS).toBeLessThan(track.startS);
    expect(track.sectorS).toHaveLength(2);
    expect(track.sectorS[0]!).toBeGreaterThan(track.startS);
    expect(track.sectorS[1]!).toBeGreaterThan(track.sectorS[0]!);
    expect(track.zones).toHaveLength(2);
    for (const z of track.zones) {
      expect(z.endS - z.startS).toBeGreaterThanOrEqual(150);
      expect(z.endS - z.startS).toBeLessThanOrEqual(300);
    }
    const marks = [
      ...geo.props.filter((q) => /chevron|brakeBoard|Sign|exit_sign|mast|lampPost/.test(q.kind)).map((q) => q.s),
      ...track.zones.flatMap((z) => [z.startS, z.endS]),
    ].sort((a, b) => a - b);
    let widest = 0;
    marks.forEach((s, i) => (widest = Math.max(widest, i ? s - marks[i - 1]! : s + L - marks[marks.length - 1]!)));
    expect(widest).toBeLessThan(250);
  });
});

describe('braking marks', () => {
  /** Speed of a committed driver, from grip, power and grade only. Good enough to find where it takes hard braking. */
  function speeds(): { v: Float64Array; free: Float64Array } {
    const n = Math.floor(L);
    const f = frame();
    const k = new Float64Array(n);
    const g = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      track.frameAt(i, f);
      k[i] = f.curvature;
      g[i] = f.grade;
    }
    const v = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let a = 0;
      for (let j = -10; j <= 10; j++) a += k[(i + j + n) % n]! / 21;
      const grip = inTunnel(i, -30) ? 0.95 : 0.72;
      v[i] = Math.min(60, Math.sqrt((grip * 9.81) / Math.max(1e-4, Math.abs(a))));
    }
    for (let i = 1; i < 2 * n; i++) {
      const p = v[(i - 1) % n]!;
      const acc = Math.min(3.6, 78 / Math.max(5, p)) - 0.00038 * p * p - 0.15 - 9.81 * g[i % n]!;
      v[i % n] = Math.min(v[i % n]!, Math.sqrt(Math.max(1, p * p + 2 * acc)));
    }
    const free = Float64Array.from(v);
    for (let i = 2 * n; i > 0; i--) {
      const q = v[i % n]!;
      const b = (i - 1) % n;
      v[b] = Math.min(v[b]!, Math.sqrt(q * q + 2 * (6.2 + 9.81 * g[b]!)));
    }
    return { v, free };
  }

  it('stand before every heavy braking zone and before the blind crest', () => {
    const { v, free } = speeds();
    const n = v.length;
    const bends = buildCentreline().segments.filter((q) => q.seg.kind === 'bend');
    const marks = geo.props.filter((q) => /^brakeBoard/.test(q.kind) || q.kind === 'tunnel_exit_sign').map((q) => q.s);
    /** Which of the 150, 100 and 50 m marks exist before a bend. */
    const before = (start: number): number[] => [150, 100, 50].filter((m) => marks.some((s) => lapGap(s, start - m + (start < m ? L : 0), L) < 1));
    const zones: string[] = [];
    for (let i = 0; i < n; i++) {
      const braking = (j: number): boolean => v[j % n]! < free[j % n]! - 0.05;
      if (!braking(i) || braking(i + n - 1)) continue;
      let j = i;
      while (braking(j)) j++;
      const drop = (v[i]! - v[j % n]!) * 3.6;
      if (drop < 25) continue;
      // The bend being braked for is the one the slowest point lies in, or the next one.
      const bend = bends.find((q) => q.endS > j % n) ?? bends[0]!;
      const have = before(bend.startS);
      zones.push(`${bend.seg.name}: ${(v[i]! * 3.6).toFixed(0)} to ${(v[j % n]! * 3.6).toFixed(0)} km/h from s ${i}, marks at ${have.join(', ')} m`);
      expect(have.length, zones[zones.length - 1]).toBeGreaterThanOrEqual(drop > 50 ? 3 : 2);
    }
    console.log(zones.join('\n'));
    expect(zones.length).toBeGreaterThanOrEqual(4);
    expect(before(bends.find((q) => q.seg.name === 'top sweeper 1')!.startS)).toEqual([150, 100, 50]);
  });
});

describe('blind crest', () => {
  it('hides the road from the low beams for about half a second before the fast right-hander', () => {
    // Lamps 0.65 m up and 1.95 m ahead of the car's middle, cutoff 1 % below the car's own axis.
    const bend = buildCentreline().segments.find((q) => q.seg.name === 'top sweeper 1')!;
    const y = (s: number): number => track.toWorld(s, 0, [0, 0, 0])[1];
    const lit = (s: number): number => {
      const axis = (y(s + 1.3) - y(s - 1.3)) / 2.6;
      const lamp = y(s + 1.95) + 0.65;
      let skyline = -Infinity; // steepest line of sight so far
      let far = 0;
      for (let x = 3; x < 70; x += 0.5) {
        const slope = (y(s + 1.95 + x) - lamp) / x;
        if (slope >= skyline && slope <= axis - 0.01) far = x;
        skyline = Math.max(skyline, slope);
      }
      return far;
    };
    let blind = 0;
    let shortest = Infinity;
    for (let s = bend.startS - 70; s < bend.startS + 60; s += 0.5) {
      const r = lit(s);
      shortest = Math.min(shortest, r);
      if (r < 26) blind += 0.5;
    }
    const seconds = blind / 31; // about 110 km/h
    console.log(`crest: shortest lit road ${shortest.toFixed(1)} m, under 26 m for ${seconds.toFixed(2)} s at 31 m/s`);
    expect(seconds).toBeGreaterThan(0.4);
    expect(seconds).toBeLessThan(1.6);
  });
});

describe('sampleSurface', () => {
  it('round-trips with and without a hint', () => {
    const p: Vec3 = [0, 0, 0];
    const o = sample();
    const f = frame();
    let es = 0;
    let ed = 0;
    let eh = 0;
    for (let s = 0.1; s < L; s += 1.37) {
      track.frameAt(s, f);
      for (const d of [f.leftLimit - 2.5, f.leftLimit, -f.halfWidth, -1.3, 0, 2.2, f.halfWidth, f.rightLimit, f.rightLimit + 2.5]) {
        track.toWorld(s, d, p);
        for (const hint of [undefined, s, s + 3, s - 3, s + 9, s + L / 2, Number.NaN]) {
          track.sampleSurface(p[0], p[2], o, hint);
          es = Math.max(es, lapGap(o.s, s, L));
          ed = Math.max(ed, Math.abs(o.d - d));
          eh = Math.max(eh, Math.abs(o.height - p[1]));
        }
      }
    }
    console.log(`round trip: s ${es.toExponential(1)} m, d ${ed.toExponential(1)} m, height ${eh.toExponential(1)} m`);
    expect(es).toBeLessThan(0.05);
    expect(ed).toBeLessThan(0.05);
    expect(eh).toBeLessThan(0.02);
  });

  it('gives normals that match the height field', () => {
    const p: Vec3 = [0, 0, 0];
    const o = sample();
    const q = sample();
    const h = 0.02;
    let worst = 0;
    for (let s = 3; s < L; s += 7.3) {
      for (const d of [-3, -1.2, 0.4, 2.9]) {
        track.toWorld(s, d, p);
        track.sampleSurface(p[0], p[2], o, s);
        const dx = (track.sampleSurface(p[0] + h, p[2], q, s).height - track.sampleSurface(p[0] - h, p[2], q, s).height) / (2 * h);
        const dz = (track.sampleSurface(p[0], p[2] + h, q, s).height - track.sampleSurface(p[0], p[2] - h, q, s).height) / (2 * h);
        const l = Math.hypot(dx, 1, dz);
        worst = Math.max(worst, Math.acos(Math.min(1, (o.normal[0] * -dx + o.normal[1] + o.normal[2] * -dz) / l)));
      }
    }
    expect(worst).toBeLessThan(0.2 * DEG);
  });

  it('reports grip, water and kinds as specified', () => {
    const o = sample();
    const p: Vec3 = [0, 0, 0];
    const f = frame();
    const cond: SurfaceCondition = { wetness: 0, puddle: 0, polish: 0, patch: 0 };
    let puddle = 0;
    let film = 0;
    let open = 0;
    let lowest = 1;
    let damp = 0;
    let dampN = 0;
    let spread = 0;
    const kinds = new Set<string>();
    const wrong: string[] = [];
    for (let s = 0.25; s < L; s += 1) {
      track.frameAt(s, f);
      let min = 1;
      let max = 0;
      for (let d = f.leftLimit + 0.05; d < f.rightLimit; d += 0.2) {
        track.toWorld(s, d, p);
        track.sampleSurface(p[0], p[2], o, s);
        kinds.add(o.kind);
        // Plain checks here: a quarter of a million expect() calls take seconds.
        if (Math.abs(Math.abs(o.d) - f.halfWidth) > 0.01 && o.onRoad !== Math.abs(o.d) < f.halfWidth) wrong.push(`onRoad at ${s}, ${d}`);
        if (o.kind === 'gravel' && Math.abs(o.grip - 0.5) > 1e-5) wrong.push(`gravel grip ${o.grip}`);
        if (o.kind === 'paint' && !inTunnel(s, 1) && o.grip > 0.56) wrong.push(`paint grip ${o.grip} at ${s}, ${d}`);
        if (o.kind !== 'asphalt') continue;
        lowest = Math.min(lowest, o.grip);
        const deep = track.zones.some((z) => s > z.startS + 40 && s < z.endS - 40);
        if (deep) {
          if (o.grip < 0.995) wrong.push(`tunnel grip ${o.grip} at ${s}, ${d}`);
          continue;
        }
        if (inTunnel(s)) continue;
        open++;
        min = Math.min(min, o.grip);
        max = Math.max(max, o.grip);
        track.conditionAt(o.s, o.d, cond);
        if (Math.abs(cond.wetness - o.wetness) > 1e-6) wrong.push(`wetness differs at ${s}, ${d}`);
        if (cond.puddle > 0.3) puddle++;
        else if (o.wetness > 0.5) film++;
        if (cond.puddle === 0) {
          damp += o.grip;
          dampN++;
        }
      }
      if (max > 0) spread += max - min;
    }
    console.log(
      `open road: puddle ${((100 * puddle) / open).toFixed(1)} %, film ${((100 * film) / open).toFixed(1)} %, ` +
        `mean damp grip ${(damp / dampN).toFixed(3)}, lowest ${lowest.toFixed(3)}, mean spread across the road ${(spread / L).toFixed(3)}`,
    );
    expect(wrong.slice(0, 5)).toEqual([]);
    for (const k of ['asphalt', 'paint', 'kerb', 'gravel', 'concrete']) expect(kinds).toContain(k);
    expect(lowest).toBeGreaterThanOrEqual(0.449);
    expect(lowest).toBeLessThan(0.5);
    expect(damp / dampN).toBeGreaterThan(0.71);
    expect(damp / dampN).toBeLessThan(0.79);
    expect(puddle / open).toBeGreaterThan(0.03);
    expect(puddle / open).toBeLessThan(0.15);
    expect(spread / L).toBeGreaterThan(0.06);
  });

  it('leaves a dry way round every puddle, and none on the blind crest', () => {
    const cond: SurfaceCondition = { wetness: 0, puddle: 0, polish: 0, patch: 0 };
    const f = frame();
    const crest = buildCentreline().segments.find((q) => q.seg.name === 'top sweeper 1')!;
    // Follow every line a 1.7 m wide car could take: a tenth of a metre sideways per metre forward at most.
    const step = 0.1;
    const span = 40;
    let open = new Uint8Array(2 * span + 1).fill(1);
    let narrowest = Infinity;
    for (let s = 0; s < 2 * L; s += 1) {
      const w = s % L;
      track.frameAt(w, f);
      const wet = new Uint8Array(2 * span + 1);
      for (let j = -span; j <= span; j++) wet[j + span] = track.conditionAt(w, j * step, cond).puddle > 0.25 ? 1 : 0;
      if (w > crest.startS - 60 && w < crest.endS) expect(wet.includes(1)).toBe(false);
      const next = new Uint8Array(2 * span + 1);
      let ways = 0;
      for (let j = -span; j <= span; j++) {
        if (Math.abs(j * step) + 0.85 > f.halfWidth) continue;
        if (!(open[j + span] || open[j + span - 1] || open[j + span + 1])) continue;
        let clear = 1;
        for (let k = -8; k <= 8 && clear; k++) if (wet[j + span + k]) clear = 0;
        if (clear) {
          next[j + span] = 1;
          ways++;
        }
      }
      open = next;
      narrowest = Math.min(narrowest, ways);
      if (ways === 0) throw new Error(`no dry way past s ${w}`);
    }
    console.log(`dry way: at the tightest place a car still has ${(narrowest * step).toFixed(1)} m of sideways choice`);
  });

  it('is straight, free of standing water and clear of kerbs wherever the car is placed at speed', () => {
    const f = frame();
    const o = sample();
    const cond: SurfaceCondition = { wetness: 0, puddle: 0, polish: 0, patch: 0 };
    const spans = [[track.startS - 120, track.startS], ...track.sectorS.map((s) => [s - 60, s + 60])] as [number, number][];
    for (const [a, b] of spans) {
      for (let s = a; s <= b; s += 0.5) {
        track.frameAt(s, f);
        expect(Math.abs(f.curvature)).toBeLessThan(1 / 1000);
        expect(inTunnel(s)).toBe(false);
        for (let d = -f.halfWidth; d <= f.halfWidth; d += 0.25) if (track.conditionAt(s, d, cond).puddle > 0) throw new Error(`water at s ${s}, d ${d}`);
        for (const d of [-f.halfWidth - 0.3, f.halfWidth + 0.3]) {
          const p = track.toWorld(s, d, [0, 0, 0]);
          if (track.sampleSurface(p[0], p[2], o, s).kind === 'kerb') throw new Error(`kerb at s ${s}`);
        }
      }
    }
  });

  it('has a level launch zone with the same grip under both sides of the car', () => {
    const o = sample();
    const p: Vec3 = [0, 0, 0];
    const cond: SurfaceCondition = { wetness: 0, puddle: 0, polish: 0, patch: 0 };
    let uneven = 0;
    let water = 0;
    let tilt = 0;
    const grip = (s: number, d: number): number => {
      track.toWorld(s, d, p);
      water = Math.max(water, track.conditionAt(s, d, cond).puddle);
      return track.sampleSurface(p[0], p[2], o, s).grip;
    };
    for (let s = track.gridS - 5; s <= track.gridS + 205; s += 0.5) {
      // In either lane or astride the centre line, with a car's track width.
      for (const lane of [-LANE_CENTRE, 0, LANE_CENTRE]) {
        uneven = Math.max(uneven, Math.abs(grip(s, lane - 0.71) - grip(s, lane + 0.71)));
        const l = track.toWorld(s, lane - 0.71, [0, 0, 0])[1];
        tilt = Math.max(tilt, Math.abs(l - track.toWorld(s, lane + 0.71, [0, 0, 0])[1]) / 1.42);
      }
      for (let d = -3.2; d <= 3.2; d += 0.1) grip(s, d);
    }
    expect(water).toBe(0);
    expect(uneven).toBeLessThan(0.01);
    expect(tilt).toBeLessThan(0.008);
  });

  it('ribs the edge lines and leaves the centre line smooth', () => {
    const o = sample();
    const p: Vec3 = [0, 0, 0];
    const f = frame();
    const m = ROAD_MARKINGS;
    for (let k = 1; k < 300; k += 7) {
      const s = k * m.centrePeriod + m.centreDash / 2;
      track.frameAt(s, f);
      const fromEdge = (m.edgeOuter + m.edgeInner) * f.halfWidth;
      for (const d of [fromEdge - f.halfWidth, f.halfWidth - fromEdge, 0]) {
        track.toWorld(s, d, p);
        track.sampleSurface(p[0], p[2], o, s);
        expect(o.kind).toBe('paint');
        if (d === 0) expect(o.roughness).toBeLessThan(0.2);
        else expect(o.roughness).toBeGreaterThan(0.85);
      }
    }
  });

  it('is damp just inside each tunnel mouth', () => {
    const o = sample();
    const p: Vec3 = [0, 0, 0];
    for (const z of track.zones) {
      for (const s of [z.startS + 3, z.endS - 3]) {
        track.toWorld(s, 1.8, p);
        expect(track.sampleSurface(p[0], p[2], o, s).grip).toBeLessThan(0.85);
      }
    }
  });

  it('handles at least 1.5 million hinted calls a second', () => {
    const n = 4096;
    const xs = new Float64Array(n);
    const zs = new Float64Array(n);
    const hints = new Float64Array(n);
    const p: Vec3 = [0, 0, 0];
    for (let i = 0; i < n; i++) {
      const s = 100 + i * 0.12; // four wheels of a car driving along
      track.toWorld(s, [-0.7, 0.7, -0.72, 0.72][i % 4]!, p);
      xs[i] = p[0];
      zs[i] = p[2];
      hints[i] = s - 0.2;
    }
    const o = sample();
    let best = 0;
    // Many short rounds: the best one is the least disturbed by whatever else the machine is doing.
    for (let round = 0; round < 40; round++) {
      const t0 = performance.now();
      for (let k = 0; k < 6; k++) for (let i = 0; i < n; i++) track.sampleSurface(xs[i]!, zs[i]!, o, hints[i]!);
      best = Math.max(best, (6 * n) / ((performance.now() - t0) / 1000));
    }
    console.log(`sampleSurface: ${(best / 1e6).toFixed(2)} million calls a second`);
    expect(best).toBeGreaterThan(1.5e6);
  });
});

describe('geometry', () => {
  it('is well formed, named and chunked', () => {
    const names = new Set<string>();
    let triangles = 0;
    const per: Record<string, number> = {};
    for (const m of geo.meshes) {
      expect(m.name).toMatch(new RegExp(`^${m.material}_\\d+$`));
      expect(names.has(m.name)).toBe(false);
      names.add(m.name);
      const n = m.positions.length / 3;
      expect(m.normals.length).toBe(n * 3);
      expect(m.uvs.length).toBe(n * 2);
      if (m.colors) expect(m.colors.length).toBe(n * 3);
      for (const a of [m.positions, m.normals, m.uvs, m.colors ?? m.uvs]) expect(a.every(Number.isFinite)).toBe(true);
      expect(m.indices.length % 3).toBe(0);
      expect(m.indices.every((i) => i < n)).toBe(true);
      for (let i = 0; i < m.normals.length; i += 3) {
        const l = Math.hypot(m.normals[i]!, m.normals[i + 1]!, m.normals[i + 2]!);
        if (Math.abs(l - 1) > 1e-3) throw new Error(`${m.name}: normal of length ${l}`);
      }
      triangles += m.indices.length / 3;
      per[m.material] = (per[m.material] ?? 0) + m.indices.length / 3;
    }
    console.log(`${geo.meshes.length} meshes, ${triangles} triangles`, per);
    expect(triangles).toBeLessThan(900_000);
    for (const k of ['road', 'shoulder', 'terrain', 'rock', 'kerb', 'concrete', 'guardrail', 'post', 'tunnel']) expect(per[k]).toBeGreaterThan(0);
    for (const m of of('road')) {
      let lo = Infinity;
      let hi = -Infinity;
      for (let i = 1; i < m.uvs.length; i += 2) {
        lo = Math.min(lo, m.uvs[i]!);
        hi = Math.max(hi, m.uvs[i]!);
      }
      expect(hi - lo).toBeLessThanOrEqual(150);
      expect(m.colors).toBeDefined();
    }
  });

  it('has a road that faces up and lies on the sampled surface', () => {
    const o = sample();
    const cond: SurfaceCondition = { wetness: 0, puddle: 0, polish: 0, patch: 0 };
    let worst = 0;
    for (const material of ['road', 'shoulder', 'kerb']) {
      for (const m of of(material)) {
        const P = m.positions;
        for (let i = 0; i < P.length / 3; i++) {
          expect(m.normals[i * 3 + 1]!).toBeGreaterThan(material === 'kerb' ? 0.4 : 0.9);
          track.sampleSurface(P[i * 3]!, P[i * 3 + 2]!, o, m.uvs[i * 2 + 1]!);
          worst = Math.max(worst, Math.abs(o.height - P[i * 3 + 1]!));
          if (material !== 'road') continue;
          track.conditionAt(o.s, o.d, cond);
          if (Math.abs(cond.puddle - m.colors![i * 3]!) > 0.02 || Math.abs(cond.polish - m.colors![i * 3 + 2]!) > 0.02) {
            throw new Error(`${m.name}: colours differ from the surface map at vertex ${i}`);
          }
        }
        for (let i = 0; i < m.indices.length; i += 3) {
          const [a, b, c] = [m.indices[i]! * 3, m.indices[i + 1]! * 3, m.indices[i + 2]! * 3];
          const up = (P[b + 2]! - P[a + 2]!) * (P[c]! - P[a]!) - (P[b]! - P[a]!) * (P[c + 2]! - P[a + 2]!);
          if (up <= 0) throw new Error(`${m.name}: triangle ${i / 3} faces down`);
        }
      }
    }
    console.log(`mesh to surface: ${(worst * 1000).toFixed(2)} mm`);
    expect(worst).toBeLessThan(0.03);
  });

  it('keeps terrain off the road', () => {
    const o = sample();
    const f = frame();
    const bad: string[] = [];
    for (const m of of('terrain')) {
      const P = m.positions;
      for (let i = 0; i < m.indices.length; i += 3) {
        const v = [m.indices[i]! * 3, m.indices[i + 1]! * 3, m.indices[i + 2]! * 3] as const;
        for (const w of [[1, 0, 0], [0, 1, 0], [0, 0, 1], [0.5, 0.5, 0], [0, 0.5, 0.5], [0.5, 0, 0.5], [1 / 3, 1 / 3, 1 / 3]] as const) {
          const at = (k: number): number => P[v[0] + k]! * w[0] + P[v[1] + k]! * w[1] + P[v[2] + k]! * w[2];
          track.sampleSurface(at(0), at(2), o);
          track.frameAt(o.s, f);
          if (o.d < f.leftLimit - 0.02 || o.d > f.rightLimit + 0.02) continue;
          const roof = inTunnel(o.s, 0.1) ? 6.2 : -Infinity; // over a tunnel the ground must clear the vault
          const clear = at(1) - o.height;
          if (roof > 0 ? clear < roof : clear > -0.02) bad.push(`${m.name} s ${o.s.toFixed(1)} d ${o.d.toFixed(2)} clear ${clear.toFixed(2)}`);
        }
      }
    }
    expect(bad.slice(0, 8)).toEqual([]);
  });

  it('keeps every solid mesh outside the limits up to 2.9 m, where the tunnel vault starts', () => {
    const o = sample();
    const f = frame();
    const bad: string[] = [];
    for (const material of ['rock', 'guardrail', 'post', 'concrete', 'tunnel']) {
      for (const m of of(material)) {
        for (let i = 0; i < m.positions.length; i += 3) {
          track.sampleSurface(m.positions[i]!, m.positions[i + 2]!, o);
          track.frameAt(o.s, f);
          const over = Math.min(o.d - f.leftLimit, f.rightLimit - o.d);
          const above = m.positions[i + 1]! - o.height;
          if (over > 0.03 && above > 0.05 && above < 2.9) bad.push(`${m.name} s ${o.s.toFixed(1)} d ${o.d.toFixed(2)} up ${above.toFixed(2)}`);
        }
      }
    }
    expect(bad.slice(0, 8)).toEqual([]);
  });

  it('places props outside the limits, except what is set in the road', () => {
    const f = frame();
    const o = sample();
    const p: Vec3 = [0, 0, 0];
    const count: Record<string, number> = {};
    for (const q of geo.props) {
      count[q.kind] = (count[q.kind] ?? 0) + 1;
      expect(PROP_KINDS[q.kind]).toBeDefined();
      expect([...q.position, q.yaw, q.scale, q.s, q.d].every(Number.isFinite)).toBe(true);
      track.toWorld(q.s, q.d, p);
      expect(Math.hypot(p[0] - q.position[0], p[2] - q.position[2])).toBeLessThan(0.01);
      // Against whichever part of the road is nearest, not only the one it was placed from.
      track.sampleSurface(q.position[0], q.position[2], o);
      track.frameAt(o.s, f);
      const inside = Math.min(o.d - f.leftLimit, f.rightLimit - o.d);
      if (q.kind.startsWith('stud')) expect(Math.abs(q.position[1] - o.height)).toBeLessThan(0.02);
      // Reflectors and signs fixed to a wall stand a few centimetres proud of it.
      else if (/Reflector|^tunnel_/.test(q.kind)) expect(inside).toBeLessThan(0.05);
      else expect(inside).toBeLessThan(0);
    }
    console.log(`${geo.props.length} props`, count);
    for (const k of Object.keys(PROP_KINDS)) expect(count[k] ?? 0).toBeGreaterThan(0);
  });

  it('lights the tunnels every 10 to 14 m and leaves most of the lap dark', () => {
    for (const z of track.zones) {
      const s = geo.lights.filter((l) => l.kind.startsWith('tunnel_sodium') && l.s > z.startS && l.s < z.endS).map((l) => l.s);
      for (let i = 1; i < s.length; i++) {
        expect(s[i]! - s[i - 1]!).toBeGreaterThanOrEqual(9.99);
        expect(s[i]! - s[i - 1]!).toBeLessThanOrEqual(14);
      }
      expect(s[0]! - z.startS).toBeLessThan(8);
    }
    expect(geo.lights.filter((l) => l.kind.startsWith('street')).length).toBeLessThanOrEqual(12);
    expect(geo.lights.filter((l) => l.kind === 'beacon_red')).toHaveLength(1);
    // A lit curtain of rain outside every mouth, and one dark beat in the bending tunnel.
    for (const z of track.zones) {
      for (const s of [z.startS, z.endS]) {
        expect(geo.lights.filter((l) => l.kind === 'portal_sodium' && Math.abs(l.s - s) < 12 && !inTunnel(l.s))).toHaveLength(1);
      }
    }
    expect(geo.lights.filter((l) => l.intensity === 0).map((l) => l.kind)).toEqual(['tunnel_sodium_dead']);
    const o = sample();
    for (const l of geo.lights) {
      expect(l.position[1] - track.sampleSurface(l.position[0], l.position[2], o, l.s).height).toBeGreaterThan(4);
    }
  });
});

describe('determinism', () => {
  it('gives identical output from two calls', () => {
    const other = createTrack();
    const g = other.buildGeometry();
    expect(g.meshes.length).toBe(geo.meshes.length);
    g.meshes.forEach((m, i) => {
      const n = geo.meshes[i]!;
      expect(m.name).toBe(n.name);
      for (const k of ['positions', 'normals', 'uvs', 'indices', 'colors'] as const) {
        const a = m[k];
        const b = n[k];
        expect(a?.length).toBe(b?.length);
        if (a && b) for (let j = 0; j < a.length; j++) if (a[j] !== b[j]) throw new Error(`${m.name}.${k}[${j}] differs`);
      }
    });
    expect(g.props).toEqual(geo.props);
    expect(g.lights).toEqual(geo.lights);
    const a = sample();
    const b = sample();
    for (let s = 0; s < L; s += 41) {
      const p = track.toWorld(s, 1.1, [0, 0, 0]);
      expect(other.sampleSurface(p[0], p[2], b)).toEqual(track.sampleSurface(p[0], p[2], a));
    }
  });

  it('is dry everywhere when asked to be', () => {
    const dry = createTrack({ wetness: 0 });
    const o = sample();
    for (let s = 0; s < L; s += 7) {
      const p = dry.toWorld(s, 0.6, [0, 0, 0]);
      expect(dry.sampleSurface(p[0], p[2], o, s).grip).toBeGreaterThan(0.85);
      expect(o.wetness).toBe(0);
    }
  });
});
