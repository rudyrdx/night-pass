/** Which figures a run measures: the quick one while tuning, the full one to be judged by. */
import type { Aim, BendWho, Work } from './bends.ts';
import type { Job } from './jobs.ts';
import type { MapName, Mode } from './load.ts';
import type { Skill } from './players.ts';

/** Real bends. `medium` are those of target 6; `long` ones turn too far (95 degrees or more) to be finished on momentum alone. */
export interface Place {
  map: MapName;
  at: number;
  lane?: string;
  name: string;
  medium?: boolean;
  long?: boolean;
}
export const PLACES: readonly Place[] = [
  { map: 'mountain', at: 713, name: 'mountain R50 72 deg' },
  { map: 'mountain', at: 876, name: 'mountain R50 99 deg', medium: true, long: true },
  { map: 'mountain', at: 1218, name: 'mountain R16 152 deg', long: true },
  { map: 'mountain', at: 1560, name: 'mountain R15 157 deg', long: true },
  { map: 'mountain', at: 2519, name: 'mountain R45 109 deg', medium: true, long: true },
  { map: 'mountain', at: 2896, name: 'mountain R17 158 deg', long: true },
  { map: 'mountain', at: 3052, name: 'mountain R60 73 deg', medium: true },
  { map: 'mountain', at: 3219, name: 'mountain R40 107 deg', medium: true, long: true },
  { map: 'city', at: 1200, name: 'city R42 78 deg', medium: true },
  { map: 'city', at: 1457, name: 'city R14 90 deg' },
  { map: 'city', at: 2309, name: 'city R16 60 deg' },
  { map: 'city', at: 2588, name: 'city R14 180 deg', long: true },
  { map: 'city', at: 2718, name: 'city R17 90 deg' },
  { map: 'yard', at: 0, lane: 'hairpin', name: 'yard hairpin R16', long: true },
  { map: 'yard', at: 0, lane: 'sweeper', name: 'yard sweeper R45', long: true },
  { map: 'yard', at: 0, lane: 'corner', name: 'yard corner R14' },
];
const named = (...names: string[]): Place[] => names.map((n) => PLACES.find((p) => p.name.startsWith(n))!);

export const HOWS = ['handbrake', 'lift', 'power'] as const;
export const id = (...parts: (string | number)[]): string => parts.join('/');
const dev = (stick: boolean): string => (stick ? 'stick' : 'keys');

export const TRIES = ['handbrake', 'lift', 'stick'] as const;

/** The stick comes first: it is what the game's owner drives with. Keys get the same figures with ordinary hands. */
export function plan(quick: boolean, mode: Mode, same: number): Job[] {
  const jobs: Job[] = [];
  const add = (name: string, kind: string, weight: number, args: Record<string, unknown> = {}): void => void jobs.push({ id: name, kind, args: { ...args, quick }, weight });
  const effort = quick ? { first: 2, exam: 16 } : { first: 3, exam: 40 };
  const who = (hands: Skill, stick: boolean): BendWho => ({ hands, stick });
  const others: Mode[] = mode === 'arcade' ? ['full', 'drift'] : [];

  // 1 getting in, practised ways
  const into = (hands: Skill, stick: boolean, speeds: number[]): void => {
    for (const how of HOWS) for (const kmh of speeds) add(id('in', hands, dev(stick), how, kmh), 'in', 3, { who: who(hands, stick), how, kmh, effort });
  };
  into('ordinary', true, quick ? [50, 110] : [50, 70, 90, 110]);
  into('ordinary', false, quick ? [70] : [50, 70, 90, 110]);
  if (!quick) for (const h of ['practised', 'perfect'] as const) into(h, true, [50, 90]);
  // the first tries of somebody who has not practised, and the same tries in the car of before
  const speeds = quick ? [40, 60, 80, 100, 120] : [40, 50, 60, 70, 80, 90, 100, 110, 120];
  for (const first of TRIES) {
    for (const s of [true, false]) {
      if (s || !quick || first === 'handbrake') add(id('first', dev(s), first), 'first', 6, { who: who('ordinary', s), first, speeds, runs: quick ? 30 : 100 });
    }
    if (!quick) for (const m of others) add(id('first', 'stick', first, m), 'first', 4, { who: who('ordinary', true), first, speeds, runs: 60, mode: m });
  }
  for (const s of [true, false]) if (s || !quick) for (const m of [undefined, ...others]) add(id('alike', dev(s), ...(m ? [m] : [])), 'alike', 1, { stick: s, mode: m });
  // 2 holding
  const hold = (hands: Skill, stick: boolean, at: number[]): void => {
    for (const kmh of at) add(id('hold', hands, dev(stick), kmh), 'hold', 7, { who: who(hands, stick), kmh, effort });
  };
  hold('ordinary', true, quick ? [50, 90] : [50, 70, 90]);
  hold('ordinary', false, quick ? [70] : [50, 70, 90]);
  if (!quick) for (const h of ['practised', 'perfect'] as const) hold(h, true, [50, 70, 90]);
  for (const s of [true, false]) add(id('settle', dev(s)), 'settle', 1, { stick: s });
  add('rest/stick', 'rest', 1);
  // 3 angle
  for (const goal of quick ? [45, 55, 65] : [35, 40, 45, 50, 55, 60, 65, 70]) {
    for (const kmh of quick ? [70] : [60, 80]) add(id('ask', 'stick', goal, kmh), 'ask', 4, { who: who('ordinary', true), goal, kmh, effort });
  }
  if (!quick) for (const goal of [45, 55, 65]) add(id('ask', 'keys', goal, 70), 'ask', 3, { who: who('ordinary', false), goal, kmh: 70, effort });
  add('edge/perfect/stick', 'edge', 2, { who: who('perfect', true), seeds: 1 });
  if (!quick) add('edge/ordinary/stick', 'edge', 8, { who: who('ordinary', true), seeds: 5 });
  if (!quick) add('edge/perfect/keys', 'edge', 2, { who: who('perfect', false), seeds: 1 });
  for (const s of [true, false]) add(id('flat', dev(s)), 'flat', 0.2, { stick: s });
  // 4 ending
  for (const s of [true, false]) add(id('end', dev(s)), 'end', 1, { stick: s });
  // 4 again: an ending that is not careful, and one press of the steering without a slide
  for (const s of [true, false]) {
    for (const left of ['clean', 'bend', 'late'] as const) add(id('sloppy', dev(s), left), 'sloppy', 4, { who: who('ordinary', s), left, speeds: quick ? [50, 80] : [50, 65, 80, 95], runs: quick ? 45 : 120 });
    for (const by of ['handbrake', 'steering'] as const) add(id('anew', dev(s), by), 'anew', 3, { who: who('ordinary', s), by, speeds: quick ? [50, 80] : [50, 65, 80, 95], runs: quick ? 30 : 80 });
    add(id('nerves', dev(s)), 'nerves', 0.3, { stick: s });
    for (const m of others) add(id('nerves', dev(s), m), 'nerves', 0.3, { stick: s, mode: m });
  }
  // 5 changing direction
  for (const kmh of quick ? [70] : [50, 70, 90]) for (const s of [true, false]) add(id('change/ordinary', dev(s), kmh), 'change', 7, { who: who('ordinary', s), kmh, effort });
  if (!quick) for (const h of ['practised', 'perfect'] as const) add(id('change', h, 'stick', 70), 'change', 7, { who: who(h, true), kmh: 70, effort });
  // Other engines
  for (const hp of quick ? [80, 400] : [80, 200, 300, 400]) {
    add(id('hp', hp, 'hold'), 'hold', 7, { who: who('ordinary', true), kmh: 60, effort, hp });
    if (quick) continue;
    add(id('hp', hp, 'in'), 'in', 3, { who: who('ordinary', true), how: 'handbrake', kmh: 60, effort, hp });
    add(id('hp', hp, 'end'), 'end', 1, { stick: true, hp });
  }
  // 10 straight on, 7 nobody driving, the contract
  for (const s of [true, false]) add(id('calm', dev(s)), 'calm', 1, { stick: s });
  add('contract', 'contract', 4);
  for (const map of quick ? (['mountain'] as const) : (['mountain', 'city', 'yard'] as const)) add(id('rails', map), 'rails', 4, { map, stick: true });

  // Real bends
  const learner: Work = quick ? { first: 40, rounds: 4, kids: 14, reps: 2, people: 1, exam: 20 } : { first: 60, rounds: 7, kids: 18, reps: 2, people: 2, exam: 30 };
  const bend = (p: Place, aim: Aim, hands: Skill, stick: boolean, own?: Mode, hp?: number): void => {
    // Perfect hands do the same every time: one run says it all, and there is time for more ways.
    const w = hands === 'perfect' ? { ...learner, reps: 1, rounds: quick ? 7 : 14 } : !quick && aim === 'clean' && stick ? { ...learner, people: 3 } : learner;
    add(id('bend', p.name, aim, hands, dev(stick), ...(own ? [own] : []), ...(hp ? [`${hp}hp`] : [])), 'bend', (quick ? 5 : 12) * w.people * (p.name.includes('R1') ? 0.7 : 1), { map: p.map, at: p.at, lane: p.lane, aim, who: who(hands, stick), work: w, mode: own, hp });
  };
  // 6 speed and walls
  for (const p of quick ? named('mountain R45') : PLACES.filter((q) => q.medium)) {
    for (const aim of ['tidy', 'slide', 'tidyWall', 'slideWall'] as const) bend(p, aim, 'perfect', true);
    if (quick) continue;
    for (const aim of ['tidy', 'slide'] as const) bend(p, aim, 'practised', true);
    if (mode === 'arcade') bend(p, 'tidy', 'perfect', true, 'full');
  }
  // The bend and the engine with which a slide along the wall once beat tidy driving.
  if (!quick) for (const aim of ['tidy', 'slide', 'tidyWall', 'slideWall'] as const) bend(named('mountain R60')[0]!, aim, 'perfect', true, undefined, 250);
  // 8 something left for good hands
  for (const p of quick ? named('mountain R45', 'city R42') : named('mountain R50 99', 'mountain R45', 'mountain R40', 'mountain R16', 'city R42', 'city R14 90')) {
    for (const hands of quick ? (['ordinary', 'practised'] as const) : (['ordinary', 'practised', 'perfect'] as const)) bend(p, 'score', hands, true);
  }
  // 11 all three maps, 9 a stick against keys
  for (const p of quick ? named('mountain R16', 'mountain R45', 'city R14 90', 'yard sweeper') : PLACES) bend(p, 'clean', 'ordinary', true);
  for (const p of quick ? named('mountain R45') : named('mountain R50 99', 'mountain R45', 'mountain R16', 'city R42', 'city R14 90', 'yard hairpin', 'yard sweeper')) bend(p, 'clean', 'ordinary', false);
  if (!quick) for (const p of named('mountain R45', 'mountain R16', 'city R14 90', 'yard sweeper')) bend(p, 'clean', 'practised', true);
  // 10 driving tidily with ordinary hands: does the car weave
  for (const p of quick ? named('mountain R45') : named('mountain R45', 'mountain R16', 'city R42')) for (const s of [true, false]) bend(p, 'tidy', 'ordinary', s);
  // 12 Realistic is unchanged
  for (let i = 0; i < same; i++) if (!quick || i === 0 || i === 3) add(id('same', i), 'same', 8, { index: i });
  return jobs;
}
