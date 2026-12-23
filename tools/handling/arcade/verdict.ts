/** Turns the measurements into one line for each thing a target asks for, with pass or fail. */
import type { BendCell, OnRails } from './bends.ts';
import type { Calm, Contract } from './calm.ts';
import type { Cell } from './learn.ts';
import { quantile } from './learn.ts';
import type { Mode } from './load.ts';
import { placeOf, type Alike, type Ended, type FirstTry, type Resting, type Settled } from './onpad.ts';
import { HOWS, id, PLACES, TRIES } from './plan.ts';
import type { Anew, Nerves, Recovery } from './recover.ts';
import type { Compared } from './unchanged.ts';

export interface Row {
  target: string;
  /** Which hands: the stick is judged first. '' where it makes no difference. */
  device: 'stick' | 'keys' | '';
  what: string;
  got: string;
  want: string;
  /** null: for information, nothing is asked. */
  pass: boolean | null;
  /** The figure behind the verdict, and the same in a few characters, for comparisons. */
  value: number;
  short: string;
}
export type Results = Record<string, unknown>;

const pc = (x: number): string => (Number.isFinite(x) ? `${Math.round(100 * x)}%` : '-');
const f = (x: number, n = 1): string => (Number.isFinite(x) ? x.toFixed(n) : x === Infinity ? 'never' : '-');
const avg = (l: number[]): number => (l.length ? l.reduce((a, b) => a + b, 0) / l.length : NaN);
const low = (l: number[]): number => (l.length ? Math.min(...l) : NaN);

export function verdict(r: Results, mode: Mode): Row[] {
  const rows: Row[] = [];
  let device: Row['device'] = 'stick';
  const get = <T>(key: string): T | undefined => r[key] as T | undefined;
  /** All results whose name is `start` and one more word. */
  const all = <T>(start: string): [string, T][] => Object.entries(r).filter(([k]) => k.startsWith(start) && !k.slice(start.length).includes('/')).map(([k, v]): [string, T] => [k.slice(start.length), v as T]).sort((a, b) => Number(a[0]) - Number(b[0]) || 0);
  const row = (target: string, what: string, got: string, want: string, pass: boolean | null, value = NaN, short = pc(value)): void => void rows.push({ target, device, what, got, want, pass, value, short });
  const rates = (cells: [string, Cell][]): string => cells.map(([k, c]) => `${k}: ${pc(c.rate)} (${c.each.map((e) => Math.round(100 * e)).join('/')}, any way ${pc(c.any)})`).join('  ');
  const runs = (cells: [string, Cell][]): number => cells.reduce((s, [, c]) => s + c.runs, 0);
  const least = (cells: [string, Cell][]): number => low(cells.map(([, c]) => c.rate));
  const sign = (x: number, n = 1): string => `${x >= 0 ? '+' : ''}${(100 * x).toFixed(n)}%`;
  const bend = (name: string, aim: string, hands: string, d: string = device, more = ''): BendCell | undefined => get<BendCell>(id('bend', name, aim, hands, d) + more);

  for (device of ['stick', 'keys'] as const) {
    const d = device;
    // 1
    for (const how of HOWS) {
      const cells = all<Cell>(id('in/ordinary', d, how, ''));
      if (!cells.length) continue;
      const asked = how === 'power' ? cells.filter(([k]) => Number(k) <= 70) : cells;
      const more = how === 'power' ? ' (asked up to 70 km/h: a slow bend)' : '';
      const time = cells.map(([k, c]) => `${k}: ${f(c.more.time?.mid ?? NaN)} s`).join(' ');
      row('1', `getting in by ${how}, ordinary hands, best three ways, by km/h`, `${rates(cells)}  time ${time}  n ${runs(cells)}`, `90% at every speed${more}`, least(asked) >= 0.9, least(asked));
      for (const h of ['practised', 'perfect']) {
        const other = all<Cell>(id('in', h, d, how, ''));
        if (other.length) row('1', `  ${how}, ${h}`, rates(other), '', null, least(other));
      }
    }
    for (const how of TRIES) {
      const now = get<FirstTry[]>(id('first', d, how));
      if (!now) continue;
      const m = avg(now.map((q) => q.rate));
      const name = { handbrake: 'a tap of the handbrake in the turn', lift: 'foot off, then turning in', stick: d === 'stick' ? 'stick into the bend, throttle down' : 'key into the bend, throttle down' }[how];
      const before = (['full', 'drift'] as const).flatMap((o) => { const l = get<FirstTry[]>(id('first', d, how, o)); return l ? [`${o === 'full' ? 'Realistic' : 'old Drift'}: ${pc(avg(l.map((q) => q.rate)))}, ${f(avg(l.map((q) => q.sideways)))} s`] : []; }).join('  ');
      row('1', `first tries, nothing practised: ${name}`, `${pc(m)} get sideways, ${f(avg(now.map((q) => q.sideways)))} s of the next 4, median largest ${f(avg(now.map((q) => q.most)), 0)} deg, round ${pc(avg(now.map((q) => q.round)))}  ${now.map((q) => `${q.kmh}: ${pc(q.rate)}`).join('  ')}  ${before}`, how === 'handbrake' ? '80% over all speeds (my figure)' : '', how === 'handbrake' ? m >= 0.8 : null, m);
    }
    const alike = (o: string): Alike[] | undefined => get<Alike[]>(id('alike', d) + o);
    const [arc, real, dri] = [alike(''), alike('/full'), alike('/drift')];
    if (arc) {
      const say = (l: Alike[]): string => `${f(avg(l.map((q) => q.sideways)))} s sideways, largest ${f(avg(l.map((q) => q.most)), 0)} deg, speed left ${pc(avg(l.map((q) => q.kept)))}`;
      const by = (l: Alike[]): string => ['stick and throttle', 'handbrake tap', 'foot off, then on'].map((w) => `${w}: ${f(avg(l.filter((q) => q.what === w).map((q) => q.sideways)))} s, ${f(avg(l.filter((q) => q.what === w).map((q) => q.most)), 0)} deg`).join('  ');
      const gap = real ? avg(arc.map((q) => q.sideways)) - avg(real.map((q) => q.sideways)) : NaN;
      row('1', '  the same movements of the hands in this car, in Realistic and in the old Drift: 18 of them, 4 s each', `this car ${say(arc)}${real ? `  Realistic ${say(real)}` : ''}${dri ? `  old Drift ${say(dri)}` : ''}  this car by movement: ${by(arc)}`, '', null, real ? gap : avg(arc.map((q) => q.sideways)), real ? `+${f(gap)} s` : `${f(avg(arc.map((q) => q.sideways)))} s`);
    }
    // 2
    const hold = all<Cell>(id('hold/ordinary', d, ''));
    if (hold.length) {
      row('2', 'held 4 s, ordinary, by km/h', `${rates(hold)}  n ${runs(hold)}`, '80% at every speed', least(hold) >= 0.8, least(hold));
      const kept = avg(hold.map(([, c]) => c.more['speed kept']?.mid ?? NaN));
      row('2', '  angle, wobble, speed left after 4 s', hold.map(([k, c]) => `${k}: ${f(c.more.angle?.mid ?? NaN, 0)} deg +-${f(c.more.wobble?.mid ?? NaN, 0)}, ${pc(c.more['speed kept']?.mid ?? NaN)}`).join('  '), '', null, kept, pc(kept));
      const ups = Math.max(...hold.map(([, c]) => c.more.upshifts?.high ?? NaN));
      row('2', '  changes up by the automatic during the slide, worst tenth', hold.map(([k, c]) => `${k}: ${f(c.more.upshifts?.high ?? NaN, 0)}`).join('  '), 'none', Number.isFinite(ups) ? ups === 0 : null, ups, f(ups, 0));
    }
    for (const h of ['practised', 'perfect']) {
      const other = all<Cell>(id('hold', h, d, ''));
      if (other.length) row('2', `  held 4 s, ${h}`, rates(other), '', null, least(other));
    }
    const s = get<Settled[]>(id('settle', d));
    const rest = d === 'stick' ? get<Resting[]>('rest/stick') : undefined;
    if (rest) {
      const good = rest.filter((q) => q.at.every((o) => !o.round && o.range <= 10 && o.angle >= 25 && o.angle <= 45));
      const width = 0.1 * good.length;
      row('2', 'thumb kept still, throttle down: places of the stick that hold a steady 25 to 45 degrees at 50, 70 and 90 km/h', `${good.length ? `${f(good[0]!.over)} to ${f(good[good.length - 1]!.over)} (+ into the bend)` : 'none'}   ${rest.filter((_, i) => i % 2 === 0).map((q) => `${f(q.over)}: ${q.at.map((o) => (o.round ? 'round' : `${f(o.angle, 0)}${o.range > 10 ? '~' : ''}`)).join('/')}`).join('  ')}`, 'at least 0.2 of its travel (my figure)', width >= 0.2 - 1e-9, width, `${f(width)} wide`);
    }
    const hands = d === 'stick' ? 'thumb still where the slide rests nearest 35 degrees' : 'no steering key';
    const where = d === 'stick' && rest ? `thumb at ${f(placeOf(rest))}  ` : '';
    if (s) {
      const good = s.filter((q) => !q.round && q.angle >= 25 && q.angle <= 45 && q.range <= 10);
      row('2', `${hands}, throttle down: angle from 3 to 6 s`, where + s.map((q) => `${q.kmh}: ${q.round ? 'goes round' : `${f(q.angle, 0)} deg (moves ${f(q.range, 0)})`}`).join('  '), '30 to 40 give or take 5, moving 10 at most, 5 of 6 cases', good.length >= 5, avg(s.map((q) => q.angle)), s.some((q) => q.round) ? 'goes round' : `${f(Math.min(...s.map((q) => q.angle)), 0)} to ${f(Math.max(...s.map((q) => q.angle)), 0)} deg`);
      row('2', '  speed kept over those 6 s, radius', s.map((q) => `${q.kmh}: ${pc(q.kept)}, ${f(q.radius, 0)} m`).join('  '), '', null, avg(s.map((q) => q.kept)));
      const n = (g: (q: Settled) => boolean): number => s.filter(g).length;
      const [a, b, c] = [n((q) => q.bendKey >= 3), n((q) => q.otherKey <= -3), n((q) => q.lift <= -3 && q.tighter > 0)];
      row('2', `0.8 s of ${d === 'stick' ? 'the thumb half its travel further in / further out' : 'the bend-side key / the other key'} / the throttle up`, s.map((q) => `${q.kmh}: ${f(q.bendKey, 0)} / ${f(q.otherKey, 0)} / ${f(q.lift, 0)} deg, path ${q.tighter > 0 ? '+' : ''}${pc(q.tighter)}`).join('  '), 'opens 3 or more / closes 3 or more / closes and turns tighter, 5 of 6 each', a >= 5 && b >= 5 && c >= 5, (a + b + c) / 18, `${a}, ${b}, ${c} of 6`);
      const gain = Math.max(...s.map((q) => q.kept / q.straight));
      if (Number.isFinite(gain)) row('6', 'speed after 6 s of sliding on open ground against 6 s straight on', s.map((q) => `${q.kmh}: ${pc(q.kept)} against ${pc(q.straight)}`).join('  '), 'less', gain < 1, gain);
    }
    // 3
    const ask = Object.entries(r).filter(([k]) => k.startsWith(id('ask', d, ''))).map(([k, c]) => ({ goal: Number(k.split('/')[2]), kmh: k.split('/')[3]!, c: c as Cell }));
    if (ask.length) {
      const goals = [...new Set(ask.map((q) => q.goal))].sort((a, b) => a - b);
      let most = 0;
      for (const g of goals) if (ask.filter((q) => q.goal === g).every((q) => q.c.rate >= 0.8)) most = g;
      row('3', 'largest angle asked for and held 3 s (+-8), ordinary', `${most || 'none'} deg   ${goals.map((g) => `${g}: ${ask.filter((q) => q.goal === g).map((q) => pc(q.c.rate)).join('/')}`).join('  ')}`, '55 or more, at 80%', most >= 55, most, most ? `${most} deg` : 'none');
    }
    for (const h of ['perfect', 'ordinary']) {
      const e = get<{ angle: number; reached: number; saved: number; runs: number }[]>(id('edge', h, d));
      if (!e) continue;
      const there = e.filter((q) => q.reached >= 0.3 * q.runs);
      let back = 0;
      for (const q of there) {
        if (q.saved < 0.8 * q.reached) break;
        back = q.angle;
      }
      const beyond = there.some((q) => q.saved < 0.8 * q.reached);
      row('3', `pushed on purpose, then caught (${h}): the largest angle it comes back from`, `${beyond ? `${back || 'under 45'} deg` : `any it can be pushed to (${there.length ? there[there.length - 1]!.angle : 'under 45'})`}   ${e.map((q) => `${q.angle}: ${q.saved}/${q.reached}`).join(' ')}`, h === 'perfect' ? '70 or more, or never lost' : '', h === 'perfect' ? !beyond || back >= 70 : null, beyond ? back : 90, beyond ? `${back || '< 45'} deg` : 'never lost');
    }
    const flat = get<{ kmh: number; most: number; round: boolean }[]>(id('flat', d));
    if (flat) row('3', `  ${d === 'stick' ? 'stick full into the bend' : 'bend-side key'} and throttle held for 4 s: largest angle`, flat.map((q) => `${q.kmh}: ${q.round ? 'goes round' : f(q.most, 0)}`).join('  '), '', null, Math.max(...flat.map((q) => q.most)), flat.some((q) => q.round) ? 'goes round' : `${f(Math.max(...flat.map((q) => q.most)), 0)} deg`);
    const clean = PLACES.flatMap((p) => {
      const c = bend(p.name, 'clean', 'ordinary');
      return c ? [{ p, c }] : [];
    });
    const change = all<Cell>(id('change/ordinary', d, ''));
    const slides: { runs: number; round: number }[] = [
      ...HOWS.flatMap((how) => all<Cell>(id('in/ordinary', d, how, '')).map(([, c]) => c)), ...hold.map(([, c]) => c), ...change.map(([, c]) => c),
      ...ask.filter((q) => q.goal <= 55).map((q) => q.c), ...clean.map(({ c }) => ({ runs: c.slid, round: c.round })),
    ];
    const n = slides.reduce((t, c) => t + c.runs, 0);
    const gone = slides.reduce((t, c) => t + c.runs * c.round, 0) / n;
    if (n) row('3', 'slides that end in a spin, ordinary, pad and bends', `${(100 * gone).toFixed(1)}%  n ${n}`, '5% at most', gone <= 0.05, gone, `${(100 * gone).toFixed(1)}%`);
    // 4
    const e = get<Ended[]>(id('end', d));
    if (e) {
      const time = e.map((q) => (Number.isFinite(q.time) ? q.time : 9));
      const mid = quantile(time, 0.5);
      const lost = e.filter((q) => !Number.isFinite(q.time)).length;
      row('4', 'everything released: seconds until straight', `${f(mid, 2)} (${f(Math.min(...time), 2)} to ${lost ? 'never' : f(Math.max(...time), 2)}, no slide or a spin in ${lost} of ${e.length})`, 'about 1: 0.5 to 1.6 in the middle, 2.2 at worst', mid >= 0.5 && mid <= 1.6 && Math.max(...time) <= 2.2, mid, lost ? `${f(mid, 2)} s, ${lost} lost` : `${f(mid, 2)} s`);
      const fine = e.filter((q) => Number.isFinite(q.other));
      const snap = fine.length ? Math.max(...fine.map((q) => q.other)) : NaN;
      const on = quantile(e.map((q) => q.bends).filter(Number.isFinite), 0.5);
      row('4', '  largest angle the other way; how far the path still turns in the next second', `${f(snap)} deg; ${f(on)} deg`, '6 and 8 at most', lost === 0 && snap <= 6 && on <= 8, snap, `${f(snap)} deg`);
    }
    // What a person noticed: a slide that comes back when the steering is not quite straight.
    for (const left of ['clean', 'late', 'bend'] as const) {
      const l = get<Recovery[]>(id('sloppy', d, left));
      if (!l) continue;
      const m = avg(l.map((q) => q.again));
      const o = avg(l.map((q) => q.other));
      const what = {
        clean: 'ended without care, then nothing pressed but the throttle',
        late: `ended without care, the ${d === 'stick' ? 'thumb' : 'other key'} back 0.1 to 0.35 s too late`,
        bend: d === 'stick' ? 'ended without care, the thumb left 10 to 45 % over towards the bend' : 'ended without care, then the bend-side key touched once more (0.08 to 0.35 s)',
      }[left];
      const ended = ['other way, throttle down', 'throttle up', 'both'].map((w, k) => `${w} ${pc(avg(l.map((q) => q.by[k]!)))}`).join(', ');
      const alone = left === 'bend' ? `  the same steering with no slide before it starts one in ${pc(avg(l.map((q) => q.fresh)))}` : '';
      row('4', `${what}: falls back into the slide`, `${pc(m)} (over to the other side: ${pc(o)})   ${l.map((q) => `${q.kmh}: ${pc(q.again)} (ends in ${f(q.time, 2)} s, ends at all ${pc(q.ended)})`).join('  ')}${alone}  by way of ending it: ${ended}`, '10% at most (my figure), and that it ends at all', m <= 0.1 && avg(l.map((q) => q.ended)) >= 0.5, m, avg(l.map((q) => q.ended)) >= 0.5 ? pc(m) : `ends in ${pc(avg(l.map((q) => q.ended)))}`);
    }
    for (const by of ['handbrake', 'steering'] as const) {
      const l = get<Anew[]>(id('anew', d, by));
      if (!l) continue;
      const m = avg(l.map((q) => q.rate));
      row('4', `a new slide asked for 0.2 to 1 s after the last one ended, by ${by === 'handbrake' ? 'a tap of the handbrake' : 'steering and throttle alone'}`, `${pc(m)}   ${l.map((q) => `${q.kmh}: ${pc(q.rate)}, ${f(q.time, 2)} s`).join('  ')}  n ${l.reduce((t, q) => t + q.runs, 0)}`, by === 'handbrake' ? '80% (my figure)' : '', by === 'handbrake' ? m >= 0.8 : null, m);
    }
    // And a car that swings about while it is held.
    const tries = get<FirstTry[]>(id('first', d, 'handbrake'));
    if (tries) {
      const [w, k] = [avg(tries.map((q) => q.swings).filter(Number.isFinite)), avg(tries.map((q) => q.shake).filter(Number.isFinite))];
      row('2', '  wobble in a slide, nothing practised: times a second that the angle turns back by 4 degrees', `${f(w, 2)}, shake of the turning ${f(k)} deg/s   ${tries.map((q) => `${q.kmh}: ${f(q.swings, 2)}, ${f(q.shake)}`).join('  ')}`, '', null, w, `${f(w, 2)}/s`);
    }
    const bendsHeld = clean.map((q) => q.c).filter((c) => Number.isFinite(c.swings));
    if (bendsHeld.length) row('2', '  the same in the slides through real bends; shake of the turning over the whole run', `${f(avg(bendsHeld.map((c) => c.swings)), 2)} a second, ${f(avg(bendsHeld.map((c) => c.shake)))} deg/s`, '', null, avg(bendsHeld.map((c) => c.swings)), `${f(avg(bendsHeld.map((c) => c.swings)), 2)}/s`);
    const nerve = get<Nerves[]>(id('nerves', d));
    if (nerve) {
      const real2 = get<Nerves[]>(id('nerves', d, 'full'));
      const say = (l: Nerves[]): string => `turns back ${pc(avg(l.map((q) => q.back)))}, calm after ${f(avg(l.map((q) => q.calm)), 2)} s, slides ${f(Math.max(...l.map((q) => q.slide)), 0)} deg`;
      const mid = avg(nerve.map((q) => q.back));
      row('10', 'wobble after one press of the steering (0.15 and 0.4 s) at 50, 80, 110: turning back the other way, seconds until calm', `${say(nerve)}${real2 ? `  Realistic: ${say(real2)}` : ''}  ${nerve.map((q) => `${q.kmh}/${q.press}: ${pc(q.back)}, ${f(q.calm, 2)} s, ${f(q.slide, 0)} deg`).join('  ')}`, 'turns back 15% at most (my figure)', mid <= 0.15, mid, `${pc(avg(nerve.map((q) => q.back)))}, ${f(avg(nerve.map((q) => q.calm)), 2)} s`);
    }
    const plainly = PLACES.flatMap((p) => { const c = bend(p.name, 'tidy', 'ordinary'); return c ? [{ p, c }] : []; });
    if (plainly.length) row('10', '  driving bends tidily, ordinary: shake of the turning, seconds, walls', plainly.map(({ p, c }) => `${p.name}: ${f(c.shake)} deg/s, ${f(c.time, 2)} s, ${pc(c.touched)}`).join('  '), '', null, avg(plainly.map(({ c }) => c.shake)), `${f(avg(plainly.map(({ c }) => c.shake)))} deg/s`);
    // 5
    if (change.length) {
      row('5', 'to a slide the other way, ordinary, by km/h', `${rates(change)}  n ${runs(change)}`, '80% at every speed', least(change) >= 0.8, least(change));
      const t = change.map(([, c]) => c.more.time?.mid ?? NaN);
      row('5', `  seconds from the ${d === 'stick' ? 'movement of the thumb' : 'key'} to 15 degrees on the other side`, change.map(([k, c]) => `${k}: ${f(c.more.time?.mid ?? NaN, 2)} (${f(c.more.time?.low ?? NaN, 2)} to ${f(c.more.time?.high ?? NaN, 2)}), from 15 to 15 ${f(c.more.swing?.mid ?? NaN, 2)}`).join('  '), '0.6 to 1.0, give or take 0.15', t.every((q) => q >= 0.45 && q <= 1.15), avg(t), `${f(avg(t), 2)} s`);
      for (const h of ['practised', 'perfect']) {
        const other = all<Cell>(id('change', h, d, ''));
        if (other.length) row('5', `  the same, ${h}`, rates(other), '', null, least(other));
      }
    }
    // 6
    for (const h of ['perfect', 'practised']) {
      const costs = PLACES.flatMap((p) => {
        const [a, b] = [bend(p.name, 'tidy', h), bend(p.name, 'slide', h)];
        return a && b ? [{ p, tidy: a.clean, slide: b.held, share: b.heldRuns / b.runs, cost: b.held / a.clean - 1, angle: b.angle }] : [];
      });
      if (!costs.length) continue;
      const mid = avg(costs.map((q) => q.cost));
      const fastest = Math.min(...costs.map((q) => q.cost));
      row('6', `a held slide against the tidy line, ${h}, medium bends`, `${sign(mid)}   ${costs.map((q) => `${q.p.name}: ${f(q.tidy, 2)} > ${f(q.slide, 2)} s (${sign(q.cost)}, ${f(q.angle, 0)} deg, held in ${pc(q.share)})`).join('  ')}`, '0 to +8% in the middle, in no bend faster than -2%', costs.every((q) => Number.isFinite(q.cost)) && mid >= -0.01 && mid <= 0.08 && fastest >= -0.02, mid, Number.isFinite(mid) ? sign(mid) : 'none held');
    }
    for (const hp of ['', '/250hp']) {
      const wall = PLACES.flatMap((p) => {
        const at = (aim: string): BendCell | undefined => bend(p.name, aim, 'perfect', d, hp);
        const [a, b, c, q] = [at('tidy'), at('slide'), at('tidyWall'), at('slideWall')];
        if (!a || !c || !q) return [];
        const best = Math.min(...[a.clean, b?.clean ?? NaN].filter(Number.isFinite));
        const used = Math.min(...[c, q].filter((o) => o.touched > 0).map((o) => o.best));
        return [{ p, gain: best - used, best, used }];
      });
      if (!wall.length) continue;
      const most = Math.max(...wall.map((q) => q.gain));
      row('6', `best way that uses a wall against the best that does not, perfect hands${hp ? ', 250 hp' : ''}`, wall.map((q) => `${q.p.name}: ${f(q.used, 2)} against ${f(q.best, 2)} s`).join('  '), 'a wall never gains more than 0.1 s', most <= 0.1, most, `${f(-most, 2)} s lost`);
    }
    const calmer = PLACES.flatMap((p) => {
      const [a, b] = [bend(p.name, 'tidy', 'perfect'), bend(p.name, 'tidy', 'perfect', d, '/full')];
      return a && b ? [{ p, cost: a.clean / b.clean - 1 }] : [];
    });
    if (calmer.length) row('6', '  the tidy line in this car against the tidy line in Realistic', `${sign(avg(calmer.map((q) => q.cost)))}   ${calmer.map((q) => `${q.p.name}: ${sign(q.cost)}`).join('  ')}`, '', null, avg(calmer.map((q) => q.cost)), sign(avg(calmer.map((q) => q.cost))));
    // 7
    if (clean.length) {
      // In a short right angle the car's own turning carries it round whatever anybody does: only long bends count.
      const add = (g: (c: BendCell) => [number, number]): [number, number] => clean.filter(({ p }) => p.long).reduce(([a, b], { c }) => [a + g(c)[0], b + g(c)[1]], [0, 0]);
      const [a, b] = [add((c) => c.aloneNothing), add((c) => c.aloneThrottle)];
      row('7', 'slide started in a bend of 95 degrees or more, then everything let go: still gets round', `${a[0]} of ${a[1]}`, '10% at most', a[1] ? a[0] / a[1] <= 0.1 : null, a[0] / a[1]);
      row('7', '  slide started in such a bend, then only the throttle held: still gets round', `${b[0]} of ${b[1]}`, '(over a third: the car does the work)', null, b[0] / b[1]);
    }
    // 8
    const score = (h: string): { p: string; c: BendCell }[] => PLACES.flatMap((p) => { const c = bend(p.name, 'score', h); return c ? [{ p: p.name, c }] : []; });
    const [ord, pra, per] = [score('ordinary'), score('practised'), score('perfect')];
    if (ord.length && pra.length) {
      // The mean of the persons who learned the bend, not the luckiest one.
      const of = (c: BendCell): number => avg(c.scoreEach);
      const sum = (l: { c: BendCell }[]): number => l.reduce((t, q) => t + of(q.c), 0);
      const ratio = sum(pra) / sum(ord);
      row('8', 'stand-in score, practised against ordinary hands', `${f(ratio, 2)} times${per.length ? `, perfect ${f(sum(per) / sum(ord), 2)} times` : ''}   ${ord.map((q, i) => `${q.p}: ${f(of(q.c))} > ${f(of(pra[i]!.c))}${per[i] ? ` > ${f(of(per[i]!.c))}` : ''}`).join('  ')}`, '1.2 or more', ratio >= 1.2, ratio, `${f(ratio, 2)}x`);
      row('8', '  the score itself, ordinary hands, mean of these bends', f(sum(ord) / ord.length), '', null, sum(ord) / ord.length, f(sum(ord) / ord.length));
    }
    // 10
    const c = get<Calm[]>(id('calm', d));
    if (c) {
      const pick = (start: string): Calm[] => c.filter((q) => q.what.startsWith(start));
      const top = (l: Calm[], g: (q: Calm) => number): number => Math.max(...l.map(g));
      const [on, tap, stop, brakeTap] = [pick('straight'), pick('steering tap'), pick('stop from 160'), pick('stop from 100')];
      row('10', '160 km/h straight on for 4 s', `heading ${f(top(on, (q) => q.heading))} deg, ${f(top(on, (q) => q.aside))} m aside`, d === 'keys' ? '1.5 deg, 1.5 m' : '1.5 deg, 3 m', top(on, (q) => q.heading) <= 1.5 && top(on, (q) => q.aside) <= (d === 'keys' ? 1.5 : 3), top(on, (q) => q.aside), `${f(top(on, (q) => q.heading))} deg`);
      row('10', 'steering tap of 0.1 and 0.2 s at 160', `slides ${f(top(tap, (q) => q.slide))} deg, still turning ${f(top(tap, (q) => q.turning))} deg/s after 1.6 s`, '5 deg, 2 deg/s', top(tap, (q) => q.slide) <= 5 && top(tap, (q) => q.turning) <= 2, top(tap, (q) => q.slide), `${f(top(tap, (q) => q.slide))} deg`);
      // Nobody corrects a stick on a road with puddles: there it only has to do no worse than Realistic does.
      const [h, m, h2] = d === 'keys' ? [3, 1.5, 8] : [14, 4, 12];
      row('10', 'full stop from 160; from 100 with a tap', `${f(top(stop, (q) => q.distance), 0)} m, heading ${f(top(stop, (q) => q.heading))} deg, ${f(top(stop, (q) => q.aside))} m aside; heading ${f(top(brakeTap, (q) => q.heading))} deg, slides ${f(top(brakeTap, (q) => q.slide))}`, `heading ${h} deg, ${m} m aside; ${h2} deg, slides 6`, top(stop, (q) => q.heading) <= h && top(stop, (q) => q.aside) <= m && top(brakeTap, (q) => q.heading) <= h2 && top(brakeTap, (q) => q.slide) <= 6, top(stop, (q) => q.distance), `${f(top(stop, (q) => q.heading))} deg, ${f(top(stop, (q) => q.distance), 0)} m`);
    }
    // 11
    for (const map of ['mountain', 'city', 'yard']) {
      const l = clean.filter(({ p }) => p.map === map);
      if (!l.length) continue;
      const m = avg(l.map((q) => q.c.shown));
      row('11', `${map}: through the bend in a slide, no wall, no spin, ordinary`, `${pc(m)}   ${l.map((q) => `${q.p.name}: ${pc(q.c.shown)} (${q.c.each.map((o) => Math.round(100 * o)).join('/')}, wall ${pc(q.c.touched)}, any way ${pc(q.c.any)})`).join('  ')}`, '70% (my figure: the targets name none)', m >= 0.7, m);
    }
    const better = PLACES.flatMap((p) => { const q = bend(p.name, 'clean', 'practised'); return q ? [{ p, q }] : []; });
    if (better.length) row('11', '  the same, practised', better.map(({ p, q }) => `${p.name}: ${pc(q.shown)}`).join('  '), '', null, avg(better.map(({ q }) => q.shown)));
  }

  device = 'stick';
  const engines = [80, 200, 300, 400].flatMap((hp) => {
    const h = get<Cell>(id('hp', hp, 'hold'));
    return h ? [{ hp, h, i: get<Cell>(id('hp', hp, 'in')), e: get<Ended[]>(id('hp', hp, 'end')) }] : [];
  });
  if (engines.length) row('11', 'other engines at 60 km/h, ordinary: in / held 4 s / spins / seconds to straight', engines.map((q) => `${q.hp} hp: ${q.i ? pc(q.i.rate) : '-'} / ${pc(q.h.rate)} / ${pc(q.h.round)} / ${q.e ? f(quantile(q.e.map((o) => (Number.isFinite(o.time) ? o.time : 9)), 0.5)) : '-'}`).join('  '), '90% / 80% / 5% from 130 hp up; 80 hp for information', engines.filter((q) => q.hp > 130).every((q) => (q.i?.rate ?? 1) >= 0.9 && q.h.rate >= 0.8 && q.h.round <= 0.05), low(engines.map((q) => q.h.rate)));

  device = '';
  const rails = all<OnRails>('rails/');
  if (rails.length) {
    const none = rails.reduce((s, [, q]) => s + q.nothing + q.throttle, 0);
    row('7', 'round a bend with nothing touched, and with the throttle only', rails.map(([k, q]) => `${k}: ${q.nothing} and ${q.throttle} of ${q.runs}${q.where.length ? ` (${q.where.slice(0, 3).join(', ')})` : ''}`).join('  '), 'none', none === 0, none, String(none));
    row('7', '  with throttle and full steering into the bend held all the way', rails.map(([k, q]) => `${k}: ${q.both} of ${q.runs}`).join('  '), '', null, rails.reduce((s, [, q]) => s + q.both, 0) / rails.reduce((s, [, q]) => s + q.runs, 0));
  }
  // 9
  const pairs: { what: string; keys: number; stick: number }[] = [];
  const both = (what: string, prefix: (d: string) => string): void => {
    const [k, s] = [all<Cell>(prefix('keys')), all<Cell>(prefix('stick'))];
    const same = s.filter(([q]) => k.some(([o]) => o === q));
    if (!s.length || !k.length) return;
    const [ks, ss] = same.length ? [k.filter(([q]) => s.some(([o]) => o === q)), same] : [k, s];
    pairs.push({ what, keys: avg(ks.map(([, c]) => c.rate)), stick: avg(ss.map(([, c]) => c.rate)) });
  };
  for (const how of HOWS) both(how, (d) => id('in/ordinary', d, how, ''));
  both('hold', (d) => id('hold/ordinary', d, ''));
  both('change', (d) => id('change/ordinary', d, ''));
  const inBends = PLACES.flatMap((p) => {
    const [k, s] = [bend(p.name, 'clean', 'ordinary', 'keys'), bend(p.name, 'clean', 'ordinary', 'stick')];
    return k && s ? [{ k: k.shown, s: s.shown }] : [];
  });
  if (inBends.length) pairs.push({ what: 'bends', keys: avg(inBends.map((q) => q.k)), stick: avg(inBends.map((q) => q.s)) });
  if (pairs.length) {
    const worst = Math.min(...pairs.map((q) => q.stick - q.keys));
    row('9', 'stick against keys, ordinary', pairs.map((q) => `${q.what}: ${pc(q.stick)} against ${pc(q.keys)}`).join('  '), 'nowhere more than 8 points behind', worst >= -0.08, worst, `${worst >= 0 ? '+' : ''}${Math.round(100 * worst)} pts`);
  }
  // 12
  const same = all<Compared>('same/').map(([, c]) => c);
  if (same.length) {
    const say = (l: Compared[]): string => l.map((c) => (c.differs ? `${c.what}: differs at ${f(c.differs.at, 2)} s in ${c.differs.field}` : '')).filter(Boolean).join('  ') || `${l.length} drives, ${l.reduce((s, c) => s + c.seconds, 0)} s, every value of every step the same`;
    const [auto, byHand] = [same.filter((c) => !c.what.includes('shift keys')), same.filter((c) => c.what.includes('shift keys'))];
    if (auto.length) row('12', 'Realistic against commit cc7d0e3, bit for bit', say(auto), 'the same', auto.every((c) => !c.differs), auto.filter((c) => c.differs).length, auto.some((c) => c.differs) ? 'differs' : 'same');
    // The gearbox builder changed what a shift key does in both modes, on purpose and written down.
    if (byHand.length) row('12', '  the same with the shift keys used (their meaning was changed on purpose)', say(byHand), '', null, byHand.filter((c) => c.differs).length, byHand.some((c) => c.differs) ? 'differs' : 'same');
  }
  const k = get<Contract>('contract');
  if (k) {
    const ok = k.resetForgets < 0 && k.oldAidsIgnored < 0 && k.finite >= k.driven - 0.1;
    row('12', 'contract: a reset forgets everything, Arcade ignores the old aids, numbers stay numbers', `${k.resetForgets < 0 ? 'yes' : `no, differs after ${f(k.resetForgets, 2)} s`}, ${mode !== 'arcade' ? '-' : k.oldAidsIgnored < 0 ? 'yes' : `no, differs after ${f(k.oldAidsIgnored, 2)} s`}, ${k.finite >= k.driven - 0.1 ? 'yes' : 'no'}; ${f(k.step)} microseconds a step`, 'yes, yes, yes', ok, k.step, ok ? 'kept' : 'broken');
  }
  const order = { stick: 0, '': 1, keys: 2 };
  return rows.map((q, i) => ({ q, i })).sort((a, b) => order[a.q.device] - order[b.q.device] || Number(a.q.target) - Number(b.q.target) || a.i - b.i).map(({ q }) => q);
}

export function table(rows: Row[], wide = 150): string {
  const out: string[] = [];
  let part = '?';
  for (const q of rows) {
    if (q.device !== part) {
      part = q.device;
      out.push(`${out.length ? '\n' : ''}--- ${part === 'stick' ? 'STICK (judged first)' : part === 'keys' ? 'KEYS' : 'EITHER'} ---`);
    }
    const mark = q.pass === null ? '    ' : q.pass ? 'pass' : 'FAIL';
    out.push(`${mark}  ${q.target.padStart(2)}  ${q.what}${q.want ? `   [${q.want}]` : ''}`);
    const parts = q.got.split('  ').filter((s) => s.trim());
    let line = '          ';
    for (const s of parts) {
      if (line.length > 12 && line.length + s.length > wide) {
        out.push(line);
        line = '            ';
      }
      line += `${line.trim() ? '  ' : ''}${s.trim()}`;
    }
    out.push(line);
  }
  return out.join('\n');
}

/** How many checks pass, for each device and target. */
export function summary(rows: Row[]): string {
  const asked = rows.filter((q) => q.pass !== null);
  const count = (l: Row[]): string => `${l.filter((q) => q.pass).length} of ${l.length}`;
  const lines = (['stick', '', 'keys'] as const).flatMap((d) => {
    const l = asked.filter((q) => q.device === d);
    if (!l.length) return [];
    const names = [...new Set(l.map((q) => q.target))];
    return [`${(d || 'either').padEnd(7)} ${count(l).padEnd(9)} by target  ${names.map((t) => { const o = l.filter((q) => q.target === t); return `${t}: ${o.filter((q) => q.pass).length}/${o.length}`; }).join('  ')}`];
  });
  return `${count(asked)} checks pass.\n${lines.join('\n')}`;
}
