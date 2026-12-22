import { describe, expect, it } from 'vitest';
import type { MeshBuffers, SurfaceSample, TrackFrame, Vec3 } from '../../src/core/types';
import { MATERIAL_SLOTS } from '../../src/core/types';
import { buildLampField, buildLamps } from '../../src/lighting/lamps';
import { lanesAt as lanesDrawn } from '../../src/road/marks';
import { ROAD_MARKINGS as MOUNTAIN_MARKINGS } from '../../src/track';
import { closestApproach } from '../../src/track/course';
import {
  CITY_PROP_KINDS, HAZARDS, ROAD_MARKINGS, SIGN_CELLS, SIGN_COLOURS, createCityTrack, unpackSign, type SurfaceCondition,
} from '../../src/track-city';
import { Area, CITY, buildCourse } from '../../src/track-city/course';
import { GROUND } from '../../src/track-city/shape';
import { lanesAt } from '../../src/track-city/surface';

const DEG = Math.PI / 180;
const sample = (): SurfaceSample => ({
  height: 0, normal: [0, 1, 0], kind: 'asphalt', wetness: 0, grip: 1,
  rollingResistance: 0, roughness: 0, s: 0, d: 0, onRoad: false,
});
const frame = (): TrackFrame => ({
  s: 0, position: [0, 0, 0], tangent: [0, 0, -1], right: [1, 0, 0], up: [0, 1, 0], halfWidth: 0,
  leftLimit: 0, rightLimit: 0, leftBarrier: 'none', rightBarrier: 'none', curvature: 0, grade: 0, bank: 0,
});
const condition = (): SurfaceCondition => ({ wetness: 0, puddle: 0, polish: 0, patch: 0 });
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

const track = createCityTrack();
const geo = track.buildGeometry();
const L = track.length;
const course = buildCourse();
const { c } = course;
const lapGap = (a: number, b: number): number => {
  const d = Math.abs(a - b) % L;
  return Math.min(d, L - d);
};
const of = (material: string): MeshBuffers[] => geo.meshes.filter((m) => m.material === material);
const segment = (name: string) => c.segments.find((q) => q.seg.name === name)!;
const zone = (kind: string) => track.zones.find((z) => z.kind === kind)!;
const tunnel = zone('tunnel');
const inTunnel = (s: number, pad = 0): boolean => s > tunnel.startS - pad && s < tunnel.endS + pad;
const areaAt = (s: number): Area => course.area[Math.floor((((s % L) + L) % L) / c.step)]!;

describe('course', () => {
  it('has the agreed ingredients in the agreed order', () => {
    expect(track.id).toBe('city');
    expect(track.name).toBe('Glass District');
    expect(L).toBeGreaterThan(2900);
    expect(L).toBeLessThan(3300);
    const order = CITY.map((q) => q.area).filter((a, i, all) => i === 0 || a !== all[i - 1]);
    expect(order).toEqual([Area.Deck, Area.Ramp, Area.Canyon, Area.Underpass, Area.Boulevard, Area.Street, Area.Ramp]);
    const y = (name: string): number => track.toWorld((segment(name).startS + segment(name).endS) / 2, 0, [0, 0, 0])[1];
    expect(y('start straight')).toBeGreaterThan(11);
    expect(y('underpass')).toBeLessThan(-5);
    expect(Math.abs(y('boulevard'))).toBeLessThan(1);
    const boulevard = segment('boulevard');
    expect(boulevard.endS - boulevard.startS).toBeGreaterThan(420);
  });

  it('closes, with continuous tangent and curvature', () => {
    const a = frame();
    const b = frame();
    let turn = 0;
    let bend = 0;
    let jump = 0;
    let step = 0;
    for (let s = 0; s < L; s += 0.25) {
      track.frameAt(s, a);
      track.frameAt(s + 0.25, b); // wraps at the end of the lap
      turn = Math.max(turn, Math.acos(Math.min(1, dot(a.tangent, b.tangent))));
      bend = Math.max(bend, Math.abs(a.curvature - b.curvature));
      jump = Math.max(jump, Math.abs(Math.hypot(b.position[0] - a.position[0], b.position[2] - a.position[2]) - 0.25));
      step = Math.max(step, Math.abs(b.position[1] - a.position[1]));
    }
    expect(turn).toBeLessThan((0.25 / 14) * 1.15);
    expect(bend).toBeLessThan(0.0022); // tightest clothoid: 1/14 over 9 m
    expect(jump).toBeLessThan(0.002);
    expect(step).toBeLessThan(0.025);
  });

  it('keeps grade, bank, width and limits in range', () => {
    const f = frame();
    let steepest = 0;
    for (let s = 0; s < L; s += 0.5) {
      track.frameAt(s, f);
      steepest = Math.max(steepest, Math.abs(f.grade));
      expect(Math.abs(f.bank)).toBeLessThan(4 * DEG);
      expect(f.halfWidth).toBeGreaterThanOrEqual(3.7);
      expect(f.halfWidth).toBeLessThanOrEqual(4.95);
      for (const m of [f.rightLimit - f.halfWidth, -f.leftLimit - f.halfWidth]) {
        expect(m).toBeGreaterThanOrEqual(0.6);
        expect(m).toBeLessThanOrEqual(2.75);
      }
      expect([f.leftBarrier, f.rightBarrier]).toEqual(['wall', 'wall']);
    }
    console.log(`steepest grade ${(steepest * 100).toFixed(1)} %`);
    expect(steepest).toBeLessThan(0.08);
  });

  it('has three lanes on the expressway and the boulevard and two in the canyon, as the road module counts them', () => {
    const f = frame();
    for (let s = 0; s < L; s += 5) {
      const hw = track.frameAt(s, f).halfWidth;
      expect(lanesAt(hw)).toBe(lanesDrawn(track.roadStyle!, hw));
    }
    for (const [name, lanes] of [['start straight', 3], ['boulevard', 3], ['sign street', 2], ['underpass', 2]] as const) {
      const p = segment(name);
      expect(lanesAt(track.frameAt((p.startS + p.endS) / 2, f).halfWidth)).toBe(lanes);
    }
  });

  it('never puts one driven road above or beside another within 26 m in plan', () => {
    const near = closestApproach(c, 60);
    console.log(`closest: ${near.distance.toFixed(1)} m between s ${near.sA.toFixed(0)} and s ${near.sB.toFixed(0)}`);
    expect(near.distance).toBeGreaterThan(26);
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

  it('puts the timing lines, zones and landmarks where they belong', () => {
    expect(track.startS).toBe(track.finishS);
    expect(track.startS - track.gridS).toBeGreaterThanOrEqual(120);
    expect(track.sectorS).toHaveLength(2);
    const boundaries = [track.startS, ...track.sectorS, track.startS + L];
    for (let i = 1; i < boundaries.length; i++) expect(boundaries[i]! - boundaries[i - 1]!).toBeGreaterThan(600);
    expect(track.zones.map((z) => z.kind)).toEqual(['bridge', 'tunnel', 'gallery']);
    for (let i = 1; i < track.zones.length; i++) expect(track.zones[i]!.startS).toBeGreaterThan(track.zones[i - 1]!.endS);
    expect(tunnel.endS - tunnel.startS).toBeGreaterThan(150);
    const marks = [
      ...geo.props.filter((q) => /chevron|brakeBoard|exit_sign|gantry|signal|tram_stop|pedestrian_bridge|screen|sign_stack|steam_vent|flyover/.test(q.kind)).map((q) => q.s),
      tunnel.startS,
      tunnel.endS,
    ].sort((a, b) => a - b);
    let widest = 0;
    marks.forEach((s, i) => (widest = Math.max(widest, i ? s - marks[i - 1]! : s + L - marks[marks.length - 1]!)));
    console.log(`longest stretch without a landmark: ${widest.toFixed(0)} m`);
    expect(widest).toBeLessThan(250);
  });
});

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
    v[i] = Math.min(60, Math.sqrt(((inTunnel(i, -30) ? 0.95 : 0.72) * 9.81) / Math.max(1e-4, Math.abs(a))));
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

describe('braking', () => {
  const { v, free } = speeds();
  const n = v.length;
  const zones: { name: string; drop: number; from: number; to: number; text: string; have: number }[] = [];
  const bends = c.segments.filter((q) => q.seg.kind === 'bend');
  const boards = geo.props.filter((q) => /^brakeBoard/.test(q.kind)).map((q) => q.s);
  for (let i = 0; i < n; i++) {
    const braking = (j: number): boolean => v[j % n]! < free[j % n]! - 0.05;
    if (!braking(i) || braking(i + n - 1)) continue;
    let j = i;
    while (braking(j)) j++;
    const drop = (v[i]! - v[j % n]!) * 3.6;
    if (drop < 25) continue;
    const bend = bends.find((q) => q.endS > j % n) ?? bends[0]!;
    const have = [150, 100, 50].filter((m) => boards.some((s) => lapGap(s, bend.startS - m) < 1)).length;
    zones.push({ name: bend.seg.name, drop, from: i, to: j % n, have, text: `${bend.seg.name}: ${(v[i]! * 3.6).toFixed(0)} to ${(v[j % n]! * 3.6).toFixed(0)} km/h from s ${i}, ${have} boards` });
  }

  it('has countdown boards before every heavy braking zone', () => {
    console.log(zones.map((z) => z.text).join('\n'));
    expect(zones.length).toBeGreaterThanOrEqual(4);
    for (const z of zones) expect(z.have, z.text).toBeGreaterThanOrEqual(z.drop > 60 ? 3 : 1);
  });

  it('makes the end of the boulevard the biggest stop, with paint on the way in and iron at the apex', () => {
    expect([...zones].sort((a, b) => b.drop - a.drop)[0]!.name).toBe('depot corner');
    const p = segment('depot corner');
    expect(track.hazards.some((h) => h.kind === 'zebra' && h.s1 < p.startS && h.s1 > p.startS - 12)).toBe(true);
    expect(track.hazards.some((h) => h.kind === 'cover' && Math.abs(h.s0 - (p.startS + p.endS) / 2) < 4)).toBe(true);
  });

  it('hides the ramp down behind a crest for about 0.4 s of low beam', () => {
    // Lamps 0.65 m up and 1.95 m ahead of the car's middle, cutoff 1 % below the car's own axis.
    const y = (s: number): number => track.toWorld(s, 0, [0, 0, 0])[1];
    const lit = (s: number): number => {
      const axis = (y(s + 1.3) - y(s - 1.3)) / 2.6;
      const lamp = y(s + 1.95) + 0.65;
      let skyline = -Infinity;
      let far = 0;
      for (let x = 3; x < 70; x += 0.5) {
        const slope = (y(s + 1.95 + x) - lamp) / x;
        if (slope >= skyline && slope <= axis - 0.01) far = x;
        skyline = Math.max(skyline, slope);
      }
      return far;
    };
    const top = segment('ramp down').startS;
    let seconds = 0;
    let shortest = Infinity;
    for (let s = top - 70; s < top + 60; s += 0.5) {
      const r = lit(s);
      shortest = Math.min(shortest, r);
      if (r < 26) seconds += 0.5 / v[Math.floor(s)]!;
    }
    console.log(`crest: shortest lit road ${shortest.toFixed(1)} m, under 26 m for ${seconds.toFixed(2)} s at ${(v[Math.floor(top)]! * 3.6).toFixed(0)} km/h`);
    expect(seconds).toBeGreaterThan(0.25);
    expect(seconds).toBeLessThan(0.65);
  });
});

describe('sampleSurface', { timeout: 60_000 }, () => {
  it('round-trips, with one answer everywhere: no hint, a good hint or a wrong one', () => {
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
          es = Math.max(es, lapGap(o.s, s));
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
    const cond = condition();
    let puddle = 0;
    let open = 0;
    let lowest = 1;
    let damp = 0;
    let dampN = 0;
    let spread = 0;
    let metal = 0;
    const kinds = new Set<string>();
    const wrong: string[] = [];
    for (let s = 0.25; s < L; s += 0.5) {
      track.frameAt(s, f);
      let min = 1;
      let max = 0;
      for (let d = f.leftLimit + 0.05; d < f.rightLimit; d += 0.1) {
        track.toWorld(s, d, p);
        track.sampleSurface(p[0], p[2], o, s);
        kinds.add(o.kind);
        if (Math.abs(Math.abs(o.d) - f.halfWidth) > 0.01 && o.onRoad !== Math.abs(o.d) < f.halfWidth) wrong.push(`onRoad at ${s}, ${d}`);
        const covered = inTunnel(s, 1) || (s > zone('gallery').startS && s < zone('gallery').endS);
        if (o.kind === 'paint' && !covered && o.grip > 0.56) wrong.push(`paint grip ${o.grip} at ${s}, ${d}`);
        if (o.kind === 'paint' && o.grip < 0.44) metal++;
        if (o.kind !== 'asphalt') continue;
        lowest = Math.min(lowest, o.grip);
        if (s > tunnel.startS + 40 && s < tunnel.endS - 40) {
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
        if (cond.puddle === 0) {
          damp += o.grip;
          dampN++;
        }
      }
      if (max > 0) spread += (max - min) / 2;
    }
    console.log(
      `open road: puddle ${((100 * puddle) / open).toFixed(1)} %, mean damp grip ${(damp / dampN).toFixed(3)}, ` +
        `lowest ${lowest.toFixed(3)}, mean spread across the road ${(spread / L).toFixed(3)}`,
    );
    expect(wrong.slice(0, 5)).toEqual([]);
    for (const k of ['asphalt', 'paint', 'kerb', 'concrete']) expect(kinds).toContain(k);
    expect(metal).toBeGreaterThan(0);
    expect(lowest).toBeGreaterThanOrEqual(0.449);
    expect(lowest).toBeLessThan(0.5);
    expect(damp / dampN).toBeGreaterThan(0.7);
    expect(damp / dampN).toBeLessThan(0.79);
    expect(puddle / open).toBeGreaterThan(0.02);
    expect(puddle / open).toBeLessThan(0.12);
    expect(spread / L).toBeGreaterThan(0.06);
  });

  it('feels every piece of paint and metal exactly where the wet-line table says', () => {
    const o = sample();
    for (const h of track.hazards) {
      const s = (h.s0 + h.s1) / 2;
      const d = (h.a0 + h.b0 + h.a1 + h.b1) / 4;
      const p = track.toWorld(s, d, [0, 0, 0]);
      track.sampleSurface(p[0], p[2], o, s);
      expect(o.kind, `${h.kind} at ${s}`).toBe(HAZARDS[h.kind].kind);
      expect(o.roughness).toBe(HAZARDS[h.kind].roughness);
      expect(o.grip).toBeLessThanOrEqual(HAZARDS[h.kind].grip + 1e-6);
      expect(o.onRoad).toBe(true);
      // What shines is slippery: the polish channel must show it. A rail is half a cell wide, so it shows at half strength.
      if (h.kind !== 'joint') expect(track.conditionAt(s, d, condition()).polish, `${h.kind} at ${s}`).toBeGreaterThan(0.3);
    }
    expect(new Set(track.hazards.map((h) => h.kind))).toEqual(new Set(Object.keys(HAZARDS)));
  });

  it('leaves a clean way round every puddle and every slick strip', () => {
    // Follow every line the wheels of a car could take: 1.42 m apart, each 0.2 m wide, moving sideways by at
    // most a tenth of a metre per metre forward. Joints go right across on purpose: 0.3 m, a thump and no more.
    const o = sample();
    const p: Vec3 = [0, 0, 0];
    const f = frame();
    const step = 0.1;
    const span = 50;
    const joints = track.hazards.filter((h) => h.kind === 'joint');
    const hazards = track.hazards.filter((h) => h.kind !== 'joint');
    const cond = condition();
    let open = new Uint8Array(2 * span + 1).fill(1);
    let narrowest = Infinity;
    let where = 0;
    for (let s = 0; s < 2 * L; s += 1) {
      const w = s % L;
      track.frameAt(w, f);
      const slick = new Uint8Array(2 * span + 1);
      const crossing = joints.some((h) => w + 1 > h.s0 && w < h.s1);
      const close = hazards.filter((h) => h.s0 < w + 1 && h.s1 > w);
      for (let j = -span; j <= span; j++) {
        const d = j * step;
        let bad = track.conditionAt(w, d, cond).puddle > 0.25;
        if (!bad && !crossing && close.length) {
          for (const e of [0, 0.25, 0.5, 0.75]) {
            track.toWorld(w + e, d, p);
            track.sampleSurface(p[0], p[2], o, w);
            const lane = o.kind === 'paint' && close.every((h) => w + e < h.s0 || w + e > h.s1 || d < Math.min(h.a0, h.a1) || d > Math.max(h.b0, h.b1));
            if (o.kind === 'paint' && !lane) bad = true;
          }
        }
        slick[j + span] = bad ? 1 : 0;
      }
      const next = new Uint8Array(2 * span + 1);
      let ways = 0;
      for (let j = -span; j <= span; j++) {
        if (Math.abs(j * step) + 0.85 > f.halfWidth) continue;
        if (!(open[j + span] || open[j + span - 1] || open[j + span + 1])) continue;
        let clear = true;
        for (const wheel of [-7, 7]) for (const k of [-1, 0, 1]) if (slick[j + span + wheel + k]) clear = false;
        if (clear) {
          next[j + span] = 1;
          ways++;
        }
      }
      open = next;
      if (ways === 0) throw new Error(`no clean way past s ${w}`);
      if (ways < narrowest) {
        narrowest = ways;
        where = w;
      }
    }
    console.log(`clean way: at the tightest place, s ${where}, the car still has ${(narrowest * step).toFixed(1)} m of sideways choice`);
  });

  it('is straight, dry and clear of paint, metal and kerbs wherever the car is placed at speed', () => {
    const f = frame();
    const o = sample();
    const p: Vec3 = [0, 0, 0];
    const cond = condition();
    const spans = [[track.startS - 120, track.startS + 5], ...track.sectorS.map((s) => [s - 60, s + 60])] as [number, number][];
    for (const [a, b] of spans) {
      expect(track.hazards.filter((h) => h.s1 > a && h.s0 < b)).toEqual([]);
      for (let s = a; s <= b; s += 0.5) {
        track.frameAt(s, f);
        if (Math.abs(f.curvature) > 1 / 1000) throw new Error(`bend at s ${s}`);
        expect(inTunnel(s)).toBe(false);
        for (let d = -f.halfWidth; d <= f.halfWidth; d += 0.25) if (track.conditionAt(s, d, cond).puddle > 0) throw new Error(`water at s ${s}, d ${d}`);
        for (const d of [-f.halfWidth - 0.2, f.halfWidth + 0.2]) {
          track.toWorld(s, d, p);
          if (track.sampleSurface(p[0], p[2], o, s).kind === 'kerb') throw new Error(`kerb at s ${s}`);
        }
      }
    }
  });

  it('has a level launch zone, free of standing water and metal, with even grip under the car', () => {
    const o = sample();
    const p: Vec3 = [0, 0, 0];
    const f = frame();
    const cond = condition();
    let uneven = 0;
    let water = 0;
    let tilt = 0;
    for (let s = track.gridS - 5; s <= track.gridS + 205; s += 0.5) {
      const lane = (track.frameAt(s, f).halfWidth * 2) / 3;
      for (const d of [-lane, 0, lane]) {
        const at = [-0.71, 0.71].map((w) => {
          track.toWorld(s, d + w, p);
          return { ...track.sampleSurface(p[0], p[2], o, s) };
        });
        uneven = Math.max(uneven, Math.abs(at[0]!.grip - at[1]!.grip));
        tilt = Math.max(tilt, Math.abs(at[0]!.height - at[1]!.height) / 1.42);
      }
      for (let d = -f.halfWidth; d <= f.halfWidth; d += 0.1) water = Math.max(water, track.conditionAt(s, d, cond).puddle);
    }
    expect(water).toBe(0);
    expect(uneven).toBeLessThan(0.01);
    expect(tilt).toBeLessThan(0.012);
    expect(track.hazards.some((h) => h.s1 > track.gridS - 5 && h.s0 < track.gridS + 200)).toBe(false);
  });

  it('agrees with the road module about its lines, ribbed on the expressway only', () => {
    expect(ROAD_MARKINGS).toEqual(MOUNTAIN_MARKINGS);
    const o = sample();
    const p: Vec3 = [0, 0, 0];
    const f = frame();
    const m = ROAD_MARKINGS;
    for (let k = 1; k * m.centrePeriod < L - 9; k += 3) {
      const s = k * m.centrePeriod + m.centreDash / 2;
      if (track.hazards.some((h) => s > h.s0 - 1 && s < h.s1 + 1)) continue;
      track.frameAt(s, f);
      const kind = (d: number, at = s): SurfaceSample => {
        track.toWorld(at, d, p);
        return track.sampleSurface(p[0], p[2], o, at);
      };
      for (const d of lanesAt(f.halfWidth) === 3 ? [-f.halfWidth / 3, f.halfWidth / 3] : [0]) {
        expect(kind(d).kind).toBe('paint');
        expect(kind(d, s + m.centreDash).kind).not.toBe('paint');
      }
      const edge = f.halfWidth - (m.edgeOuter + m.edgeInner) * f.halfWidth;
      const high = [Area.Deck, Area.Ramp].includes(areaAt(s));
      for (const d of [-edge, edge]) {
        expect(kind(d).kind).toBe('paint');
        expect(kind(d).roughness).toBe(high ? 0.9 : 0.2);
      }
    }
  });

  it('is damp just inside each mouth of the underpass', () => {
    const o = sample();
    for (const s of [tunnel.startS + 3, tunnel.endS - 3]) {
      const p = track.toWorld(s, 1.8, [0, 0, 0]);
      expect(track.sampleSurface(p[0], p[2], o, s).grip).toBeLessThan(0.85);
    }
  });

  it('handles at least 1.5 million hinted calls a second', () => {
    const n = 4096;
    const xs = new Float64Array(n);
    const zs = new Float64Array(n);
    const hints = new Float64Array(n);
    const p: Vec3 = [0, 0, 0];
    for (let i = 0; i < n; i++) {
      const s = 1100 + i * 0.12; // through the canyon, where the most lies on the road
      track.toWorld(s, [-0.7, 0.7, -0.72, 0.72][i % 4]!, p);
      xs[i] = p[0];
      zs[i] = p[2];
      hints[i] = s - 0.2;
    }
    const o = sample();
    let best = 0;
    // The best of many rounds: other work on the machine can only make a round slower.
    for (let round = 0; round < 12 || (best < 1.5e6 && round < 150); round++) {
      const t0 = performance.now();
      for (let k = 0; k < 40; k++) for (let i = 0; i < n; i++) track.sampleSurface(xs[i]!, zs[i]!, o, hints[i]!);
      best = Math.max(best, (40 * n) / ((performance.now() - t0) / 1000));
    }
    console.log(`sampleSurface: ${(best / 1e6).toFixed(2)} million calls a second`);
    expect(best).toBeGreaterThan(1.5e6);
  });
});

describe('geometry', { timeout: 60_000 }, () => {
  const MATERIALS = ['road', 'concrete', 'tunnel', 'facade', 'marking', 'metal', 'water'];

  it('is well formed, named, chunked and within its budget', () => {
    const names = new Set<string>();
    let triangles = 0;
    const per: Record<string, number> = {};
    for (const m of geo.meshes) {
      expect(m.name).toMatch(new RegExp(`^${m.material}_\\d+$`));
      expect(names.has(m.name)).toBe(false);
      names.add(m.name);
      expect(MATERIALS).toContain(m.material);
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
    expect(triangles).toBeLessThan(500_000);
    for (const k of MATERIALS) expect(per[k]).toBeGreaterThan(0);
    for (const k of MATERIALS) if (k !== 'water') expect(MATERIAL_SLOTS as readonly string[]).toContain(k);
    for (const m of [...of('road'), ...of('facade'), ...of('marking'), ...of('metal')]) expect(m.colors).toBeDefined();
    for (const m of of('road')) {
      let lo = Infinity;
      let hi = -Infinity;
      for (let i = 1; i < m.uvs.length; i += 2) {
        lo = Math.min(lo, m.uvs[i]!);
        hi = Math.max(hi, m.uvs[i]!);
      }
      expect(hi - lo).toBeLessThanOrEqual(150);
    }
  });

  it('has a road that faces up and lies on the sampled surface, in its colours', () => {
    const o = sample();
    const cond = condition();
    let worst = 0;
    for (const m of of('road')) {
      const P = m.positions;
      for (let i = 0; i < P.length / 3; i++) {
        if (m.normals[i * 3 + 1]! < 0.9) throw new Error(`${m.name}: vertex ${i} leans`);
        track.sampleSurface(P[i * 3]!, P[i * 3 + 2]!, o, m.uvs[i * 2 + 1]!);
        worst = Math.max(worst, Math.abs(o.height - P[i * 3 + 1]!));
        track.conditionAt(o.s, o.d, cond);
        if (Math.abs(cond.puddle - m.colors![i * 3]!) > 0.02 || Math.abs(cond.polish - m.colors![i * 3 + 2]!) > 0.02) {
          throw new Error(`${m.name}: colours differ from the surface map at vertex ${i}`);
        }
      }
      for (let i = 0; i < m.indices.length; i += 3) {
        const [a, b, d] = [m.indices[i]! * 3, m.indices[i + 1]! * 3, m.indices[i + 2]! * 3];
        const up = (P[b + 2]! - P[a + 2]!) * (P[d]! - P[a]!) - (P[b]! - P[a]!) * (P[d + 2]! - P[a + 2]!);
        if (up <= 0) throw new Error(`${m.name}: triangle ${i / 3} faces down`);
      }
    }
    console.log(`mesh to surface: ${(worst * 1000).toFixed(2)} mm`);
    expect(worst).toBeLessThan(0.03);
  });

  it('draws paint and metal where the tyres feel them, just above the asphalt', () => {
    const o = sample();
    for (const m of [...of('marking'), ...of('metal')]) {
      for (let i = 0; i < m.indices.length; i += 3) {
        const at = (k: number): number => (m.positions[m.indices[i]! * 3 + k]! + m.positions[m.indices[i + 1]! * 3 + k]! + m.positions[m.indices[i + 2]! * 3 + k]!) / 3;
        track.sampleSurface(at(0), at(2), o);
        const above = at(1) - o.height;
        if (above < 0.001 || above > 0.02) throw new Error(`${m.name} floats ${(above * 1000).toFixed(1)} mm at s ${o.s.toFixed(1)}`);
        const kinds = m.material === 'marking' ? ['paint'] : ['paint', 'concrete'];
        if (!kinds.includes(o.kind)) throw new Error(`${m.name} lies on ${o.kind} at s ${o.s.toFixed(1)} d ${o.d.toFixed(2)}`);
      }
    }
  });

  it('keeps ground, walls and buildings off the road and out of the air above it', () => {
    const o = sample();
    const f = frame();
    const bad: string[] = [];
    for (const m of geo.meshes) {
      if (/road|marking|metal|water/.test(m.material)) continue;
      const P = m.positions;
      for (let i = 0; i < m.indices.length; i += 3) {
        const t = [m.indices[i]! * 3, m.indices[i + 1]! * 3, m.indices[i + 2]! * 3] as const;
        const size = Math.max(...[0, 1, 2].map((k) => Math.hypot(P[t[k]!]! - P[t[(k + 1) % 3]!]!, P[t[k]! + 2]! - P[t[(k + 1) % 3]! + 2]!)));
        track.sampleSurface(P[t[0]]!, P[t[0] + 2]!, o);
        if (Math.abs(o.d) > 9 + size) continue;
        const n = Math.max(1, Math.min(8, Math.ceil(size / 1.5)));
        for (let a = 0; a <= n; a++) {
          for (let b = 0; a + b <= n; b++) {
            const w = [a / n, b / n, (n - a - b) / n] as const;
            const at = (k: number): number => P[t[0] + k]! * w[0] + P[t[1] + k]! * w[1] + P[t[2] + k]! * w[2];
            track.sampleSurface(at(0), at(2), o);
            track.frameAt(o.s, f);
            const inside = Math.min(o.d - f.leftLimit, f.rightLimit - o.d);
            if (inside < 0.03) continue;
            const above = at(1) - o.height;
            // The pavement is part of the surface; everything else stays below it or over 4 m up.
            if (above > 0.03 && above < 4) bad.push(`${m.name} s ${o.s.toFixed(1)} d ${o.d.toFixed(2)} up ${above.toFixed(2)}`);
          }
        }
      }
    }
    expect(bad.slice(0, 8)).toEqual([]);
  });

  it('stands its buildings clear of the road, of each other and of the canal', () => {
    const o = sample();
    const f = frame();
    expect(geo.buildings.filter((b) => b.tower).length).toBeGreaterThan(100);
    const corners = (b: (typeof geo.buildings)[number]): [number, number][] =>
      ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).map(([i, j]) => [
        b.x + (i * b.width * Math.cos(b.yaw) + j * b.depth * Math.sin(b.yaw)) / 2,
        b.z + (-i * b.width * Math.sin(b.yaw) + j * b.depth * Math.cos(b.yaw)) / 2,
      ]);
    for (const b of geo.buildings) {
      if (b.tower) expect(b.height).toBeGreaterThanOrEqual(59);
      for (const [x, z] of corners(b)) {
        track.sampleSurface(x, z, o);
        track.frameAt(o.s, f);
        expect(Math.min(o.d - f.leftLimit, f.rightLimit - o.d)).toBeLessThan(0);
      }
    }
    // Middles of the footprints inside another footprint would mean two buildings in one place.
    for (const a of geo.buildings) {
      for (const b of geo.buildings) {
        if (a === b) continue;
        const dx = a.x - b.x;
        const dz = a.z - b.z;
        const lx = dx * Math.cos(b.yaw) - dz * Math.sin(b.yaw);
        const lz = dx * Math.sin(b.yaw) + dz * Math.cos(b.yaw);
        expect(Math.abs(lx) < b.width / 2 && Math.abs(lz) < b.depth / 2).toBe(false);
      }
    }
  });

  it('places props outside the limits or overhead, except what is set in the road', () => {
    const f = frame();
    const o = sample();
    const p: Vec3 = [0, 0, 0];
    const count: Record<string, number> = {};
    for (const q of geo.props) {
      count[q.kind] = (count[q.kind] ?? 0) + 1;
      expect([...q.position, ...q.size, q.yaw, q.scale, q.s, q.d].every(Number.isFinite)).toBe(true);
      track.toWorld(q.s, q.d, p);
      expect(Math.hypot(p[0] - q.position[0], p[2] - q.position[2])).toBeLessThan(0.05);
      track.sampleSurface(q.position[0], q.position[2], o, q.s);
      track.frameAt(o.s, f);
      const inside = Math.min(o.d - f.leftLimit, f.rightLimit - o.d);
      const above = q.position[1] - o.height;
      if (q.kind.startsWith('stud')) expect(Math.abs(above)).toBeLessThan(0.02);
      else if (/^(gantry|pedestrian_bridge)$/.test(q.kind)) expect(q.size[0]).toBeGreaterThan(f.rightLimit - f.leftLimit);
      else if (/^(flyover|viaduct|steam_vent)$/.test(q.kind)) continue; // over the road by design, or set in the pavement
      else if (/Reflector|exit_sign|shop_window/.test(q.kind)) expect(inside, q.kind).toBeLessThan(0.05);
      // On brackets over the canyon's pavement: never over the asphalt, and above the driver's head or nearly.
      else if (/^(brakeBoard|chevron)/.test(q.kind)) expect(inside, `${q.kind} at ${q.s}`).toBeLessThan(0.5);
      else if (inside > 0) expect(above, `${q.kind} at ${q.s} d ${q.d}`).toBeGreaterThan(2.9);
    }
    console.log(`${geo.props.length} props`, count);
    for (const k of Object.keys(CITY_PROP_KINDS)) expect(count[k] ?? 0, k).toBeGreaterThan(0);
    expect(count.steam_vent).toBe(6);
  });

  it('packs every sign so that it can be unpacked, and gives each hero a light', () => {
    const signs = geo.props.filter((q) => q.kind in SIGN_CELLS);
    const heroes = signs.filter((q) => unpackSign(q.variant!).hero);
    for (const q of signs) {
      const { cell, colour } = unpackSign(q.variant!);
      expect(cell).toBeLessThan(SIGN_CELLS[q.kind as keyof typeof SIGN_CELLS]);
      expect(colour).toBeLessThan(SIGN_COLOURS.length);
    }
    for (const q of geo.props) if (!(q.kind in SIGN_CELLS)) expect(q.variant).toBeUndefined();
    const lit = geo.lights.filter((l) => /^sign_|^screen_wall/.test(l.kind));
    expect(heroes.length).toBe(lit.length);
    for (const q of heroes) {
      const y = q.position[1] + q.size[1] / 2;
      const gap = Math.min(...lit.map((l) => Math.hypot(l.position[0] - q.position[0], l.position[1] - y, l.position[2] - q.position[2])));
      expect(gap - q.size[2] / 2).toBeCloseTo(0.5, 3); // half a metre in front of the face
    }
  });

  it('keeps the lamps within what the lighting module can hold', () => {
    const real = geo.lights.filter((l) => l.intensity > 20 && !/beacon|dead/.test(l.kind));
    expect(real.length).toBeLessThanOrEqual(200);
    const lamps = buildLamps(geo.lights, track);
    expect(lamps.length).toBe(real.length);
    const field = buildLampField(lamps);
    expect(field.droppedFromCells).toBe(0);
    const f = frame();
    let most = 0;
    let where = 0;
    for (let s = 0; s < L; s += 2) {
      track.frameAt(s, f);
      const n = real.filter((l) => !/tunnel/.test(l.kind) && Math.hypot(l.position[0] - f.position[0], l.position[2] - f.position[2]) <= 40).length;
      if (n > most) {
        most = n;
        where = s;
      }
    }
    console.log(`${real.length} lamps; most within 40 m of the road: ${most} at s ${where}; most in one cell of the lighting grid: ${field.maxPerCell} of 12`);
    expect(most).toBeLessThanOrEqual(6);
    // No sign may be taken for a sodium lamp.
    for (const l of real) if (/^sign|screen|signal/.test(l.kind)) expect(l.color[2] < 0.35 * l.color[0] && l.color[1] > 0.2 * l.color[0]).toBe(false);
    const tubes = geo.lights.filter((l) => l.kind.startsWith('tunnel')).map((l) => l.s);
    for (let i = 1; i < tubes.length; i++) {
      expect(tubes[i]! - tubes[i - 1]!).toBeGreaterThan(9.9);
      expect(tubes[i]! - tubes[i - 1]!).toBeLessThan(12.1);
    }
    expect(geo.lights.filter((l) => l.kind === 'tunnel_sodium_dead')).toHaveLength(1);
    const o = sample();
    for (const l of geo.lights) {
      if (/beacon|sign|screen/.test(l.kind)) continue;
      expect(l.position[1] - track.sampleSurface(l.position[0], l.position[2], o, l.s).height, l.kind).toBeGreaterThan(2.4);
    }
  });

  it('alternates bright and dark: the ramps are the darkest, the canyon the brightest', () => {
    const per = (name: string): number => {
      const p = segment(name);
      return geo.lights.filter((l) => l.intensity > 20 && !/beacon/.test(l.kind) && l.s >= p.startS && l.s < p.endS).length / ((p.endS - p.startS) / 100);
    };
    const signs = (name: string): number => {
      const p = segment(name);
      return geo.props.filter((q) => q.kind in SIGN_CELLS && q.s >= p.startS && q.s < p.endS).length / ((p.endS - p.startS) / 100);
    };
    for (const dark of ['ramp down', 'climb loop', 'climb']) {
      expect(per(dark)).toBeLessThan(1.5);
      expect(signs('sign street')).toBeGreaterThan(8 * signs(dark));
    }
    expect(per('sign street')).toBeGreaterThan(4);
  });

  it('leaves the canal open to the sky, beside a wall low enough to see it over', () => {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, water = 0;
    for (const m of of('water')) {
      for (let i = 0; i < m.positions.length; i += 3) {
        x0 = Math.min(x0, m.positions[i]!);
        x1 = Math.max(x1, m.positions[i]!);
        water = m.positions[i + 1]!;
        z0 = Math.min(z0, m.positions[i + 2]!);
        z1 = Math.max(z1, m.positions[i + 2]!);
      }
    }
    // The street beside it runs due north, so the canal is a rectangle in world axes.
    expect(x1 - x0).toBeCloseTo(13.2, 1);
    expect(water).toBeLessThan(GROUND);
    for (const m of [...of('concrete'), ...of('facade')]) {
      const P = m.positions;
      for (let i = 0; i < m.indices.length; i += 3) {
        const at = (k: number): number => (P[m.indices[i]! * 3 + k]! + P[m.indices[i + 1]! * 3 + k]! + P[m.indices[i + 2]! * 3 + k]!) / 3;
        if (at(0) > x0 + 0.1 && at(0) < x1 - 0.1 && at(2) > z0 + 0.1 && at(2) < z1 - 0.1) throw new Error(`${m.name} over the water at x ${at(0).toFixed(1)}, z ${at(2).toFixed(1)}`);
      }
    }
    // From the left lane the water shows over the wall.
    const s = segment('depot street').startS + 90;
    const f = track.frameAt(s, frame());
    const eye = track.toWorld(s, -f.halfWidth / 2, [0, 0, 0])[1] + 1.15;
    const wall = track.toWorld(s, f.leftLimit, [0, 0, 0])[1] + 0.45;
    const run = -f.leftLimit - f.halfWidth / 2;
    expect((run * (eye - water)) / (eye - wall)).toBeLessThan(20.4 - f.halfWidth / 2);
  });
});

describe('determinism', { timeout: 120_000 }, () => {
  it('gives identical output from two calls', () => {
    const other = createCityTrack();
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
  });

  it('is dry everywhere when asked to be', () => {
    const dry = createCityTrack({ wetness: 0 });
    const o = sample();
    for (let s = 0; s < L; s += 3) {
      for (const d of [-3, 0.6]) {
        const p = dry.toWorld(s, d, [0, 0, 0]);
        expect(dry.sampleSurface(p[0], p[2], o, s).grip).toBeGreaterThan(0.85);
        expect(o.wetness).toBe(0);
      }
    }
  });
});
