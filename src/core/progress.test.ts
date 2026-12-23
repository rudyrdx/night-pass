import { describe, expect, it } from 'vitest';
import { createProgress } from './progress';

const MB = 1e6;

/** Plays a download with a constant speed and returns what the line says at the end of each second. */
function play(mbit: number, size: number, seconds: number, stopsAt = Infinity) {
  const record = { moves: 0, asked: 1, done: 0, askedAt: 1000, unsized: 0, arrived: 0, expected: size };
  const text = createProgress(record);
  const said: string[] = [];
  for (let t = 0; t <= seconds; t += 0.25) {
    const arrived = Math.min(size, Math.min(t, stopsAt) * ((mbit * MB) / 8));
    if (arrived !== record.arrived) record.moves++;
    record.arrived = arrived;
    record.done = arrived === size ? 1 : 0;
    const line = text(t * 1000, 500);
    if (Number.isInteger(t)) said.push(line);
  }
  return said;
}

describe('the loading line', () => {
  it('says how much has arrived, then of how much, then how long a slow connection will take', () => {
    const said = play(1, 48 * MB, 384);
    expect(said[0]).toBe('');
    expect(said[4]).toBe('DOWNLOADED 0.5 MB');
    expect(said[8]).toBe('DOWNLOADED 1.0 OF 48.0 MB');
    expect(said[24]).toBe('DOWNLOADED 3.0 OF 48.0 MB\nSLOW CONNECTION, ABOUT 6 MINUTES LEFT');
    expect(said[295]).toBe('DOWNLOADED 36.9 OF 48.0 MB\nSLOW CONNECTION, ABOUT 2 MINUTES LEFT');
    expect(said[324]).toBe('DOWNLOADED 40.5 OF 48.0 MB\nSLOW CONNECTION, ABOUT A MINUTE LEFT');
    expect(said[380]).toBe('DOWNLOADED 47.5 OF 48.0 MB\nSLOW CONNECTION, LESS THAN A MINUTE LEFT');
    expect(said[384]).toBe('DOWNLOADED 48.0 MB');
  });

  it('does not call a connection slow that is nearly done', () => {
    expect(play(10, 48 * MB, 38).some((line) => line.includes('SLOW'))).toBe(false);
  });

  it('says that it waits when nothing arrives', () => {
    const said = play(3, 48 * MB, 40, 20);
    expect(said[20]).not.toContain('WAITING');
    expect(said[30]).toBe('DOWNLOADED 7.5 OF 48.0 MB\nWAITING FOR THE CONNECTION');
  });

  it('gives no total while more files are still to be asked for', () => {
    const record = { moves: 0, asked: 1, done: 0, askedAt: 1000, unsized: 0, arrived: 2 * MB, expected: 18 * MB };
    const text = createProgress(record);
    expect(text(20_000, Infinity)).toBe('DOWNLOADED 2.0 MB');
    expect(text(20_250, 10_000)).toBe('DOWNLOADED 2.0 MB');
    Object.assign(record, { askedAt: 20_300, unsized: 1, expected: 48 * MB });
    expect(text(26_000, 10_000)).toBe('DOWNLOADED 2.0 MB');
    record.unsized = 0;
    expect(text(26_250, 10_000)).toBe('DOWNLOADED 2.0 OF 48.0 MB');
  });
});
