// A competent driver on the real circuit: tidy entries against trail-braked entries.
//   pnpm exec tsx tools/handling/expert.ts              raises the pace of both styles to their limits, best clean lap of each
//   pnpm exec tsx tools/handling/expert.ts pace=0.9     one pace only
// The driver follows a racing line with ANALOG steering and pedals (Controls.analog
// = true), so this measures what the car and circuit allow, not what keys allow:
// T4's key-tapping "skilled" scripts crashed everywhere, which said nothing about
// the car. "Tidy" finishes braking before it turns in. "Trail" keeps braking into
// the corner along the tyres' combined-grip limit. Owner: handling (T4b).
import { createVehicleSim } from '../../src/sim/index.ts';
import { createTrack } from '../../src/track/index.ts';
import type { SimEvent, SurfaceSample, TrackFrame, Vec3 } from '../../src/core/types';
import { DEG, DT, G, KMH, PathCursor, bodySlip, clamp, controls, groundSpeed, heading, pathFromPoints, wrap, type Path } from './util';

const args = process.argv.slice(2);
const one = args.map((a) => /^pace=([\d.]+)$/.exec(a)).find(Boolean);
const where = args.includes('where');
const track = createTrack();
const L = track.length;
const N = Math.floor(L);
const fr = { s: 0, position: [0, 0, 0], tangent: [0, 0, 0], right: [0, 0, 0], up: [0, 0, 0], halfWidth: 0, leftLimit: 0, rightLimit: 0, leftBarrier: 'none', rightBarrier: 'none', curvature: 0, grade: 0, bank: 0 } as TrackFrame;
const sm = { height: 0, normal: [0, 1, 0], kind: 'asphalt', wetness: 0, grip: 1, rollingResistance: 0, roughness: 0, s: 0, d: 0, onRoad: true } as SurfaceSample;
const curv = new Float64Array(N);
const half = new Float64Array(N);
const grade = new Float64Array(N);
for (let i = 0; i < N; i++) {
  track.frameAt(i, fr);
  curv[i] = fr.curvature;
  half[i] = fr.halfWidth;
  grade[i] = fr.grade;
}
const smooth = (src: Float64Array, win: number): Float64Array => {
  const o = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    let a = 0;
    let w = 0;
    for (let j = -win; j <= win; j++) {
      const k = 1 - Math.abs(j) / (win + 1);
      a += src[(i + j + N) % N] * k;
      w += k;
    }
    o[i] = a / w;
  }
  return o;
};

interface Line {
  path: Path;
  grip: Float64Array;
  v: Float64Array;
  kmax: Float64Array;
}
const MASS = 1100;
const POWER = 97000 * 0.88;
/** @param lat share of the cornering grip used; @param trail brake into the corner along the grip circle */
function buildLine(lat: number, trail: boolean, margin = 1.5): Line {
  // out - in - out from the centreline curvature (T4's heuristic), kept `margin` m from the paved edge
  const ks = smooth(curv, 18);
  const d = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const around = 0.5 * (ks[(i + 42) % N] + ks[(i - 42 + N) % N]);
    const room = Math.max(0, half[i] - margin);
    d[i] = clamp((ks[i] - around) * 190, -room, room);
  }
  const off = smooth(d, 10);
  const px: number[] = [];
  const pz: number[] = [];
  const g0 = new Float64Array(N);
  const p: Vec3 = [0, 0, 0];
  for (let i = 0; i < N; i++) {
    track.toWorld(i, off[i], p);
    px.push(p[0]);
    pz.push(p[2]);
    // the tyres are 0.7 m either side of the line: take the worse side
    let g = 9;
    for (const dd of [-0.7, 0, 0.7]) {
      track.toWorld(i, off[i] + dd, p);
      track.sampleSurface(p[0], p[2], sm, i);
      g = Math.min(g, sm.grip);
    }
    g0[i] = g;
  }
  const path = pathFromPoints(px, pz, true);
  const grip = new Float64Array(N);
  const kmax = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    let m = 9;
    let k = 0;
    for (let j = -5; j <= 5; j++) {
      m = Math.min(m, g0[(i + j + N) % N]);
      k = Math.max(k, Math.abs(path.k[(i + j + N) % N]));
    }
    grip[i] = Math.max(0.35, m);
    kmax[i] = k;
  }
  const v = new Float64Array(N);
  const cap = (i: number): number => lat * 0.9 * grip[i] * G;
  for (let i = 0; i < N; i++) v[i] = Math.min(58, kmax[i] > 1e-5 ? Math.sqrt(cap(i) / kmax[i]) : 58);
  const ds = path.length / N;
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 2 * N - 2; i >= 0; i--) {
      const a = i % N;
      const b = (i + 1) % N;
      const used = clamp((v[b] * v[b] * kmax[a]) / cap(a), 0, 1);
      const brakeCap = lat * 0.95 * grip[a] * G;
      // tidy: off the brake by the time the car is turning; trail: what the grip circle leaves
      const dec = trail ? brakeCap * Math.sqrt(Math.max(0.02, 1 - used * used)) : used < 0.3 ? brakeCap * 0.92 : 0.6;
      v[a] = Math.min(v[a], Math.sqrt(v[b] * v[b] + 2 * Math.max(0.6, dec + grade[a] * G) * ds));
    }
    for (let i = 1; i < 2 * N; i++) {
      const a = i % N;
      const b = (i - 1) % N;
      const vb = Math.max(3, v[b]);
      const used = clamp((vb * vb * kmax[b]) / cap(b), 0, 1);
      const drag = 0.5 * 1.22 * 0.68 * vb * vb + 150;
      const thrust = Math.min(POWER / vb, 0.5 * grip[b] * MASS * G * Math.sqrt(Math.max(0.05, 1 - used * used)));
      const acc = (thrust - drag) / (MASS * 1.08) - grade[b] * G;
      v[a] = Math.min(v[a], Math.sqrt(Math.max(9, vb * vb + 2 * acc * ds)));
    }
  }
  return { path, grip, v, kmax };
}

interface Out {
  name: string;
  standing: number;
  flying: number;
  clean: boolean;
  spins: number;
  hits: number;
  scrape: number;
  off: number;
  betaMax: number;
  overlap: number;
  top: number;
  slowest: number;
  errMax: number;
  note: string[];
  aborted: string;
}
const WB = 2.5;
function drive(name: string, lat: number, trail: boolean, handbrakeAt = -1): Out {
  const line = buildLine(lat, trail);
  const sim = createVehicleSim(track);
  sim.reset({ s: track.gridS, d: 0 });
  const c = controls(true);
  const cur = new PathCursor(line.path);
  cur.i = Math.floor(track.gridS);
  const out: Out = { name, standing: NaN, flying: NaN, clean: false, spins: 0, hits: 0, scrape: 0, off: 0, betaMax: 0, overlap: 0, top: 0, slowest: 999, errMax: 0, note: [], aborted: '' };
  const ev: SimEvent[] = [];
  let prevS = sim.state.s;
  let crossings = 0;
  let tCross = 0;
  let wasSpun = false;
  let stoppedFor = 0;
  /** Road-wheel angle at full steer right now, radians. */
  let lock = 33 * DEG;
  const n = line.path.x.length;
  for (let i = 0; i < Math.round(420 / DT); i++) {
    const st = sim.state;
    const idx = cur.locate(st.position[0], st.position[2]);
    const v = groundSpeed(st);
    const j = (idx + 1) % n;
    const hp = Math.atan2(-(line.path.x[j] - line.path.x[idx]), -(line.path.z[j] - line.path.z[idx]));
    const herr = wrap(heading(st) - hp);
    const e = cur.lateral(idx, st.position[0], st.position[2]);
    const kff = line.path.k[cur.ahead(idx, Math.max(1, v * 0.22))];
    const delta = kff * WB * (1 + 0.0012 * v * v) + 0.9 * herr - Math.atan2(0.9 * e, 5 + v);
    // The stick is a share of the sim's own steering limit, which shrinks with speed (about 0.05 rad at
    // 150 km/h), not of full lock: read the road-wheel angle per unit of steer each step, as the
    // autopilot does (Autopilot.drive in src/game/autopilot.ts).
    if (Math.abs(st.steerInput) > 0.02) lock = clamp((st.wheels[0].steerAngle + st.wheels[1].steerAngle) / 2 / st.steerInput, 0.02, 0.9);
    c.steer = clamp(delta / lock, -1, 1);
    const vt = line.v[cur.ahead(idx, Math.max(1, v * 0.12))];
    const used = clamp((v * v * line.kmax[idx]) / (0.9 * line.grip[idx] * G), 0, 1);
    c.handbrake = 0;
    if (v > vt + 0.4) {
      c.throttle = 0;
      c.brake = clamp((v - vt) * 0.55, 0, 1);
      if (!trail && Math.abs(delta) > 3 * DEG) c.brake = Math.min(c.brake, 0.15);
    } else {
      c.brake = 0;
      c.throttle = clamp((vt - v) * 0.8, 0, 1) * (0.2 + 0.8 * Math.sqrt(Math.max(0, 1 - used * used)));
      // a slide: ease off
      if (Math.abs(bodySlip(st)) > 9 * DEG) c.throttle *= 0.3;
    }
    if (handbrakeAt >= 0 && crossings >= 2) {
      const ds = (st.s - handbrakeAt + L) % L;
      if (ds < v * 0.28) {
        c.handbrake = 1;
        c.throttle = 0;
      }
    }
    sim.step(c);
    const s2 = sim.state;
    ev.length = 0;
    sim.drainEvents(ev);
    for (const x of ev) {
      if (x.type === 'impact' && x.speed > 1) {
        out.hits++;
        if (out.note.length < 6) out.note.push(`hit ${x.barrier} at s=${s2.s.toFixed(0)} (${x.speed.toFixed(1)} m/s)`);
      }
    }
    if (crossings >= 2) {
      if (s2.scrape > 0.05) out.scrape += DT;
      if (!s2.onRoad) out.off += DT;
      if (s2.brake > 0.1 && Math.abs(s2.steerInput) > 0.2) out.overlap += DT;
      out.top = Math.max(out.top, v / KMH);
      out.slowest = Math.min(out.slowest, v / KMH);
      out.errMax = Math.max(out.errMax, Math.abs(e));
      if (v > 5) out.betaMax = Math.max(out.betaMax, Math.abs(bodySlip(s2)) / DEG);
    }
    const spun = v > 5 && Math.abs(bodySlip(s2)) > 45 * DEG;
    if (spun && !wasSpun) {
      out.spins++;
      if (out.note.length < 6) out.note.push(`spin at s=${s2.s.toFixed(0)} (${(v / KMH).toFixed(0)} km/h)`);
    }
    wasSpun = spun;
    stoppedFor = v < 1 && i > 600 ? stoppedFor + DT : 0;
    if (stoppedFor > 3) {
      out.aborted = `stopped at s=${s2.s.toFixed(0)}`;
      break;
    }
    const crossed = prevS < track.startS && s2.s >= track.startS && s2.s - prevS < 50;
    prevS = s2.s;
    if (crossed) {
      crossings++;
      if (crossings === 2) out.standing = s2.time - tCross;
      if (crossings === 3) {
        out.flying = s2.time - tCross;
        break;
      }
      tCross = s2.time;
    }
  }
  if (!out.aborted && Number.isNaN(out.flying)) out.aborted = 'no flying lap in 420 s';
  out.clean = !out.aborted && out.spins === 0 && out.hits === 0 && out.scrape < 0.3 && out.off < 1.5;
  return out;
}
const f = (t: number): string => (Number.isFinite(t) ? `${Math.floor(t / 60)}:${(t % 60).toFixed(2).padStart(5, '0')}` : '   -   ');
const show = (o: Out): void => {
  console.log(`${o.name.padEnd(34)} flying ${f(o.flying)} (first lap ${f(o.standing)})  ${o.clean ? 'clean' : 'NOT CLEAN'}  spins ${o.spins} hits ${o.hits} scrape ${o.scrape.toFixed(1)} s off road ${o.off.toFixed(1)} s  slip max ${o.betaMax.toFixed(0)} deg  brake+steer ${o.overlap.toFixed(1)} s  ${o.slowest.toFixed(0)}-${o.top.toFixed(0)} km/h  off line max ${o.errMax.toFixed(1)} m${o.aborted ? '  ABORTED ' + o.aborted : ''}`);
  if (where && o.note.length) console.log('      ' + o.note.join('; '));
};

console.log(`circuit ${track.name}, ${L.toFixed(0)} m. Analog driver on the racing line; both styles with the default assists.`);
let bestTidy: Out | null = null;
let bestTrail: Out | null = null;
/** One lap at this pace; true when it was clean. Keeps the fastest clean lap of each style. */
function attempt(pace: number, trail: boolean): boolean {
  const o = drive(`${trail ? 'trail-braked' : 'tidy        '} entries, pace ${pace.toFixed(2)}`, pace, trail);
  show(o);
  if (!o.clean) return false;
  if (trail) {
    if (!bestTrail || o.flying < bestTrail.flying) bestTrail = o;
  } else if (!bestTidy || o.flying < bestTidy.flying) bestTidy = o;
  return true;
}
for (const trail of [false, true]) {
  if (one) {
    attempt(Number(one[1]), trail);
    continue;
  }
  // Up in coarse steps to the first mistake, then in fine ones from the last clean pace until three in
  // a row fail. A fixed list stopped short of the tidy limit and made the gap look larger than it is.
  let last = 0.84;
  while (last < 2.5 && attempt(last + 0.12, trail)) last += 0.12;
  for (let pace = last + 0.02, failed = 0; failed < 3 && pace < 2.6; pace += 0.02) failed = attempt(pace, trail) ? 0 : failed + 1;
}
console.log('');
const tidy = bestTidy as Out | null;
const trailed = bestTrail as Out | null;
if (tidy) console.log(`best clean tidy lap:         ${f(tidy.flying)}  (${tidy.name.trim()})`);
if (trailed) console.log(`best clean trail-braked lap: ${f(trailed.flying)}  (${trailed.name.trim()})`);
if (tidy && trailed) console.log(`trail braking over a lap: ${(tidy.flying - trailed.flying).toFixed(2)} s = ${(((tidy.flying - trailed.flying) / tidy.flying) * 100).toFixed(1)} % (design wants roughly 4 to 8 % between a tidy and a skilled lap)`);
