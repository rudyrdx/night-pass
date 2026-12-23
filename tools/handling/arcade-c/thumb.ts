/**
 * What a thumb gets: the stick and the triggers in chosen places over time, and what the car does. The numbers are the
 * thumb's own way; the game's curve for the stick is put in between, as in the game.
 *   node --import tsx tools/handling/arcade-c/thumb.ts [drive=arcade|realistic] [hp=130]
 */
import './set.ts';
import { createVehicleSim } from '../../../src/sim/index.ts';
import type { DriveMode } from '../../../src/core/types.ts';
import { straight } from '../../../tests/sim/tracks.ts';
import { keys } from '../../../tests/sim/probe.ts';
import { applyCurve } from '../../../src/input/pad.ts';
import { DT, clamp, noseOf } from './hands.ts';

const opt = (k: string, d: string) => process.argv.find((a) => a.startsWith(`${k}=`))?.slice(k.length + 1) ?? d;
const sim = createVehicleSim(straight({ grip: 0.75 }), { assists: { drive: opt('drive', 'arcade') as DriveMode }, power: Number(opt('hp', '130')) });
type At = [t: number, stick: number, trigger: number, button?: number];
/** A thumb crosses the stick in about a quarter of a second. */
function go(kmh: number, seconds: number, plan: At[]): { a: number[]; v: number[]; way: number[] } {
  sim.reset({ s: 0, d: 0, speed: kmh / 3.6 });
  const c = keys();
  c.analog = true;
  c.throttle = plan[0]![2];
  let thumb = 0;
  const out = { a: [] as number[], v: [] as number[], way: [] as number[] };
  for (let i = 0; i < seconds / DT; i++) {
    const p = plan.filter((q) => q[0] <= i * DT).at(-1)!;
    thumb += clamp(p[1] - thumb, -8 * DT, 8 * DT);
    c.steer = applyCurve(0.7, thumb);
    c.throttle += clamp(p[2] - c.throttle, -8 * DT, 8 * DT);
    c.handbrake = p[3] ?? 0;
    sim.step(c);
    const v = sim.state.velocity;
    out.a.push(noseOf(sim.state));
    out.v.push(Math.hypot(v[0], v[2]) * 3.6);
    out.way.push(Math.atan2(v[0], -v[2]) * 57.3);
  }
  return out;
}
const at = (l: number[], t: number) => l[Math.min(l.length - 1, Math.round(t / DT))]!;
const when = (l: number[], from: number, f: (x: number) => boolean) => { const i = l.findIndex((x, k) => k >= from / DT && f(x)); return i < 0 ? '  - ' : `${(i * DT - from).toFixed(2)}`; };

for (const kmh of [40, 60, 80, 110]) {
  console.log(`\n${kmh} km/h`);
  for (const [name, plan] of [
    ['stick full over, trigger down', [[0, 0, 1], [0.3, 1, 1]]],
    ['stick at 0.7, trigger down', [[0, 0, 1], [0.3, 0.7, 1]]],
    ['stick at 0.7, trigger at 0.6', [[0, 0, 0.6], [0.3, 0.7, 0.6]]],
    ['handbrake with the stick at 0.5', [[0, 0, 1], [0.3, 0.5, 1], [0.4, 0.5, 1, 1], [0.6, 0.5, 1]]],
    ['handbrake with the stick at 0.25', [[0, 0, 1], [0.3, 0.25, 1], [0.4, 0.25, 1, 1], [0.6, 0.25, 1]]],
    ['lift, stick over, trigger back', [[0, 0, 1], [0.2, 0, 0], [0.3, 0.8, 0], [0.7, 0.8, 1]]],
  ] as [string, At[]][]) {
    const r = go(kmh, 3.5, plan);
    console.log(`  ${name.padEnd(34)} 15 deg after ${when(r.a, 0.3, (x) => x > 15)} s, angle at 0.5 1 2 3 s: ${[0.5, 1, 2, 3].map((t) => at(r.a, 0.3 + t).toFixed(0).padStart(3)).join(' ')}   km/h after 1 2 3 s: ${[1, 2, 3].map((t) => at(r.v, 0.3 + t).toFixed(0)).join(' ')}`);
  }
  const start: At[] = [[0, 0, 1], [0.3, 0.6, 1], [0.4, 0.6, 1, 1], [0.6, 0.6, 1]];
  const steady = [-0.6, -0.45, -0.3, -0.15, 0, 0.25, 0.5, 0.75, 1].map((u) => { const r = go(kmh, 4.6, [...start, [1.3, u, 1]]); return `${u}: ${at(r.a, 4.5).toFixed(0)}`; });
  console.log(`  held after a start, angle by stick:  ${steady.join('  ')}`);
  const quick = go(kmh, 3.2, [...start, [1.6, 0.9, 1]]);
  const less = go(kmh, 3.2, [...start, [1.6, 0.25, 1]]);
  console.log(`  stick 0.6 to 0.9: angle after 0.2 0.4 0.8 s ${[0, 0.2, 0.4, 0.8].map((t) => at(quick.a, 1.6 + t).toFixed(0)).join(' ')};  0.6 to 0.25: ${[0, 0.2, 0.4, 0.8].map((t) => at(less.a, 1.6 + t).toFixed(0)).join(' ')}`);
  for (const [name, plan] of [['thrown across, trigger down', [[1.6, -0.9, 1]]], ['thrown across with a lift', [[1.6, -0.9, 0], [1.85, -0.9, 1]]]] as [string, At[]][]) {
    const r = go(kmh, 4, [...start, ...plan]);
    console.log(`  ${name.padEnd(34)} other side 15 deg after ${when(r.a, 1.6, (x) => x < -15)} s, 35 deg after ${when(r.a, 1.6, (x) => x < -35)} s, settles at ${at(r.a, 3.9).toFixed(0)}`);
  }
  for (const [name, plan] of [['stick let go, trigger down', [[1.6, 0, 1]]], ['everything let go', [[1.6, 0, 0]]], ['stick a little against it', [[1.6, -0.3, 1], [2.1, 0, 1]]]] as [string, At[]][]) {
    const r = go(kmh, 4.5, [...start, ...plan]);
    const last = r.a.length - 1 - [...r.a].reverse().findIndex((x) => Math.abs(x) > 5);
    console.log(`  ${name.padEnd(34)} under 5 deg after ${(last * DT - 1.6).toFixed(2)} s, most the other way ${Math.max(0, -Math.min(...r.a.slice(190))).toFixed(1)} deg, way still turns ${Math.abs(at(r.way, 4.4) - at(r.way, Math.min(3.4, last * DT + 0.1))).toFixed(0)} deg after`);
  }
}
