/** Engine power as the game handles it: when it changes, and whose times are whose. */
import { describe, expect, it } from 'vitest';
import type { GameEvent } from '../../src/game';
import { AIDS, POWER, powerOf } from '../../src/game/car';
import { makeGame, makeTrack, memoryStore, source } from './setup';

const track = makeTrack();
const STEPS_PER_MINUTE = 7200;

/** A lap of the autopilot counted as the player's, which is quicker than teaching a script to steer. */
function lap(game: ReturnType<typeof makeGame>): number {
  const inside = game as unknown as { lapDriver: string; driver: string };
  game.restart();
  game.setAutopilot(true);
  const laps: number[] = [];
  const stop = game.onEvent((e: GameEvent) => {
    if (e.type === 'lapEnd') laps.push(e.result.time);
  });
  for (let i = 0; laps.length === 0 && i < 6 * 60; i++) {
    inside.lapDriver = 'player';
    game.stepSim(STEPS_PER_MINUTE / 60);
  }
  stop();
  game.setAutopilot(false);
  return laps[0]!;
}

it('takes only powers there are', () => {
  expect([powerOf(134), powerOf(135), powerOf(10), powerOf(1e9), powerOf('200'), powerOf(undefined)]).toEqual([130, 140, 80, 400, 130, 130]);
});

describe.runIf(source.track === 'real' && source.sim === 'real')('engine power', () => {
  it('changes at the restart, never on the road, nor by going back to the last split', () => {
    const game = makeGame((_, c) => void (c.throttle = 1), { track });
    game.start();
    game.stepSim(1200);
    const before = game.sim.state.speed;
    game.setSettings({ enginePower: 400 });
    expect([game.settings.enginePower, game.lap.power]).toEqual([400, 130]);
    const other = makeGame((_, c) => void (c.throttle = 1), { track });
    other.start();
    other.stepSim(1200);
    expect(other.sim.state.speed).toBe(before);
    game.stepSim(240);
    other.stepSim(240);
    expect(game.stats().hash).toBe(other.stats().hash);
    game.respawn();
    expect(game.lap.power).toBe(130);
    game.restart();
    other.restart();
    expect(game.lap.power).toBe(400);
    game.stepSim(480);
    other.stepSim(480);
    expect(game.sim.state.speed).toBeGreaterThan(other.sim.state.speed + 3);
  });

  it('keeps best laps apart, in the browser too, and leaves the standard one alone', { timeout: 60_000 }, () => {
    const storage = memoryStore();
    const game = makeGame(undefined, { track, storage });
    game.start();
    const standard = lap(game);
    expect(game.best.lap).toBe(standard);
    game.setSettings({ enginePower: 200 });
    const strong = lap(game);
    expect(strong).toBeLessThan(standard);
    expect(game.lastLap).toMatchObject({ power: 200, isBest: true, deltaToBest: null });
    expect([game.best.lap, game.standardBest.lap]).toEqual([strong, standard]);
    expect([...storage.data.keys()].filter((k) => k.includes('best')).sort()).toEqual([
      `night-pass.best.${track.id}`,
      `night-pass.best.${track.id}.200hp`,
    ]);

    const later = makeGame(undefined, { track, storage });
    expect(later.best.lap).toBe(standard);
    later.setSettings({ enginePower: 200 });
    later.start();
    expect([later.lap.power, later.best.lap, later.standardBest.lap]).toEqual([200, strong, standard]);
    later.setSettings({ enginePower: 210 });
    later.restart();
    expect([later.best.lap, later.standardBest.lap, later.bestPath]).toEqual([null, standard, null]);
  });

  it('is part of a recording, as "Drift" is', () => {
    const drive = (i: number, c: { steer: number; throttle: number; handbrake: number }) => {
      c.throttle = 1;
      c.steer = i > 700 && i < 1000 ? -1 : 0;
      c.handbrake = i > 800 && i < 840 ? 1 : 0;
    };
    const game = makeGame(drive, { track, settings: { enginePower: 260 } });
    game.setAssists(AIDS.drift);
    game.start();
    game.restart();
    game.stepSim(1500);
    const recording = game.getReplay('current')!;
    expect([recording.power, recording.assists.driftAssist]).toEqual([260, true]);
    const events: GameEvent[] = [];
    const other = makeGame(undefined, { track });
    other.onEvent((e) => events.push(e));
    other.playReplay(JSON.stringify(recording));
    expect(other.lap.power).toBe(260);
    other.stepSim(1500);
    expect(events).toContainEqual({ type: 'replayEnd', exact: true });
    expect(other.sim.getAssists().driftAssist).toBe(false);
    other.restart();
    expect(other.lap.power).toBe(POWER.standard);
    // A recording of the standard car says nothing about power, and one from before there was "Drift" plays without it.
    const old = makeGame(drive, { track });
    old.start();
    old.stepSim(600);
    const plain = old.getReplay('current')!;
    expect(plain).not.toHaveProperty('power');
    delete plain.assists.driftAssist;
    game.playReplay(plain);
    expect([game.lap.power, game.sim.getAssists().driftAssist]).toEqual([130, false]);
  });
});
