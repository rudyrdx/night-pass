// The recorded demo laps, driven again with the driving aids at "Drift".
//   node --import tsx tools/handling/demo-in-drift.ts [mountain | city] [search]
// Controls played back blind drive the same lap only while nothing at all is different, and a slide magnifies
// any difference. So: first blind, with the drift assist alone; then with ABS on as well, where the recorded
// controls get small corrections toward the recorded path, as from a driver who sees where he is.
import { LAP as CITY } from '../../src/game/demo-laps/city';
import { LAP as MOUNTAIN } from '../../src/game/demo-laps/mountain';
import { recordingOf, type ControlLap } from '../../src/game/demo-laps/pack';
import { ControlPlayer, newControls } from '../../src/game/recording';
import { createVehicleSim } from '../../src/sim';
import type { Controls, Track } from '../../src/core/types';
import { createTrack } from '../../src/track';
import { createCityTrack } from '../../src/track-city';
import { clamp } from '../../src/core/math';
import { DEG, random } from '../../tests/sim/measure.ts';
import { events, slideAngle, yawRate } from '../../tests/sim/probe.ts';

/** Corrections per unit of error: slide angle, yaw rate, place across the road, speed. */
type Gains = [slide: number, yaw: number, across: number, drift: number, pace: number, feed: number];
/** The lap as it was driven: the car after every step, and the controls of the step after that. */
interface Row { gone: number; d: number; slide: number; yaw: number; speed: number; aside: number; c: Controls }

function reference(track: Track, lap: ControlLap): Row[] {
  const sim = createVehicleSim(track);
  const rec = recordingOf(lap);
  sim.setAssists(rec.assists);
  sim.reset(rec.start);
  const p = new ControlPlayer(rec);
  const c = newControls();
  const rows: Row[] = [];
  let was = sim.state.d;
  const on = odometer(track, sim.state.s);
  while (!p.done) {
    p.next(c);
    if (rows.length) rows.at(-1)!.c = { ...c };
    sim.step(c);
    const { s, d, speed } = sim.state;
    rows.push({ gone: on(s), d, slide: slideAngle(sim), yaw: yawRate(sim), speed, aside: (d - was) * 120, c: { ...c } });
    was = d;
  }
  return rows;
}

/** Distance along the course since the start. */
function odometer(track: Track, from: number): (s: number) => number {
  let last = from;
  let gone = 0;
  return (s) => {
    const by = s - last;
    gone += by - track.length * Math.round(by / track.length);
    last = s;
    return gone;
  };
}

export function drive(track: Track, lap: ControlLap, rows: Row[], assists: object, k: Gains | null) {
  const sim = createVehicleSim(track);
  const rec = recordingOf(lap);
  sim.setAssists({ ...rec.assists, ...assists });
  sim.reset(rec.start);
  const p = new ControlPlayer(rec);
  const c = newControls();
  const inside = sim as unknown as { driver: { limit: number; guard: number } };
  const out = { seconds: 0, done: 0, helped: 0, abs: 0, hit: false, apart: 0, peak: 0 };
  let was = sim.state.d;
  const on = odometer(track, sim.state.s);
  /** With corrections, the place on the road tells what to do next, not the clock. */
  let at = 0;
  for (let i = 0; k ? at < rows.length - 2 && i < 1.2 * rows.length : !p.done; i++) {
    if (!k || i === 0) p.next(c);
    if (k && i > 0) {
      const before = at;
      while (at < rows.length - 1 && rows[at + 1]!.gone <= on(sim.state.s) + 1e-9) at++;
      const r = rows[at]!;
      Object.assign(c, r.c);
      // A shift is one step long: neither missed nor made twice.
      c.shiftUp = c.shiftDown = false;
      for (let j = before + 1; j <= at; j++) {
        c.shiftUp ||= rows[j]!.c.shiftUp;
        c.shiftDown ||= rows[j]!.c.shiftDown;
      }
      const slide = r.slide - slideAngle(sim);
      const across = r.d - sim.state.d;
      const aside = r.aside - (sim.state.d - was) * 120;
      was = sim.state.d;
      const turn = k[0] * slide + k[1] * (r.yaw - yawRate(sim)) + k[2] * across + k[3] * aside;
      c.steer = clamp(c.steer + turn / inside.driver.limit, -1, 1);
      if (c.brake === 0 && c.handbrake === 0) {
        const deeper = (Math.abs(r.slide) - Math.abs(slideAngle(sim))) * k[5];
        c.throttle = clamp(c.throttle + k[4] * (r.speed - sim.state.speed) + deeper, 0, 1);
      }
    }
    sim.step(c);
    if (inside.driver.guard > 0.02) out.helped += 1 / 120;
    if (sim.state.absActive) out.abs += 1 / 120;
    out.apart = Math.max(out.apart, Math.abs(sim.state.d - rows[k ? at : i]!.d));
    out.peak = Math.max(out.peak, Math.abs(slideAngle(sim)) * DEG);
    out.seconds = i / 120;
    if (events(sim).some((e) => e.type === 'impact') || out.peak > 80) {
      out.hit = true;
      break;
    }
  }
  out.done = k ? at / (rows.length - 2) : p.step / rows.length;
  return out;
}

/** What "Drift" changes for a driver on a stick who shifts by hand. */
const ON = { driftAssist: true, abs: true };
const FOUND: Record<string, Gains> = {
  mountain: [-1.37, 0.367, 0.129, 0.074, 0.065, 1.93],
  city: [-1.515, 0.425, 0.035, 0.055, 0.255, -0.188],
};

for (const [name, lap, track] of [['mountain', MOUNTAIN, createTrack()], ['city', CITY, createCityTrack()]] as const) {
  if (process.argv.includes(name === 'city' ? 'mountain' : 'city')) continue;
  const rows = reference(track, lap);
  const say = (text: string, o: ReturnType<typeof drive>) =>
    console.log(`${name.padEnd(8)} ${text.padEnd(34)} ${o.done >= 1 ? 'complete' : `ends at ${(100 * o.done).toFixed(0)} %`} after ${o.seconds.toFixed(1)} s (${(rows.length / 120).toFixed(1)}), assist at work ${o.helped.toFixed(2)} s, ABS ${o.abs.toFixed(2)} s, apart ${o.apart.toFixed(2)} m, peak ${o.peak.toFixed(0)} deg`);
  say('blind, drift assist only', drive(track, lap, rows, { driftAssist: true }, null));
  say('blind, ABS only', drive(track, lap, rows, { abs: true }, null));
  say('corrected, aids off', drive(track, lap, rows, {}, FOUND[name]!));
  say('corrected, ABS only', drive(track, lap, rows, { abs: true }, FOUND[name]!));
  say('corrected, "Drift"', drive(track, lap, rows, ON, FOUND[name]!));
  if (process.argv.includes('search')) {
    const r = random(7);
    const gauss = () => Math.sqrt(-2 * Math.log(r() + 1e-9)) * Math.cos(2 * Math.PI * r());
    const scale: Gains = [0.8, 0.2, 0.05, 0.05, 0.1, 1];
    let best = { score: -Infinity, k: FOUND[name]! };
    for (let i = 0; i < 400; i++) {
      const wide = i % 3 === 0 ? 0.4 : 0.12;
      const k = best.k.map((v, j) => Math.round(1000 * (v + (i ? wide : 0) * scale[j]! * gauss())) / 1000) as Gains;
      const o = drive(track, lap, rows, ON, k);
      const score = (o.done * rows.length) / 120 - 5 * Math.min(4, o.apart) - o.helped;
      if (score > best.score) {
        best = { score, k };
        console.log(i, score.toFixed(1), k.map((v) => v.toFixed(3)).join(' '), JSON.stringify(o));
      }
    }
  }
}
