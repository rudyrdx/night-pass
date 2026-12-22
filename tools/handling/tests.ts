// Handling tests against the feel targets in reference/handling-spec.md.
// Owner: handling director (T4). Runs headless; see run.ts.
import type { Controls, Track, VehicleSim } from '../../src/core/types';
import { createPad } from './pad';
import {
  DEG,
  DT,
  G,
  KMH,
  KeyTapper,
  PathCursor,
  bodySlip,
  clamp,
  controls,
  cornerPath,
  finite,
  forceGear,
  groundSpeed,
  heading,
  pitch,
  roll,
  wrap,
  yawRateRight,
  type Path,
} from './util';

export type MakeSim = (track: Track) => VehicleSim;

export interface Row {
  id: string;
  test: string;
  value: string;
  target: string;
  pass: boolean | null;
  note?: string;
  /** Raw numbers behind the row, for parameter sweeps. */
  data?: Record<string, number>;
}

const DAMP = 0.78;
const inRange = (v: number, lo: number, hi: number) => v >= lo && v <= hi;
const f = (v: number, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : String(v));

function fresh(make: MakeSim, grip: number, speed = 0, extra: Parameters<typeof createPad>[0] = {}): VehicleSim {
  const sim = make(createPad({ grip, ...extra }));
  sim.reset({ s: 0, d: 0, speed });
  return sim;
}
function run(sim: VehicleSim, c: Controls, seconds: number, each?: (sim: VehicleSim) => void | boolean): void {
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) {
    sim.step(c);
    if (each && each(sim) === false) return;
  }
}

// ---- 1. parked --------------------------------------------------------------
export function testParked(make: MakeSim): Row[] {
  const sim = fresh(make, DAMP);
  const c = controls();
  const p0 = [...sim.state.position];
  let maxV = 0;
  let maxDy = 0;
  let settled = sim.state.position[1];
  run(sim, c, 1.0);
  settled = sim.state.position[1];
  run(sim, c, 5.0, (s) => {
    maxV = Math.max(maxV, groundSpeed(s.state));
    maxDy = Math.max(maxDy, Math.abs(s.state.position[1] - settled));
  });
  const drift = Math.hypot(sim.state.position[0] - p0[0], sim.state.position[2] - p0[2]);
  const ok = maxV < 0.01 && drift < 0.005 && finite(sim.state);
  return [
    {
      id: '1',
      test: 'Parked 6 s, no input',
      value: `max speed ${f(maxV, 4)} m/s, drift ${f(drift * 1000, 2)} mm, bounce ${f(maxDy * 1000, 2)} mm, rpm ${f(sim.state.engine.rpm, 0)}, gear ${sim.state.gear}`,
      target: 'speed < 0.01 m/s, drift < 5 mm',
      pass: ok,
    },
  ];
}

// ---- 2/3/14. acceleration ---------------------------------------------------
export interface AccelResult {
  t100: number;
  t160: number;
  t400: number;
  shifts: number;
  maxSlip: number;
  drift: number;
  limiterTime: number;
  log: string;
}
export function accelRun(make: MakeSim, grip: number, mode: 'auto' | 'manual', shiftBelowLimiter = 100, seconds = 45): AccelResult {
  const sim = fresh(make, grip);
  const shiftRpm = sim.info.limiterRpm - shiftBelowLimiter;
  const c = controls();
  run(sim, c, 0.5);
  if (mode === 'manual') sim.setAssists({ autoShift: false });
  c.throttle = 1;
  let t100 = NaN;
  let t160 = NaN;
  let t400 = NaN;
  let shifts = 0;
  let lastGear = sim.state.gear;
  let maxSlip = 0;
  let limiterTime = 0;
  const z0 = sim.state.position[2];
  const t0 = sim.state.time;
  const gears: string[] = [];
  const n = Math.round(seconds / DT);
  let cooldown = 0;
  for (let i = 0; i < n; i++) {
    c.shiftUp = false;
    if (mode === 'manual') {
      if (cooldown > 0) cooldown--;
      const st = sim.state;
      if (!st.shifting && cooldown === 0) {
        if (st.gear < 1) {
          c.shiftUp = true;
          cooldown = 20;
        } else if (st.engine.rpm >= shiftRpm && st.gear < sim.info.gearRatios.length) {
          c.shiftUp = true;
          cooldown = 20;
        }
      }
    }
    sim.step(c);
    const st = sim.state;
    const t = st.time - t0;
    const v = st.speed;
    if (st.gear !== lastGear) {
      if (st.gear > lastGear && lastGear >= 1) shifts++;
      gears.push(`${lastGear}>${st.gear}@${f(v / KMH, 0)}km/h/${f(t, 2)}s`);
      lastGear = st.gear;
    }
    if (st.engine.limiter) limiterTime += DT;
    maxSlip = Math.max(maxSlip, st.wheels[2].slipRatio, st.wheels[3].slipRatio);
    if (Number.isNaN(t100) && v >= 100 * KMH) t100 = t;
    if (Number.isNaN(t160) && v >= 160 * KMH) t160 = t;
    if (Number.isNaN(t400) && z0 - st.position[2] >= 400) t400 = t;
    if (!Number.isNaN(t160) && !Number.isNaN(t400)) break;
  }
  return { t100, t160, t400, shifts, maxSlip, drift: Math.abs(sim.state.position[0]), limiterTime, log: gears.join(' ') };
}

export function testAccel(make: MakeSim): Row[] {
  const dry = accelRun(make, 1, 'auto');
  const damp = accelRun(make, DAMP, 'auto');
  const man = accelRun(make, 1, 'manual');
  const gain = dry.t160 - man.t160;
  return [
    { id: '2a', test: '0-100 km/h dry, automatic', value: `${f(dry.t100)} s`, target: '8.3-9.4 s', pass: inRange(dry.t100, 8.3, 9.4), note: `${dry.log}; max rear slip ${f(dry.maxSlip)}; sideways ${f(dry.drift)} m` },
    { id: '2b', test: '0-100 km/h damp, automatic', value: `${f(damp.t100)} s`, target: '8.8-10.2 s', pass: inRange(damp.t100, 8.8, 10.2), note: `max rear slip ${f(damp.maxSlip)}; sideways ${f(damp.drift)} m` },
    { id: '3', test: '0-400 m dry', value: `${f(dry.t400)} s`, target: '16.2-17.2 s', pass: inRange(dry.t400, 16.2, 17.2) },
    { id: '14', test: '0-160 km/h dry: by hand 100 rpm under the limiter vs automatic', value: `hand ${f(man.t160)} s, auto ${f(dry.t160)} s, hand ahead by ${f(gain)} s`, target: 'within 0.15 s (no straight-line gain)', pass: Math.abs(gain) <= 0.15, note: `auto: ${dry.log} | hand: ${man.log}; time on limiter auto ${f(dry.limiterTime)} s, hand ${f(man.limiterTime)} s` },
  ];
}

// ---- 4. top speed -----------------------------------------------------------
export function testTopSpeed(make: MakeSim): Row[] {
  const sim = fresh(make, 1, 48);
  const c = controls();
  c.throttle = 1;
  let vmax = 0;
  run(sim, c, 80, (s) => {
    vmax = Math.max(vmax, s.state.speed);
  });
  const kmh = vmax / KMH;
  return [{ id: '4', test: 'Top speed', value: `${f(kmh, 1)} km/h in gear ${sim.state.gear} at ${f(sim.state.engine.rpm, 0)} rpm`, target: '198-210 km/h', pass: inRange(kmh, 198, 210) }];
}

// ---- 5/7. braking -----------------------------------------------------------
export interface BrakeResult {
  dist: number;
  time: number;
  side: number;
  yaw: number;
  meanG: number;
  pitchDeg: number;
  locked: number;
}
export function brakeRun(make: MakeSim, grip: number, abs: boolean): BrakeResult {
  const sim = fresh(make, grip, 30);
  sim.setAssists({ abs });
  const c = controls();
  c.throttle = 1;
  run(sim, c, 6, (s) => (s.state.speed >= 29.2 ? false : undefined));
  c.throttle = 0;
  c.brake = 1;
  let started = false;
  let x0 = 0;
  let z0 = 0;
  let h0 = 0;
  let t0 = 0;
  let side = 0;
  let yaw = 0;
  let pitchSum = 0;
  let pitchN = 0;
  let locked = 0;
  let steps = 0;
  run(sim, c, 20, (s) => {
    const st = s.state;
    if (!started && st.speed <= 100 * KMH) {
      started = true;
      x0 = st.position[0];
      z0 = st.position[2];
      h0 = heading(st);
      t0 = st.time;
    }
    if (started) {
      side = Math.max(side, Math.abs(st.position[0] - x0));
      yaw = Math.max(yaw, Math.abs(wrap(heading(st) - h0)));
      if (st.speed > 12 && st.speed < 24) {
        pitchSum += pitch(st);
        pitchN++;
      }
      steps++;
      for (const w of st.wheels) if (st.speed > 3 && w.angularVelocity * s.info.wheelRadius < 0.15 * st.speed) locked++;
      if (st.speed < 0.15) return false;
    }
    return undefined;
  });
  const dist = Math.hypot(sim.state.position[0] - x0, sim.state.position[2] - z0);
  const time = sim.state.time - t0;
  const v0 = 100 * KMH;
  return { dist, time, side, yaw: yaw / DEG, meanG: (v0 * v0) / (2 * dist) / G, pitchDeg: pitchN ? pitchSum / pitchN / DEG : NaN, locked: steps ? locked / (steps * 4) : 0 };
}

export function testBraking(make: MakeSim): Row[] {
  const dry = brakeRun(make, 1, true);
  const damp = brakeRun(make, DAMP, true);
  const dampNoAbs = brakeRun(make, DAMP, false);
  const pitchPerG = Math.abs(dry.pitchDeg) / dry.meanG;
  return [
    { id: '5a', test: '100-0 km/h dry, ABS', value: `${f(dry.dist, 1)} m (${f(dry.meanG)} g mean), sideways ${f(dry.side)} m, yaw ${f(dry.yaw, 1)} deg`, target: '39-44 m, sideways < 0.3 m', pass: inRange(dry.dist, 39, 44) && dry.side < 0.3 },
    { id: '5b', test: '100-0 km/h damp, ABS', value: `${f(damp.dist, 1)} m (${f(damp.meanG)} g mean), sideways ${f(damp.side)} m, yaw ${f(damp.yaw, 1)} deg`, target: '50-57 m, sideways < 0.3 m', pass: inRange(damp.dist, 50, 57) && damp.side < 0.3 },
    { id: '5c', test: '100-0 km/h damp, ABS off', value: `${f(dampNoAbs.dist, 1)} m, wheels locked ${f(dampNoAbs.locked * 100, 0)} % of the time, sideways ${f(dampNoAbs.side)} m, yaw ${f(dampNoAbs.yaw, 1)} deg`, target: '15-25 % longer than with ABS, no spin', pass: inRange(dampNoAbs.dist / damp.dist, 1.1, 1.3) && dampNoAbs.yaw < 25 },
    { id: '7b', test: 'Pitch under braking', value: `${f(pitchPerG)} deg per g (nose ${dry.pitchDeg < 0 ? 'down' : 'up'})`, target: '1.5-2.2 deg at 1 g', pass: inRange(pitchPerG, 1.5, 2.2) },
  ];
}

// ---- circle driver (analogue), used for steady-state tests --------------------
interface CircleState {
  integ: number;
  prevE: number;
  cx: number;
  cz: number;
  R: number;
}
function circleInit(R: number, steer0 = (2.6 / R / 0.576) * 1.5): CircleState {
  return { integ: steer0, prevE: 0, cx: R, cz: 0, R };
}
/** Fills c.steer for a right-hand circle of radius R centred at (R, 0). Returns the radius error. */
function circleSteer(sim: VehicleSim, cs: CircleState, c: Controls): number {
  const st = sim.state;
  const r = Math.hypot(st.position[0] - cs.cx, st.position[2] - cs.cz);
  const e = r - cs.R;
  const de = (e - cs.prevE) / DT;
  cs.prevE = e;
  // The same steering angle bends the path harder at speed: gains fall with speed squared.
  const k = clamp((14 / Math.max(5, groundSpeed(st))) ** 2, 0.03, 1.2);
  cs.integ = clamp(cs.integ + e * DT * 0.06 * k, -1, 1);
  c.steer = clamp(cs.integ + (0.09 * e + 0.2 * de) * k, -1, 1);
  return e;
}

export interface CircleLimit {
  latG: number;
  v: number;
  front: number;
  rear: number;
  rollPerG: number;
  steer: number;
  end: string;
}
export function circleLimit(make: MakeSim, grip: number, R: number): CircleLimit {
  const v0 = Math.sqrt(0.45 * grip * G * R);
  const sim = fresh(make, grip, v0);
  const c = controls(true);
  const cs = circleInit(R);
  const win = Math.round(1 / DT);
  const buf = new Float64Array(win);
  let bi = 0;
  let sum = 0;
  let filled = 0;
  const best: CircleLimit = { latG: 0, v: 0, front: 0, rear: 0, rollPerG: 0, steer: 0, end: 'time' };
  let satTime = 0;
  const n = Math.round(160 / DT);
  for (let i = 0; i < n; i++) {
    const t = i * DT;
    const vt = v0 + 0.22 * Math.max(0, t - 3);
    const st0 = sim.state;
    c.throttle = clamp(0.3 + 0.5 * (vt - st0.speed), 0, 1);
    const e = circleSteer(sim, cs, c);
    sim.step(c);
    const st = sim.state;
    const lat = (groundSpeed(st) * Math.abs(yawRateRight(st))) / G;
    sum += lat - buf[bi];
    buf[bi] = lat;
    bi = (bi + 1) % win;
    filled = Math.min(win, filled + 1);
    const avg = sum / filled;
    if (t > 4 && Math.abs(e) < 1.0 && filled === win && avg > best.latG) {
      best.latG = avg;
      best.v = st.speed;
      best.front = (Math.abs(st.wheels[0].slipAngle) + Math.abs(st.wheels[1].slipAngle)) / 2 / DEG;
      best.rear = (Math.abs(st.wheels[2].slipAngle) + Math.abs(st.wheels[3].slipAngle)) / 2 / DEG;
      best.rollPerG = Math.abs(roll(st)) / DEG / avg;
      best.steer = c.steer;
    }
    satTime = Math.abs(c.steer) >= 0.999 ? satTime + DT : 0;
    if (e > 4) {
      best.end = 'ran wide (front gave up)';
      break;
    }
    if (Math.abs(bodySlip(st)) > 25 * DEG) {
      best.end = 'spun (rear gave up)';
      break;
    }
    if (!finite(st)) {
      best.end = 'NaN';
      break;
    }
  }
  return best;
}

export function testCornering(make: MakeSim): { rows: Row[]; dampLimitG: number } {
  const dry = circleLimit(make, 1, 40);
  const damp = circleLimit(make, DAMP, 40);
  const bal = damp.front - damp.rear;
  return {
    dampLimitG: damp.latG,
    rows: [
      { id: '6a', test: 'Steady cornering, 40 m radius, dry', value: `${f(dry.latG)} g at ${f(dry.v / KMH, 0)} km/h; slip front ${f(dry.front, 1)} deg, rear ${f(dry.rear, 1)} deg; ${dry.end}`, target: '0.88-0.95 g', pass: inRange(dry.latG, 0.88, 0.95) },
      { id: '6b', test: 'Steady cornering, 40 m radius, damp', value: `${f(damp.latG)} g at ${f(damp.v / KMH, 0)} km/h; slip front ${f(damp.front, 1)} deg, rear ${f(damp.rear, 1)} deg; ${damp.end}`, target: '0.68-0.74 g', pass: inRange(damp.latG, 0.68, 0.74) },
      { id: '6c', test: 'Balance at the limit, damp', value: `front slip minus rear slip ${f(bal, 1)} deg; ${damp.end}`, target: 'front 1-3 deg above rear, runs wide rather than spins', pass: inRange(bal, 1, 3) && damp.end.startsWith('ran wide') },
      { id: '7a', test: 'Roll', value: `${f(dry.rollPerG)} deg per g`, target: '3.5-4.5 deg per g', pass: inRange(dry.rollPerG, 3.5, 4.5) },
    ],
  };
}

// ---- 8. keyboard step ---------------------------------------------------------
export interface StepResult {
  t90: number;
  peakG: number;
  overshoot: number;
  betaMax: number;
  settle: number;
  spin: boolean;
  steerPeak: number;
}
export function keyStep(make: MakeSim, kmh: number, limitG: number, grip = DAMP, flatOut = true): StepResult {
  const v = kmh * KMH;
  const sim = fresh(make, grip, v);
  const c = controls();
  let stepping = false;
  const hold = (s: VehicleSim) => {
    // flatOut: the throttle key stays down whenever the car is under its speed, as a beginner drives.
    // Otherwise the throttle is closed for the manoeuvre.
    c.throttle = s.state.speed < v && (flatOut || !stepping) ? 1 : 0;
  };
  for (let i = 0; i < Math.round(3 / DT); i++) {
    hold(sim);
    sim.step(c);
  }
  c.steer = 1;
  stepping = true;
  let t90 = NaN;
  let peakG = 0;
  let peakYaw = 0;
  let endYaw = 0;
  let endN = 0;
  let betaMax = 0;
  let steerPeak = 0;
  const nHold = Math.round(1 / DT);
  let lat3 = 0;
  for (let i = 0; i < nHold; i++) {
    hold(sim);
    sim.step(c);
    const st = sim.state;
    const lat = st.localAcceleration[0] / G;
    lat3 = lat3 * 0.8 + lat * 0.2;
    peakG = Math.max(peakG, lat3);
    if (Number.isNaN(t90) && lat3 >= 0.9 * limitG) t90 = (i + 1) * DT;
    peakYaw = Math.max(peakYaw, yawRateRight(st));
    if (i >= nHold - Math.round(0.25 / DT)) {
      endYaw += yawRateRight(st);
      endN++;
    }
    betaMax = Math.max(betaMax, Math.abs(bodySlip(st)));
    steerPeak = Math.max(steerPeak, Math.abs(st.steerInput));
  }
  endYaw /= endN;
  c.steer = 0;
  let settle = NaN;
  let quiet = 0;
  const nAfter = Math.round(5 / DT);
  for (let i = 0; i < nAfter; i++) {
    hold(sim);
    sim.step(c);
    const st = sim.state;
    betaMax = Math.max(betaMax, Math.abs(bodySlip(st)));
    if (Math.abs(yawRateRight(st)) < 2 * DEG) {
      quiet += DT;
      if (quiet >= 0.3 && Number.isNaN(settle)) settle = (i + 1) * DT - 0.3;
    } else {
      quiet = 0;
      settle = NaN;
    }
  }
  return { t90, peakG, overshoot: endYaw > 1e-6 ? (peakYaw - endYaw) / endYaw : NaN, betaMax: betaMax / DEG, settle, spin: betaMax > 45 * DEG, steerPeak };
}

export function testKeyStep(make: MakeSim, limitG: number): Row[] {
  const rows: Row[] = [];
  for (const kmh of [80, 120, 160]) {
    for (const flat of [true, false]) {
      const r = keyStep(make, kmh, limitG, DAMP, flat);
      const ok = r.t90 <= 0.55 && r.overshoot < 0.25 && r.betaMax < 8 && r.settle <= 1.2 && !r.spin;
      rows.push({
        id: `8@${kmh}${flat ? '' : 'c'}`,
        test: `Keyboard step at ${kmh} km/h, damp, steer key held 1.0 s, ${flat ? 'throttle key holding speed' : 'throttle closed'}`,
        value: `90 % of limit after ${f(r.t90)} s (peak ${f(r.peakG)} g of ${f(limitG)} g); yaw overshoot ${f(r.overshoot * 100, 0)} %; body slip max ${f(r.betaMax, 1)} deg; straight ${f(r.settle)} s after release${r.spin ? '; SPUN' : ''}`,
        target: '<= 0.55 s; < 25 %; < 8 deg; <= 1.2 s',
        pass: ok,
      });
    }
  }
  return rows;
}

// ---- steady circle then a disturbance (10, 11) ---------------------------------
function settleCircle(sim: VehicleSim, R: number, v: number, gear: number, c: Controls): { steer: number; throttle: number; ok: boolean; e: number } {
  sim.setAssists({ autoShift: false });
  const cs = circleInit(R);
  let steerAvg = 0;
  let thrAvg = 0;
  let n = 0;
  let e = 0;
  let integ = 0.3;
  const total = Math.round(9 / DT);
  for (let i = 0; i < total; i++) {
    const st = sim.state;
    if (i % 90 === 0 && st.gear !== gear && !st.shifting) {
      c.shiftUp = st.gear < gear;
      c.shiftDown = st.gear > gear;
    } else {
      c.shiftUp = false;
      c.shiftDown = false;
    }
    integ = clamp(integ + (v - st.speed) * DT * 0.25, 0, 1);
    c.throttle = clamp(integ + 0.5 * (v - st.speed), 0, 1);
    e = circleSteer(sim, cs, c);
    sim.step(c);
    if (i >= total - Math.round(0.6 / DT)) {
      steerAvg += c.steer;
      thrAvg += c.throttle;
      n++;
    }
  }
  c.shiftUp = false;
  c.shiftDown = false;
  return { steer: steerAvg / n, throttle: thrAvg / n, ok: sim.state.gear === gear && Math.abs(e) < 1.5 && Math.abs(sim.state.speed - v) < 1.5, e };
}

export function testLiftOff(make: MakeSim, limitG: number): Row[] {
  // third gear near 4,500 rpm; radius chosen so lateral = 90 % of the limit
  const probe = fresh(make, DAMP);
  const info = probe.info;
  const v = ((4500 / (info.gearRatios[2] * info.finalDrive)) * 2 * Math.PI * info.wheelRadius) / 60;
  const R = (v * v) / (0.9 * limitG * G);
  const sim = fresh(make, DAMP, v);
  const c = controls(true);
  const ss = settleCircle(sim, R, v, 3, c);
  c.steer = ss.steer;
  let yaw0 = 0;
  let beta0 = 0;
  let n0 = 0;
  c.throttle = ss.throttle;
  run(sim, c, 0.5, (s) => {
    yaw0 += yawRateRight(s.state);
    beta0 += bodySlip(s.state);
    n0++;
  });
  yaw0 /= n0;
  beta0 /= n0;
  // Curvature, not yaw rate: the car slows down when the throttle closes.
  const curv0 = yaw0 / sim.state.speed;
  c.throttle = 0;
  let peakCurv = curv0;
  let peakBeta = Math.abs(beta0);
  let spin = false;
  run(sim, c, 0.6, (s) => {
    const st = s.state;
    peakCurv = Math.max(peakCurv, yawRateRight(st) / Math.max(1, groundSpeed(st)));
    peakBeta = Math.max(peakBeta, Math.abs(bodySlip(st)));
  });
  const rise06 = (peakCurv - curv0) / curv0;
  const beta06 = (peakBeta - Math.abs(beta0)) / DEG;
  run(sim, c, 1.2, (s) => {
    peakBeta = Math.max(peakBeta, Math.abs(bodySlip(s.state)));
    if (Math.abs(bodySlip(s.state)) > 45 * DEG) spin = true;
  });
  c.throttle = ss.throttle;
  let betaEnd = 0;
  run(sim, c, 2.0, (s) => {
    betaEnd = Math.abs(bodySlip(s.state));
    if (betaEnd > 45 * DEG) spin = true;
  });
  const ok = ss.ok && inRange(rise06, 0.1, 0.25) && !spin && betaEnd < Math.abs(beta0) + 3 * DEG;
  return [
    {
      id: '10',
      test: `Lift-off mid-corner, damp, 3rd gear, ${f(v / KMH, 0)} km/h on ${f(R, 0)} m radius`,
      value: `turn tightens ${f(rise06 * 100, 0)} % within 0.6 s; body slip grows ${f(beta06, 1)} deg (max ${f(peakBeta / DEG, 1)} deg); ${spin ? 'SPUN' : 'no spin'}; body slip ${f(betaEnd / DEG, 1)} deg 2 s after throttle returns${ss.ok ? '' : `; SETUP NOT STEADY (gear ${sim.state.gear}, radius error ${f(ss.e, 1)} m)`}`,
      target: 'tightens 10-25 %; no spin; recovers (slip change is information only)',
      pass: ok,
      note: `steady state before the lift: steer ${f(ss.steer)}, throttle ${f(ss.throttle)}, body slip ${f(beta0 / DEG, 1)} deg`,
      data: { rise: rise06, betaGrow: beta06, spin: spin ? 1 : 0, steady: ss.ok ? 1 : 0 },
    },
  ];
}

export function testPowerOn(make: MakeSim): Row[] {
  const v = 45 * KMH;
  const R = (v * v) / (0.55 * G);
  const out: Row[] = [];
  const res: number[] = [];
  for (const tc of [false, true]) {
    const sim = fresh(make, DAMP, v);
    const c = controls(true);
    const ss = settleCircle(sim, R, v, 2, c);
    sim.setAssists({ tractionControl: tc });
    c.steer = ss.steer;
    c.throttle = 1;
    let betaMax = 0;
    let slipMax = 0;
    run(sim, c, 1.5, (s) => {
      betaMax = Math.max(betaMax, Math.abs(bodySlip(s.state)));
      slipMax = Math.max(slipMax, s.state.wheels[2].slipRatio, s.state.wheels[3].slipRatio);
    });
    res.push(betaMax / DEG);
    out.push({
      id: tc ? '11b' : '11a',
      test: `Full throttle in 2nd from 45 km/h while cornering, damp, traction control ${tc ? 'on' : 'off'}`,
      value: `body slip reaches ${f(betaMax / DEG, 1)} deg in 1.5 s; rear slip ratio max ${f(slipMax)}${ss.ok ? '' : '; SETUP NOT STEADY'}`,
      target: tc ? '< 7 deg' : '> 10 deg',
      pass: ss.ok && (tc ? betaMax < 7 * DEG : betaMax > 10 * DEG),
      data: { beta: betaMax / DEG, steady: ss.ok ? 1 : 0 },
    });
  }
  return out;
}

// ---- 12. handbrake ---------------------------------------------------------------
export function testHandbrake(make: MakeSim): Row[] {
  const v = 50 * KMH;
  const sim = fresh(make, DAMP, v);
  const c = controls();
  for (let i = 0; i < Math.round(2 / DT); i++) {
    c.throttle = sim.state.speed < v ? 1 : 0;
    sim.step(c);
  }
  const h0 = heading(sim.state);
  const v0 = groundSpeed(sim.state);
  c.steer = 1;
  c.throttle = 0;
  c.handbrake = 1;
  let rearLock = 0;
  let n = 0;
  run(sim, c, 0.6, (s) => {
    const st = s.state;
    n++;
    if (Math.abs(st.wheels[2].angularVelocity) * s.info.wheelRadius < 0.2 * groundSpeed(st)) rearLock++;
  });
  c.handbrake = 0;
  c.throttle = 1;
  let rot12 = NaN;
  let v12 = NaN;
  let driveBack = NaN;
  let rotMax = 0;
  const nAfter = Math.round(2.5 / DT);
  for (let i = 0; i < nAfter; i++) {
    sim.step(c);
    const st = sim.state;
    const t = 0.6 + (i + 1) * DT;
    const rotNow = Math.abs(wrap(heading(st) - h0)) / DEG;
    rotMax = Math.max(rotMax, rotNow);
    if (Number.isNaN(rot12) && t >= 1.2) {
      rot12 = rotMax;
      v12 = groundSpeed(st);
    }
    if (Number.isNaN(driveBack) && st.clutch > 0.9 && st.wheels[2].fx + st.wheels[3].fx > 300) driveBack = t - 0.6;
  }
  const loss = 1 - v12 / v0;
  const ok = rot12 >= 70 && loss < 0.45 && driveBack <= 0.5;
  return [
    {
      id: '12',
      test: 'Handbrake 0.6 s with full steer at 50 km/h, damp',
      value: `rotated ${f(rot12, 0)} deg by 1.2 s (max ${f(rotMax, 0)}); speed lost ${f(loss * 100, 0)} %; rear locked ${f((rearLock / n) * 100, 0)} % of the pull; drive back ${f(driveBack)} s after release; engine ${f(sim.state.engine.rpm, 0)} rpm, ${sim.state.engine.running ? 'running' : 'STALLED'}`,
      target: '>= 70 deg; < 45 % speed lost; drive back <= 0.5 s',
      pass: ok,
      data: { rot: rot12, loss, driveBack },
    },
  ];
}

// ---- 13. corner runs with scripted pedals: trail braking, handbrake hairpin --------
export interface CornerPlan {
  /** Path distance where the brake goes down and where it comes up. */
  brakeOn: number;
  brakeOff: number;
  /** Optional handbrake pull: path distance and duration. */
  hbAt?: number;
  hbFor?: number;
  /**
   * Seconds from the pull for which the steer key is simply held into the bend (right), as a person does it.
   * Without it the script answers the swing with opposite taps and undoes its own pivot.
   */
  hbHold?: number;
  /** Path distance from which the throttle is held flat. */
  throttleFrom: number;
  /** Speed to hold with the throttle key between brake release and throttleFrom. */
  holdSpeed: number;
}
export interface CornerRun {
  time: number;
  valid: boolean;
  why: string;
  overlap: number;
  minSpeed: number;
  maxOff: number;
  betaMax: number;
}
export function cornerRun(make: MakeSim, path: Path, plan: CornerPlan, entryKmh: number, timeFrom: number, timeTo: number, halfWidth: number, grip = DAMP, tapPeriod = 4): CornerRun {
  const v0 = entryKmh * KMH;
  const sim = fresh(make, grip, v0);
  const c = controls();
  const cur = new PathCursor(path);
  const tap = new KeyTapper(tapPeriod);
  const ds = path.length / path.x.length;
  let t0 = NaN;
  let t1 = NaN;
  let overlap = 0;
  let minSpeed = Infinity;
  let maxOff = 0;
  let betaMax = 0;
  let why = '';
  const n = Math.round(40 / DT);
  let hbLeft = 0;
  let hbDone = false;
  let holding = 0;
  for (let i = 0; i < n; i++) {
    const st = sim.state;
    const idx = cur.locate(st.position[0], st.position[2]);
    const sNow = idx * ds;
    const v = groundSpeed(st);
    // steering: chase a point ahead, compare wanted curvature with actual
    const Ld = clamp(2.5 + 0.3 * v, 4, 28);
    const j = cur.ahead(idx, Ld);
    const dx = path.x[j] - st.position[0];
    const dz = path.z[j] - st.position[2];
    const aLeft = wrap(Math.atan2(-dx, -dz) - heading(st));
    const kWant = (2 * Math.sin(-aLeft)) / Math.max(1, Math.hypot(dx, dz));
    const kNow = yawRateRight(st) / Math.max(2, v);
    const kScale = (0.5 * grip * G) / Math.max(16, v * v);
    c.steer = tap.next((kWant - kNow) / kScale);
    // pedals
    const braking = sNow >= plan.brakeOn && sNow < plan.brakeOff;
    c.brake = braking ? 1 : 0;
    if (plan.hbAt !== undefined && !hbDone && sNow >= plan.hbAt) {
      hbLeft = Math.round((plan.hbFor ?? 0.4) / DT);
      hbDone = true;
      holding = Math.round((plan.hbHold ?? 0) / DT);
    }
    if (holding > 0) {
      holding--;
      c.steer = 1;
    }
    c.handbrake = hbLeft > 0 ? 1 : 0;
    if (hbLeft > 0) hbLeft--;
    if (braking || c.handbrake) c.throttle = 0;
    else if (sNow >= plan.throttleFrom) c.throttle = 1;
    else if (sNow < plan.brakeOn) c.throttle = v < v0 ? 1 : 0;
    else c.throttle = v < plan.holdSpeed ? 1 : 0;
    sim.step(c);
    const s2 = sim.state;
    if (s2.brake > 0.05 && Math.abs(s2.steerInput) > 0.15) overlap += DT;
    if (Number.isNaN(t0) && sNow >= timeFrom) t0 = s2.time;
    if (!Number.isNaN(t0)) {
      minSpeed = Math.min(minSpeed, groundSpeed(s2));
      const off = Math.abs(cur.lateral(idx, s2.position[0], s2.position[2]));
      maxOff = Math.max(maxOff, off);
      betaMax = Math.max(betaMax, Math.abs(bodySlip(s2)));
      if (off > halfWidth) {
        why = `left the road at ${f(sNow, 0)} m (${f(off, 1)} m off line)`;
        break;
      }
    }
    if (sNow >= timeTo) {
      t1 = s2.time;
      break;
    }
    if (!finite(s2)) {
      why = 'NaN';
      break;
    }
  }
  const done = !Number.isNaN(t1);
  if (!done && !why) why = 'did not finish in 40 s';
  return { time: done ? t1 - t0 : Infinity, valid: done, why, overlap, minSpeed, maxOff, betaMax: betaMax / DEG };
}

export interface SweepBest {
  time: number;
  plan: CornerPlan | null;
  run: CornerRun | null;
  tried: number;
  valid: number;
}
function better(best: SweepBest, plan: CornerPlan, r: CornerRun): void {
  best.tried++;
  if (!r.valid) return;
  best.valid++;
  if (r.time < best.time) {
    best.time = r.time;
    best.plan = plan;
    best.run = r;
  }
}

export function testTrailBraking(make: MakeSim, limitG: number): Row[] {
  const lead = 220;
  const R = 30;
  const path = cornerPath(lead, R, 90, 140);
  const arcLen = (R * Math.PI) / 2;
  const timeFrom = lead - 80;
  const timeTo = lead + arcLen + 60;
  const hold = Math.sqrt(0.92 * limitG * G * R);
  const half = 2.7;
  const noTrail: SweepBest = { time: Infinity, plan: null, run: null, tried: 0, valid: 0 };
  const trail: SweepBest = { time: Infinity, plan: null, run: null, tried: 0, valid: 0 };
  for (let on = lead - 70; on <= lead - 6; on += 2) {
    for (let off = on + 6; off <= lead + 24; off += 2) {
      for (const thr of [lead + arcLen * 0.45, lead + arcLen * 0.65]) {
        const plan: CornerPlan = { brakeOn: on, brakeOff: off, throttleFrom: thr, holdSpeed: hold };
        const r = cornerRun(make, path, plan, 110, timeFrom, timeTo, half);
        better(trail, plan, r);
        if (r.overlap <= 0.03) better(noTrail, plan, r);
      }
    }
  }
  const gain = noTrail.time - trail.time;
  const d = (b: SweepBest) => (b.plan && b.run ? `${f(b.time, 3)} s (brake ${f(lead - b.plan.brakeOn, 0)} m before the bend, release ${f(b.plan.brakeOff - lead, 0)} m ${b.plan.brakeOff >= lead ? 'after' : 'before'} its start, overlap ${f(b.run.overlap)} s, slowest ${f(b.run.minSpeed / KMH, 0)} km/h, body slip max ${f(b.run.betaMax, 1)} deg)` : 'no valid run');
  return [
    {
      id: '13',
      test: 'Trail braking: 110 km/h into a 30 m radius 90 deg bend, damp, best of a sweep',
      value: `brake released before steering: ${d(noTrail)}; brake overlapping steering: ${d(trail)}; gain ${f(gain, 3)} s`,
      target: 'gain 0.10-0.35 s',
      pass: inRange(gain, 0.1, 0.35),
      note: `${trail.valid}/${trail.tried} runs stayed on a ${f(half * 2, 1)} m wide lane`,
    },
  ];
}

export interface EntryCase {
  id: string;
  label: string;
  radius: number;
  angle: number;
  entryKmh: number;
  lead: number;
  /** Earliest brake point, metres before the bend. */
  brakeFar: number;
  step: number;
}
export const ENTRY_CASES: EntryCase[] = [
  { id: '13a', label: '20 m radius hairpin from 100 km/h', radius: 20, angle: 180, entryKmh: 100, lead: 220, brakeFar: 78, step: 2 },
  { id: '13b', label: '30 m radius 90 deg bend from 110 km/h', radius: 30, angle: 90, entryKmh: 110, lead: 220, brakeFar: 74, step: 2 },
];

export function testRotatedEntry(make: MakeSim, limitG: number, ec: EntryCase): Row[] {
  const { lead, radius: R } = ec;
  const path = cornerPath(lead, R, ec.angle, 140);
  const arcLen = R * ec.angle * DEG;
  const timeFrom = lead - 85;
  const timeTo = lead + arcLen + 60;
  const hold = Math.sqrt(0.92 * limitG * G * R);
  const half = 2.7;
  const tidy: SweepBest = { time: Infinity, plan: null, run: null, tried: 0, valid: 0 };
  const rotated: SweepBest = { time: Infinity, plan: null, run: null, tried: 0, valid: 0 };
  // Every overlapping run, to see what a botched one costs.
  const overlapRuns: { time: number; valid: boolean; on: number }[] = [];
  for (let on = lead - ec.brakeFar; on <= lead - 4; on += ec.step) {
    for (let off = on + 6; off <= lead + Math.min(40, arcLen * 0.6); off += ec.step) {
      for (const thr of [lead + arcLen * 0.4, lead + arcLen * 0.6]) {
        const plan: CornerPlan = { brakeOn: on, brakeOff: off, throttleFrom: thr, holdSpeed: hold };
        const r = cornerRun(make, path, plan, ec.entryKmh, timeFrom, timeTo, half);
        if (r.overlap <= 0.03) better(tidy, plan, r);
        else {
          better(rotated, plan, r);
          overlapRuns.push({ time: r.time, valid: r.valid, on });
        }
      }
    }
  }
  const gain = tidy.time - rotated.time;
  // Botched = braking later than the best rotated run did.
  const late = rotated.plan ? overlapRuns.filter((r) => r.on > rotated.plan!.brakeOn + 3) : [];
  const lateOff = late.filter((r) => !r.valid).length;
  const lateSlow = late.filter((r) => r.valid && r.time > tidy.time).length;
  const lateFast = late.filter((r) => r.valid && r.time <= tidy.time).length;
  const d = (b: SweepBest) => (b.plan && b.run ? `${f(b.time, 3)} s (brake ${f(lead - b.plan.brakeOn, 0)} m before the bend, release ${f(Math.abs(b.plan.brakeOff - lead), 0)} m ${b.plan.brakeOff >= lead ? 'into it' : 'before it'}, overlap ${f(b.run.overlap)} s, slowest ${f(b.run.minSpeed / KMH, 0)} km/h, body slip max ${f(b.run.betaMax, 1)} deg)` : `no valid run of ${b.tried}`);
  return [
    {
      id: ec.id,
      test: `Rotated entry vs tidy entry: ${ec.label}, damp, best of a sweep`,
      value: `tidy (brake off before steering): ${d(tidy)}; rotated (brake overlapping steering): ${d(rotated)}; rotated is ${f(gain, 3)} s faster`,
      target: 'rotated faster by 0.10-0.40 s',
      pass: inRange(gain, 0.1, 0.4),
      data: { gain, tidy: tidy.time, rotated: rotated.time, lateOff, lateSlow, lateFast },
      note: `braking later than the best rotated run (${late.length} runs): ${lateOff} left the ${f(half * 2, 1)} m lane, ${lateSlow} finished slower than the tidy best, ${lateFast} still beat it. Valid: tidy ${tidy.valid}/${tidy.tried}, rotated ${rotated.valid}/${rotated.tried}`,
    },
  ];
}

// ---- 17. flick --------------------------------------------------------------------
export function testFlick(make: MakeSim): Row[] {
  const v = 80 * KMH;
  const peak = (flick: boolean): { yaw: number; beta: number; spin: boolean } => {
    const sim = fresh(make, DAMP, v);
    const c = controls();
    for (let i = 0; i < Math.round(2 / DT); i++) {
      c.throttle = sim.state.speed < v ? 1 : 0;
      sim.step(c);
    }
    c.throttle = 0;
    if (flick) {
      c.steer = -1;
      run(sim, c, 0.25);
    }
    c.steer = 1;
    let yaw = 0;
    let beta = 0;
    run(sim, c, 1.0, (s) => {
      yaw = Math.max(yaw, yawRateRight(s.state));
      beta = Math.max(beta, Math.abs(bodySlip(s.state)));
    });
    c.steer = 0;
    let spin = false;
    run(sim, c, 2.5, (s) => {
      beta = Math.max(beta, Math.abs(bodySlip(s.state)));
      if (Math.abs(bodySlip(s.state)) > 45 * DEG) spin = true;
    });
    return { yaw, beta, spin };
  };
  const plain = peak(false);
  const fl = peak(true);
  const ratio = fl.yaw / plain.yaw;
  return [
    {
      id: '17',
      test: 'Flick at 80 km/h, damp: 0.25 s steer the wrong way, then turn in (throttle closed)',
      value: `peak yaw rate plain ${f(plain.yaw / DEG, 1)} deg/s, with flick ${f(fl.yaw / DEG, 1)} deg/s (${f((ratio - 1) * 100, 0)} % more); body slip max plain ${f(plain.beta / DEG, 1)} deg, flick ${f(fl.beta / DEG, 1)} deg${fl.spin ? '; flick SPUN after release' : ''}`,
      target: 'at least 15 % more, catchable',
      pass: ratio >= 1.15 && !fl.spin,
      data: { ratio, spin: fl.spin ? 1 : 0, beta: fl.beta / DEG },
    },
  ];
}

// ---- 18. nothing pays on a straight -------------------------------------------------
export function testStraight(make: MakeSim): Row[] {
  const v = 80 * KMH;
  const go = (mode: 'straight' | 'weave' | 'handbrake' | 'wall'): { dist: number; speed: number } => {
    const sim = fresh(make, DAMP, v, mode === 'wall' ? { rightLimit: 1.6 } : {});
    const c = controls();
    c.throttle = 1;
    const z0 = sim.state.position[2];
    const n = Math.round(15 / DT);
    for (let i = 0; i < n; i++) {
      const t = i * DT;
      if (mode === 'weave') c.steer = Math.floor(t / 0.3) % 2 === 0 ? 1 : -1;
      if (mode === 'handbrake') c.handbrake = t % 2 < 0.2 ? 1 : 0;
      if (mode === 'wall') c.steer = t < 0.5 || t % 1 < 0.25 ? 1 : 0;
      sim.step(c);
    }
    return { dist: z0 - sim.state.position[2], speed: sim.state.speed };
  };
  const s = go('straight');
  const w = go('weave');
  const h = go('handbrake');
  const wall = go('wall');
  const row = (id: string, name: string, r: { dist: number; speed: number }): Row => ({
    id,
    test: `Straight for 15 s flat out from 80 km/h, damp: ${name}`,
    value: `${f(r.dist, 1)} m (straight ${f(s.dist, 1)} m), ${f(s.dist - r.dist, 1)} m lost, end speed ${f(r.speed / KMH, 0)} km/h`,
    target: 'less distance than driving straight',
    pass: r.dist < s.dist - 0.5,
  });
  return [row('18a', 'weaving with the keys', w), row('18b', 'handbrake taps', h), row('18c', 'rubbing a wall', wall)];
}

export function testHandbrakeHairpin(make: MakeSim, limitG: number): Row[] {
  const lead = 160;
  const R = 9;
  const path = cornerPath(lead, R, 180, 120);
  const arcLen = R * Math.PI;
  const timeFrom = lead - 60;
  const timeTo = lead + arcLen + 50;
  const hold = Math.sqrt(0.92 * limitG * G * R);
  const half = 3.2;
  const plain: SweepBest = { time: Infinity, plan: null, run: null, tried: 0, valid: 0 };
  const hb: SweepBest = { time: Infinity, plan: null, run: null, tried: 0, valid: 0 };
  for (let on = lead - 46; on <= lead - 8; on += 2) {
    for (let off = on + 6; off <= lead + 10; off += 3) {
      for (const thr of [lead + arcLen * 0.4, lead + arcLen * 0.6]) {
        const base: CornerPlan = { brakeOn: on, brakeOff: off, throttleFrom: thr, holdSpeed: hold };
        better(plain, base, cornerRun(make, path, base, 80, timeFrom, timeTo, half));
      }
    }
  }
  if (plain.plan) {
    const p = plain.plan;
    for (let dOn = -2; dOn <= 10; dOn += 2) {
      for (let at = lead - 4; at <= lead + arcLen * 0.5; at += 2) {
        for (const dur of [0.25, 0.4, 0.55, 0.7]) {
          for (const thr of [lead + arcLen * 0.3, lead + arcLen * 0.5]) {
            for (const hbHold of [0, 0.5]) {
              const plan: CornerPlan = { brakeOn: p.brakeOn + dOn, brakeOff: Math.max(p.brakeOn + dOn + 4, Math.min(p.brakeOff + dOn, at)), hbAt: at, hbFor: dur, hbHold, throttleFrom: thr, holdSpeed: hold * 1.15 };
              better(hb, plan, cornerRun(make, path, plan, 80, timeFrom, timeTo, half));
            }
          }
        }
      }
    }
  }
  const gain = plain.time - hb.time;
  const d = (b: SweepBest) => (b.plan && b.run ? `${f(b.time, 3)} s (slowest ${f(b.run.minSpeed / KMH, 0)} km/h, body slip max ${f(b.run.betaMax, 0)} deg${b.plan.hbAt !== undefined ? `, pull ${f(b.plan.hbFor ?? 0, 2)} s at ${f(b.plan.hbAt - lead, 0)} m into the bend` : ''})` : 'no valid run');
  return [
    {
      id: '12b',
      test: 'Handbrake in a 9 m radius hairpin from 80 km/h, damp, best of a sweep',
      value: `without: ${d(plain)}; with: ${d(hb)}; gain ${f(gain, 3)} s`,
      target: 'gain 0.2-0.5 s',
      pass: inRange(gain, 0.2, 0.5),
      note: `${plain.valid}/${plain.tried} plain and ${hb.valid}/${hb.tried} handbrake runs stayed on a ${f(half * 2, 1)} m wide lane`,
    },
  ];
}

// ---- beginner: holds keys, no finesse, on the pad --------------------------------
export function testClumsy(make: MakeSim): Row[] {
  // Slalom with held keys at 70 km/h, flat out: left 0.8 s, right 0.8 s, repeated.
  const rows: Row[] = [];
  for (const kmh of [50, 90, 130]) {
    const sim = fresh(make, DAMP, kmh * KMH);
    const c = controls();
    c.throttle = 1;
    let spins = 0;
    let wasSpun = false;
    let betaMax = 0;
    const n = Math.round(20 / DT);
    for (let i = 0; i < n; i++) {
      const phase = Math.floor((i * DT) / 0.8) % 4;
      c.steer = phase === 0 ? 1 : phase === 2 ? -1 : 0;
      sim.step(c);
      const b = Math.abs(bodySlip(sim.state));
      betaMax = Math.max(betaMax, b);
      const spun = b > 45 * DEG;
      if (spun && !wasSpun) spins++;
      wasSpun = spun;
    }
    rows.push({
      id: `15p@${kmh}`,
      test: `Clumsy keys from ${kmh} km/h, damp: flat out, steer held 0.8 s each way for 20 s`,
      value: `spins ${spins}; body slip max ${f(betaMax / DEG, 0)} deg; end speed ${f(sim.state.speed / KMH, 0)} km/h`,
      target: 'no spin',
      pass: spins === 0 && finite(sim.state),
      data: { spins, beta: betaMax / DEG },
    });
  }
  // Panic: full brake and full steer together at 120 km/h.
  {
    const sim = fresh(make, DAMP, 120 * KMH);
    const c = controls();
    c.throttle = 1;
    run(sim, c, 1);
    c.throttle = 0;
    c.brake = 1;
    c.steer = 1;
    let betaMax = 0;
    const h0 = heading(sim.state);
    run(sim, c, 6, (s) => {
      betaMax = Math.max(betaMax, Math.abs(bodySlip(s.state)));
      return s.state.speed < 1 ? false : undefined;
    });
    const turned = Math.abs(wrap(heading(sim.state) - h0)) / DEG;
    rows.push({ id: '15q', test: 'Panic: full brake and full steer together at 120 km/h, damp', value: `body slip max ${f(betaMax / DEG, 0)} deg; heading changed ${f(turned, 0)} deg before stopping`, target: 'body slip < 25 deg, no spin', pass: betaMax < 25 * DEG, data: { beta: betaMax / DEG, turned } });
  }
  return rows;
}

export { forceGear };
