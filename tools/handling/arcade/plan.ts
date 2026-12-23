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

export function plan(quick: boolean, mode: Mode, same: number): Job[] {
  const jobs: Job[] = [];
  const add = (name: string, kind: string, weight: number, args: Record<string, unknown> = {}): void => void jobs.push({ id: name, kind, args: { ...args, quick }, weight });
  const effort = quick ? { first: 2, exam: 16 } : { first: 3, exam: 40 };
  const who = (hands: Skill, stick: boolean): BendWho => ({ hands, stick });

  // 1 getting in
  const into = (hands: Skill, stick: boolean, speeds: number[]): void => {
    for (const how of HOWS) for (const kmh of speeds) add(id('in', hands, dev(stick), how, kmh), 'in', 3, { who: who(hands, stick), how, kmh, effort });
  };
  into('ordinary', false, quick ? [50, 110] : [50, 70, 90, 110]);
  into('ordinary', true, quick ? [70] : [50, 70, 90, 110]);
  if (!quick) {
    into('practised', false, [50, 90]);
    into('perfect', false, [50, 90]);
  }
  // 2 holding
  const hold = (hands: Skill, stick: boolean, speeds: number[]): void => {
    for (const kmh of speeds) add(id('hold', hands, dev(stick), kmh), 'hold', 6, { who: who(hands, stick), kmh, effort });
  };
  hold('ordinary', false, quick ? [50, 90] : [50, 70, 90]);
  hold('ordinary', true, quick ? [70] : [50, 70, 90]);
  if (!quick) for (const s of [false, true]) for (const h of ['practised', 'perfect'] as const) hold(h, s, [50, 70, 90]);
  add('settle/keys', 'settle', 1, { stick: false });
  if (!quick) add('settle/stick', 'settle', 1, { stick: true });
  // 3 angle
  for (const goal of quick ? [45, 55, 65] : [35, 40, 45, 50, 55, 60, 65, 70]) {
    for (const kmh of quick ? [70] : [60, 80]) add(id('ask', goal, kmh), 'ask', 3, { who: who('ordinary', false), goal, kmh, effort });
  }
  add('edge/perfect', 'edge', 2, { who: who('perfect', false), seeds: 1 });
  if (!quick) add('edge/ordinary', 'edge', 8, { who: who('ordinary', false), seeds: 5 });
  add('flat/keys', 'flat', 0.2, { stick: false });
  // 4 ending
  add('end/keys', 'end', 1, { stick: false });
  if (!quick) add('end/stick', 'end', 1, { stick: true });
  // 5 changing direction
  for (const kmh of quick ? [70] : [50, 70, 90]) for (const s of [false, true]) add(id('change/ordinary', dev(s), kmh), 'change', 7, { who: who('ordinary', s), kmh, effort });
  if (!quick) for (const h of ['practised', 'perfect'] as const) add(id('change', h, 'keys', 70), 'change', 7, { who: who(h, false), kmh: 70, effort });
  // Other engines
  for (const hp of quick ? [80, 400] : [80, 200, 300, 400]) {
    add(id('hp', hp, 'hold'), 'hold', 6, { who: who('ordinary', false), kmh: 60, effort, hp });
    if (quick) continue;
    add(id('hp', hp, 'in'), 'in', 3, { who: who('ordinary', false), how: 'handbrake', kmh: 60, effort, hp });
    add(id('hp', hp, 'end'), 'end', 1, { stick: false, hp });
  }
  // 10 straight on, 7 nobody driving, the contract
  for (const s of quick ? [false] : [false, true]) add(id('calm', dev(s)), 'calm', 1, { stick: s });
  add('contract', 'contract', 4);
  for (const map of quick ? (['mountain'] as const) : (['mountain', 'city', 'yard'] as const)) add(id('rails', map), 'rails', 4, { map, stick: false });

  // Real bends
  const learner: Work = quick ? { first: 40, rounds: 4, kids: 14, reps: 2, people: 1, exam: 20 } : { first: 60, rounds: 7, kids: 18, reps: 2, people: 2, exam: 30 };
  const bend = (p: Place, aim: Aim, hands: Skill, stick: boolean, own?: Mode, hp?: number): void => {
    // Perfect hands do the same every time: one run says it all, and there is time for more ways.
    const w = hands === 'perfect' ? { ...learner, reps: 1, rounds: quick ? 7 : 14 } : !quick && aim === 'clean' ? { ...learner, people: 3 } : learner;
    add(id('bend', p.name, aim, hands, dev(stick), ...(own ? [own] : []), ...(hp ? [`${hp}hp`] : [])), 'bend', (quick ? 5 : 12) * w.people * (p.name.includes('R1') ? 0.7 : 1), { map: p.map, at: p.at, lane: p.lane, aim, who: who(hands, stick), work: w, mode: own, hp });
  };
  // 6 speed and walls
  for (const p of quick ? named('mountain R45') : PLACES.filter((q) => q.medium)) {
    for (const aim of ['tidy', 'slide', 'tidyWall', 'slideWall'] as const) bend(p, aim, 'perfect', false);
    if (quick) continue;
    for (const aim of ['tidy', 'slide'] as const) bend(p, aim, 'practised', false);
    if (mode === 'arcade') bend(p, 'tidy', 'perfect', false, 'full');
  }
  // The bend and the engine with which a slide along the wall once beat tidy driving.
  if (!quick) for (const aim of ['tidy', 'tidyWall', 'slideWall'] as const) bend(named('mountain R60')[0]!, aim, 'perfect', false, undefined, 250);
  // 8 something left for good hands
  for (const p of quick ? named('mountain R45', 'city R42') : named('mountain R50 99', 'mountain R45', 'mountain R40', 'mountain R16', 'city R42', 'city R14 90')) {
    for (const hands of quick ? (['ordinary', 'practised'] as const) : (['ordinary', 'practised', 'perfect'] as const)) bend(p, 'score', hands, false);
  }
  // 11 all three maps, 9 a stick
  for (const p of quick ? named('mountain R16', 'mountain R45', 'city R14 90', 'yard sweeper') : PLACES) bend(p, 'clean', 'ordinary', false);
  for (const p of quick ? named('mountain R45') : named('mountain R50 99', 'mountain R45', 'mountain R16', 'city R42', 'city R14 90', 'city R14 180', 'yard hairpin', 'yard sweeper', 'yard corner')) bend(p, 'clean', 'ordinary', true);
  // 12 Realistic is unchanged
  for (let i = 0; i < same; i++) if (!quick || i === 0 || i === 3) add(id('same', i), 'same', 8, { index: i });
  return jobs;
}
