// Parameter exploration: one scorecard line per car / assist variant.
//   pnpm exec tsx tools/handling/explore.ts [set]
// Owner: handling director (T4). Never edits src/sim; variants go in through SimOptions.
import { createVehicleSim } from '../../src/sim/index.ts';
import type { Assists, Track } from '../../src/core/types';
import {
  ENTRY_CASES,
  circleLimit,
  keyStep,
  testClumsy,
  testFlick,
  testHandbrake,
  testLiftOff,
  testPowerOn,
  testRotatedEntry,
  type MakeSim,
} from './tests';

interface Variant {
  name: string;
  car?: Record<string, number>;
  assists?: Partial<Assists>;
}

const sets: Record<string, Variant[]> = {
  rear: [
    { name: 'baseline' },
    { name: 'rear grip +4 %', car: { muRearScale: 1.04 } },
    { name: 'rear grip +8 %', car: { muRearScale: 1.08 } },
    { name: 'rear grip +12 %', car: { muRearScale: 1.12 } },
  ],
  help: [
    { name: 'help 0.7 (default)' },
    { name: 'help 0', assists: { steeringHelp: 0 } },
    { name: 'help 0.35', assists: { steeringHelp: 0.35 } },
    { name: 'help 0.5', assists: { steeringHelp: 0.5 } },
    { name: 'help 1', assists: { steeringHelp: 1 } },
  ],
  roll: [
    { name: 'baseline' },
    { name: 'roll centres 0.06 / 0.08', car: { rollCentreFront: 0.06, rollCentreRear: 0.08 } },
    { name: 'front bar x1.5', car: { arbFront: 9800 } },
    { name: 'front bar x1.5, rc 0.06/0.08', car: { arbFront: 9800, rollCentreFront: 0.06, rollCentreRear: 0.08 } },
    { name: 'rear bar 0, front x1.5', car: { arbFront: 9800, arbRear: 0 } },
  ],
  combo: [
    { name: 'baseline' },
    { name: 'rear +6 %, help 0.35', car: { muRearScale: 1.06 }, assists: { steeringHelp: 0.35 } },
    { name: 'rear +8 %, help 0.35', car: { muRearScale: 1.08 }, assists: { steeringHelp: 0.35 } },
    { name: 'rear +8 %, help 0.5', car: { muRearScale: 1.08 }, assists: { steeringHelp: 0.5 } },
    { name: 'rear +6 %, front bar x1.5, help 0.35', car: { muRearScale: 1.06, arbFront: 9800 }, assists: { steeringHelp: 0.35 } },
    { name: 'rear +10 %, help 0.35', car: { muRearScale: 1.1 }, assists: { steeringHelp: 0.35 } },
  ],
};

sets.lift = [
  { name: 'current' },
  { name: 'B: rear +8 %, help 0.6, tc 0.10', car: { muRearScale: 1.08, tcSlip: 0.1 }, assists: { steeringHelp: 0.6 } },
  { name: 'B + rear bar 2000', car: { muRearScale: 1.08, tcSlip: 0.1, arbRear: 2000 }, assists: { steeringHelp: 0.6 } },
  { name: 'B + rear bar 2000 + coast lock 0.05', car: { muRearScale: 1.08, tcSlip: 0.1, arbRear: 2000, lsdCoast: 0.05 }, assists: { steeringHelp: 0.6 } },
  { name: 'B + rear bar 2000 + engine braking x1.5', car: { muRearScale: 1.08, tcSlip: 0.1, arbRear: 2000, frictionBase: 15, frictionPerRpm: 0.00975 }, assists: { steeringHelp: 0.6 } },
  { name: 'rear +5 %, help 0.6, tc 0.10, rear bar 2000', car: { muRearScale: 1.05, tcSlip: 0.1, arbRear: 2000 }, assists: { steeringHelp: 0.6 } },
  { name: 'rear +5 %, help 0.6, tc 0.10, rear bar 2000, engine braking x1.5', car: { muRearScale: 1.05, tcSlip: 0.1, arbRear: 2000, frictionBase: 15, frictionPerRpm: 0.00975 }, assists: { steeringHelp: 0.6 } },
];

const args = process.argv.slice(2);
const setName = args.find((a) => !a.startsWith('--')) ?? 'rear';
const withEntry = args.includes('--entry');
let variants = sets[setName];
if (!variants) {
  // ad hoc: name=value pairs make one variant, e.g. muRearScale=1.08 help=0.35
  const car: Record<string, number> = {};
  const assists: Partial<Assists> = {};
  for (const a of args) {
    const m = /^(\w+)=(-?[\d.]+)$/.exec(a);
    if (!m) continue;
    if (m[1] === 'help') assists.steeringHelp = Number(m[2]);
    else car[m[1]] = Number(m[2]);
  }
  variants = [{ name: 'baseline' }, { name: args.filter((a) => a.includes('=')).join(' '), car, assists }];
}

const n1 = (v: number, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : ' - ');
for (const v of variants) {
  const make: MakeSim = (track: Track) => createVehicleSim(track, { car: v.car as never, assists: v.assists });
  const lim = circleLimit(make, 0.78, 40);
  const dry = circleLimit(make, 1, 40);
  const limitG = lim.latG > 0.4 ? lim.latG : 0.7;
  const steps = [80, 120, 160].map((k) => keyStep(make, k, limitG, 0.78, true));
  const coast = keyStep(make, 160, limitG, 0.78, false);
  const clumsy = testClumsy(make);
  const lift = testLiftOff(make, limitG)[0];
  const flick = testFlick(make)[0];
  const hb = testHandbrake(make)[0];
  const power = testPowerOn(make);
  console.log(`\n=== ${v.name} ===`);
  console.log(`limit: damp ${n1(lim.latG, 2)} g (front ${n1(lim.front)} / rear ${n1(lim.rear)} deg, ${lim.end}); dry ${n1(dry.latG, 2)} g`);
  console.log(
    `key held 1 s, throttle key down: ` +
      steps.map((r, i) => `${[80, 120, 160][i]} km/h slip ${n1(r.betaMax)} deg, straight after ${n1(r.settle, 2)} s${r.spin ? ' SPUN' : ''}`).join(' | ') +
      ` | 160 throttle closed: slip ${n1(coast.betaMax)} deg, ${n1(coast.settle, 2)} s${coast.spin ? ' SPUN' : ''}`,
  );
  console.log(`clumsy: ` + clumsy.map((r) => `${r.id} ${r.data ? (r.data.spins !== undefined ? `spins ${r.data.spins}, slip ${n1(r.data.beta, 0)}` : `slip ${n1(r.data.beta, 0)}`) : '?'}`).join(' | '));
  console.log(
    `lift-off: tightens ${n1((lift.data?.rise ?? NaN) * 100, 0)} %, slip +${n1(lift.data?.betaGrow ?? NaN)} deg${lift.data?.spin ? ' SPUN' : ''}${lift.data?.steady ? '' : ' (setup not steady)'} | flick: +${n1(((flick.data?.ratio ?? NaN) - 1) * 100, 0)} % yaw, slip ${n1(flick.data?.beta ?? NaN)} deg${flick.data?.spin ? ' SPUN' : ''} | handbrake: ${n1(hb.data?.rot ?? NaN, 0)} deg, drive back ${n1(hb.data?.driveBack ?? NaN, 2)} s | power in 2nd: TC off ${n1(power[0].data?.beta ?? NaN)} deg, TC on ${n1(power[1].data?.beta ?? NaN)} deg`,
  );
  if (withEntry) {
    for (const ec of ENTRY_CASES) {
      const r = testRotatedEntry(make, limitG, ec)[0];
      console.log(`entry ${ec.label}: tidy ${n1(r.data?.tidy ?? NaN, 3)} s, rotated ${n1(r.data?.rotated ?? NaN, 3)} s, gain ${n1(r.data?.gain ?? NaN, 3)} s; later braking: ${r.data?.lateOff} off road, ${r.data?.lateSlow} slower, ${r.data?.lateFast} still faster`);
    }
  }
}
