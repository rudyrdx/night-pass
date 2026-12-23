/**
 * Makes both demo laps again: run this after any change to the car or a course.
 *
 *   node --import tsx tools/demo-driver/make.ts                 both maps, several searches each
 *   node --import tsx tools/demo-driver/make.ts city            one map
 *   node --import tsx tools/demo-driver/make.ts --seeds=5 --workers=5 --plot=<folder>
 *
 * For each map it searches (search.ts), drives the best lap once more without a break, checks it in
 * the game's own replay, and writes
 *   src/game/demo-laps/<map>.ts      the controls, for the tests and to make the next file again
 *   public/demo/<map>-lap.bin        what the car did, which is what the game plays
 * The same car, course and Node give the same lap every time. `--plot` also writes what plot.py
 * draws: how to look at a lap without the game. `--states` only makes the .bin files again, from
 * the controls already there.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { SIM_DT, type Controls, type Track, type VehicleSim } from '../../src/core/types';
import { createGame, type Game } from '../../src/game';
import { Autopilot } from '../../src/game/autopilot';
import { packRuns, recordingOf, type ControlLap } from '../../src/game/demo-laps/pack';
import { DEMO_ASSISTS, demoCar } from '../../src/game/demo-driver';
import { newControls } from '../../src/game/recording';
import { versionKey } from '../../src/game/records';
import { createVehicleSim } from '../../src/sim';
import { driveLap, type Lap } from './lap';
import { search, type Settings } from './search';
import { packRound, recordRound } from './states';
import { LEAST_GAP, newMap, Trial, type MapName } from './trial';

/**
 * Engine torque of the demo car against the player's. The player's own car, aids off, holds 30 degrees
 * and more through hairpins and medium bends. Only a slide through the whole of a fast sweeper needs
 * more: about 1.5 (see the report of 2026-12-23). `--power=1.5` tries it.
 */
const POWER: Record<MapName, number> = { mountain: 1, city: 1 };
/** Slower than the autopilot by at most this share. */
const SLOWEST = 1.15;
/** The speeds at both ends of the lap may differ by this much, m/s: the stored round smooths out the rest. */
const SEAM_SPEED = 0.15;

const args = process.argv.slice(2);
const option = (name: string, or: string) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? or;
const asked = (['mountain', 'city'] as const).filter((m) => args.includes(m));

for (const map of asked.length > 0 ? asked : (['mountain', 'city'] as const)) {
  const controls = args.includes('--states')
    ? ((await import(`../../src/game/demo-laps/${map}.ts`)) as { LAP: ControlLap }).LAP
    : await make(map);
  writeStates(map, controls);
}
process.exit(0);

async function make(map: MapName): Promise<ControlLap> {
  const autopilot = autopilotLap(map);
  const power = Number(option('power', String(POWER[map])));
  console.log(`\n${map}: the autopilot laps in ${autopilot.toFixed(2)} s; the demo car has ${power} times the torque`);
  const trial = new Trial(map, power);
  const s = trial.track.startS - 0.1;
  const settings: Omit<Settings, 'seed'> = { power, workers: Number(option('workers', '4')), first: 480, rounds: 16, each: 60, keep: 8 };

  // The lap has to begin at a speed the car comes round with, however sideways it leaves the last
  // bend: well under what a first quick search reaches. The driver eases off to meet it.
  const probe = await search(map, { s, speed: 28 }, { ...settings, first: 150, rounds: 4, each: 40, keep: 4, seed: 1, free: true }, () => {});
  const speed = Math.floor((speedAtEnd(probe.results) - 3) * 10) / 10;
  console.log(`starts at ${(speed * 3.6).toFixed(0)} km/h`);

  let best: Lap | null = null;
  let kept = 0;
  for (let seed = 1; seed <= Number(option('seeds', '2')); seed++) {
    const lap = driveLap(trial, (await search(map, { s, speed }, { ...settings, seed })).stages);
    const { meter } = lap;
    console.log(
      `  search ${seed}: ${meter.clean ? 'clean' : 'TOUCHED A WALL'}, ${lap.time.toFixed(2)} s, ${meter.slideCount} of ${meter.slides.length} bends with a slide, ${meter.bigCount} with a big one, ${(100 * meter.sidewaysShare).toFixed(0)} % of the turning sideways, closest ${meter.gap.toFixed(2)} m, comes round ${(lap.arrival - lap.start).toFixed(2)} m/s faster than it began, worth ${worth(lap, autopilot).toFixed(1)}`,
    );
    if (worth(lap, autopilot) > (best ? worth(best, autopilot) : -Infinity)) [best, kept] = [lap, seed];
  }
  if (!best) throw new Error(`No clean lap on the ${map}: try more searches with --seeds`);

  const { meter, recorder } = best;
  const key = versionKey(trial.track, newCar(trial.track, power));
  const take = recorder.snapshot(trial.track.id, key, 'autopilot', best.endHash, null);
  const lap: ControlLap = {
    trackId: trial.track.id,
    key,
    power,
    start: take.start,
    assists: { ...DEMO_ASSISTS },
    steps: take.steps,
    lap: { startStep: best.startStep, endStep: best.endStep, time: best.time },
    facts: {
      slides: meter.slideCount,
      big: meter.bigCount,
      bends: meter.slides.length,
      peak: +meter.peak.toFixed(1),
      typical: +median(meter.slides.map((r) => r.mean)).toFixed(1),
      sideways: +meter.sidewaysShare.toFixed(3),
      gap: +meter.gap.toFixed(2),
    },
    endHash: best.endHash,
    controls: packRuns(take.runs),
  };
  checkInGame(map, lap);
  const lines = lap.controls.match(/.{1,110}/g)!.map((l) => `    '${l}'`);
  const { controls, ...head } = lap;
  writeFileSync(
    new URL(`../../src/game/demo-laps/${map}.ts`, import.meta.url),
    `// Written by tools/demo-driver/make.ts. Do not edit: run it again.\nimport type { ControlLap } from './pack';\n\nexport const LAP: ControlLap = {\n  ...${JSON.stringify(head, null, 2).replaceAll('\n', '\n  ')},\n  controls: [\n${lines.join(',\n')},\n  ].join(''),\n};\n`,
  );
  if (option('plot', '')) writeFileSync(`${option('plot', '')}/${map}.json`, JSON.stringify({ map, samples: meter.samples }));

  console.log(`${map}: kept search ${kept}, ${best.time.toFixed(2)} s (${((best.time / autopilot - 1) * 100).toFixed(1)} % against the autopilot), controls ${(controls.length / 1024).toFixed(0)} kB`);
  console.log('  bend at s   radius  over 15 deg  over 30 deg  peak  mean  share of the turn over 12 deg');
  meter.slides.forEach((r, b) => {
    const { start, radius, side } = trial.course.bends[b]!;
    console.log(
      `  ${String(start).padStart(5)} ${side > 0 ? 'right' : 'left '} ${radius.toFixed(0).padStart(4)} m  ${r.streak.toFixed(2).padStart(7)} s  ${r.big.toFixed(2).padStart(9)} s  ${r.peak.toFixed(0).padStart(4)}  ${r.mean.toFixed(0).padStart(4)}  ${(100 * r.share).toFixed(0).padStart(4)} %`,
    );
  });
  console.log(`  closest to a wall: ${meter.gap.toFixed(2)} m at s ${meter.gapAt.toFixed(0)}; ${meter.sideways.toFixed(1)} s above 12 deg; steering wheel at most ${meter.hands.toFixed(0)} deg/s`);
  return lap;
}

function writeStates(map: MapName, lap: ControlLap): void {
  const track = newMap(map);
  const round = recordRound(track, newCar(track, lap.power), recordingOf(lap));
  const file = packRound(round);
  const folder = new URL('../../public/demo/', import.meta.url);
  mkdirSync(folder, { recursive: true });
  writeFileSync(new URL(`${map}-lap.bin`, folder), file);
  const { header, seam } = round;
  console.log(
    `${map}-lap.bin: ${(file.length / 1024).toFixed(0)} kB, ${header.rows} rows, ${header.duration.toFixed(3)} s, ${header.events.length} events; joined ${(seam.side * 100).toFixed(1)} cm to the side, ${(seam.up * 100).toFixed(1)} cm up, ${seam.turn.toFixed(2)} deg, ${seam.speed.toFixed(2)} m/s, ${seam.rpm.toFixed(0)} rpm`,
  );
}

function newCar(track: Track, power: number): VehicleSim {
  return createVehicleSim(track, { car: demoCar(power) });
}

function newGame(track: Track, sim: VehicleSim, sample: () => Controls = newControls): Game {
  return createGame({
    track,
    sim,
    input: { sample, dispose() {} },
    camera: { update: (_v, _p, _c, _dt, out) => out, look() {} },
    storage: null,
    window: null,
    // The demo laps are laps of the Realistic car, whatever a new game starts in.
    settings: { assists: { ...sim.getAssists(), drive: 'realistic' } },
  });
}

/** Flying lap of the game's autopilot as it is set in the game, in the player's car, seconds. */
function autopilotLap(map: MapName): number {
  const track = newMap(map);
  const sim = createVehicleSim(track);
  const pilot = new Autopilot(track, sim.info);
  const controls = {} as Controls;
  const times: number[] = [];
  const game = newGame(track, sim, () => pilot.drive(sim.state, SIM_DT, false, controls));
  game.onEvent((e) => e.type === 'lapEnd' && times.push(e.result.time));
  game.start();
  game.restart();
  for (let t = 0; t < 800 && times.length < 2; t++) game.stepSim(1 / SIM_DT);
  return times[1]!;
}

/** Plays the lap back in a new game: the last state must be the same to the bit. */
function checkInGame(map: MapName, lap: ControlLap): void {
  const track = newMap(map);
  const game = newGame(track, newCar(track, lap.power));
  let laps = 0;
  let exact: boolean | null = null;
  game.onEvent((e) => {
    if (e.type === 'lapEnd') laps++;
    if (e.type === 'replayEnd') exact = e.exact;
  });
  game.playReplay(recordingOf(lap));
  game.stepSim(lap.steps);
  if (!exact || laps !== 1) throw new Error(`The game does not play the lap back exactly: exact ${exact}, laps ${laps}`);
}

/** Slides first, then angle, then pace. */
function worth({ meter, time, arrival, start }: Lap, autopilot: number): number {
  if (!(Math.abs(arrival - start) < SEAM_SPEED)) return -Infinity;
  if (!meter.clean || !(time < autopilot * SLOWEST) || meter.gap < LEAST_GAP) return -Infinity;
  return meter.slideCount + 2 * meter.bigCount + meter.slides.reduce((sum, r) => sum + 2 * r.share + Math.min(r.mean, 38) / 8, 0) - 0.05 * time;
}

/** Speed after the last stretch, m/s. */
function speedAtEnd(results: { end: { sim: unknown } | null }[]): number {
  const { vx, vz } = results[results.length - 1]!.end!.sim as { vx: number; vz: number };
  return Math.hypot(vx, vz);
}

function median(v: number[]): number {
  const row = [...v].sort((a, b) => a - b);
  return row[Math.floor(row.length / 2)] ?? 0;
}
