// What a short tap of a steer key does.   pnpm exec tsx tools/sim/taps.ts
import { tap } from '../../tests/sim/tap.ts';
console.log('km/h  tap ms  road wheels deg  yaw rate deg/s  car turned deg  metres across after 1 s');
for (const v of [40, 60, 80, 120]) for (const ms of [60, 100, 180, 300]) {
  const r = tap(v, ms);
  console.log(`${String(v).padStart(4)}  ${String(ms).padStart(6)}  ${r.wheel.toFixed(2).padStart(15)}  ${r.yaw.toFixed(1).padStart(14)}  ${r.turned.toFixed(2).padStart(14)}  ${r.across.toFixed(2).padStart(10)}`);
}
