/** Every measurement by name, for the workers. */
import { calm, contract } from './calm.ts';
import { bendCell, findStretch, onRails, yardStretch, type Aim, type BendWho, type Work } from './bends.ts';
import { openLab, type Lab, type MapName, type Mode } from './load.ts';
import { alike, asking, changing, edge, ending, firstTries, flatOut, gettingIn, holding, resting, settling, type Effort, type Who } from './onpad.ts';
import { setLuck } from './players.ts';
import { anew, nerves, sloppy, type Left } from './recover.ts';
import type { How } from './slide.ts';
import { unchanged } from './unchanged.ts';

export interface Job {
  /** Which figure this is; the verdict looks results up by it. */
  id: string;
  kind: string;
  args: Record<string, unknown>;
  /** Roughly how long it takes against the others: the long ones go first. */
  weight: number;
}
export interface Setting {
  root: string;
  /** Sources of the car of before, for the check that Realistic is unchanged. */
  before: string;
  mode: Mode;
  power: number;
  luck: number;
}

let lab: Lab | null = null;

export async function work(s: Setting, job: Job): Promise<unknown> {
  setLuck(s.luck);
  lab ??= await openLab(s.root, s.mode, s.power);
  const a = job.args as {
    who: Who & BendWho; effort: Effort; quick: boolean; kmh: number; how: How; hp?: number; goal: number; seeds: number; stick: boolean;
    map: MapName; at: number; lane?: string; aim: Aim; work: Work; index: number; mode?: Mode; speeds: number[]; runs: number; first: 'handbrake' | 'lift' | 'stick'; left: Left; by: 'handbrake' | 'steering';
  };
  /** The same sources in another position of the setting. */
  const as = async (mode?: Mode): Promise<Lab> => (mode && mode !== s.mode ? openLab(s.root, mode, s.power) : lab!);
  switch (job.kind) {
    case 'in':
      return gettingIn(lab, a.who, a.how, a.kmh, a.effort, a.quick, a.hp);
    case 'hold':
      return holding(lab, a.who, a.kmh, a.effort, a.quick, a.hp);
    case 'ask':
      return asking(lab, a.who, a.kmh, a.goal, a.effort, a.quick);
    case 'edge':
      return edge(lab, a.who, a.seeds);
    case 'flat':
      return flatOut(lab, a.stick);
    case 'settle':
      return settling(lab, a.stick);
    case 'sloppy':
      return sloppy(lab, a.who, a.left, a.speeds, a.runs);
    case 'anew':
      return anew(lab, a.who, a.by, a.speeds, a.runs);
    case 'nerves':
      return nerves(await as(a.mode), a.stick);
    case 'rest':
      return resting(lab);
    case 'end':
      return ending(lab, a.stick, a.hp);
    case 'first':
      return firstTries(await as(a.mode), a.who, a.first, a.speeds, a.runs);
    case 'alike':
      return alike(await as(a.mode), a.stick);
    case 'change':
      return changing(lab, a.who, a.kmh, a.effort, a.quick);
    case 'calm':
      return calm(lab, a.stick);
    case 'contract':
      return contract(lab);
    case 'rails':
      return onRails(lab, a.map, a.stick);
    case 'bend': {
      const from = await as(a.mode);
      const x = a.lane ? await yardStretch(lab, a.lane) : await findStretch(lab, a.map, a.at);
      return bendCell(from.car(x.road.track, a.hp), x, a.aim, a.who, a.work, a.map);
    }
    case 'same':
      return unchanged(s.before, s.root, a.index);
    default:
      throw new Error(`no measurement called ${job.kind}`);
  }
}
