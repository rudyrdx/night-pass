// Prints a time series of one manoeuvre, for diagnosis.
//   pnpm exec tsx tools/handling/trace.ts step 160 flat       keyboard step, throttle key holding speed
//   pnpm exec tsx tools/handling/trace.ts step 160 coast
//   pnpm exec tsx tools/handling/trace.ts clumsy 90
// Extra args "name=value" override car parameters, e.g. muRearScale=1.06
// Owner: handling director (T4).
import { createVehicleSim } from '../../src/sim/index.ts';
import { createPad } from './pad';
import { DEG, DT, G, KMH, bodySlip, controls, yawRateRight } from './util';

const [mode = 'step', kmhArg = '120', variant = 'flat', ...rest] = process.argv.slice(2);
const car: Record<string, number> = {};
for (const a of [variant, ...rest]) {
  const m = /^(\w+)=(-?[\d.]+)$/.exec(a);
  if (m) car[m[1]] = Number(m[2]);
}
const v = Number(kmhArg) * KMH;
const sim = createVehicleSim(createPad({ grip: 0.78 }), { car: car as never });
sim.reset({ s: 0, d: 0, speed: v });
const c = controls();
const flat = variant !== 'coast';

function line(t: number): void {
  const st = sim.state;
  const w = st.wheels;
  const fa = ((w[0].slipAngle + w[1].slipAngle) / 2 / DEG).toFixed(1);
  const ra = ((w[2].slipAngle + w[3].slipAngle) / 2 / DEG).toFixed(1);
  const rs = Math.max(w[2].slipRatio, w[3].slipRatio).toFixed(3);
  console.log(
    `${t.toFixed(2).padStart(5)}  key ${String(c.steer).padStart(2)} thr ${c.throttle}  v ${(st.speed / KMH).toFixed(0).padStart(3)}  steerIn ${st.steerInput.toFixed(2).padStart(5)}  wheel ${(w[0].steerAngle / DEG).toFixed(1).padStart(5)}  yaw ${(yawRateRight(st) / DEG).toFixed(1).padStart(6)}  beta ${(bodySlip(st) / DEG).toFixed(1).padStart(6)}  latG ${(st.localAcceleration[0] / G).toFixed(2).padStart(5)}  slipF ${fa.padStart(5)} slipR ${ra.padStart(5)}  rearSR ${rs}  slideR ${Math.max(w[2].slide, w[3].slide).toFixed(2)}  loadR ${w[2].load.toFixed(0)}/${w[3].load.toFixed(0)}  engThr ${st.engine.throttle.toFixed(2)} tc ${st.tcActive ? 1 : 0} g${st.gear}`,
  );
}

if (mode === 'step') {
  for (let i = 0; i < Math.round(2 / DT); i++) {
    c.throttle = sim.state.speed < v ? 1 : 0;
    sim.step(c);
  }
  const total = Math.round(3.5 / DT);
  for (let i = 0; i < total; i++) {
    const t = i * DT;
    c.steer = t < 1 ? 1 : 0;
    c.throttle = sim.state.speed < v && (flat || t >= 1) ? 1 : 0;
    sim.step(c);
    if (i % 12 === 11) line(t + DT);
  }
} else {
  c.throttle = 1;
  const total = Math.round(8 / DT);
  for (let i = 0; i < total; i++) {
    const t = i * DT;
    const phase = Math.floor(t / 0.8) % 4;
    c.steer = phase === 0 ? 1 : phase === 2 ? -1 : 0;
    sim.step(c);
    if (i % 24 === 23) line(t + DT);
  }
}
