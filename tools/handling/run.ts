// Runs the handling tests and prints a table.
//   pnpm exec tsx tools/handling/run.ts            everything
//   pnpm exec tsx tools/handling/run.ts quick      without the corner sweeps
//   pnpm exec tsx tools/handling/run.ts 13 17      only tests whose id starts with one of these
// Owner: handling director (T4).
import { writeFileSync } from 'node:fs';
import { createVehicleSim } from '../../src/sim/index.ts';
import type { Track } from '../../src/core/types';
import {
  ENTRY_CASES,
  testAccel,
  testBraking,
  testClumsy,
  testCornering,
  testFlick,
  testHandbrake,
  testHandbrakeHairpin,
  testKeyStep,
  testLiftOff,
  testParked,
  testPowerOn,
  testRotatedEntry,
  testStraight,
  testTopSpeed,
  type MakeSim,
  type Row,
} from './tests';
import { createPad } from './pad';
import { DT, controls } from './util';

const args = process.argv.slice(2);
const quick = args.includes('quick');
const only = args.filter((a) => a !== 'quick' && !a.startsWith('--'));
const want = (id: string) => only.length === 0 || only.some((o) => id.startsWith(o));
const outArg = args.find((a) => a.startsWith('--out='));

const make: MakeSim = (track: Track) => createVehicleSim(track);

const rows: Row[] = [];
const timings: string[] = [];
function section(ids: string[], fn: () => Row[]): void {
  if (!ids.some(want)) return;
  const t0 = performance.now();
  try {
    rows.push(...fn());
  } catch (e) {
    rows.push({ id: ids[0], test: 'CRASHED', value: String((e as Error).stack ?? e).slice(0, 600), target: '', pass: false });
  }
  timings.push(`${ids[0]}: ${((performance.now() - t0) / 1000).toFixed(1)} s`);
}

// How fast is the sim itself?
{
  const sim = make(createPad({ grip: 0.78 }));
  sim.reset({ s: 0, d: 0, speed: 25 });
  const c = controls();
  c.throttle = 1;
  const n = Math.round(30 / DT);
  const t0 = performance.now();
  for (let i = 0; i < n; i++) {
    c.steer = Math.floor(i / 120) % 2 ? 1 : -1;
    sim.step(c);
  }
  const ms = performance.now() - t0;
  timings.push(`sim speed: ${(30000 / ms).toFixed(0)}x real time (${((ms / n) * 1000).toFixed(1)} microseconds per step)`);
}

let limitG = 0.71;
section(['1'], () => testParked(make));
section(['2', '3', '14'], () => testAccel(make));
section(['4'], () => testTopSpeed(make));
section(['5', '7b'], () => testBraking(make));
section(['6', '7a'], () => {
  const r = testCornering(make);
  if (r.dampLimitG > 0.4) limitG = r.dampLimitG;
  return r.rows;
});
section(['8'], () => testKeyStep(make, limitG));
section(['10'], () => testLiftOff(make, limitG));
section(['11'], () => testPowerOn(make));
section(['12'], () => testHandbrake(make));
section(['15'], () => testClumsy(make));
section(['17'], () => testFlick(make));
section(['18'], () => testStraight(make));
if (!quick) {
  for (const ec of ENTRY_CASES) section([ec.id], () => testRotatedEntry(make, limitG, ec));
  section(['12b'], () => testHandbrakeHairpin(make, limitG));
}

const mark = (p: boolean | null) => (p === null ? '  ? ' : p ? ' ok ' : 'FAIL');
for (const r of rows) {
  console.log(`[${mark(r.pass)}] ${r.id.padEnd(7)} ${r.test}`);
  console.log(`          got:    ${r.value}`);
  if (r.target) console.log(`          target: ${r.target}`);
  if (r.note) console.log(`          note:   ${r.note}`);
}
const passed = rows.filter((r) => r.pass === true).length;
console.log(`\n${passed} of ${rows.length} checks pass. Damp cornering limit used: ${limitG.toFixed(2)} g.`);
console.log(timings.join(' | '));
if (outArg) writeFileSync(outArg.slice(6), JSON.stringify({ rows, limitG, timings }, null, 1));
