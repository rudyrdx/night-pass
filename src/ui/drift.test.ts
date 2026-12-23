import { describe, expect, it } from 'vitest';
import type { DriveMode } from '../core/types';
import type { DriftStatus, GameEvent, LapResult } from '../game/api';
import { printable, type Run } from './chargen';
import { createDemoGame } from './demo-game';
import { createDriftLine } from './drift';
import type { UiGame } from './ports';

const text = (runs: readonly Run[]) => runs.map((r) => (typeof r === 'string' ? r : r[0])).join('');
const dim = (runs: readonly Run[]) => runs.filter((r) => typeof r !== 'string').map((r) => r[0].trim()).filter(Boolean);

function setUp() {
  const env = { time: 100 };
  const drift: DriftStatus = { active: false, angle: 0, points: 0, chain: 1, lap: 0, best: null, last: null };
  const lap: { drive?: DriveMode } = { drive: 'arcade' };
  const line = createDriftLine({ frame: { env }, drift, lap } as unknown as UiGame);
  const end = (kept: boolean, points = drift.points) => {
    Object.assign(drift, { active: false, points: 0, last: { points, kept } });
    line.event({ type: 'drift', kept, points });
  };
  const lapEnd = (result: Partial<LapResult>) => line.event({ type: 'lapEnd', result: { driver: 'player', ...result } } as GameEvent);
  return { lap, drift, line, end, lapEnd, read: () => text(line.read()), wait: (s: number) => void (env.time += s) };
}

describe('the drift score line', () => {
  it('is empty until a slide is worth something', () => {
    const { drift, read, wait } = setUp();
    expect(read()).toBe('');
    drift.active = true;
    drift.points = 0.4;
    expect(read()).toBe('');
    drift.points = 12.6;
    wait(0.1);
    expect(read()).toBe('Drift     13');
  });
  it('counts ten times a second, and shows the chain only above 1', () => {
    const { drift, line, read, wait } = setUp();
    Object.assign(drift, { active: true, points: 1240, chain: 1 });
    expect(read()).toBe('Drift  1,240');
    drift.points = 1260;
    wait(0.01);
    expect(read()).toBe('Drift  1,240');
    expect(line.read()).toBe(line.read()); // Nothing is built in between.
    drift.chain = 2;
    wait(0.1);
    expect(read()).toBe('Drift  1,260  x2');
    drift.chain = 1.5;
    wait(0.1);
    expect(read()).toBe('Drift  1,260  x1.5');
  });
  it('says for a moment that the points were kept', () => {
    const { drift, line, end, read, wait } = setUp();
    Object.assign(drift, { active: true, points: 1240 });
    read();
    end(true);
    expect(read()).toBe('Kept   1,240');
    expect(dim(line.read())).toEqual([]);
    wait(1.4);
    expect(read()).toBe('Kept   1,240');
    wait(0.2);
    expect(read()).toBe('');
  });
  it('or lost, with the figures dimmed', () => {
    const { drift, line, end, read, wait } = setUp();
    Object.assign(drift, { active: true, points: 860, chain: 3 });
    end(false);
    expect(read()).toBe('Lost     860');
    expect(dim(line.read())).toEqual(['860']);
    wait(1.6);
    expect(read()).toBe('');
  });
  it('leaves a kept slide up for as long as the next one can be linked to it', () => {
    const { drift, end, read, wait } = setUp();
    drift.chain = 2;
    end(true, 500);
    wait(2.5);
    expect(read()).toBe('Kept     500  x2');
    drift.chain = 1;
    expect(read()).toBe('');
    drift.chain = 2; // A later chain does not bring the old word back.
    expect(read()).toBe('');
  });
  it('gives way to the next slide, but not before it could be read', () => {
    const { drift, end, read, wait } = setUp();
    end(true, 500);
    Object.assign(drift, { active: true, points: 30, chain: 2 });
    wait(0.3);
    expect(read()).toBe('Kept     500');
    wait(0.3);
    expect(read()).toBe('Drift     30  x2');
    drift.active = false; // Over without a word, as when the car is put elsewhere.
    expect(read()).toBe('');
  });
  it('adds up the lap at its end', () => {
    const { drift, lapEnd, read, wait } = setUp();
    drift.best = 9100;
    lapEnd({ drive: 'arcade', drift: { points: 8420, isBest: false } });
    expect(read()).toBe('Total  8,420  Best 9,100');
    wait(3.9);
    expect(read()).not.toBe('');
    wait(0.2);
    expect(read()).toBe('');
    lapEnd({ drive: 'arcade', drift: { points: 9300, isBest: true } });
    expect(read()).toBe('Total  9,300  Best');
  });
  it('is gone after a restart, and says nothing about slides worth nothing or laps of others', () => {
    const { end, lapEnd, line, read } = setUp();
    end(false, 500);
    line.event({ type: 'restart' });
    expect(read()).toBe('');
    end(false, 0.2);
    expect(read()).toBe('');
    lapEnd({ driver: 'autopilot', drift: { points: 100, isBest: false } });
    lapEnd({ drift: { points: 0, isBest: false } });
    lapEnd({ drift: null });
    lapEnd({});
    expect(read()).toBe('');
  });
  it('shows nothing in Realistic, whatever the numbers say', () => {
    for (const drive of ['realistic', undefined] as const) {
      const { lap, drift, end, lapEnd, read } = setUp();
      lap.drive = drive;
      Object.assign(drift, { active: true, points: 500, chain: 2 });
      expect(read()).toBe('');
      end(true, 500);
      lapEnd({ drift: { points: 100, isBest: true } });
      expect(read()).toBe('');
    }
  });
  it('can be printed', () => {
    const { drift, end, read } = setUp();
    Object.assign(drift, { active: true, points: 123456, chain: 2.5 });
    const texts = [read()];
    end(true);
    texts.push(read());
    end(false, 10);
    texts.push(read());
    for (const t of texts) expect(printable(t)).toBe(t.toUpperCase());
  });
});

describe('the stand-in game', () => {
  const play = (drive: DriveMode) => {
    const game = createDemoGame();
    game.setAssists({ drive });
    game.start();
    const line = createDriftLine(game);
    const seen = new Set<string>();
    const laps: LapResult[] = [];
    game.onFrame(() => seen.add(text(line.read()).replace(/[\d,. ]+/g, ' ').trim()));
    game.onEvent((e) => {
      line.event(e);
      if (e.type === 'lapEnd') laps.push(e.result);
    });
    for (let t = 0; t < 310; t += 1 / 30) game.advance(1 / 30);
    return { game, seen, laps };
  };
  it('goes through every state of the line in Arcade', () => {
    const { game, seen, laps } = play('arcade');
    expect([...seen].sort()).toEqual(['', 'Drift', 'Drift x', 'Kept x', 'Lost', 'Total Best']);
    expect(laps.map((l) => l.drift!.isBest)).toEqual([true, false]);
    expect(laps[0]!.drift!.points).toBe(game.drift.best);
    expect(game.targets).toEqual([]);
  });
  it('has no score and its targets in Realistic', () => {
    const { game, seen, laps } = play('realistic');
    expect([...seen]).toEqual(['']);
    expect([laps[0]!.drift, game.drift.best, game.targets.length]).toEqual([null, null, 4]);
  });
});
