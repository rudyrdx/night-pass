/**
 * Lap times to choose the four targets from. It changes nothing: a person weighs
 * them and types the numbers and the key into src/game/targets.ts, where the
 * reasons are written down. Takes a few minutes.
 *
 *   pnpm exec tsx tests/game/laptimes.ts          the mountain
 *   pnpm exec tsx tests/game/laptimes.ts city
 *
 * The autopilot drives twice, up to the first mistakes: once with all its braking
 * done before the bends, as somebody drives who knows no technique, and once
 * braking into the bends, which is the first technique of game-design.md, section 3.
 */
import { SIM_DT, type Controls } from '../../src/core/types';
import { createGame } from '../../src/game';
import { Autopilot } from '../../src/game/autopilot';
import { createVehicleSim } from '../../src/sim';
import { createTrack } from '../../src/track';
import { createCityTrack } from '../../src/track-city';

const newTrack = process.argv.includes('city') ? createCityTrack : createTrack;
const LAPS = 3;
let key = '';

/** Three laps from the player's rolling start. Clean means that none of them touched a wall. */
function drive(pace: number, brakeIntoBends: boolean): { time: number; clean: boolean } {
  const track = newTrack();
  const sim = createVehicleSim(track);
  const pilot = new Autopilot(track, sim.info, { pace, brakeIntoBends });
  const controls = {} as Controls;
  const game = createGame({
    track,
    sim,
    input: { sample: () => pilot.drive(sim.state, SIM_DT, false, controls), dispose() {} },
    camera: { update: (_vehicle, _pose, _controls, _dt, out) => out, look() {} },
    storage: null,
    window: null,
    // The targets are for the Realistic car.
    settings: { assists: { ...sim.getAssists(), drive: 'realistic' } },
  });
  key = game.getReplay('current')!.key;
  const times: number[] = [];
  game.onEvent((e) => {
    if (e.type === 'cut') pilot.reset();
    if (e.type === 'lapEnd') times.push(e.result.time);
  });
  game.start();
  game.restart();
  for (let s = 0; s < 1200 && times.length < LAPS && !pilot.stuck; s++) game.stepSim(1 / SIM_DT);
  const { impacts, maxScrape } = game.stats();
  const clean = times.length === LAPS && impacts === 0 && maxScrape === 0;
  const time = times.sort((a, b) => a - b)[1] ?? NaN;
  console.log(`  pace ${pace.toFixed(3)}  ${time.toFixed(2)} s${clean ? '' : '  not clean'}`);
  return { time, clean };
}

/** The fastest clean lap of three and the pace it was driven at. */
function findLimit(brakeIntoBends: boolean): { limit: number; best: number } {
  let limit = 0;
  let best = Infinity;
  const attempt = (pace: number): boolean => {
    const { time, clean } = drive(pace, brakeIntoBends);
    if (clean && time < best) {
      limit = pace;
      best = time;
    }
    return clean;
  };
  // Up in coarse steps to the first mistake, then in fine ones from the last clean
  // pace to the first mistake again. Lucky clean laps beyond that do not count: there
  // the plan asks for more grip than there is, and the car brakes in the bends after all.
  const MAX_PACE = 1.6;
  for (let pace = 0.65; pace < MAX_PACE && attempt(pace); pace += 0.05);
  for (let pace = limit + 0.01; limit > 0 && pace < MAX_PACE && attempt(pace); pace += 0.01);
  if (limit === 0) throw new Error('Not even pace 0.65 gives three clean laps: is the track finished?');
  return { limit, best };
}

console.log('Braking done before the bends:');
const tidy = findLimit(false);
console.log('Braking into the bends:');
const technique = findLimit(true);
console.log(`
${newTrack().name}, ${newTrack().length.toFixed(0)} m
  no technique         ${tidy.best.toFixed(2)} s at pace ${tidy.limit.toFixed(2)}
  braking into bends   ${technique.best.toFixed(2)} s at pace ${technique.limit.toFixed(2)}
The fourth target belongs between these two, and gold above the first.
  key: '${key}'`);
