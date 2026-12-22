import { describe, expect, it } from 'vitest';
import { targetsOf, TARGETS_BY_TRACK } from '../../src/game/targets';
import { createCityTrack } from '../../src/track-city';
import { makeGame, makeTrack, source } from './setup';

const HOW_TO = `
The track or the car's physics have changed since the four target times were set.
This is not a bug in the game. Set them again by hand, when the change is finished:

  1. Print the new times (a few minutes, changes no file):
       pnpm exec tsx tests/game/laptimes.ts [city]
  2. If the lap times moved, weigh the four targets again; the reasons for each
     are in the comment in src/game/targets.ts. Type them and the key it prints there.
  3. Run this test again.
`;

const MAPS = { mountain: makeTrack, city: createCityTrack };

describe.runIf(source.track === 'real' && source.sim === 'real').each(Object.entries(MAPS))('%s', (_, make) => {
  const track = make();

  it('has four targets of its own, slowest first and far enough apart', () => {
    const { targets } = makeGame(undefined, { track });
    expect(targets).toBe(TARGETS_BY_TRACK[track.id]!.targets);
    const times = targets.map((t) => t.time);
    expect(times).toHaveLength(4);
    expect(times[0]! - times[1]!).toBeGreaterThanOrEqual(4);
    expect(times[1]! - times[2]!).toBeGreaterThanOrEqual(3);
    expect(times[2]! - times[3]!).toBeGreaterThanOrEqual(2.5);
  });

  it('has targets that were set for this track and car', () => {
    expect(makeGame(undefined, { track }).getReplay('current')!.key, HOW_TO).toBe(TARGETS_BY_TRACK[track.id]!.key);
  });
});

it('gives no targets to a track that has none', () => {
  expect(targetsOf('somewhere else')).toEqual([]);
});
