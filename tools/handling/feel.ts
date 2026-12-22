// How directly the car answers the keys, in numbers.
//   pnpm exec tsx tools/handling/feel.ts                      the car as it is
//   pnpm exec tsx tools/handling/feel.ts holdEase=0 "steerOn=0.2 tc=0"   one column per argument, next to the car as it is
//   ... sim=C:/path/to/another/sim                            compare another copy of src/sim (first column)
//   ... pad | track                                           only one of the two
// Owner: handling.
import { pathToFileURL } from 'node:url';
import type { Assists, Controls, Track, VehicleSim } from '../../src/core/types';
import { createTrack } from '../../src/track/index.ts';
import { createPad } from './pad';
import { DEG, DT, G, KMH, bodySlip, controls, groundSpeed, heading, wrap, yawRateRight } from './util';

type Make = (track: Track, o?: { car?: object; assists?: Partial<Assists> }) => VehicleSim;
export interface Variant {
  name: string;
  make: (track: Track) => VehicleSim;
}

const DAMP = 0.78;
const latOf = (s: VehicleSim) => s.state.localAcceleration[0] / G;

/** Throttle key pressed whenever the car is under its speed. */
const keep = (s: VehicleSim, c: Controls, v: number) => {
  c.throttle = s.state.speed < v ? 1 : 0;
};

export function onPad(v: Variant, kmh: number, grip = DAMP): { sim: VehicleSim; c: Controls } {
  const sim = v.make(createPad({ grip }));
  sim.reset({ s: 0, d: 0, speed: kmh * KMH });
  const c = controls();
  for (let i = 0; i < 180; i++) {
    keep(sim, c, kmh * KMH);
    sim.step(c);
  }
  return { sim, c };
}

/**
 * The most this car can corner at on the pad at this speed: the best steady turn over all
 * steering angles, found with the stick and the steering limits out of the way.
 */
const grips = new Map<string, number>();
export function available(make: Make, kmh: number, grip = DAMP): number {
  const id = `${kmh}/${grip}`;
  const known = grips.get(id);
  if (known) return known;
  const sim = make(createPad({ grip }), { car: { steerPeak: 5, steerPeakFast: 5 } });
  const v = kmh * KMH;
  sim.reset({ s: 0, d: 0, speed: v });
  const c = controls(true);
  let best = 0;
  let avg = 0;
  let slow = 0;
  const lock = sim.info.maxSteeringWheelAngle / 16;
  // Wheel angle from nothing to 9 degrees past the geometric need, slowly.
  const most = (2.57 * 0.95 * grip * G) / (v * v) + 9 * DEG;
  for (let i = 0; i < 30 / DT; i++) {
    c.steer = Math.min(1, ((i * DT) / 28) * (most / lock));
    c.throttle = Math.min(1, Math.max(0, (v - sim.state.speed) * 0.6 + 0.15));
    sim.step(c);
    if (sim.state.speed < v * 0.93 || Math.abs(bodySlip(sim.state)) > 25 * DEG) break;
    // Twice smoothed over half a second: what it can hold, not what it can touch.
    avg += (latOf(sim) - avg) * (DT / 0.5);
    slow += (avg - slow) * (DT / 0.5);
    best = Math.max(best, slow);
  }
  grips.set(id, best);
  return best;
}

export interface Answer {
  /** Seconds from the key: turning at 3 deg/s (about 1 px a frame), turned 2 degrees, 0.3 g, 80 % of the grip. */
  turning: number;
  deg2: number;
  g03: number;
  g80: number;
  yawAt100: number;
  slide: number;
}

/** From the moment a steer key goes down. `dir` +1 right. */
export function answer(sim: VehicleSim, c: Controls, v: number, most: number, dir: 1 | -1, seconds = 1.2): Answer {
  const h0 = heading(sim.state);
  const out: Answer = { turning: NaN, deg2: NaN, g03: NaN, g80: NaN, yawAt100: NaN, slide: 0 };
  let lat = 0;
  const y0 = yawRateRight(sim.state) * dir;
  c.steer = dir;
  for (let i = 1; i <= seconds / DT; i++) {
    keep(sim, c, v);
    sim.step(c);
    const st = sim.state;
    const t = i * DT;
    const yaw = yawRateRight(st) * dir - y0;
    // A little smoothing (two steps) takes road bumps out of the acceleration.
    lat += (latOf(sim) * dir - lat) * 0.5;
    if (Number.isNaN(out.turning) && yaw >= 3 * DEG) out.turning = t;
    if (Number.isNaN(out.deg2) && -wrap(heading(st) - h0) * dir >= 2 * DEG) out.deg2 = t;
    if (Number.isNaN(out.g03) && lat >= 0.3) out.g03 = t;
    if (Number.isNaN(out.g80) && lat >= 0.8 * most) out.g80 = t;
    if (i === 12) out.yawAt100 = yaw / DEG;
    if (st.scrape > 0) break;
    out.slide = Math.max(out.slide, Math.abs(bodySlip(st)) / DEG);
  }
  return out;
}

/** Key held for eight seconds at a steady speed: share of the grip it uses after the first second, and how far the nose swings about. */
export function held(v: Variant, kmh: number, most: number): { mean: number; swing: number; slide: number } {
  const { sim, c } = onPad(v, kmh);
  c.steer = 1;
  let sum = 0;
  let n = 0;
  let low = 1e9;
  let high = 0;
  let slide = 0;
  for (let i = 0; i < 8 / DT; i++) {
    // A light foot, so that the throttle key does not cost cornering grip.
    c.throttle = Math.min(1, Math.max(0, (kmh * KMH - sim.state.speed) * 0.6 + 0.15));
    sim.step(c);
    slide = Math.max(slide, Math.abs(bodySlip(sim.state)) / DEG);
    if (i * DT < 1) continue;
    sum += latOf(sim);
    n++;
    const yaw = yawRateRight(sim.state) / DEG;
    low = Math.min(low, yaw);
    high = Math.max(high, yaw);
  }
  return { mean: sum / n / most, swing: high - low, slide };
}

/** Left key held 0.8 s, then the right key instead. Seconds until the car turns right, 0.3 g right, 80 % right. */
export function swap(v: Variant, kmh: number, most: number): { zero: number; g03: number; g80: number; slide: number } {
  const { sim, c } = onPad(v, kmh);
  c.steer = -1;
  for (let i = 0; i < 0.8 / DT; i++) {
    keep(sim, c, kmh * KMH);
    sim.step(c);
  }
  c.steer = 1;
  const out = { zero: NaN, g03: NaN, g80: NaN, slide: 0 };
  let lat = latOf(sim);
  for (let i = 1; i <= 2 / DT; i++) {
    keep(sim, c, kmh * KMH);
    sim.step(c);
    lat += (latOf(sim) - lat) * 0.5;
    if (Number.isNaN(out.zero) && yawRateRight(sim.state) > 0) out.zero = i * DT;
    if (Number.isNaN(out.g03) && lat > 0.3) out.g03 = i * DT;
    if (Number.isNaN(out.g80) && lat > 0.8 * most) out.g80 = i * DT;
    out.slide = Math.max(out.slide, Math.abs(bodySlip(sim.state)) / DEG);
  }
  return out;
}

/** Throttle key after coasting: seconds to 50 % and 95 % of the drive it settles at. */
export function go(v: Variant, kmh: number, steer: 0 | 1 = 0): { half: number; full: number } {
  const { sim, c } = onPad(v, kmh);
  // By hand, so that a kickdown does not come into it.
  sim.setAssists({ autoShift: false });
  c.throttle = 0;
  c.steer = steer;
  for (let i = 0; i < 0.5 / DT; i++) sim.step(c);
  c.steer = 0;
  const drive: number[] = [];
  c.throttle = 1;
  const push = () => sim.state.wheels[2].fx + sim.state.wheels[3].fx;
  const from = push();
  for (let i = 0; i < 1.5 / DT; i++) {
    sim.step(c);
    drive.push(push() - from);
  }
  let top = 0;
  for (let i = 110; i < 130; i++) top += drive[i]! / 20;
  const at = (share: number) => (drive.findIndex((f) => f >= share * top) + 1) * DT;
  return { half: at(0.5), full: at(0.95) };
}

/**
 * Out of a bend: the steer key held for a second without throttle, then the throttle too, the steer key let go
 * half a second later. km/h gained 0.5 s and 1.5 s after the throttle key, and the largest slide.
 */
export function exit(v: Variant, kmh: number): { early: number; late: number; slide: number } {
  const { sim, c } = onPad(v, kmh);
  c.throttle = 0;
  c.steer = 1;
  for (let i = 0; i < 1 / DT; i++) sim.step(c);
  const from = groundSpeed(sim.state);
  c.throttle = 1;
  const out = { early: 0, late: 0, slide: 0 };
  for (let i = 1; i <= 1.5 / DT; i++) {
    if (i === 60) {
      out.early = (groundSpeed(sim.state) - from) / KMH;
      c.steer = 0;
    }
    sim.step(c);
    out.slide = Math.max(out.slide, Math.abs(bodySlip(sim.state)) / DEG);
  }
  out.late = (groundSpeed(sim.state) - from) / KMH;
  return out;
}

/** Brake key: seconds to 0.5 g and to 95 % of the deceleration it settles at, straight; and turning the brake loose. */
export function stop(v: Variant, kmh: number): { half: number; full: number; off: number } {
  const { sim, c } = onPad(v, kmh);
  c.throttle = 0;
  for (let i = 0; i < 0.2 / DT; i++) sim.step(c);
  c.brake = 1;
  const slow: number[] = [];
  let a = 0;
  for (let i = 0; i < 0.6 / DT; i++) {
    sim.step(c);
    a += (sim.state.localAcceleration[2] / G - a) * 0.5;
    slow.push(a);
  }
  const top = slow.slice(-30).reduce((x, y) => x + y) / 30;
  const at = (g: number) => (slow.findIndex((f) => f >= g) + 1) * DT;
  c.brake = 0;
  let off = 0;
  while (sim.state.brake > 0.05 && off < 1) {
    sim.step(c);
    off += DT;
  }
  return { half: at(0.5), full: at(0.95 * top), off };
}

/** One tap at full throttle: wheel angle, degrees turned, metres across a second after the key. */
export function tap(v: Variant, kmh: number, ms: number): { turned: number; across: number } {
  const sim = v.make(createPad({ grip: DAMP }));
  sim.reset({ s: 0, d: 0, speed: kmh * KMH });
  const c = controls();
  c.throttle = 1;
  let turned = 0;
  let across = 0;
  for (let i = 0; i < 2 / DT; i++) {
    c.steer = i * DT < ms / 1000 - 1e-6 ? 1 : 0;
    sim.step(c);
    turned = Math.max(turned, -heading(sim.state) / DEG);
    if (i * DT <= 1) across = sim.state.position[0];
  }
  return { turned, across };
}

const track = createTrack();
const f = {
  s: 0, position: [0, 0, 0], tangent: [0, 0, 0], right: [0, 0, 0], up: [0, 0, 0], halfWidth: 0,
  leftLimit: 0, rightLimit: 0, leftBarrier: 'none', rightBarrier: 'none', curvature: 0, grade: 0, bank: 0,
} as Parameters<Track['frameAt']>[1];

/** The same on the real start straight, mean of a right and a left key at three places. */
export function onTrack(v: Variant, kmh: number, most: number): Answer {
  const all: Answer[] = [];
  for (const at of [60, 110, 160]) {
    for (const dir of [1, -1] as const) {
      const sim = v.make(track);
      sim.reset({ s: track.gridS + at, d: -dir * 1.8, speed: kmh * KMH });
      const c = controls();
      for (let i = 0; i < 60; i++) {
        keep(sim, c, kmh * KMH);
        sim.step(c);
      }
      all.push(answer(sim, c, kmh * KMH, most, dir));
    }
  }
  const mean = (k: keyof Answer) => all.reduce((a, x) => a + x[k], 0) / all.length;
  return { turning: mean('turning'), deg2: mean('deg2'), g03: mean('g03'), g80: mean('g80'), yawAt100: mean('yawAt100'), slide: mean('slide') };
}

/** Bends of the circuit: the key held from the bend's start at the speed the grip just allows. */
interface Bend {
  s: number;
  dir: 1 | -1;
  k: number;
  length: number;
}
function bends(): Bend[] {
  const out: Bend[] = [];
  let from = -1;
  for (let s = 0; s < track.length; s += 1) {
    const k = track.frameAt(s, f).curvature;
    const bending = Math.abs(k) > 1 / 140;
    if (bending && from < 0) from = s;
    if (!bending && from >= 0) {
      let peak = 0;
      let sum = 0;
      for (let q = from; q < s; q++) {
        const c = track.frameAt(q, f).curvature;
        sum += c;
        if (Math.abs(c) > Math.abs(peak)) peak = c;
      }
      if (s - from > 25 && Math.abs(sum) > 0.6) out.push({ s: from, dir: peak > 0 ? 1 : -1, k: Math.abs(peak), length: s - from });
      from = -1;
    }
  }
  return out;
}

/** Share of the grip under the car that a held key uses in the real bends, from 0.4 s after the key to the end of the bend or a barrier. */
export function inBends(v: Variant, most: number): { share: number; n: number; slide: number } {
  let sum = 0;
  let n = 0;
  let slide = 0;
  const list = bends();
  for (const b of list) {
    const sim = v.make(track);
    const speed = Math.min(130 * KMH, Math.sqrt((0.9 * most * G) / b.k));
    sim.reset({ s: b.s - 10, d: -b.dir * 1.5, speed });
    const c = controls();
    c.steer = b.dir;
    let share = 0;
    let steps = 0;
    for (let i = 0; i < 5 / DT; i++) {
      c.throttle = Math.min(1, Math.max(0, (speed - sim.state.speed) * 0.6 + 0.15));
      sim.step(c);
      if (sim.state.scrape > 0 || sim.state.s > b.s + b.length) break;
      slide = Math.max(slide, Math.abs(bodySlip(sim.state)) / DEG);
      if (i * DT < 0.4) continue;
      const w = sim.state.wheels;
      const under = w.reduce((a, x) => a + x.load, 0);
      track.sampleSurface(sim.state.position[0], sim.state.position[2], ground, sim.state.s);
      share += (Math.abs(w[0].fy + w[1].fy + w[2].fy + w[3].fy) / under) * (DAMP / ground.grip) / most;
      steps++;
    }
    if (steps > 12) {
      sum += share / steps;
      n++;
    }
  }
  return { share: sum / n, n, slide };
}
const ground = {
  height: 0, normal: [0, 1, 0], kind: 'asphalt', wetness: 0, grip: 1, rollingResistance: 0, roughness: 0, s: 0, d: 0, onRoad: true,
} as Parameters<Track['sampleSurface']>[2];

const sec = (x: number) => (Number.isNaN(x) ? 'never' : x.toFixed(3));
const pct = (x: number) => `${(100 * x).toFixed(0)} %`;

export function table(make: Make, v: Variant, parts: string[]): [string, string][] {
  const rows: [string, string][] = [];
  const speeds = [40, 80, 120];
  const pad = parts.includes('pad');
  const real = parts.includes('track');
  for (const kmh of speeds) {
    const most = available(make, kmh);
    if (pad) {
      const { sim, c } = onPad(v, kmh);
      const a = answer(sim, c, kmh * KMH, most, 1);
      rows.push([`pad ${kmh}: turning 3°/s`, sec(a.turning)], [`pad ${kmh}: yaw rate at 0.1 s, °/s`, a.yawAt100.toFixed(1)]);
      rows.push([`pad ${kmh}: turned 2°`, sec(a.deg2)], [`pad ${kmh}: 0.3 g`, sec(a.g03)], [`pad ${kmh}: 80 % of ${most.toFixed(2)} g`, sec(a.g80)]);
    }
    if (real) {
      const r = onTrack(v, kmh, most);
      rows.push([`track ${kmh}: turning 3°/s`, sec(r.turning)], [`track ${kmh}: turned 2°`, sec(r.deg2)], [`track ${kmh}: 0.3 g`, sec(r.g03)], [`track ${kmh}: 80 %`, sec(r.g80)]);
    }
  }
  if (pad) {
    for (const kmh of [40, 60, 80, 100, 120, 160]) {
      const h = held(v, kmh, available(make, kmh));
      rows.push([`held key ${kmh}: grip used, nose swings by, slide`, `${pct(h.mean)} ${h.swing.toFixed(0)}°/s ${h.slide.toFixed(0)}°`]);
    }
  }
  if (real) {
    const b = inBends(v, available(make, 80));
    rows.push([`held key in ${b.n} real bends: grip used`, `${pct(b.share)} ${b.slide.toFixed(0)}°`]);
  }
  if (pad) {
    for (const kmh of speeds) {
      const s = swap(v, kmh, available(make, kmh));
      rows.push([`left to right ${kmh}: turning right / 0.3 g / 80 %`, `${sec(s.zero)} / ${sec(s.g03)} / ${sec(s.g80)} ${s.slide.toFixed(0)}°`]);
    }
    for (const kmh of speeds) {
      const g = go(v, kmh);
      rows.push([`throttle ${kmh}: 50 % / 95 % of drive`, `${sec(g.half)} / ${sec(g.full)}`]);
    }
    const g = go(v, 80, 1);
    rows.push(['throttle 80, steer key just let go: 50 % / 95 %', `${sec(g.half)} / ${sec(g.full)}`]);
    for (const kmh of [50, 80]) {
      const e = exit(v, kmh);
      rows.push([`out of a bend at ${kmh}: km/h gained after 0.5 / 1.5 s`, `${e.early.toFixed(1)} / ${e.late.toFixed(1)} ${e.slide.toFixed(0)}°`]);
    }
    for (const kmh of speeds) {
      const s = stop(v, kmh);
      rows.push([`brake ${kmh}: 0.5 g / 95 % / off after`, `${sec(s.half)} / ${sec(s.full)} / ${sec(s.off)}`]);
    }
    for (const kmh of [40, 80, 120]) rows.push([`tap ${kmh}: 100 / 180 / 300 ms`, [100, 180, 300].map((ms) => tap(v, kmh, ms)).map((t) => `${t.turned.toFixed(1)}° ${t.across.toFixed(2)}m`).join(' | ')]);
  }
  return rows;
}

const args = process.argv.slice(2);
if (process.argv[1]?.endsWith('feel.ts')) {
  const { createVehicleSim } = (await import('../../src/sim/index.ts')) as { createVehicleSim: Make };
  const parts = args.filter((a) => a === 'pad' || a === 'track');
  if (parts.length === 0) parts.push('pad', 'track');
  const other = args.find((a) => a.startsWith('sim='));
  const only = args.includes('only');
  const load = other ? ((await import(pathToFileURL(`${other.slice(4)}/index.ts`).href)) as { createVehicleSim: Make }).createVehicleSim : null;
  const variant = (make: Make, text: string): Variant => {
    const car: Record<string, number> = {};
    const assists: Partial<Assists> = {};
    for (const a of text.split(/[ ,]+/)) {
      const m = /^(\w+)=(-?[\d.]+)$/.exec(a);
      if (!m) continue;
      if (m[1] === 'tc') assists.tractionControl = m[2] !== '0';
      else if (m[1] === 'help') assists.steeringHelp = Number(m[2]);
      else car[m[1]!] = Number(m[2]);
    }
    return { name: text || 'as it is', make: (t) => make(t, { car, assists }) };
  };
  const texts = args.filter((a) => a.includes('=') && !a.startsWith('sim='));
  // With `only`, every variant is of the other copy.
  const list: Variant[] = [];
  if (load) list.push({ ...variant(load, ''), name: 'other copy' });
  if (!only) list.push(variant(createVehicleSim, ''));
  for (const t of texts) list.push(variant(only && load ? load : createVehicleSim, t));
  const made = list.map((v) => table(createVehicleSim, v, parts));
  const w = Math.max(...made[0]!.map((r) => r[0].length));
  const cols = made.map((m, i) => Math.max(list[i]!.name.length, ...m.map((r) => r[1].length)));
  console.log(''.padEnd(w), list.map((v, i) => v.name.padEnd(cols[i]!)).join(' | '));
  made[0]!.forEach((r, i) => console.log(r[0].padEnd(w), made.map((m, k) => m[i]![1].padEnd(cols[k]!)).join(' | ')));
}
