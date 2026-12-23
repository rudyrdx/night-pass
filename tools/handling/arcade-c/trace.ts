/**
 * One slide on an open wet pad, step by step.
 *   node --import tsx tools/handling/arcade-c/trace.ts <km/h> [hp=130] [grip=0.75] [stick] "<keys>"
 * keys: `time:letters` parted by spaces, from that time on: r right, l left, w throttle, s brake, h handbrake, - nothing.
 *   e.g. 70 "0:r 0.2:rwh 0.4:rw 0.8:w 3:-"
 */
import './set.ts';
import { createVehicleSim } from '../../../src/sim/index.ts';
import { DEG } from '../../../tests/sim/measure.ts';
import { keys, slideAngle, yawRate } from '../../../tests/sim/probe.ts';
import { straight } from '../../../tests/sim/tracks.ts';

const args = process.argv.slice(2);
const opt = (k: string, d: number) => Number(args.find((a) => a.startsWith(`${k}=`))?.slice(k.length + 1) ?? d);
const plan = args.at(-1)!.split(' ').map((p) => p.split(':')).map(([t, k]) => ({ t: Number(t), k: k! }));
const sim = createVehicleSim(straight({ grip: opt('grip', 0.75) }), { assists: { drive: 'arcade' }, power: opt('hp', 130) });
sim.reset({ s: 0, d: 0, speed: Number(args[0]) / 3.6 });
const c = keys();
c.analog = args.includes('stick');
const inside = sim as unknown as { slide: { mix: number; side: number; latched: boolean; swing: number }; sliding: number };
let was = 0;
for (let i = 0; i <= opt('t', 6) * 120; i++) {
  const now = plan.filter((p) => p.t <= i / 120).at(-1)?.k ?? '-';
  c.steer = now.includes('r') ? 1 : now.includes('l') ? -1 : 0;
  c.throttle = now.includes('w') ? 1 : 0;
  c.brake = now.includes('s') ? 1 : 0;
  c.handbrake = now.includes('h') ? 1 : 0;
  sim.step(c);
  const s = sim.state;
  const v = Math.hypot(s.velocity[0], s.velocity[2]);
  const way = Math.atan2(s.velocity[0], -s.velocity[2]);
  if (i % opt('every', 12) === 0) {
    const bend = ((way - was) / (opt('every', 12) / 120)) * v;
    console.log(
      `${(i / 120).toFixed(2)} ${now.padEnd(4)} nose ${(-slideAngle(sim) * DEG).toFixed(0).padStart(4)}  yaw ${(yawRate(sim) * DEG).toFixed(0).padStart(4)}  ${(v * 3.6).toFixed(1).padStart(5)} km/h  across ${(bend / 9.81).toFixed(2).padStart(5)} g  R ${Math.min(999, Math.abs((v * v) / bend)).toFixed(0).padStart(3)}  wheels ${((s.steeringWheelAngle / 16) * DEG).toFixed(0).padStart(4)}  rpm ${s.engine.rpm.toFixed(0)} gear ${s.gear} thr ${s.engine.throttle.toFixed(2)} spin ${((s.wheels[2].angularVelocity * 0.295) / v).toFixed(2)}  roll ${(Math.asin(2 * (s.orientation[0] * s.orientation[1] + s.orientation[2] * s.orientation[3])) * DEG).toFixed(1).padStart(5)}  mix ${inside.slide.mix.toFixed(2)} ${inside.slide.latched ? 'latched' : ''}`,
    );
    was = way;
  }
}
