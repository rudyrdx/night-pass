// The three positions of the driving-aids setting side by side.
//   node --import tsx tools/handling/drift.ts                 clumsy drifter on the pad and in the bends of both maps
//   node --import tsx tools/handling/drift.ts hp=300          the same with another engine
//   node --import tsx tools/handling/drift.ts stick           the pad with a stick thrown to its stops instead of keys
//   node --import tsx tools/handling/drift.ts trace drift 90 3    one pad run in full: mode, km/h, seed; `stick`: on a controller
import { SIM_DT } from '../../src/core/types.ts';
import { findBends } from '../../src/game/demo-driver.ts';
import { createVehicleSim } from '../../src/sim/index.ts';
import { createTrack } from '../../src/track/index.ts';
import { createCityTrack } from '../../src/track-city/index.ts';
import { DAMP, DEG, random } from '../../tests/sim/measure.ts';
import { AIDS, type DrivingAids } from '../../src/game/car.ts';
import { Drifter, habitOf, inBend, onPad, type Outcome } from '../../tests/sim/drifter.ts';
import { slideAngle, yawRate } from '../../tests/sim/probe.ts';
import { straight } from '../../tests/sim/tracks.ts';

const args = process.argv.slice(2);
const hp = Number(args.find((a) => a.startsWith('hp='))?.slice(3) ?? 130);
const only = args.find((a) => a in AIDS) as DrivingAids | undefined;
const modes = only ? [only] : (['full', 'drift', 'off'] as const);
const SEEDS = 40;

if (args[0] === 'trace') {
  const kmh = Number(args[2]);
  const r = random(Number(args[3]) * 131 + kmh);
  const sim = createVehicleSim(straight({ grip: DAMP }), { assists: AIDS[args[1] as DrivingAids] });
  sim.setPower?.(hp);
  sim.reset({ s: 0, d: 0, speed: kmh / 3.6 });
  const turn = r() < 0.5 ? 1 : -1;
  const habit = habitOf(r);
  console.log(habit, 'turn', turn);
  const driver = new Drifter(habit, turn);
  for (let i = 0; i < 6 / SIM_DT; i++) {
    const c = driver.press(sim, i % 60 < 24 ? turn : 0);
    c.analog = args.includes('stick');
    sim.step(c);
    const v = sim.state;
    if (i % 10 === 0) {
      console.log(
        `${(i * SIM_DT).toFixed(2)}  key ${String(c.steer * turn).padStart(2)} hb ${c.handbrake}  slide ${(slideAngle(sim) * -turn * DEG).toFixed(0).padStart(4)}  yaw ${(yawRate(sim) * turn * DEG).toFixed(0).padStart(4)}  wheel ${((v.steeringWheelAngle / 16) * turn * DEG).toFixed(0).padStart(4)}  throttle ${v.engine.throttle.toFixed(2)}  ${(Math.hypot(v.velocity[0], v.velocity[2]) * 3.6).toFixed(0)} km/h  gear ${v.gear}  rear slip ${v.wheels[2].slipRatio.toFixed(2)}`,
      );
    }
    if (Math.abs(slideAngle(sim)) > 1.5) break;
  }
  process.exit(0);
}

const sum = (list: Outcome[]) => {
  const n = list.length;
  const share = (f: (o: Outcome) => boolean) => `${Math.round((100 * list.filter(f).length) / n)} %`.padStart(5);
  const mid = (f: (o: Outcome) => number) => list.map(f).sort((a, b) => a - b)[Math.floor(n / 2)]!;
  return `spun ${share((o) => o.spun)}  hit ${share((o) => o.hit)}  through ${share((o) => !o.spun && !o.hit)}  median largest slide ${mid((o) => o.slide).toFixed(0).padStart(3)}  sideways ${mid((o) => o.sideways).toFixed(1)} s`;
};

const opts = { power: hp };
console.log(`${hp} hp. Clumsy drifter on the pad, ${SEEDS} tries each`);
for (const kmh of [40, 55, 70, 90, 110, 130]) {
  for (const mode of modes) {
    if (args.includes('stick') && mode === 'full') continue;
    console.log(`  ${String(kmh).padStart(3)} km/h  ${mode.padEnd(5)}  ` + sum(Array.from({ length: SEEDS }, (_, i) => onPad(AIDS[mode], kmh, i + 1, opts, args.includes('stick')))));
  }
}
for (const [name, track] of [['mountain', createTrack()], ['city', createCityTrack()]] as const) {
  const bends = findBends(track).filter((b) => b.turn > 0.6);
  for (const pace of [0.7, 0.85, 1, 1.3]) {
    console.log(`\n${name}: every bend of more than 35 degrees (${bends.length}), 6 tries each, entered at ${pace} of the speed the grip allows`);
    for (const mode of modes) {
      const all = bends.flatMap((b) =>
        Array.from({ length: 6 }, (_, i) => inBend(track, b, AIDS[mode], pace * Math.min(36, Math.sqrt(0.7 * 9.81 * b.radius)), i + 1, opts, args.includes('stick'))),
      );
      console.log(`  ${mode.padEnd(5)}  ${sum(all)}`);
    }
  }
}
