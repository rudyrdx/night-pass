import type { Target } from './api';

/**
 * The times to beat on each map, slowest first, in seconds. Fixed numbers, the
 * same for everyone, typed in by hand. Nothing in the game changes them.
 *
 * PROVISIONAL until the owner has driven: game-design.md, section 8.2, says how
 * they are corrected against his first ten laps.
 *
 * Both sets rest on the same evidence: scripted key-pressing drivers
 * (tools/handling/lap.ts) for what a beginner does, and tests/game/laptimes.ts
 * for how fast the car goes round with all braking done before the bends (no
 * technique) and with braking into the bends (the first technique).
 *
 * - Bronze, a beginner's clean lap: the scripted beginner without a hard hit, and 4 %.
 * - Silver, a tidy lap with some commitment: the calmest tidy key-pressing script.
 * - Gold needs no technique, only three quarters of the grip. On the mountain a script
 *   that hurries on held keys beats it by 3 s; on the city it has to go to the limit.
 * - Night Pass needs the techniques: just under the fastest lap driven without
 *   them, up to the first mistake.
 */

/**
 * The mountain, 3,312 m. Set 2026-12-22, 23:50, after the steering keys were made
 * quicker. Most careful clean beginner 3:13.5 (the other two 3:04 and 3:05), calm tidy
 * lap 2:50.9. Held keys down the middle of the road, without a line, now do 2:37.1
 * at a hurried pace and 2:27.2 at the script's best, both without a touch, so gold is
 * within reach of the keyboard. Autopilot without technique: limit 2:28.5; with it 2:20.7.
 */
export const TARGETS: readonly Target[] = [
  { name: 'Bronze', time: 200 },
  { name: 'Silver', time: 171 },
  { name: 'Gold', time: 160 },
  { name: 'Night Pass', time: 148.5 },
];

/**
 * The city, 3,100 m. Set 2026-12-22, 23:50. Most careful clean beginner 2:59.7 (the
 * other two 2:51 and 2:52), calm tidy lap 2:41.5. Held keys without a line: 2:25.3
 * hurried, 2:14.9 at the script's best. Autopilot without technique: limit 2:04.7;
 * with it 1:58.8.
 */
export const CITY_TARGETS: readonly Target[] = [
  { name: 'Bronze', time: 188 },
  { name: 'Silver', time: 161.5 },
  { name: 'Gold', time: 140 },
  { name: 'Night Pass', time: 124.5 },
];

/**
 * Per track id: the times, and the version of the track and the car they belong
 * to. A test fails when a version is out of date.
 */
export const TARGETS_BY_TRACK: Readonly<Record<string, { targets: readonly Target[]; key: string }>> = {
  'night-pass': { targets: TARGETS, key: '073b611ebfaf561d-a3400c794d668a63' },
  city: { targets: CITY_TARGETS, key: '8aa2a8068f7b0d0b-417bfc1462c232a4' },
};

/** A track without times of its own has no targets: another map's would mean nothing there. */
export const targetsOf = (trackId: string): readonly Target[] =>
  TARGETS_BY_TRACK[trackId]?.targets ?? [];
