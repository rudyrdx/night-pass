import { expect, test } from 'vitest';
import { ROAD_MARKINGS as fromTrack } from '../track';
import { ROAD_MARKINGS } from './markings';

test('painted lines are drawn where the track says the tyres feel paint', () => {
  expect(ROAD_MARKINGS).toEqual(fromTrack);
});
