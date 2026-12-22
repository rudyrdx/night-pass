/**
 * Drives the game's autopilot round the city with the real car and prints lap
 * times, impacts and scrapes for each pace.
 *
 *   pnpm exec tsx tools/track-city/lap.ts [pace ...]        default 0.7 0.85 1 1.15
 */
import type { Controls, SimEvent } from '../../src/core/types';
import { SIM_DT } from '../../src/core/types';
import { Autopilot } from '../../src/game/autopilot';
import { createVehicleSim } from '../../src/sim';
import { createCityTrack } from '../../src/track-city';
import { buildCourse } from '../../src/track-city/course';

const track = createCityTrack();
const L = track.length;
const { segments } = buildCourse().c;
const nameAt = (s: number): string => segments.find((p) => s >= p.startS && s < p.endS)?.seg.name ?? '?';
const paces = process.argv.slice(2).map(Number);

for (const pace of paces.length ? paces : [0.7, 0.85, 1, 1.15]) {
  const sim = createVehicleSim(track);
  const pilot = new Autopilot(track, sim.info, { pace });
  sim.reset({ s: track.startS - 120, d: 0, speed: 80 / 3.6 }); // the game's rolling start
  const controls = {} as Controls;
  const events: SimEvent[] = [];
  const crossed: number[] = [];
  const hits: string[] = [];
  let last = sim.state.s;
  let distance = -120;
  let top = 0;
  let scraping = 0;
  for (let step = 0; step * SIM_DT < 420 && crossed.length < 3 && !pilot.stuck; step++) {
    sim.step(pilot.drive(sim.state, SIM_DT, false, controls));
    const { state } = sim;
    let ds = state.s - last;
    if (ds < -L / 2) ds += L;
    else if (ds > L / 2) ds -= L;
    distance += ds;
    last = state.s;
    if (distance >= L * crossed.length) crossed.push(step * SIM_DT);
    events.length = 0;
    sim.drainEvents(events);
    for (const e of events) if (e.type === 'impact') hits.push(`${nameAt(state.s)} ${e.speed.toFixed(1)} m/s`);
    if (state.scrape > 0) scraping += SIM_DT;
    top = Math.max(top, state.speed);
  }
  const laps = crossed.slice(1).map((t, i) => (t - crossed[i]!).toFixed(2));
  console.log(
    `pace ${pace}: laps ${laps.join(', ')} s, top ${(top * 3.6).toFixed(0)} km/h, ${hits.length} impacts${hits.length ? ` (${hits.slice(0, 6).join('; ')})` : ''}, ` +
      `scraping ${scraping.toFixed(1)} s${pilot.stuck ? `, STUCK in ${nameAt(sim.state.s)}` : ''}`,
  );
}
