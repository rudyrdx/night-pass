// Scripted keyboard drivers on the real circuit.
//   pnpm exec tsx tools/handling/lap.ts                 beginner and skilled, current sim
//   pnpm exec tsx tools/handling/lap.ts city            the same on the city map
//   pnpm exec tsx tools/handling/lap.ts muRearScale=1.06 help=0.6 ...   same with overrides
//   pnpm exec tsx tools/handling/lap.ts mode=drift hp=250   driving aids as in the settings (full, drift, off; or offabs), engine power
// Owner: handling director (T4).
import { createVehicleSim, STANDARD_POWER } from '../../src/sim/index.ts';
import { AIDS, type DrivingAids } from '../../src/game/car.ts';
import { createTrack } from '../../src/track/index.ts';
import { createCityTrack } from '../../src/track-city/index.ts';
import type { Assists, SimEvent, SurfaceSample, Track, TrackFrame, Vec3 } from '../../src/core/types';
import { DEG, DT, G, KMH, KeyTapper, PathCursor, bodySlip, clamp, controls, groundSpeed, heading, pathFromPoints, wrap, yawRateRight, type Path } from './util';

const car: Record<string, number> = {};
const assists: Partial<Assists> = {};
let power = STANDARD_POWER;
/** `trace=12` prints the first 12 seconds of the driver whose name starts with `who=...` (default beginner). */
let TRACE = 0;
let TRACE_FROM = -1;
let TRACE_TO = -1;
let TRACE_NAME = 'beginner:';
const ONLY = process.argv.includes('beginner-only');
for (const a of process.argv.slice(2)) {
  const t = /^trace=([\d.]+)$/.exec(a);
  if (t) {
    TRACE = Number(t[1]);
    continue;
  }
  const tr = /^trace=(\d+)-(\d+)$/.exec(a);
  if (tr) {
    TRACE_FROM = Number(tr[1]);
    TRACE_TO = Number(tr[2]);
    continue;
  }
  const w = /^who=(.+)$/.exec(a);
  if (w) {
    TRACE_NAME = w[1];
    continue;
  }
  const aids = /^mode=(\w+)$/.exec(a)?.[1];
  if (aids) Object.assign(assists, aids === 'offabs' ? { ...AIDS.off, abs: true } : AIDS[aids as DrivingAids]);
  const m = /^(\w+)=(-?[\d.]+)$/.exec(a);
  if (!m) continue;
  if (m[1] === 'hp') {
    power = Number(m[2]);
    continue;
  }
  if (m[1] === 'help') assists.steeringHelp = Number(m[2]);
  else car[m[1]] = Number(m[2]);
}

const track: Track = process.argv.includes('city') ? createCityTrack() : createTrack();
const L = track.length;
const frame = { s: 0, position: [0, 0, 0], tangent: [0, 0, 0], right: [0, 0, 0], up: [0, 0, 0], halfWidth: 0, leftLimit: 0, rightLimit: 0, leftBarrier: 'none', rightBarrier: 'none', curvature: 0, grade: 0, bank: 0 } as TrackFrame;
const sample = { height: 0, normal: [0, 1, 0], kind: 'asphalt', wetness: 0, grip: 1, rollingResistance: 0, roughness: 0, s: 0, d: 0, onRoad: true } as SurfaceSample;

const N = Math.floor(L);
const curv = new Float64Array(N);
const half = new Float64Array(N);
for (let i = 0; i < N; i++) {
  track.frameAt(i, frame);
  curv[i] = frame.curvature;
  half[i] = frame.halfWidth;
}
function smoothed(src: Float64Array, win: number): Float64Array {
  const out = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    let a = 0;
    let w = 0;
    for (let j = -win; j <= win; j++) {
      const k = 1 - Math.abs(j) / (win + 1);
      a += src[(i + j + N) % N] * k;
      w += k;
    }
    out[i] = a / w;
  }
  return out;
}

/** Lateral offset of the driving line at each metre. `swing` 0 = centre of the road. */
function lineOffsets(swing: number): Float64Array {
  const d = new Float64Array(N);
  if (swing <= 0) return d;
  const ks = smoothed(curv, 18);
  const ahead = 42;
  for (let i = 0; i < N; i++) {
    const here = ks[i];
    const around = 0.5 * (ks[(i + ahead) % N] + ks[(i - ahead + N) % N]);
    // inside at the apex, outside before and after
    const want = (here * 1.0 - around * 1.0) * 190 * swing;
    const room = Math.max(0, half[i] - 1.35);
    d[i] = clamp(want, -room, room);
  }
  return smoothed(d, 10);
}

interface Line {
  path: Path;
  grip: Float64Array;
  vmax: Float64Array;
}
function buildLine(swing: number, latFactor: number, brakeFactor: number, vTop: number): Line {
  const off = lineOffsets(swing);
  const px: number[] = [];
  const pz: number[] = [];
  const grip = new Float64Array(N);
  const p: Vec3 = [0, 0, 0];
  for (let i = 0; i < N; i++) {
    track.toWorld(i, off[i], p);
    px.push(p[0]);
    pz.push(p[2]);
    track.sampleSurface(p[0], p[2], sample, i);
    grip[i] = sample.grip;
  }
  const path = pathFromPoints(px, pz, true);
  // grip the tyres will actually find: the worst within a few metres
  const g2 = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    let m = 9;
    for (let j = -4; j <= 4; j++) m = Math.min(m, grip[(i + j + N) % N]);
    g2[i] = Math.max(0.4, m);
  }
  const ksm = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    let m = 0;
    for (let j = -5; j <= 5; j++) m = Math.max(m, Math.abs(path.k[(i + j + N) % N]));
    ksm[i] = m;
  }
  const v = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const aLat = latFactor * 0.9 * g2[i] * G;
    v[i] = Math.min(vTop, ksm[i] > 1e-5 ? Math.sqrt(aLat / ksm[i]) : vTop);
  }
  const ds = path.length / N;
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 2 * N - 2; i >= 0; i--) {
      const a = i % N;
      const b = (i + 1) % N;
      const dec = brakeFactor * 0.85 * g2[a] * G;
      v[a] = Math.min(v[a], Math.sqrt(v[b] * v[b] + 2 * dec * ds));
    }
  }
  return { path, grip: g2, vmax: v };
}

interface DriverCfg {
  name: string;
  swing: number;
  lat: number;
  brake: number;
  tap: number;
  vTop: number;
  /** Braking only with the wheel nearly straight (tidy), or into the corner too (rotated). */
  overlap: boolean;
  /** Steering gain (1 = full), and whether the driver lifts when the car slides. */
  gain?: number;
  lifts?: boolean;
  /** Keeps off the throttle while the wheel is turned hard, as a person who has spun once does. */
  sensible?: boolean;
}
interface LapOut {
  name: string;
  lapStanding: number;
  lapFlying: number;
  spins: number;
  impacts: number;
  hardImpacts: number;
  scrapeTime: number;
  offRoad: number;
  betaMax: number;
  overlap: number;
  topKmh: number;
  minKmh: number;
  aborted: string;
  where: string[];
}

function drive(cfg: DriverCfg): LapOut {
  const line = buildLine(cfg.swing, cfg.lat, cfg.brake, cfg.vTop);
  const sim = createVehicleSim(track, { car: car as never, assists, power });
  sim.reset({ s: track.gridS, d: 0 });
  const c = controls();
  const cur = new PathCursor(line.path);
  cur.i = Math.floor(track.gridS);
  const tap = new KeyTapper(cfg.tap);
  const ev: SimEvent[] = [];
  const out: LapOut = { name: cfg.name, lapStanding: NaN, lapFlying: NaN, spins: 0, impacts: 0, hardImpacts: 0, scrapeTime: 0, offRoad: 0, betaMax: 0, overlap: 0, topKmh: 0, minKmh: 999, aborted: '', where: [] };
  let prevS = sim.state.s;
  let crossings = 0;
  let tCross = 0;
  let wasSpun = false;
  let slow = 0;
  let recover = 0;
  let recoveries = 0;
  const maxSteps = Math.round(520 / DT);
  for (let i = 0; i < maxSteps; i++) {
    const st = sim.state;
    const idx = cur.locate(st.position[0], st.position[2]);
    const v = groundSpeed(st);
    // Steering the way a person on keys does it: look ahead, judge how hard the
    // road bends, and hold the key for that share of the time. No fast loop on
    // yaw rate (that makes a slow tapper oscillate).
    const Ld = clamp(5 + 0.45 * v, 6, 30);
    const j = cur.ahead(idx, Ld);
    const dx = line.path.x[j] - st.position[0];
    const dz = line.path.z[j] - st.position[2];
    const aLeft = wrap(Math.atan2(-dx, -dz) - heading(st));
    const kWant = (2 * Math.sin(-aLeft)) / Math.max(1, Math.hypot(dx, dz));
    const kNow = yawRateRight(st) / Math.max(3, v);
    // what a held key gives at this speed: the grip limit, or full lock when slow
    const kFull = Math.min(0.2, (0.85 * line.grip[idx] * G) / Math.max(9, v * v));
    const u = (cfg.gain ?? 1) * (kWant / kFull + (0.35 * (kWant - kNow)) / kFull);
    c.steer = recover > 0 ? 0 : tap.next(u);
    const look = cur.ahead(idx, Math.max(1, v * 0.12));
    const vt = line.vmax[look];
    const steering = Math.abs(st.steerInput) > 0.15 || c.steer !== 0;
    if (recover > 0) {
      // backed into something: hold the brake key (reverse) for a moment, then carry on
      recover--;
      c.brake = recover > 30 ? 1 : 0;
      c.throttle = 0;
    } else if (v > vt + 0.8 && (cfg.overlap || !steering || v > vt + 4)) {
      c.brake = 1;
      c.throttle = 0;
    } else if (v < vt - 0.4 && !(cfg.lifts && v > 5 && Math.abs(bodySlip(st)) > 6 * DEG)) {
      c.brake = 0;
      // a careful driver feathers the throttle while the wheel is turned
      c.throttle = cfg.lifts && Math.abs(st.steerInput) > 0.5 && i % 16 < 8 ? 0 : 1;
      if (cfg.sensible && Math.abs(st.steerInput) > 0.55 && v > 0.7 * vt) c.throttle = 0;
    } else {
      c.brake = 0;
      c.throttle = 0;
    }
    sim.step(c);
    const s2 = sim.state;
    if (cfg.name.startsWith(TRACE_NAME) && ((TRACE > 0 && s2.time < TRACE && i % 24 === 0) || (TRACE_FROM >= 0 && s2.s >= TRACE_FROM && s2.s <= TRACE_TO && crossings < 2 && i % 15 === 0))) {
      console.log(
        `   t ${s2.time.toFixed(1)} s ${s2.s.toFixed(0)} d ${s2.d.toFixed(2)} v ${(v / KMH).toFixed(0)} target ${(vt / KMH).toFixed(0)} | want ${u.toFixed(2)} key ${c.steer} steerIn ${s2.steerInput.toFixed(2)} thr ${c.throttle} brk ${c.brake} | beta ${(bodySlip(s2) / DEG).toFixed(1)} yaw ${(yawRateRight(s2) / DEG).toFixed(1)} slipF ${((s2.wheels[0].slipAngle + s2.wheels[1].slipAngle) / 2 / DEG).toFixed(1)} slipR ${((s2.wheels[2].slipAngle + s2.wheels[3].slipAngle) / 2 / DEG).toFixed(1)} slideR ${Math.max(s2.wheels[2].slide, s2.wheels[3].slide).toFixed(2)} wet ${s2.wheels.map((w) => w.wetness.toFixed(1)).join('/')} g${s2.gear} tc ${s2.tcActive ? 1 : 0}`,
      );
    }
    ev.length = 0;
    sim.drainEvents(ev);
    for (const e of ev) {
      if (e.type === 'impact') {
        out.impacts++;
        if (e.speed > 4) {
          out.hardImpacts++;
          if (out.where.length < 8) out.where.push(`hit ${e.barrier} at s=${s2.s.toFixed(0)} (${e.speed.toFixed(1)} m/s)`);
        }
      }
    }
    if (s2.scrape > 0.05) out.scrapeTime += DT;
    if (!s2.onRoad) out.offRoad += DT;
    if (s2.brake > 0.05 && Math.abs(s2.steerInput) > 0.15) out.overlap += DT;
    const b = Math.abs(bodySlip(s2));
    if (v > 5) out.betaMax = Math.max(out.betaMax, b / DEG);
    const spun = v > 5 && b > 45 * DEG;
    if (spun && !wasSpun) {
      out.spins++;
      if (out.where.length < 8) out.where.push(`spin at s=${s2.s.toFixed(0)} (${(v / KMH).toFixed(0)} km/h)`);
    }
    wasSpun = spun;
    slow = v < 1 && recover === 0 ? slow + DT : 0;
    if (slow > 1.5 && i > 600) {
      recoveries++;
      slow = 0;
      recover = Math.round(2.2 / DT);
      if (out.where.length < 8) {
        // T4b: say how the car is sitting, to tell a wedged car from a clumsy script
        track.frameAt(s2.s, frame);
        const rel = wrap(heading(s2) - Math.atan2(-frame.tangent[0], -frame.tangent[2])) / DEG;
        const w = s2.wheels;
        out.where.push(
          `stopped at s=${s2.s.toFixed(0)} d=${s2.d.toFixed(2)} (limits ${frame.leftLimit.toFixed(2)}/${frame.rightLimit.toFixed(2)} ${frame.leftBarrier}/${frame.rightBarrier}, half width ${frame.halfWidth.toFixed(2)}) nose ${rel.toFixed(0)} deg to the road, y ${s2.position[1].toFixed(2)}, gear ${s2.gear}, rpm ${s2.engine.rpm.toFixed(0)}, clutch ${s2.clutch.toFixed(2)}, loads ${w.map((x) => x.load.toFixed(0)).join('/')}, grounded ${w.map((x) => (x.grounded ? 1 : 0)).join('')}, surface ${w.map((x) => x.surface).join('/')}, grip-wet ${w.map((x) => x.wetness.toFixed(1)).join('/')}, scrape ${s2.scrape.toFixed(2)}; reversing`,
        );
      }
      if (recoveries > 6) {
        out.aborted = `stuck at s=${s2.s.toFixed(0)} after ${recoveries} tries to reverse out`;
        break;
      }
    }
    if (!Number.isFinite(s2.position[0])) {
      out.aborted = 'NaN';
      break;
    }
    // start/finish line
    const crossed = prevS < track.startS && s2.s >= track.startS && s2.s - prevS < 50;
    prevS = s2.s;
    if (crossed) {
      crossings++;
      if (crossings === 2) out.lapStanding = s2.time - tCross;
      if (crossings === 3) {
        out.lapFlying = s2.time - tCross;
        break;
      }
      tCross = s2.time;
    }
    if (crossings >= 2) {
      out.topKmh = Math.max(out.topKmh, v / KMH);
      out.minKmh = Math.min(out.minKmh, v / KMH);
    }
  }
  if (!out.aborted && Number.isNaN(out.lapFlying)) out.aborted = `no flying lap within 520 s (crossings ${crossings}, s=${sim.state.s.toFixed(0)})`;
  return out;
}

const fmtLap = (t: number) => (Number.isFinite(t) ? `${Math.floor(t / 60)}:${(t % 60).toFixed(2).padStart(5, '0')}` : '  -  ');
function report(o: LapOut): void {
  console.log(
    `${o.name.padEnd(46)} first lap ${fmtLap(o.lapStanding)}  flying ${fmtLap(o.lapFlying)}  spins ${o.spins}  hard hits ${o.hardImpacts} (touches ${o.impacts})  scraping ${o.scrapeTime.toFixed(1)} s  off road ${o.offRoad.toFixed(1)} s  slip max ${o.betaMax.toFixed(0)} deg  brake+steer ${o.overlap.toFixed(1)} s  ${o.minKmh.toFixed(0)}-${o.topKmh.toFixed(0)} km/h${o.aborted ? '  ABORTED: ' + o.aborted : ''}`,
  );
  if (o.where.length && process.argv.includes('where')) console.log('      ' + o.where.join('; '));
}

console.log(`circuit ${track.name}, ${L.toFixed(0)} m; overrides: ${JSON.stringify(car)} ${JSON.stringify(assists)}`);
const beginner: DriverCfg = { name: 'beginner: road centre, held keys, cautious', swing: 0, lat: 0.6, brake: 0.6, tap: 14, vTop: 150 * KMH, overlap: true };
const bo = drive(beginner);
report(bo);
const careful = drive({ ...beginner, name: 'careful beginner: short taps, lifts when it slides', tap: 8, gain: 0.7, lifts: true });
report(careful);
const sensible = drive({ ...beginner, name: 'sensible beginner: also no throttle with the wheel turned', tap: 8, gain: 0.6, lifts: true, sensible: true, lat: 0.55 });
report(sensible);
if (ONLY) process.exit(0);
const bold = drive({ ...beginner, name: 'beginner in a hurry: same keys, too fast', lat: 0.95, brake: 0.9 });
report(bold);
// How far the road centre and held keys go, with no line and no technique: `hurry` tries higher speeds still.
if (process.argv.includes('hurry')) {
  for (const lat of [1, 1.05, 1.1, 1.15, 1.2]) report(drive({ ...beginner, name: `held keys, road centre, pace ${lat.toFixed(2)}`, lat, brake: 0.95 }));
  process.exit(0);
}

let bestTidy: LapOut | null = null;
let bestRot: LapOut | null = null;
for (const lat of [0.7, 0.8, 0.9, 1.0]) {
  for (const overlap of [false, true]) {
    const o = drive({ name: `skilled ${overlap ? 'rotated' : 'tidy   '} entries, pace ${lat.toFixed(2)}`, swing: 1, lat, brake: Math.min(1, lat + 0.02), tap: 4, gain: 0.8, lifts: true, sensible: true, vTop: 200 * KMH, overlap });
    report(o);
    const clean = !o.aborted && o.spins === 0 && o.hardImpacts === 0 && o.scrapeTime < 0.5 && Number.isFinite(o.lapFlying);
    if (!clean) continue;
    if (overlap) {
      if (!bestRot || o.lapFlying < bestRot.lapFlying) bestRot = o;
    } else if (!bestTidy || o.lapFlying < bestTidy.lapFlying) bestTidy = o;
  }
}
console.log('');
if (bestTidy) console.log(`best clean tidy lap:    ${fmtLap(bestTidy.lapFlying)} (${bestTidy.name})`);
if (bestRot) console.log(`best clean rotated lap: ${fmtLap(bestRot.lapFlying)} (${bestRot.name})`);
const best = Math.min(bestTidy?.lapFlying ?? Infinity, bestRot?.lapFlying ?? Infinity);
if (Number.isFinite(best) && Number.isFinite(bo.lapFlying)) console.log(`skill gap: beginner ${fmtLap(bo.lapFlying)} vs best ${fmtLap(best)} = ${(((bo.lapFlying - best) / bo.lapFlying) * 100).toFixed(1)} % faster`);
if (bestTidy && bestRot) console.log(`rotated entries over a lap: ${(bestTidy.lapFlying - bestRot.lapFlying).toFixed(2)} s (${(((bestTidy.lapFlying - bestRot.lapFlying) / bestTidy.lapFlying) * 100).toFixed(1)} %)`);
