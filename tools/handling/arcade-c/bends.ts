/**
 * Real bends, driven tidily and sideways by the same hands with the same practice.
 *   node --import tsx tools/handling/arcade-c/bends.ts [list] [bends=0,3] [hands=ordinary,practised,perfect] [stick] [hp=130]
 *        [goal=neat|score|time] [rounds=8] [kids=20] [reps=3] [n=40] [seed=1] [show]
 */
import './set.ts';
import { createVehicleSim } from '../../../src/sim/index.ts';
import { findBends } from '../../../src/game/demo-driver.ts';
import { createTrack } from '../../../src/track/index.ts';
import { createCityTrack } from '../../../src/track-city/index.ts';
import type { Track } from '../../../src/core/types.ts';
import { G, HANDS } from './hands.ts';
import { judge, learn, run, type BendAt, type Goal, type Stretch, type Style, type Sum } from './bend.ts';

const args = process.argv.slice(2);
const text = (k: string, d: string) => args.find((a) => a.startsWith(`${k}=`))?.slice(k.length + 1) ?? d;
const num = (k: string, d: number) => Number(text(k, String(d)));
const stick = args.includes('stick');

export function stretches(): Stretch[] {
  const out: Stretch[] = [];
  for (const [map, track] of [['mountain', createTrack()], ['city', createCityTrack()]] as [string, Track][]) {
    const all = findBends(track) as BendAt[];
    all.forEach((bend, i) => {
      if (bend.turn < 1 || bend.radius > 75) return;
      const before = all[(i - 1 + all.length) % all.length]!;
      const next = all[(i + 1) % all.length]!;
      const gapBefore = (((bend.start - before.end) % track.length) + track.length) % track.length;
      const gapAfter = (((next.start - bend.end) % track.length) + track.length) % track.length;
      const limit = Math.sqrt(0.75 * G * bend.radius);
      out.push({
        name: `${map} ${bend.start.toFixed(0)} R${bend.radius.toFixed(0)} ${((bend.turn * 180) / Math.PI).toFixed(0)}deg`,
        track, bend, next, from: bend.start - Math.min(70, Math.max(25, gapBefore)), to: bend.end + Math.min(50, Math.max(20, gapAfter)), v0: Math.min(limit * 1.3, 30),
      });
    });
  }
  return out;
}

const pc = (v: number) => `${(100 * v).toFixed(0)}%`.padStart(4);
export const line = (s: Sum) =>
  `clean ${s.time.toFixed(2)} s (all ${s.all.toFixed(2)}, best ${s.best.toFixed(2)})  clean ${pc(s.clean)} touch ${pc(s.touch)} (${s.touchTime.toFixed(2)}, best ${s.bestTouch.toFixed(2)}) spin ${pc(s.spin)}  sideways ${s.side.toFixed(1)} s at ${s.angle.toFixed(0)} deg, ${pc(s.share)} of the bend  points ${s.points.toFixed(0).padStart(5)}  leaves ${s.leave.toFixed(0)}`;

if (process.argv[1]?.endsWith('bends.ts')) {
  const list = stretches();
  if (args.includes('list')) {
    list.forEach((x, i) => console.log(i, x.name, 'from', x.from.toFixed(0), 'to', x.to.toFixed(0), 'v0', (x.v0 * 3.6).toFixed(0)));
    process.exit(0);
  }
  const pick = text('bends', 'all');
  const o = { rounds: num('rounds', 8), kids: num('kids', 20), reps: num('reps', 3), seed: num('seed', 1) };
  for (const i of pick === 'all' ? list.map((_, k) => k) : pick.split(',').map(Number)) {
    const x = list[i]!;
    const arcade = createVehicleSim(x.track, { assists: { drive: 'arcade' }, power: num('hp', 130) });
    const realistic = createVehicleSim(x.track, { assists: { drive: 'realistic' }, power: num('hp', 130) });
    for (const name of text('hands', 'ordinary,practised,perfect').split(',')) {
      const h = HANDS[name]!;
      let tidy = NaN;
      // `old`: tidily in the realistic car, which is the tidy line everything is held against.
      for (const way of text('style', 'old,tidy,slide').split(',')) {
        const sim = way === 'old' ? realistic : arcade;
        const style = (way === 'old' ? 'tidy' : way) as Style;
        const goal = (style === 'tidy' ? 'time' : text('goal', 'neat')) as Goal;
        const plan = learn(sim, x, h, stick, style, goal, o);
        const s = judge(sim, x, plan, h, stick, style, num('n', 40));
        if (way === 'old') tidy = s.time;
        console.log(`${String(i).padStart(2)} ${x.name.padEnd(26)} ${name.padEnd(9)} ${stick ? 'stick' : 'keys '} ${way.padEnd(5)} ${line(s)}${way === 'old' ? '' : `  against tidy ${(100 * (s.time / tidy - 1)).toFixed(1)} % (all ${(100 * (s.all / tidy - 1)).toFixed(1)} %)`}`);
        if (args.includes('show')) console.log(JSON.stringify(plan, (_, v) => (typeof v === 'number' ? Number(v.toFixed(2)) : v)), '\n', run(sim, x, plan, h, stick, 900001, style, true).log);
      }
    }
  }
}
