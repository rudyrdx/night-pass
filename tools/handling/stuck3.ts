// Spin into a barrier (handbrake + steer at speed), come to rest, try to drive away.
//   pnpm exec tsx tools/handling/stuck3.ts [step=250] [verbose]
// This is how the scripted beginners got wedged on the circuit: sideways or
// backwards into the barrier after a spin. Owner: handling (T4b).
import { createVehicleSim } from '../../src/sim/index.ts';
import { createTrack } from '../../src/track/index.ts';
import type { TrackFrame } from '../../src/core/types';
import { DEG, DT, KMH, controls, groundSpeed, heading, wrap } from './util';

const step = Number(process.argv.find((a) => /^\d+$/.test(a)) ?? 250);
const verbose = process.argv.includes('verbose');
const track = createTrack();
const fr = { s: 0, position: [0, 0, 0], tangent: [0, 0, 0], right: [0, 0, 0], up: [0, 0, 0], halfWidth: 0, leftLimit: 0, rightLimit: 0, leftBarrier: 'none', rightBarrier: 'none', curvature: 0, grade: 0, bank: 0 } as TrackFrame;

let total = 0;
let stuckCount = 0;
let inside = 0;
const lines: string[] = [];
for (let s0 = 40; s0 < track.length - 40; s0 += step) {
  for (const v0 of [16, 22, 28]) {
    for (const side of [-1, 1]) {
      const sim = createVehicleSim(track);
      sim.reset({ s: s0, d: 0, speed: v0 });
      const c = controls();
      const ev: { type: string; speed?: number }[] = [];
      let hit = 0;
      c.steer = side;
      c.throttle = 0;
      for (let i = 0; i < Math.round(8 / DT); i++) {
        c.handbrake = i < Math.round(0.9 / DT) ? 1 : 0;
        sim.step(c);
        ev.length = 0;
        sim.drainEvents(ev as never);
        for (const e of ev) if (e.type === 'impact') hit = Math.max(hit, e.speed ?? 0);
        if (i > 240 && groundSpeed(sim.state) < 0.15) break;
      }
      c.steer = 0;
      c.handbrake = 0;
      for (let i = 0; i < 120; i++) sim.step(c);
      if (hit < 1) continue;
      total++;
      const st = sim.state;
      track.frameAt(st.s, fr);
      const rel = wrap(heading(st) - Math.atan2(-fr.tangent[0], -fr.tangent[2])) / DEG;
      const gapL = st.d - fr.leftLimit;
      const gapR = fr.rightLimit - st.d;
      const gap = Math.min(gapL, gapR);
      const barrier = gapL < gapR ? fr.leftBarrier : fr.rightBarrier;
      // a car 1.66 m wide and about 4.3 m long cannot have its centre closer than this to a flat wall
      const a = Math.abs(rel) * DEG;
      const need = Math.abs(Math.sin(a)) * 2.1 + Math.abs(Math.cos(a)) * 0.8;
      const embedded = gap < need - 0.25;
      if (embedded) inside++;
      const x0 = st.position[0];
      const z0 = st.position[2];
      const log: string[] = [];
      const phase = (name: string, seconds: number): number => {
        let m = 0;
        for (let i = 0; i < Math.round(seconds / DT); i++) {
          sim.step(c);
          m = Math.max(m, Math.hypot(sim.state.position[0] - x0, sim.state.position[2] - z0));
          if (verbose && i % 90 === 0) {
            const w = sim.state.wheels;
            log.push(`      ${name} +${(i * DT).toFixed(1)}s gear ${sim.state.gear} v ${(sim.state.speed / KMH).toFixed(1)} km/h rpm ${sim.state.engine.rpm.toFixed(0)} thr ${sim.state.engine.throttle.toFixed(2)} clutch ${sim.state.clutch.toFixed(2)} tc ${sim.state.tcActive ? 1 : 0} scrape ${sim.state.scrape.toFixed(2)} d ${sim.state.d.toFixed(2)} y ${sim.state.position[1].toFixed(2)} rear wheel speed ${(w[2].angularVelocity * 0.3).toFixed(1)}/${(w[3].angularVelocity * 0.3).toFixed(1)} m/s fx ${w.map((x) => x.fx.toFixed(0)).join('/')} load ${w.map((x) => x.load.toFixed(0)).join('/')} grounded ${w.map((x) => (x.grounded ? 1 : 0)).join('')} surface ${w.map((x) => x.surface).join('/')}`);
          }
        }
        return m;
      };
      c.throttle = 1;
      const fwd = phase('throttle', 3);
      c.throttle = 0;
      c.brake = 1;
      const rev = phase('reverse', 4);
      c.steer = gapL < gapR ? 1 : -1;
      const revSteer = phase('reverse+steer away', 3);
      c.brake = 0;
      c.throttle = 1;
      const fwdSteer = phase('throttle+steer away', 3);
      const stuck = Math.max(fwd, rev, revSteer, fwdSteer) < 1.5;
      if (stuck) stuckCount++;
      if (stuck || embedded) {
        lines.push(`${stuck ? 'STUCK' : 'free '} from s=${s0} at ${(v0 / KMH).toFixed(0)} km/h ${side < 0 ? 'left' : 'right'}: rests s=${st.s.toFixed(0)} d=${st.d.toFixed(2)} (limits ${fr.leftLimit.toFixed(2)} / ${fr.rightLimit.toFixed(2)}, ${barrier}) nose ${rel.toFixed(0)} deg to the road; centre ${gap.toFixed(2)} m from the limit, a car at that angle needs ${need.toFixed(2)} m${embedded ? ' -> INSIDE the barrier' : ''}; hit ${hit.toFixed(1)} m/s | moved: throttle ${fwd.toFixed(1)}, reverse ${rev.toFixed(1)}, reverse+steer ${revSteer.toFixed(1)}, throttle+steer ${fwdSteer.toFixed(1)} m`);
        if (verbose && stuck && lines.length < 40) for (const l of log.slice(0, 8)) lines.push(l);
      }
    }
  }
}
console.log(`spins into a barrier: ${total}; came to rest inside the barrier line: ${inside}; could not drive away (under 1.5 m in four tries): ${stuckCount}`);
for (const l of lines.slice(0, 60)) console.log(l);
