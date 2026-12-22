// A steer key held on the damp pad, step by step: wheel angle, slip front and rear, yaw rate, grip.
//   pnpm exec tsx tools/handling/held.ts 100 [seconds] [key=value ...] [sim=C:/copy/of/src/sim] [swap] [flat]
// Owner: handling.
import { pathToFileURL } from 'node:url';
import type { Track, VehicleSim } from '../../src/core/types';
import { createPad } from './pad';
import { DEG, DT, G, KMH, bodySlip, controls, groundSpeed, yawRateRight } from './util';

const args = process.argv.slice(2);
const other = args.find((a) => a.startsWith('sim='));
const path = other ? pathToFileURL(`${other.slice(4)}/index.ts`).href : '../../src/sim/index.ts';
const { createVehicleSim } = (await import(path)) as { createVehicleSim: (t: Track, o: object) => VehicleSim };
const car: Record<string, number> = {};
for (const a of args) {
  const m = /^(\w+)=(-?[\d.]+)$/.exec(a);
  if (m) car[m[1]!] = Number(m[2]);
}
const nums = args.filter((a) => /^[\d.]+$/.test(a)).map(Number);
const v = (nums[0] ?? 100) * KMH;
const seconds = nums[1] ?? 4;
const sim = createVehicleSim(createPad({ grip: 0.78 }), { car });
sim.reset({ s: 0, d: 0, speed: v });
const c = controls();
const st = sim.state;
for (let i = 0; i < 180; i++) {
  c.throttle = st.speed < v ? 1 : 0;
  sim.step(c);
}
const steps = Math.round(seconds / DT);
for (let i = 0; i < steps; i++) {
  const t = i * DT;
  c.steer = args.includes('swap') && t < 0.8 ? -1 : 1;
  if (args.includes('release') && t > seconds / 2) c.steer = 0;
  c.throttle = args.includes('flat') ? 1 : Math.min(1, Math.max(0, (v - st.speed) * 0.6 + 0.15));
  sim.step(c);
  if (i % (seconds > 2.5 ? 12 : 4) !== 0) continue;
  const w = st.wheels;
  const a = (x: number) => (x / DEG).toFixed(2).padStart(6);
  console.log(
    `t ${(t + DT).toFixed(3)} key ${c.steer} wheel ${a(st.steeringWheelAngle / 16)} of ${a(st.steeringWheelAngle / 16 / (st.steerInput || 1))}  front slip ${a((w[0].slipAngle + w[1].slipAngle) / 2)} rear ${a((w[2].slipAngle + w[3].slipAngle) / 2)}  body slip ${a(bodySlip(st))}  yaw ${a(yawRateRight(st))}/s  lat ${(st.localAcceleration[0] / G).toFixed(2)} g turn ${((groundSpeed(st) * yawRateRight(st)) / G).toFixed(2)} g  ${(st.speed * 3.6).toFixed(0)} km/h`,
  );
}
