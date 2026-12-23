/**
 * Holding on for too long, on keys and on a stick: from rest, `gas` seconds of full throttle, a pull of the handbrake
 * with the steering held over, the steering kept for `keep` seconds in all, then throttle only.
 *   node --import tsx tools/handling/arcade-c/held.ts [set=...]
 */
import './set.ts';
import { createVehicleSim } from '../../../src/sim/index.ts';
import { straight } from '../../../tests/sim/tracks.ts';
import { keys } from '../../../tests/sim/probe.ts';
import { createYardTrack } from '../../../src/track-yard/index.ts';
import { DT, noseOf } from './hands.ts';

for (const [road, track] of [['pad', straight({ grip: 0.75 })], ['yard', createYardTrack()]] as const)
  for (const stick of [false, true]) for (const pull of [0.2, 0.35, 0.6, 1]) for (const keep of [0.6, 1.5, 3, 9]) {
    let row = `${road} ${stick ? 'stick' : 'keys '} handbrake ${pull.toFixed(2)} s, held ${keep} s `;
    for (const gas of [3, 6, 9]) {
      const sim = createVehicleSim(track, { assists: { drive: 'arcade' } });
      const c = keys();
      c.analog = stick;
      c.throttle = 1;
      let most = 0;
      let v0 = 0;
      const speed = () => Math.hypot(sim.state.velocity[0], sim.state.velocity[2]) * 3.6;
      for (let i = 0; i < (gas + 5.5) / DT; i++) {
        const t = i * DT - gas;
        c.steer = t >= 0 && t < keep ? -1 : 0;
        c.handbrake = t >= 0 && t < pull ? 1 : 0;
        sim.step(c);
        if (t < 0) v0 = speed();
        most = Math.max(most, Math.abs(noseOf(sim.state)));
      }
      row += ` | from ${v0.toFixed(0)} km/h: most ${most.toFixed(0)}, after 5.5 s ${Math.abs(noseOf(sim.state)).toFixed(0)} deg ${speed().toFixed(0)} km/h`;
    }
    console.log(row);
  }
