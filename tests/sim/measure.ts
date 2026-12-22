/** Manoeuvres that return numbers. Shared by the tests and by tools/sim/bench.ts. */
import { SIM_DT, type Assists, type Controls, type VehicleSim } from '../../src/core/types.ts';
import { createVehicleSim, type SimOptions } from '../../src/sim/index.ts';
import { straight, type StraightOptions } from './tracks.ts';
import { events, finite, heading, keys, run, slideAngle, yawRate } from './probe.ts';

export const KMH = 3.6;
export const DEG = 180 / Math.PI;
export const DAMP = 0.78;
const G = 9.81;

function start(track: StraightOptions, kmh: number, assists?: Partial<Assists>, opts: SimOptions = {}): VehicleSim {
  const sim = createVehicleSim(straight(track), { ...opts, assists });
  sim.reset({ s: 0, d: 0, speed: kmh / KMH });
  return sim;
}

/** Put the car in a gear by hand, before anything else happens. */
function select(sim: VehicleSim, gear: number, c: Controls): void {
  let guard = 0;
  while (sim.state.gear !== gear && guard++ < 400) {
    c.shiftUp = !sim.state.shifting && sim.state.gear < gear;
    c.shiftDown = !sim.state.shifting && sim.state.gear > gear;
    sim.step(c);
  }
  c.shiftUp = c.shiftDown = false;
}

/** Throttle that holds a speed. */
function hold(sim: VehicleSim, target: number): number {
  return Math.min(1, Math.max(0, (target - sim.state.speed) * 0.6 + 0.12));
}

export function parked(track: StraightOptions = {}): { drift: number; speed: number; rpm: number } {
  const sim = start(track, 0);
  const p = sim.state.position.slice();
  let speed = 0;
  let lo = 1e9;
  let hi = 0;
  run(sim, 5, keys(), () => {
    speed = Math.max(speed, Math.hypot(...sim.state.velocity));
    lo = Math.min(lo, sim.state.engine.rpm);
    hi = Math.max(hi, sim.state.engine.rpm);
  });
  const q = sim.state.position;
  return { drift: Math.hypot(q[0] - p[0]!, q[1] - p[1]!, q[2] - p[2]!), speed, rpm: hi - lo };
}

/** Full throttle from rest. `manualAt`: shift by hand at this rpm. */
export function sprint(grip: number, to: number, manualAt = 0): { time: number; quarter: number } {
  const sim = start({ grip }, 0, { autoShift: manualAt === 0 });
  const c = keys();
  c.throttle = 1;
  let time = NaN;
  let quarter = NaN;
  run(sim, 60, c, (t) => {
    if (manualAt > 0) {
      c.shiftUp = !sim.state.shifting && sim.state.engine.rpm > manualAt && sim.state.gear < 5 && sim.state.clutch > 0.9;
    }
    if (Number.isNaN(time) && sim.state.speed * KMH >= to) time = t;
    if (Number.isNaN(quarter) && -sim.state.position[2] >= 400) quarter = t;
    return !Number.isNaN(time) && !Number.isNaN(quarter);
  });
  return { time, quarter };
}

export function topSpeed(): number {
  const sim = start({}, 170);
  const c = keys();
  c.throttle = 1;
  run(sim, 120, c);
  return sim.state.speed * KMH;
}

export function stop(grip: number, assists?: Partial<Assists>, from = 100) {
  const sim = start({ grip }, from + 2, assists);
  const c = keys();
  run(sim, 0.6, c, () => sim.state.speed * KMH <= from);
  c.brake = 1;
  const z = sim.state.position[2];
  let yaw = 0;
  let locked = 0;
  const time = run(sim, 15, c, () => {
    yaw = Math.max(yaw, Math.abs(heading(sim)));
    if (sim.state.speed > 3 && sim.state.wheels[0].angularVelocity === 0) locked += SIM_DT;
    return sim.state.speed < 0.1;
  });
  return { distance: z - sim.state.position[2], time, drift: Math.abs(sim.state.position[0]), yaw: yaw * DEG, locked };
}

function rollAngle(sim: VehicleSim): number {
  const [x, y, z, w] = sim.state.orientation;
  return Math.abs(Math.asin(2 * (x * y + z * w)));
}

/** Slow steering ramp at constant speed: the most lateral grip held for half a second. */
export function cornering(grip: number, kmh = 71) {
  const sim = start({ grip }, kmh);
  const c = keys();
  c.analog = true;
  let avg = 0;
  let best = 0;
  let front = 0;
  let rear = 0;
  let roll = 0;
  run(sim, 24, c, (t) => {
    c.steer = Math.min(1, t / 20);
    c.throttle = hold(sim, kmh / KMH);
    avg += ((sim.state.speed * yawRate(sim)) / G - avg) * (SIM_DT / 0.5);
    if (avg > best) {
      best = avg;
      const w = sim.state.wheels;
      front = ((w[0].slipAngle + w[1].slipAngle) / 2) * DEG;
      rear = ((w[2].slipAngle + w[3].slipAngle) / 2) * DEG;
    }
    if (avg > 0.5 && roll === 0) roll = (rollAngle(sim) * DEG) / avg;
  });
  return { g: best, front, rear, rollPerG: roll, slideEnd: slideAngle(sim) * DEG };
}

export function pitchPerG(): number {
  const sim = start({}, 100);
  const c = keys();
  c.analog = true;
  c.brake = 0.7;
  let sum = 0;
  let n = 0;
  run(sim, 1.6, c, (t) => {
    if (t < 0.9) return;
    const [x, y, z, w] = sim.state.orientation;
    sum += (Math.abs(Math.asin(2 * (y * z - x * w))) * DEG) / (sim.state.localAcceleration[2] / G);
    n++;
  });
  return sum / n;
}

/** Hold one steer key for a second, let go, keep the throttle steady. */
export function keyStep(kmh: number, grip: number, throttle: 'hold' | 'full' | 'off' = 'hold') {
  const sim = start({ grip }, kmh);
  const c = keys();
  c.throttle = 0.3;
  run(sim, 0.4, c);
  const t0 = sim.state.time;
  let slide = 0;
  let peakYaw = 0;
  let endYaw = 0;
  let rise = NaN;
  let straightAt = NaN;
  const limit = grip * 0.9 * G;
  run(sim, 6, c, () => {
    const t = sim.state.time - t0;
    c.steer = t < 1 ? 1 : 0;
    c.throttle = throttle === 'full' ? 1 : throttle === 'off' ? 0 : hold(sim, kmh / KMH);
    slide = Math.max(slide, Math.abs(slideAngle(sim)));
    const y = yawRate(sim);
    if (t < 1) {
      peakYaw = Math.max(peakYaw, y);
      endYaw = y;
      if (Number.isNaN(rise) && sim.state.localAcceleration[0] > 0.9 * limit) rise = t;
    } else if (Math.abs(y) * DEG > 2) straightAt = NaN;
    else if (Number.isNaN(straightAt)) straightAt = t - 1;
  });
  return {
    slide: slide * DEG,
    overshoot: peakYaw / endYaw - 1,
    rise,
    straight: straightAt,
    endSlide: Math.abs(slideAngle(sim)) * DEG,
  };
}

/** Right key then left key to move over by about `width`, then let go. */
export function laneChange(kmh: number, grip: number, width = 3.5) {
  let best = { across: 0, time: NaN, settle: NaN, slide: 0 };
  let miss = Infinity;
  for (let k = 0.24; k < 0.9; k += 0.03) for (let k2 = k * 0.8; k2 < k * 1.5; k2 += 0.05) for (const pause of [0, 0.2, 0.4]) {
    const sim = start({ grip }, kmh);
    const c = keys();
    let reached = NaN;
    let settled = NaN;
    let slide = 0;
    run(sim, 5, c, (t) => {
      c.steer = t < k ? 1 : t >= k + pause && t < k + pause + k2 ? -1 : 0;
      c.throttle = hold(sim, kmh / KMH);
      slide = Math.max(slide, Math.abs(slideAngle(sim)));
      if (Number.isNaN(reached) && sim.state.position[0] >= width * 0.95) reached = t;
      if (Math.abs(yawRate(sim)) * DEG > 2) settled = NaN;
      else if (Number.isNaN(settled) && t > k + pause + k2) settled = t;
    });
    // Best key timing: ends the width over and pointing straight.
    const across = sim.state.position[0];
    const off = Math.abs(across - width) * 2 + Math.abs(heading(sim)) * 25 + slide * 30;
    if (off < miss) {
      miss = off;
      best = { across, time: reached, settle: settled, slide: slide * DEG };
    }
  }
  return best;
}

/** Settle into a corner at a share of the limit, then lift. */
export function liftOff(kmh: number, grip: number, gear: number, share = 0.9) {
  const sim = start({ grip }, kmh, { autoShift: false });
  const c = keys();
  select(sim, gear, c);
  c.analog = true;
  let steer = 0;
  const want = share * 0.92 * grip * G;
  run(sim, 6, c, () => {
    steer += (want - sim.state.speed * yawRate(sim)) * 0.0012;
    c.steer = steer;
    c.throttle = hold(sim, kmh / KMH);
  });
  const y0 = yawRate(sim);
  const b0 = slideAngle(sim);
  const rpm = sim.state.engine.rpm;
  c.throttle = 0;
  let y = 0;
  let b = 0;
  run(sim, 0.6, c, () => {
    y = Math.max(y, yawRate(sim));
    b = Math.max(b, Math.abs(slideAngle(sim) - b0));
  });
  const v1 = sim.state.speed;
  let worst = 0;
  run(sim, 2, c, () => {
    c.throttle = hold(sim, v1);
    worst = Math.max(worst, Math.abs(slideAngle(sim)));
  });
  return { yawRise: y / y0 - 1, slideGrowth: b * DEG, worst: worst * DEG, startG: (y0 * v1) / G, rpm };
}

/** Full throttle in second while cornering. */
export function powerSlide(kmh: number, grip: number, tc: boolean, seconds = 1.5) {
  const sim = start({ grip }, kmh, { tractionControl: tc, autoShift: false });
  const c = keys();
  select(sim, 2, c);
  c.analog = true;
  let steer = 0;
  const want = 0.75 * 0.92 * grip * G;
  run(sim, 4, c, () => {
    steer += (want - sim.state.speed * yawRate(sim)) * 0.001;
    c.steer = steer;
    c.throttle = hold(sim, kmh / KMH);
  });
  const from = sim.state.speed * KMH;
  c.throttle = 1;
  let slide = 0;
  let slip = 0;
  run(sim, seconds, c, () => {
    slide = Math.max(slide, Math.abs(slideAngle(sim)));
    slip = Math.max(slip, sim.state.wheels[2].slipRatio, sim.state.wheels[3].slipRatio);
  });
  return { slide: slide * DEG, from, slip };
}

/** Steer key and handbrake key together, at a hairpin's speed. */
export function handbrakeTurn(kmh: number, grip: number, pull = 0.6) {
  const sim = start({ grip }, kmh);
  const c = keys();
  const h0 = heading(sim);
  let turned = 0;
  let v = 0;
  let drive = NaN;
  let locked = false;
  let worst = 0;
  run(sim, 3, c, (t) => {
    c.steer = t < 1.2 ? 1 : 0;
    c.handbrake = t < pull ? 1 : 0;
    c.throttle = t >= pull ? 1 : 0;
    if (t < pull && sim.state.wheels[2].angularVelocity === 0 && sim.state.wheels[3].angularVelocity === 0) locked = true;
    if (t <= 1.2) {
      turned = Math.abs(wrap(heading(sim) - h0));
      v = Math.hypot(sim.state.velocity[0], sim.state.velocity[2]);
    }
    if (Number.isNaN(drive) && t > pull && sim.state.wheels[2].fx > 400) drive = t - pull;
    worst = Math.max(worst, Math.abs(slideAngle(sim)));
  });
  return { turned: turned * DEG, speedLoss: 1 - (v * KMH) / kmh, drive, locked, worst: worst * DEG };
}

export function wrap(a: number): number {
  return a - Math.PI * 2 * Math.round(a / (Math.PI * 2));
}

/** Gain in peak yaw rate of a turn-in from a short steer the other way first. */
export function flick(kmh: number, grip: number): number {
  const peak = (pre: number) => {
    const sim = start({ grip }, kmh);
    const c = keys();
    let y = 0;
    run(sim, pre + 1, c, (t) => {
      c.steer = t < pre ? -1 : 1;
      y = Math.max(y, yawRate(sim));
    });
    return y;
  };
  return peak(0.25) / peak(0) - 1;
}

/** Run into a wall at an angle, then try to drive away. */
export function wallHit(kmh: number, angleDeg: number, wall = 6) {
  const sim = createVehicleSim(rotatedCorridor(angleDeg, wall));
  sim.reset({ s: 0, d: 0, speed: kmh / KMH });
  const c = keys();
  let over = -Infinity;
  let ok = true;
  let hits = 0;
  let speed = 0;
  let spin = 0;
  let lift = 0;
  const look = () => {
    over = Math.max(over, cornerExcess(sim, wall, angleDeg));
    if (!finite(sim)) ok = false;
  };
  run(sim, 6, c, () => {
    look();
    for (const e of events(sim)) {
      if (e.type === 'impact') {
        hits++;
        speed = Math.max(speed, e.speed);
      }
    }
    spin = Math.max(spin, Math.abs(sim.state.angularVelocity[1]));
    lift = Math.max(lift, sim.state.position[1]);
  });
  // Reverse, then forward: the car must come away.
  const p = sim.state.position.slice();
  c.brake = 1;
  run(sim, 2.5, c, look);
  let speedAfter = 0;
  const away = () => {
    look();
    speedAfter = Math.max(speedAfter, sim.state.speed * KMH);
  };
  let moved = Math.hypot(sim.state.position[0] - p[0]!, sim.state.position[2] - p[2]!);
  if (moved < 1) {
    // Bounced across the road with its tail on the other wall: the way out is forward.
    c.brake = 0;
    c.throttle = 1;
    run(sim, 2.5, c, away);
    moved = Math.hypot(sim.state.position[0] - p[0]!, sim.state.position[2] - p[2]!);
  }
  c.brake = 0;
  c.throttle = 1;
  run(sim, 4, c, away);
  return { over, ok, hits, speed: speed * KMH, spin, lift, moved, speedAfter };
}

/** How far the worst body corner is past the wall, metres (0 = inside). */
function cornerExcess(sim: VehicleSim, wall: number, angleDeg: number): number {
  const [hw, , hl] = sim.info.bodyHalfExtents;
  const [x, y, z, w] = sim.state.orientation;
  const rx = 1 - 2 * (y * y + z * z);
  const rz = 2 * (x * z - y * w);
  const bx = 2 * (x * z + y * w);
  const bz = 1 - 2 * (x * x + y * y);
  const a = angleDeg / DEG;
  let over = -Infinity;
  for (const i of [-1, 1]) {
    for (const j of [-1, 1]) {
      const px = sim.state.position[0] + rx * i * hw + bx * j * hl;
      const pz = sim.state.position[2] + rz * i * hw + bz * j * hl;
      over = Math.max(over, Math.abs(px * Math.cos(a) - pz * Math.sin(a)) - wall);
    }
  }
  return over;
}

/** A corridor whose walls run `angleDeg` to the left of the car's start heading. */
function rotatedCorridor(angleDeg: number, wall: number) {
  const a = angleDeg / DEG;
  const base = straight({ wall });
  const tx = -Math.sin(a);
  const tz = -Math.cos(a);
  const rx = Math.cos(a);
  const rz = -Math.sin(a);
  return {
    ...base,
    sampleSurface(x: number, z: number, out: Parameters<typeof base.sampleSurface>[2]) {
      base.sampleSurface(0, 0, out);
      out.s = x * tx + z * tz;
      out.d = x * rx + z * rz;
      out.height = 0;
      return out;
    },
    frameAt(s: number, out: Parameters<typeof base.frameAt>[1]) {
      // `reset` points the car along the tangent, so only the walls are turned.
      base.frameAt(s, out);
      out.position[0] = tx * s;
      out.position[2] = tz * s;
      out.right[0] = rx;
      out.right[1] = 0;
      out.right[2] = rz;
      return out;
    },
    toWorld(s: number, d: number, out: [number, number, number]) {
      out[0] = tx * s + rx * d;
      out[1] = 0;
      out[2] = tz * s + rz * d;
      return out;
    },
  };
}

/** Deterministic pseudo-random numbers, 0..1. */
export function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Random key mashing. */
export function monkey(seed: number): (c: Controls) => void {
  const r = random(seed);
  let until = 0;
  let t = 0;
  return (c) => {
    c.shiftUp = c.shiftDown = false;
    if (t++ < until) return;
    until = t + 5 + Math.floor(r() * 90);
    c.steer = Math.floor(r() * 3) - 1;
    const k = r();
    c.throttle = k < 0.6 ? 1 : 0;
    c.brake = k > 0.55 && k < 0.8 ? 1 : 0;
    c.handbrake = r() < 0.12 ? 1 : 0;
    c.shiftUp = r() < 0.06;
    c.shiftDown = r() < 0.06;
    c.analog = r() < 0.1;
    if (c.analog) c.steer = r() * 2 - 1;
  };
}

/** Full stick at once, held for a second, then let go to centre. */
export function stickStep(kmh: number, grip: number, throttle: 'hold' | 'full' = 'hold') {
  const sim = start({ grip }, kmh);
  const c = keys();
  c.analog = true;
  c.throttle = 0.3;
  run(sim, 0.4, c);
  let slide = 0;
  let straightAt = NaN;
  run(sim, 5, c, (t) => {
    c.steer = t < 1 ? 1 : 0;
    c.throttle = throttle === 'full' ? 1 : hold(sim, kmh / KMH);
    slide = Math.max(slide, Math.abs(slideAngle(sim)) * DEG);
    if (t < 1 || Math.abs(yawRate(sim)) * DEG > 2) straightAt = NaN;
    else if (Number.isNaN(straightAt)) straightAt = t - 1;
  });
  return { slide, straight: straightAt };
}

/** Lateral grip with full steer held at one speed: mean of 3 to 9 s, several swings of the car. */
export function fullSteerGrip(kmh: number, grip: number, analog: boolean): number {
  const sim = start({ grip }, kmh);
  const c = keys();
  c.analog = analog;
  let sum = 0;
  let n = 0;
  run(sim, 9, c, (t) => {
    c.steer = 1;
    c.throttle = hold(sim, kmh / KMH);
    if (t < 3) return;
    sum += (sim.state.speed * yawRate(sim)) / G;
    n++;
  });
  return sum / n;
}

/** Road-wheel angle, degrees, for each stick position held at one speed. */
export function stickSweep(kmh: number, grip: number): { stick: number; angle: number }[] {
  const out: { stick: number; angle: number }[] = [];
  for (let k = 0; k <= 10; k++) {
    const sim = start({ grip }, kmh);
    const c = keys();
    c.analog = true;
    c.steer = k / 10;
    run(sim, 0.3, c, () => {
      c.throttle = hold(sim, kmh / KMH);
    });
    out.push({ stick: k / 10, angle: (sim.state.steeringWheelAngle / 16) * DEG });
  }
  return out;
}
