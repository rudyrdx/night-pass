// Compare variants of the car on the balance numbers.
//   node --import tsx tools/sim/q2.ts "muRearScale=1.03 arbRear=4000" ...
import * as m from '../../tests/sim/measure.ts';
import { CAR } from '../../src/sim/index.ts';
const base = { ...CAR };
for (const v of process.argv.slice(2)) {
  Object.assign(CAR, base);
  for (const a of v.split(' ').filter(Boolean)) { const [k, x] = a.split('='); (CAR as unknown as Record<string, number>)[k!] = Number(x); }
  const a = m.cornering(1), b = m.cornering(m.DAMP), l = m.liftOff(80, m.DAMP, 2), l3 = m.liftOff(97, m.DAMP, 3), h = m.handbrakeTurn(50, m.DAMP);
  const st = [100, 130, 150].map((s) => [1, m.DAMP, 0.6].map((g) => { const r = m.keyStep(s, g, 'full'); return `${r.slide.toFixed(0)}/${r.straight.toFixed(1)}`; }).join(' ')).join(' | ');
  console.log(`${v || 'as is'}\n   g ${a.g.toFixed(3)} / ${b.g.toFixed(3)}  front-rear ${(a.front - a.rear).toFixed(1)} / ${(b.front - b.rear).toFixed(1)}  roll ${a.rollPerG.toFixed(1)}  lift ${(l.yawRise * 100).toFixed(0)} % / ${(l3.yawRise * 100).toFixed(0)} %  handbrake ${h.turned.toFixed(0)}  power off/on ${m.powerSlide(45, m.DAMP, false).slide.toFixed(0)}/${m.powerSlide(45, m.DAMP, true).slide.toFixed(0)}  flick ${(m.flick(80, m.DAMP) * 100).toFixed(0)} %\n   keys full throttle slide/straight ${st}`);
}
