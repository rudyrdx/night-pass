// What held keys do at the first real bend after the start straight.
//   pnpm exec tsx tools/handling/bend.ts
// A beginner arrives, and holds some combination of keys for a second or so.
// Reports body slip, spins and barrier contact for each. Owner: handling (T4b).
import { createVehicleSim } from '../../src/sim/index.ts';
import { createTrack } from '../../src/track/index.ts';
import type { TrackFrame } from '../../src/core/types';
import { DEG, DT, KMH, bodySlip, controls, groundSpeed, heading, wrap } from './util';

const track = createTrack();
const fr = { s: 0, position: [0, 0, 0], tangent: [0, 0, 0], right: [0, 0, 0], up: [0, 0, 0], halfWidth: 0, leftLimit: 0, rightLimit: 0, leftBarrier: 'none', rightBarrier: 'none', curvature: 0, grade: 0, bank: 0 } as TrackFrame;
// first bend tighter than 250 m radius after the grid
let s0 = track.gridS;
let dir = 1;
let kPeak = 0;
for (let s = track.gridS + 50; s < track.length; s += 1) {
  track.frameAt(s, fr);
  if (Math.abs(fr.curvature) > 0.004) {
    s0 = s;
    dir = Math.sign(fr.curvature);
    for (let t = s; t < s + 200; t++) {
      track.frameAt(t, fr);
      kPeak = Math.max(kPeak, Math.abs(fr.curvature));
    }
    break;
  }
}
console.log(`first bend starts at s=${s0.toFixed(0)}, turns ${dir > 0 ? 'right' : 'left'}, tightest radius ${(1 / kPeak).toFixed(0)} m. Arrive 45 m before it, hold the keys for the time shown, then let go of everything for 2 s.`);
type Combo = { name: string; thr: number; brk: number; steer: boolean; hold: number };
const combos: Combo[] = [
  { name: 'steer key only (coasting)', thr: 0, brk: 0, steer: true, hold: 1.2 },
  { name: 'throttle + steer', thr: 1, brk: 0, steer: true, hold: 1.2 },
  { name: 'brake + steer', thr: 0, brk: 1, steer: true, hold: 1.2 },
  { name: 'brake + steer, long', thr: 0, brk: 1, steer: true, hold: 2.2 },
  { name: 'throttle + steer, long', thr: 1, brk: 0, steer: true, hold: 2.5 },
];
for (const kmh of [70, 95, 120]) {
  for (const cb of combos) {
    const sim = createVehicleSim(track);
    sim.reset({ s: s0 - 45, d: 0, speed: kmh * KMH });
    const c = controls();
    c.throttle = 1;
    for (let i = 0; i < Math.round((45 / (kmh * KMH) - 0.1) / DT); i++) sim.step(c);
    let betaMax = 0;
    let spun = false;
    let hit = '';
    let tcTime = 0;
    let gearMin = 9;
    let gearStart = sim.state.gear;
    const ev: { type: string; speed?: number; barrier?: string }[] = [];
    const total = Math.round((cb.hold + 2) / DT);
    for (let i = 0; i < total; i++) {
      const holding = i < Math.round(cb.hold / DT);
      c.throttle = holding ? cb.thr : 0;
      c.brake = holding ? cb.brk : 0;
      c.steer = holding && cb.steer ? dir : 0;
      sim.step(c);
      const st = sim.state;
      const v = groundSpeed(st);
      const b = Math.abs(bodySlip(st)) / DEG;
      if (v > 4) betaMax = Math.max(betaMax, b);
      if (v > 4 && b > 45) spun = true;
      if (st.tcActive) tcTime += DT;
      gearMin = Math.min(gearMin, st.gear);
      ev.length = 0;
      sim.drainEvents(ev as never);
      for (const e of ev) if (e.type === 'impact' && (e.speed ?? 0) > 1 && !hit) hit = `${e.barrier} ${(e.speed ?? 0).toFixed(1)} m/s at s=${st.s.toFixed(0)}`;
    }
    track.frameAt(sim.state.s, fr);
    const nose = wrap(heading(sim.state) - Math.atan2(-fr.tangent[0], -fr.tangent[2])) / DEG;
    console.log(`${String(kmh).padStart(3)} km/h  ${cb.name.padEnd(26)} ${cb.hold.toFixed(1)} s: ${spun ? 'SPIN' : 'ok  '} body slip up to ${betaMax.toFixed(0).padStart(2)} deg, ends ${(groundSpeed(sim.state) / KMH).toFixed(0).padStart(3)} km/h, nose ${nose.toFixed(0).padStart(4)} deg to the road, d ${sim.state.d.toFixed(1).padStart(5)}, gear ${gearStart}>${gearMin}, traction control ${tcTime.toFixed(1)} s, barrier: ${hit || 'none'}`);
  }
}
