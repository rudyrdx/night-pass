// Can the car always get away from a barrier it has driven into?
//   pnpm exec tsx tools/handling/stuck.ts            every 150 m, both sides
//   pnpm exec tsx tools/handling/stuck.ts 50         every 50 m
// Drives into the barrier at an angle with a held steer key, lets the car come
// to rest, then tries what a player would: throttle, reverse, reverse with
// steering away, throttle with steering away. "Stuck" = moved less than 1 m in
// all of them. Owner: handling (T4b).
import { createVehicleSim } from '../../src/sim/index.ts';
import { createTrack } from '../../src/track/index.ts';
import type { TrackFrame } from '../../src/core/types';
import { DEG, DT, controls, groundSpeed, heading, wrap } from './util';

const step = Number(process.argv[2] ?? 150);
const track = createTrack();
const fr = { s: 0, position: [0, 0, 0], tangent: [0, 0, 0], right: [0, 0, 0], up: [0, 0, 0], halfWidth: 0, leftLimit: 0, rightLimit: 0, leftBarrier: 'none', rightBarrier: 'none', curvature: 0, grade: 0, bank: 0 } as TrackFrame;

interface Row {
  s0: number;
  side: string;
  s: number;
  d: number;
  barrier: string;
  rel: number;
  moved: number[];
  stuck: boolean;
  hitSpeed: number;
}
const rows: Row[] = [];
const run = (seconds: number, sim: ReturnType<typeof createVehicleSim>, c: ReturnType<typeof controls>): number => {
  const x0 = sim.state.position[0];
  const z0 = sim.state.position[2];
  let far = 0;
  for (let i = 0; i < Math.round(seconds / DT); i++) {
    sim.step(c);
    far = Math.max(far, Math.hypot(sim.state.position[0] - x0, sim.state.position[2] - z0));
  }
  return far;
};

for (let s0 = 20; s0 < track.length - 20; s0 += step) {
  for (const side of [-1, 1]) {
    const sim = createVehicleSim(track);
    sim.reset({ s: s0, d: 0, speed: 14 });
    const c = controls();
    // drive into the barrier
    c.steer = side;
    c.throttle = 1;
    let hit = 0;
    const ev: { type: string; speed?: number }[] = [];
    for (let i = 0; i < Math.round(3.5 / DT); i++) {
      sim.step(c);
      ev.length = 0;
      sim.drainEvents(ev as never);
      for (const e of ev) if (e.type === 'impact') hit = Math.max(hit, e.speed ?? 0);
    }
    // let go and come to rest
    c.steer = 0;
    c.throttle = 0;
    for (let i = 0; i < Math.round(3 / DT) && groundSpeed(sim.state) > 0.2; i++) sim.step(c);
    for (let i = 0; i < 60; i++) sim.step(c);
    const st = sim.state;
    track.frameAt(st.s, fr);
    const hTrack = Math.atan2(-fr.tangent[0], -fr.tangent[2]);
    const rel = wrap(heading(st) - hTrack) / DEG;
    const atWall = side < 0 ? st.d - fr.leftLimit : fr.rightLimit - st.d;
    const moved: number[] = [];
    // 1 throttle
    c.throttle = 1;
    moved.push(run(3, sim, c));
    // 2 reverse (brake key held from rest)
    c.throttle = 0;
    for (let i = 0; i < 90 && groundSpeed(sim.state) > 0.3; i++) sim.step(c);
    c.brake = 1;
    moved.push(run(3.5, sim, c));
    // 3 reverse, steering away from the barrier
    c.steer = -side;
    moved.push(run(3, sim, c));
    // 4 throttle, steering away
    c.brake = 0;
    c.throttle = 0;
    for (let i = 0; i < 90 && groundSpeed(sim.state) > 0.3; i++) sim.step(c);
    c.throttle = 1;
    moved.push(run(3, sim, c));
    const stuck = Math.max(...moved) < 1;
    if (atWall < 3.2 || stuck) rows.push({ s0, side: side < 0 ? 'left' : 'right', s: st.s, d: st.d, barrier: side < 0 ? fr.leftBarrier : fr.rightBarrier, rel, moved, stuck, hitSpeed: hit });
  }
}
const stuck = rows.filter((r) => r.stuck);
console.log(`circuit ${track.length.toFixed(0)} m, sites that reached a barrier: ${rows.length}, stuck (moved under 1 m with throttle, reverse, reverse+steer, throttle+steer): ${stuck.length}`);
for (const r of rows) {
  console.log(
    `${r.stuck ? 'STUCK ' : 'free  '} from s=${String(r.s0).padStart(4)} ${r.side.padEnd(5)} rests at s=${r.s.toFixed(0).padStart(4)} d=${r.d.toFixed(2).padStart(6)} ${r.barrier.padEnd(9)} nose ${r.rel.toFixed(0).padStart(4)} deg to the road, hit ${r.hitSpeed.toFixed(1)} m/s | moved: throttle ${r.moved[0].toFixed(1)} m, reverse ${r.moved[1].toFixed(1)} m, reverse+steer ${r.moved[2].toFixed(1)} m, throttle+steer ${r.moved[3].toFixed(1)} m`,
  );
}
