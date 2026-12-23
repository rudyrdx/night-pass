/**
 * The Arcade car on an open wet pad: getting in, holding, ending, changing direction, driving straight, letting go.
 *   node --import tsx tools/handling/arcade-c/pad.ts [n=100] [hp=130] [ordinary|practised|perfect] [stick]
 */
import './set.ts';
import { createVehicleSim } from '../../../src/sim/index.ts';
import { straight } from '../../../tests/sim/tracks.ts';
import type { VehicleSim } from '../../../src/core/types.ts';
import { DT, HANDS, Player, bell, clamp, noseOf, random, type Hands } from './hands.ts';

const args = process.argv.slice(2);
const opt = (k: string, d: number) => Number(args.find((a) => a.startsWith(`${k}=`))?.slice(k.length + 1) ?? d);
const N = opt('n', 100);
const HP = opt('hp', 130);
const who = args.filter((a) => a in HANDS);
const devices = args.includes('stick') ? [true] : args.includes('keys') ? [false] : [false, true];
const pct = (x: number) => `${(100 * x).toFixed(0)} %`.padStart(5);
const mid = (l: number[], q = 0.5) => (l.length ? [...l].sort((a, b) => a - b)[Math.min(l.length - 1, Math.floor(q * l.length))]! : NaN);

const track = straight({ grip: 0.75 });
const sim = createVehicleSim(track, { assists: { drive: 'arcade' }, power: HP });
type Act = (p: Player, t: number, side: number) => boolean | void;
interface Rec { a: number[]; v: number[]; marks: number[]; spun: boolean }
/** Angles are + for a slide round the first bend. */
function drive(hands: Hands, stick: boolean, kmh: number, seed: number, seconds: number, acts: Act[]): Rec {
  const r = random(seed * 97 + kmh);
  const side = r() < 0.5 ? 1 : -1;
  const p = new Player(hands, stick, r);
  sim.reset({ s: 0, d: 0, speed: kmh / 3.6 });
  const out: Rec = { a: [], v: [], marks: [], spun: false };
  let k = 0;
  let since = 0;
  for (let i = 0; i < seconds / DT; i++) {
    p.look(sim.state);
    while (k < acts.length && acts[k]!(p, since, side)) {
      out.marks.push(i);
      k++;
      since = 0;
    }
    since += DT;
    sim.step(p.step());
    const a = noseOf(sim.state) * side;
    out.a.push(a);
    out.v.push(Math.hypot(sim.state.velocity[0], sim.state.velocity[2]) * 3.6);
    if (Math.abs(a) > 85) {
      out.spun = true;
      break;
    }
  }
  return out;
}
/** Keeps the slide near `goal`: bend-side key when it is under, the other when over, foot down. */
const hold = (goal: number, band: number, seconds: number, flip = 1): Act => (p, t, side0) => {
  const side = side0 * flip;
  const v = p.view();
  const see = v.nose * side + v.swing * side * (p.age + 0.05);
  p.press('throttle', see > goal + 22 ? 0 : 1);
  if (p.stick) p.press('steer', side * clamp((goal - see) / 20 + (goal - 34) / 40, -1, 1));
  else {
    const now = p.wanted('steer') * side;
    p.press('steer', side * (see < goal - band ? 1 : see > goal + band ? -1 : now > 0 && see > goal ? 0 : now < 0 && see < goal ? 0 : now));
  }
  return t > seconds;
};
const free = (seconds: number, foot: number): Act => (p, t) => {
  p.press('steer', 0, true);
  p.press('throttle', foot, true);
  p.press('handbrake', 0, true);
  return t > seconds;
};
type How = 'handbrake' | 'lift' | 'power';
function enter(how: How, hands: Hands, r: () => number): Act {
  const j = () => hands.jitter * bell(r);
  const a = how === 'handbrake' ? 0.15 + j() : how === 'lift' ? 0.08 + j() : 1 + j();
  const b = a + Math.max(0.05, 0.2 + j());
  return (p, t, side) => {
    const seen = p.view().nose * side > 13;
    if (how === 'handbrake') {
      p.press('steer', side, true);
      p.press('throttle', 1, true);
      p.press('handbrake', t > a && t < b ? 1 : 0, true);
      return (seen && t > b) || t > 2;
    }
    if (how === 'lift') {
      p.press('throttle', t < 0.6 && !seen ? 0 : 1, true);
      p.press('steer', t > Math.max(0, a) ? side : 0, true);
      return seen || t > 2;
    }
    // Round a bend with a light foot, then the throttle down.
    p.press('steer', t > a - 0.45 ? side : 0, true);
    p.press('throttle', t > a ? 1 : 0, true);
    return (seen && t > a) || t > 3;
  };
}
const go: Act = (p, t) => {
  p.press('throttle', 1, true);
  return t > 0.5;
};

for (const stick of devices) for (const name of who.length ? who : ['ordinary', 'practised', 'perfect']) {
  const h = HANDS[name]!;
  console.log(`\n=== ${name}, ${stick ? 'stick' : 'keys'}, ${HP} hp, ${N} tries each`);
  let spins = 0;
  let slides = 0;
  const count = (r: Rec) => {
    if (r.a.some((a) => Math.abs(a) > 15)) slides++;
    if (r.spun) spins++;
    return r;
  };
  for (const how of ['handbrake', 'lift', 'power'] as const) {
    let row = `1 getting in, ${how.padEnd(9)}`;
    for (const kmh of [40, 50, 60, 70, 80, 90, 100, 110]) {
      const times: number[] = [];
      let ok = 0;
      for (let i = 0; i < N; i++) {
        const r = count(drive(h, stick, kmh, i + 1, 5.5, [go, enter(how, h, random(i * 31 + kmh)), hold(35, 8, 9)]));
        const from = r.marks[0]! + (how === 'power' ? 120 : 0);
        const at = r.a.findIndex((a, q) => q > r.marks[0]! && a > 15);
        const lasts = at > 0 && r.a.slice(at, at + 120).every((a) => a > 10) && !r.spun;
        if (lasts && (at - from) * DT < 2) {
          ok++;
          times.push((at - from) * DT);
        }
      }
      row += `  ${kmh}: ${pct(ok / N)} ${mid(times).toFixed(2)}s`;
    }
    console.log(row);
  }
  const hb = (i: number, kmh: number) => enter('handbrake', h, random(i * 37 + kmh));
  for (const [goal, band] of [[35, 8], [45, 7], [55, 6]] as const) {
    let row = `2/3 hold ${goal} deg for 4 s     `;
    for (const kmh of [40, 50, 60, 70, 80, 90, 100, 110]) {
      let ok = 0;
      const means: number[] = [];
      const kept: number[] = [];
      for (let i = 0; i < N; i++) {
        const r = count(drive(h, stick, kmh, i + 1, 6.5, [go, hb(i, kmh), hold(goal, band, 9)]));
        const at = r.a.findIndex((a) => a > 15);
        const l = r.a.slice(at, at + 480);
        if (at > 0 && l.length === 480 && l.every((a) => a > 12 && a < 75)) {
          ok++;
          means.push(l.slice(120).reduce((a, b) => a + b, 0) / 360);
          kept.push(r.v[at + 479]! / r.v[at]!);
        }
      }
      row += `  ${kmh}: ${pct(ok / N)} ${mid(means).toFixed(0)}deg v${mid(kept).toFixed(2)}`;
    }
    console.log(row);
  }
  {
    let row = '5 change of direction      ';
    for (const kmh of [40, 50, 60, 70, 80, 90, 100, 110]) {
      const times: number[] = [];
      let ok = 0;
      for (let i = 0; i < N; i++) {
        const q = random(i * 41 + kmh);
        const off = 0.25 + h.jitter * bell(q);
        const over: Act = (p, t, side) => {
          p.press('steer', -side, true);
          p.press('throttle', t < off ? 0 : 1, true);
          return -p.view().nose * side > 8 || t > 1.5;
        };
        const r = count(drive(h, stick, kmh, i + 1, 6, [go, hb(i, kmh), hold(35, 8, 1.2), over, hold(35, 8, 9, -1)]));
        const from = r.marks[2]!;
        const at = r.a.findIndex((a, k) => k > from && a < -15);
        if (from && at > 0 && !r.spun && r.a.slice(at, at + 85).every((a) => a < -10) && (at - from) * DT < 1.6) {
          ok++;
          times.push((at - from) * DT);
        }
      }
      row += `  ${kmh}: ${pct(ok / N)} ${mid(times).toFixed(2)}s`;
    }
    console.log(row);
  }
  console.log(`3 spins: ${spins} of ${slides} slides, ${((100 * spins) / Math.max(1, slides)).toFixed(1)} %`);
}

// --- What does not depend on the hands
const P = HANDS.perfect!;
for (const stick of devices) {
  console.log(`\n=== ${stick ? 'stick' : 'keys'}, no reaction time`);
  for (const kmh of [50, 70, 90, 110]) {
    const tap = () => enter('handbrake', P, random(3));
    const s = drive(P, stick, kmh, 1, 8, [go, tap(), free(9, 1)]);
    const t0 = s.marks[1]!;
    const e = drive(P, stick, kmh, 1, 9, [go, tap(), hold(35, 6, 1.5), free(9, 0)]);
    const e0 = e.marks[2]!;
    const l = e.a.slice(e0);
    const shut = l.length - [...l].reverse().findIndex((a) => Math.abs(a) > 5);
    const key: Act = (p, t, side) => {
      p.press('steer', side, true);
      p.press('throttle', 1, true);
      return t > 9;
    };
    const o = drive(P, stick, kmh, 1, 8, [go, tap(), key]);
    console.log(
      `2 throttle only, ${kmh} km/h: angle after 1..6 s ${[1, 2, 3, 4, 5, 6].map((q) => s.a[t0 + q * 120]?.toFixed(0)).join(' ')}, speed ${[0, 2, 4, 6].map((q) => s.v[t0 + q * 120]?.toFixed(0)).join(' ')}` +
        `   4 all released from ${e.a[e0]!.toFixed(0)} deg: under 5 deg after ${(shut * DT).toFixed(2)} s, other way ${Math.max(0, -Math.min(...l)).toFixed(1)} deg` +
        `   3 bend key and throttle held: ${[0.5, 1, 1.5, 2, 2.5, 3].map((q) => o.a[o.marks[1]! + q * 120]?.toFixed(0) ?? 'spun').join(' ')} deg`,
    );
  }
}
{
  const c = new Player(P, false, random(1));
  const yaws: string[] = [];
  for (const kmh of [100, 130, 160]) for (const tap of [0.1, 0.2]) {
    sim.reset({ s: 0, d: 0, speed: kmh / 3.6 });
    let worst = 0;
    let across = 0;
    for (let i = 0; i < 4 / DT; i++) {
      c.c.throttle = 1;
      c.c.steer = i * DT < tap ? 1 : 0;
      sim.step(c.c);
      worst = Math.max(worst, Math.abs(noseOf(sim.state)));
      across = sim.state.position[0];
    }
    yaws.push(`${kmh} km/h ${tap} s: angle ${worst.toFixed(1)} deg, ${across.toFixed(1)} m aside after 4 s`);
  }
  console.log(`\n10 a tap of the steer key, throttle down: ${yaws.join('; ')}`);
  for (const kmh of [100, 160]) {
    sim.reset({ s: 0, d: 0, speed: kmh / 3.6 });
    c.c.throttle = c.c.steer = 0;
    c.c.brake = 1;
    let t = 0;
    let worst = 0;
    while ((sim as VehicleSim).state.speed > 0.2 && t < 20) {
      sim.step(c.c);
      worst = Math.max(worst, Math.abs(noseOf(sim.state)));
      t += DT;
    }
    console.log(`10 brakes from ${kmh}: ${(-sim.state.position[2]).toFixed(1)} m, ${Math.abs(sim.state.position[0]).toFixed(2)} m aside, nose off by ${worst.toFixed(1)} deg at most`);
  }
}
