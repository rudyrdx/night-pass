// Nose-first into a barrier at a steep angle and slow speed, then try to back out.
//   pnpm exec tsx tools/handling/stuck2.ts [step=300]
// stuck.ts hits barriers at a glancing angle (never stuck). The scripted
// beginners got wedged after spins, nose into the barrier. This reproduces that
// without a spin. Owner: handling (T4b).
import { createVehicleSim } from '../../src/sim/index.ts';
import { createTrack } from '../../src/track/index.ts';
import type { TrackFrame } from '../../src/core/types';
import { DEG, DT, KMH, controls, groundSpeed, heading, wrap } from './util';

const step = Number(process.argv[2] ?? 300);
const verbose = process.argv.includes('verbose');
const track = createTrack();
const fr = { s: 0, position: [0, 0, 0], tangent: [0, 0, 0], right: [0, 0, 0], up: [0, 0, 0], halfWidth: 0, leftLimit: 0, rightLimit: 0, leftBarrier: 'none', rightBarrier: 'none', curvature: 0, grade: 0, bank: 0 } as TrackFrame;

let stuckCount = 0;
let total = 0;
for (let s0 = 40; s0 < track.length - 40; s0 += step) {
  for (const side of [-1, 1]) {
    const sim = createVehicleSim(track);
    sim.reset({ s: s0, d: 0, speed: 4 });
    const c = controls();
    const relNow = (): number => {
      track.frameAt(sim.state.s, fr);
      return wrap(heading(sim.state) - Math.atan2(-fr.tangent[0], -fr.tangent[2])) / DEG;
    };
    // full lock toward the barrier at walking pace until the nose is well across the road, then drive in
    c.steer = side;
    let hit = 0;
    const ev: { type: string; speed?: number }[] = [];
    for (let i = 0; i < Math.round(9 / DT); i++) {
      c.throttle = groundSpeed(sim.state) < 4.5 ? 1 : 0;
      if (Math.abs(relNow()) > 65) c.steer = 0;
      sim.step(c);
      ev.length = 0;
      sim.drainEvents(ev as never);
      for (const e of ev) if (e.type === 'impact') hit = Math.max(hit, e.speed ?? 0);
      if (hit > 0 && groundSpeed(sim.state) < 0.3) break;
    }
    c.steer = 0;
    c.throttle = 1;
    for (let i = 0; i < Math.round(1.5 / DT); i++) sim.step(c);
    c.throttle = 0;
    for (let i = 0; i < Math.round(1.5 / DT); i++) sim.step(c);
    if (hit === 0) continue;
    total++;
    const rel = relNow();
    const st = sim.state;
    const gap = side < 0 ? st.d - fr.leftLimit : fr.rightLimit - st.d;
    const x0 = st.position[0];
    const z0 = st.position[2];
    const far = (): number => Math.hypot(sim.state.position[0] - x0, sim.state.position[2] - z0);
    const log: string[] = [];
    const phase = (name: string, seconds: number): number => {
      let m = 0;
      for (let i = 0; i < Math.round(seconds / DT); i++) {
        sim.step(c);
        m = Math.max(m, far());
        if (verbose && i % 60 === 0) {
          const w = sim.state.wheels;
          log.push(`      ${name} t+${(i * DT).toFixed(1)} gear ${sim.state.gear} v ${(sim.state.speed / KMH).toFixed(1)} km/h rpm ${sim.state.engine.rpm.toFixed(0)} thr ${sim.state.engine.throttle.toFixed(2)} clutch ${sim.state.clutch.toFixed(2)} tc ${sim.state.tcActive ? 1 : 0} scrape ${sim.state.scrape.toFixed(2)} d ${sim.state.d.toFixed(2)} wheelspeed rear ${(w[2].angularVelocity * 0.3).toFixed(1)}/${(w[3].angularVelocity * 0.3).toFixed(1)} m/s fx rear ${w[2].fx.toFixed(0)}/${w[3].fx.toFixed(0)} N load ${w.map((x) => x.load.toFixed(0)).join('/')} grounded ${w.map((x) => (x.grounded ? 1 : 0)).join('')}`);
        }
      }
      return m;
    };
    // reverse: brake key held from rest
    c.brake = 1;
    const rev = phase('reverse', 4);
    c.brake = 0;
    c.throttle = 1;
    const fwd = phase('throttle', 3);
    c.throttle = 0;
    c.brake = 1;
    c.steer = -side;
    const revSteer = phase('reverse+steer', 4);
    const best = Math.max(rev, fwd, revSteer);
    const stuck = best < 1.5;
    if (stuck) stuckCount++;
    console.log(`${stuck ? 'STUCK' : 'free '} s=${st.s.toFixed(0).padStart(4)} ${side < 0 ? 'left ' : 'right'} ${(side < 0 ? fr.leftBarrier : fr.rightBarrier).padEnd(9)} nose ${rel.toFixed(0).padStart(4)} deg to the road, centre ${gap.toFixed(2)} m from the limit, hit ${hit.toFixed(1)} m/s | farthest from rest: reverse ${rev.toFixed(1)} m, then throttle ${fwd.toFixed(1)} m, then reverse+steer ${revSteer.toFixed(1)} m`);
    if (verbose && stuck) for (const l of log.slice(0, 14)) console.log(l);
  }
}
console.log(`nose-in sites: ${total}, stuck: ${stuckCount}`);
