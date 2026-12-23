// How far round can the car be and still be caught? Puts the standard car into a slide of a given angle and
// yaw rate and lets perfect hands (opposite lock at the fastest rate the wheel has) try, with several throttles.
//   node --import tsx tools/handling/drift-limits.ts [grip]
import { createVehicleSim } from '../../src/sim/index.ts';
import { straight } from '../../tests/sim/tracks.ts';
import { keys, slideAngle } from '../../tests/sim/probe.ts';
import { DEG } from './util';

const grip = Number(process.argv[2] ?? 0.78);
const RATE = 2;

/** Largest angle reached, or null when the car went round. Everything is mirrored: it slides to the right. */
function caught(kmh: number, angle: number, swing: number, throttle: number): number | null {
  const sim = createVehicleSim(straight({ grip }), { assists: { tractionControl: false, steeringHelp: 0, abs: true } });
  sim.reset({ s: 0, d: 0, speed: kmh / 3.6 });
  const inside = sim as unknown as { vx: number; vz: number; wy: number; driver: { angle: number; limit: number; steer: (...a: number[]) => void } };
  const { driver } = inside;
  const v = kmh / 3.6;
  // Nose along -Z, moving to the right of it by `angle`; the nose turns left (away) at `swing`.
  inside.vx = Math.sin(angle) * v;
  inside.vz = -Math.cos(angle) * v;
  inside.wy = swing;
  driver.steer = (dt, _i, _a, vf, vr, yaw) => {
    const front = Math.atan2(vr + 1.234 * yaw, Math.max(4, vf));
    driver.limit = 0.576;
    const want = Math.max(-0.576, Math.min(0.576, front + 0.1));
    driver.angle += Math.max(-RATE * dt, Math.min(RATE * dt, want - driver.angle));
  };
  const c = keys();
  c.throttle = throttle;
  let most = 0;
  for (let i = 0; i < 480; i++) {
    sim.step(c);
    const now = Math.abs(slideAngle(sim));
    most = Math.max(most, now);
    if (now > 1.4) return null;
    if (now < 10 * DEG) return most / DEG;
  }
  return most / DEG;
}

console.log(`grip ${grip}; largest angle reached when caught, or "spin"; best of throttle 0, 0.3, 0.6, 1 (which)`);
for (const kmh of [40, 60, 80, 100, 130]) {
  console.log(`\n${kmh} km/h   swing deg/s:  ` + [0, 30, 60, 90, 120].map((r) => String(r).padStart(14)).join(''));
  for (const a of [15, 25, 30, 35, 40, 45, 50, 55, 60]) {
    const cells = [0, 30, 60, 90, 120].map((r) => {
      let best: number | null = null;
      let ok = '';
      for (const [k, th] of [0, 0.3, 0.6, 1].entries()) {
        const m = caught(kmh, a * DEG, r * DEG, th);
        ok += m === null ? '.' : String(k);
        if (m !== null && (best === null || m < best)) best = m;
      }
      return `${best === null ? 'spin' : best.toFixed(0)} ${ok}`.padStart(14);
    });
    console.log(`   from ${String(a).padStart(2)} deg            ` + cells.join(''));
  }
}
