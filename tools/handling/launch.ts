// W and nothing else from the grid: does the car go straight and reach speed?
//   pnpm exec tsx tools/handling/launch.ts                 summary + trace every 0.5 s
//   pnpm exec tsx tools/handling/launch.ts tc=0            traction control off
//   pnpm exec tsx tools/handling/launch.ts help=0          steering help off
//   pnpm exec tsx tools/handling/launch.ts analog          same with analog controls (no keyboard shaping)
//   pnpm exec tsx tools/handling/launch.ts d=1.5           start 1.5 m right of the centre line
//   pnpm exec tsx tools/handling/launch.ts dry             createTrack({ wetness: 0 })
//   pnpm exec tsx tools/handling/launch.ts quiet           summary only
// Owner: handling (T4b).
import { createVehicleSim } from '../../src/sim/index.ts';
import { createTrack } from '../../src/track/index.ts';
import type { Assists, SurfaceSample, TrackFrame } from '../../src/core/types';
import { DEG, DT, KMH, controls, groundSpeed, heading, wrap, yawRateRight } from './util';

const args = process.argv.slice(2);
const num = (name: string, fallback: number): number => {
  const m = args.map((a) => new RegExp(`^${name}=(-?[\\d.]+)$`).exec(a)).find(Boolean);
  return m ? Number(m[1]) : fallback;
};
const quiet = args.includes('quiet');
const analog = args.includes('analog');
const car: Record<string, number> = {};
for (const a of args) {
  const m = /^car\.(\w+)=(-?[\d.]+)$/.exec(a);
  if (m) car[m[1]] = Number(m[2]);
}
const assists: Partial<Assists> = {};
if (num('tc', 1) === 0) assists.tractionControl = false;
if (num('help', -1) >= 0) assists.steeringHelp = num('help', 0.6);
if (num('abs', 1) === 0) assists.abs = false;
if (num('auto', 1) === 0) assists.autoShift = false;
if (num('stab', 0) === 1) assists.stability = true;
// `bump=N`: press shift-up once at step N (what a stray shift key event would do: the gearbox goes manual)
const bumpAt = num('bump', -1);
// `shiftdown=N`: press shift-down once at step N
const downAt = num('shiftdown', -1);
const d0 = num('d', 0);
const seconds = num('t', 30);

const track = args.includes('dry') ? createTrack({ wetness: 0 }) : createTrack();
const fr = { s: 0, position: [0, 0, 0], tangent: [0, 0, 0], right: [0, 0, 0], up: [0, 0, 0], halfWidth: 0, leftLimit: 0, rightLimit: 0, leftBarrier: 'none', rightBarrier: 'none', curvature: 0, grade: 0, bank: 0 } as TrackFrame;
const sm = { height: 0, normal: [0, 1, 0], kind: 'asphalt', wetness: 0, grip: 1, rollingResistance: 0, roughness: 0, s: 0, d: 0, onRoad: true } as SurfaceSample;

const sim = createVehicleSim(track, { car: car as never, assists });
sim.reset({ s: track.gridS, d: d0 });
const c = controls(analog);
c.throttle = 1;
const ev: { type: string; speed?: number; barrier?: string }[] = [];

let vMax = 0;
let dMin = 0;
let dMax = 0;
let relMax = 0;
let t100 = NaN;
let firstHit = '';
let tcTime = 0;
let firstTc = NaN;
let firstYaw = NaN; // first time |yaw rate| passes 3 deg/s
let firstSteer = NaN; // first time |steerInput| passes 0.05 with no key
let gripSpreadMax = 0;
let gripSpreadAt = 0;
const rows: string[] = [];
const g = [0, 0, 0, 0];
for (let i = 0; i < Math.round(seconds / DT); i++) {
  c.shiftUp = i === bumpAt;
  c.shiftDown = i === downAt;
  sim.step(c);
  const st = sim.state;
  const v = groundSpeed(st);
  track.frameAt(st.s, fr);
  const rel = wrap(heading(st) - Math.atan2(-fr.tangent[0], -fr.tangent[2])) / DEG;
  for (let k = 0; k < 4; k++) {
    track.sampleSurface(st.wheels[k].position[0], st.wheels[k].position[2], sm, st.s);
    g[k] = sm.grip;
  }
  const spread = Math.abs((g[0] + g[2]) / 2 - (g[1] + g[3]) / 2);
  if (spread > gripSpreadMax) {
    gripSpreadMax = spread;
    gripSpreadAt = st.s;
  }
  vMax = Math.max(vMax, v);
  dMin = Math.min(dMin, st.d - d0);
  dMax = Math.max(dMax, st.d - d0);
  relMax = Math.max(relMax, Math.abs(rel));
  if (Number.isNaN(t100) && v >= 100 * KMH) t100 = st.time;
  if (st.tcActive) {
    tcTime += DT;
    if (Number.isNaN(firstTc)) firstTc = st.time;
  }
  if (Number.isNaN(firstYaw) && Math.abs(yawRateRight(st)) > 3 * DEG) firstYaw = st.time;
  if (Number.isNaN(firstSteer) && Math.abs(st.steerInput) > 0.05) firstSteer = st.time;
  ev.length = 0;
  sim.drainEvents(ev as never);
  for (const e of ev) if (e.type === 'impact' && !firstHit && (e.speed ?? 0) > 1) firstHit = `${e.barrier} at t=${st.time.toFixed(1)} s, s=${st.s.toFixed(0)}, ${(e.speed ?? 0).toFixed(1)} m/s`;
  const every = st.time < 6 ? 30 : 60;
  if (!quiet && i % every === 0) {
    const w = st.wheels;
    rows.push(
      `t ${st.time.toFixed(2).padStart(5)} s ${st.s.toFixed(0).padStart(4)} d ${st.d.toFixed(2).padStart(5)} v ${(v / KMH).toFixed(0).padStart(3)} g${st.gear} rpm ${st.engine.rpm.toFixed(0).padStart(4)} thr ${st.engine.throttle.toFixed(2)} tc ${st.tcActive ? 1 : 0} | nose ${rel.toFixed(1).padStart(5)} yaw ${(yawRateRight(st) / DEG).toFixed(1).padStart(5)} steerIn ${st.steerInput.toFixed(2).padStart(5)} wheel ${(st.steeringWheelAngle / DEG).toFixed(0).padStart(4)} | grip ${g.map((x) => x.toFixed(2)).join('/')} wet ${w.map((x) => x.wetness.toFixed(1)).join('/')} ${w[0].surface[0]}${w[1].surface[0]}${w[2].surface[0]}${w[3].surface[0]} | slipR ${w[2].slipRatio.toFixed(2)}/${w[3].slipRatio.toFixed(2)} slide ${w.map((x) => x.slide.toFixed(1)).join('/')} fxR ${w[2].fx.toFixed(0)}/${w[3].fx.toFixed(0)} fyF ${w[0].fy.toFixed(0)}/${w[1].fy.toFixed(0)} fyR ${w[2].fy.toFixed(0)}/${w[3].fy.toFixed(0)} | grade ${(fr.grade * 100).toFixed(1)}% bank ${(fr.bank / DEG).toFixed(1)} curv ${fr.curvature.toFixed(4)}`,
    );
  }
}
const st = sim.state;
console.log(
  `W only from the grid (s=${track.gridS.toFixed(0)}, d=${d0}), ${seconds} s, ${analog ? 'analog' : 'keys'}, assists ${JSON.stringify(sim.getAssists())}${Object.keys(car).length ? ' car ' + JSON.stringify(car) : ''}`,
);
console.log(
  `  top speed ${(vMax / KMH).toFixed(0)} km/h; 100 km/h at ${Number.isNaN(t100) ? 'never' : t100.toFixed(1) + ' s'}; ended at s=${st.s.toFixed(0)} d=${st.d.toFixed(2)} v=${(groundSpeed(st) / KMH).toFixed(0)} km/h; sideways travel ${dMin.toFixed(2)} .. ${dMax.toFixed(2)} m; nose off the road direction by up to ${relMax.toFixed(1)} deg; first barrier hit: ${firstHit || 'none'}`,
);
console.log(
  `  traction control active ${tcTime.toFixed(1)} s (first at ${Number.isNaN(firstTc) ? 'never' : firstTc.toFixed(2) + ' s'}); yaw rate first above 3 deg/s at ${Number.isNaN(firstYaw) ? 'never' : firstYaw.toFixed(2) + ' s'}; steering input first off zero at ${Number.isNaN(firstSteer) ? 'never' : firstSteer.toFixed(2) + ' s'}; largest left/right grip difference under the wheels ${gripSpreadMax.toFixed(2)} at s=${gripSpreadAt.toFixed(0)}`,
);
for (const r of rows) console.log(r);
