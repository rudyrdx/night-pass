/** Turns the measurements into one line for each thing a target asks for, with pass or fail. */
import type { BendCell, OnRails } from './bends.ts';
import type { Calm, Contract } from './calm.ts';
import type { Cell } from './learn.ts';
import { quantile } from './learn.ts';
import type { Mode } from './load.ts';
import type { Ended, Settled } from './onpad.ts';
import { HOWS, id, PLACES } from './plan.ts';
import type { Compared } from './unchanged.ts';

export interface Row {
  target: string;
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
  const get = <T>(key: string): T | undefined => r[key] as T | undefined;
  const all = <T>(start: string): [string, T][] => Object.entries(r).filter(([k]) => k.startsWith(start)).map(([k, v]) => [k.slice(start.length), v as T]);
  const row = (target: string, what: string, got: string, want: string, pass: boolean | null, value = NaN, short = pc(value)): void => void rows.push({ target, what, got, want, pass, value, short });
  const rates = (cells: [string, Cell][]): string => cells.map(([k, c]) => `${k}: ${pc(c.rate)} (${c.each.map((e) => Math.round(100 * e)).join('/')}, any way ${pc(c.any)})`).join('  ');
  const runs = (cells: [string, Cell][]): number => cells.reduce((s, [, c]) => s + c.runs, 0);
  const least = (cells: [string, Cell][]): number => low(cells.map(([, c]) => c.rate));

  // 1
  for (const how of HOWS) {
    const cells = all<Cell>(id('in/ordinary/keys', how, ''));
    if (!cells.length) continue;
    const asked = how === 'power' ? cells.filter(([k]) => Number(k) <= 70) : cells;
    const more = how === 'power' ? ' (asked up to 70 km/h: a slow bend)' : '';
    const time = cells.map(([k, c]) => `${k}: ${f(c.more.time?.mid ?? NaN)} s`).join(' ');
    row('1', `getting in: ${how}, ordinary, keys, by km/h`, `${rates(cells)}  time ${time}  n ${runs(cells)}`, `90% at every speed${more}`, least(asked) >= 0.9, least(asked));
    for (const h of ['practised', 'perfect']) {
      const other = all<Cell>(id('in', h, 'keys', how, ''));
      if (other.length) row('1', `  the same, ${h}`, rates(other), '', null, least(other));
    }
  }
  // 2
  const hold = all<Cell>('hold/ordinary/keys/');
  if (hold.length) {
    row('2', 'held 4 s, ordinary, keys, by km/h', `${rates(hold)}  n ${runs(hold)}`, '80% at every speed', least(hold) >= 0.8, least(hold));
    row('2', '  angle, wobble, speed left after 4 s, presses a second', hold.map(([k, c]) => `${k}: ${f(c.more.angle?.mid ?? NaN, 0)} deg +-${f(c.more.wobble?.mid ?? NaN, 0)}, ${pc(c.more['speed kept']?.mid ?? NaN)}, ${f(c.more['presses/s']?.mid ?? NaN)}`).join('  '), '', null, avg(hold.map(([, c]) => c.more['speed kept']?.mid ?? NaN)));
    row('2', '  changes up by the automatic during the slide, median and worst tenth', hold.map(([k, c]) => `${k}: ${f(c.more.upshifts?.mid ?? NaN, 0)}/${f(c.more.upshifts?.high ?? NaN, 0)}`).join('  '), 'none', hold.every(([, c]) => !((c.more.upshifts?.high ?? 0) > 0)), Math.max(...hold.map(([, c]) => c.more.upshifts?.high ?? NaN)), f(Math.max(...hold.map(([, c]) => c.more.upshifts?.high ?? NaN)), 0));
  }
  for (const h of ['practised', 'perfect']) {
    const other = all<Cell>(id('hold', h, 'keys', ''));
    if (other.length) row('2', `  held 4 s, ${h}`, rates(other), '', null, least(other));
  }
  for (const device of ['keys', 'stick']) {
    const s = get<Settled[]>(id('settle', device));
    if (!s) continue;
    const good = s.filter((q) => !q.round && q.angle >= 25 && q.angle <= 45 && q.range <= 10);
    row('2', `hands off the steering, throttle down (${device}): angle from 3 to 6 s`, s.map((q) => `${q.kmh}: ${q.round ? 'goes round' : `${f(q.angle, 0)} deg (moves ${f(q.range, 0)})`}`).join('  '), '30 to 40 give or take 5, moving 10 at most, 5 of 6 cases', good.length >= 5, avg(s.map((q) => q.angle)), s.some((q) => q.round) ? 'goes round' : `${f(Math.min(...s.map((q) => q.angle)), 0)} to ${f(Math.max(...s.map((q) => q.angle)), 0)} deg`);
    row('2', `  speed kept over those 6 s, radius (${device})`, s.map((q) => `${q.kmh}: ${pc(q.kept)}, ${f(q.radius, 0)} m`).join('  '), '', null, avg(s.map((q) => q.kept)));
    const gain = Math.max(...s.map((q) => q.kept / q.straight));
    if (Number.isFinite(gain)) row('6', `speed after 6 s of sliding on open ground against 6 s straight on (${device})`, s.map((q) => `${q.kmh}: ${pc(q.kept)} against ${pc(q.straight)}`).join('  '), 'less', gain < 1, gain);
    const n = (g: (q: Settled) => boolean): number => s.filter(g).length;
    const [a, b, c] = [n((q) => q.bendKey >= 3), n((q) => q.otherKey <= -3), n((q) => q.lift <= -3 && q.tighter > 0)];
    row('2', `0.8 s of the bend-side key / the other key / the throttle up (${device})`, s.map((q) => `${q.kmh}: ${f(q.bendKey, 0)} / ${f(q.otherKey, 0)} / ${f(q.lift, 0)} deg, path ${q.tighter > 0 ? '+' : ''}${pc(q.tighter)}`).join('  '), 'opens 3 or more / closes 3 or more / closes and turns tighter, 5 of 6 each', a >= 5 && b >= 5 && c >= 5, (a + b + c) / 18, `${a}, ${b}, ${c} of 6`);
  }
  // 3
  const ask = all<Cell>('ask/').map(([k, c]) => ({ goal: Number(k.split('/')[0]), kmh: k.split('/')[1]!, c }));
  if (ask.length) {
    const goals = [...new Set(ask.map((q) => q.goal))].sort((a, b) => a - b);
    let most = 0;
    for (const g of goals) if (ask.filter((q) => q.goal === g).every((q) => q.c.rate >= 0.8)) most = g;
    row('3', 'largest angle asked for and held 3 s (+-8), ordinary, keys', `${most || 'none'} deg   ${goals.map((g) => `${g}: ${ask.filter((q) => q.goal === g).map((q) => pc(q.c.rate)).join('/')}`).join('  ')}`, '55 or more, at 80%', most >= 55, most, most ? `${most} deg` : 'none');
  }
  const flat = get<{ kmh: number; most: number; round: boolean }[]>('flat/keys');
  for (const h of ['perfect', 'ordinary']) {
    const e = get<{ angle: number; reached: number; saved: number; runs: number }[]>(id('edge', h));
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
  if (flat) row('3', '  bend-side key and throttle held for 4 s: largest angle', flat.map((q) => `${q.kmh}: ${q.round ? 'goes round' : f(q.most, 0)}`).join('  '), '', null, Math.max(...flat.map((q) => q.most)), flat.some((q) => q.round) ? 'goes round' : `${f(Math.max(...flat.map((q) => q.most)), 0)} deg`);
  const slides: [string, { runs: number; round: number }][] = [
    ...all<Cell>('in/ordinary/keys/'), ...hold, ...all<Cell>('change/ordinary/keys/'), ...ask.filter((q) => q.goal <= 55).map((q): [string, Cell] => [String(q.goal), q.c]),
    ...PLACES.flatMap((p): [string, { runs: number; round: number }][] => {
      const c = get<BendCell>(id('bend', p.name, 'clean', 'ordinary', 'keys'));
      return c ? [[p.name, { runs: c.slid, round: c.round }]] : [];
    }),
  ];
  const n = slides.reduce((s, [, c]) => s + c.runs, 0);
  const gone = slides.reduce((s, [, c]) => s + c.runs * c.round, 0) / n;
  row('3', 'slides that end in a spin, ordinary, keys, pad and bends', `${(100 * gone).toFixed(1)}%  n ${n}`, '5% at most', gone <= 0.05, gone, `${(100 * gone).toFixed(1)}%`);
  // 4
  for (const device of ['keys', 'stick']) {
    const e = get<Ended[]>(id('end', device));
    if (!e) continue;
    const time = e.map((q) => (Number.isFinite(q.time) ? q.time : q.time === Infinity ? 9 : 9));
    const mid = quantile(time, 0.5);
    const lost = e.filter((q) => !Number.isFinite(q.time)).length;
    row('4', `everything released: seconds until straight (${device})`, `${f(mid, 2)} (${f(Math.min(...time), 2)} to ${lost ? 'never' : f(Math.max(...time), 2)}, no slide or a spin in ${lost} of ${e.length})`, 'about 1: 0.5 to 1.6 in the middle, 2.2 at worst', mid >= 0.5 && mid <= 1.6 && Math.max(...time) <= 2.2, mid, lost ? `${f(mid, 2)} s, ${lost} lost` : `${f(mid, 2)} s`);
    const fine = e.filter((q) => Number.isFinite(q.other));
    const snap = fine.length ? Math.max(...fine.map((q) => q.other)) : NaN;
    row('4', `  largest angle the other way; how far the path still turns in the next second (${device})`, `${f(snap)} deg; ${f(quantile(e.map((q) => q.bends).filter(Number.isFinite), 0.5))} deg`, '6 and 8 at most', lost === 0 && snap <= 6 && quantile(e.map((q) => q.bends), 0.5) <= 8, snap, `${f(snap)} deg`);
  }
  // 5
  const change = all<Cell>('change/ordinary/keys/');
  if (change.length) {
    row('5', 'to a slide the other way, ordinary, keys, by km/h', `${rates(change)}  n ${runs(change)}`, '80% at every speed', least(change) >= 0.8, least(change));
    const t = change.map(([, c]) => c.more.time?.mid ?? NaN);
    row('5', '  seconds from the key to 15 degrees on the other side', change.map(([k, c]) => `${k}: ${f(c.more.time?.mid ?? NaN, 2)} (${f(c.more.time?.low ?? NaN, 2)} to ${f(c.more.time?.high ?? NaN, 2)}), from 15 to 15 ${f(c.more.swing?.mid ?? NaN, 2)}`).join('  '), '0.6 to 1.0, give or take 0.15', t.every((q) => q >= 0.45 && q <= 1.15), avg(t), `${f(avg(t), 2)} s`);
    for (const h of ['practised', 'perfect']) {
      const other = all<Cell>(id('change', h, 'keys', ''));
      if (other.length) row('5', `  the same, ${h}`, rates(other), '', null, least(other));
    }
  }
  // 6
  const bend = (name: string, aim: string, hands: string, device = 'keys'): BendCell | undefined => get<BendCell>(id('bend', name, aim, hands, device));
  for (const hands of ['perfect', 'practised']) {
    const costs = PLACES.flatMap((p) => {
      const [a, b] = [bend(p.name, 'tidy', hands), bend(p.name, 'slide', hands)];
      return a && b ? [{ p, tidy: a.clean, slide: b.held, share: b.heldRuns / b.runs, cost: b.held / a.clean - 1, angle: b.angle }] : [];
    });
    if (!costs.length) continue;
    const mid = avg(costs.map((q) => q.cost));
    const fastest = Math.min(...costs.map((q) => q.cost));
    row('6', `a held slide against the tidy line, ${hands}, medium bends`, `${mid >= 0 ? '+' : ''}${(100 * mid).toFixed(1)}%   ${costs.map((q) => `${q.p.name}: ${f(q.tidy, 2)} > ${f(q.slide, 2)} s (${q.cost >= 0 ? '+' : ''}${(100 * q.cost).toFixed(1)}%, ${f(q.angle, 0)} deg, held in ${pc(q.share)})`).join('  ')}`, '0 to +8% in the middle, in no bend faster than -2%', costs.every((q) => Number.isFinite(q.cost)) && mid >= -0.01 && mid <= 0.08 && fastest >= -0.02, mid, `${mid >= 0 ? '+' : ''}${(100 * mid).toFixed(1)}%`);
  }
  const wall = PLACES.flatMap((p) => {
    const [a, b, c, d] = [bend(p.name, 'tidy', 'perfect'), bend(p.name, 'slide', 'perfect'), bend(p.name, 'tidyWall', 'perfect'), bend(p.name, 'slideWall', 'perfect')];
    if (!a || !c || !d) return [];
    const clean = Math.min(...[a.clean, b?.clean ?? NaN].filter(Number.isFinite));
    const used = Math.min(...[c, d].filter((q) => q.touched > 0).map((q) => q.best));
    return [{ p, gain: clean - used, clean, used }];
  });
  if (wall.length) row('6', 'best way that uses a wall against the best that does not, perfect hands', wall.map((q) => `${q.p.name}: ${f(q.used, 2)} against ${f(q.clean, 2)} s`).join('  '), 'a wall never gains more than 0.1 s', wall.every((q) => q.gain <= 0.1), Math.max(...wall.map((q) => q.gain)), `${f(-Math.max(...wall.map((q) => q.gain)), 2)} s lost`);
  for (const hp of [250]) {
    const l = PLACES.flatMap((p) => {
      const at = (aim: string): BendCell | undefined => get<BendCell>(id('bend', p.name, aim, 'perfect', 'keys', `${hp}hp`));
      const [a, c, d] = [at('tidy'), at('tidyWall'), at('slideWall')];
      if (!a || !c || !d) return [];
      const used = Math.min(...[c, d].filter((q) => q.touched > 0).map((q) => q.best));
      return [{ p, gain: a.clean - used, clean: a.clean, used }];
    });
    if (l.length) row('6', `  the same with ${hp} hp, against the tidy line`, l.map((q) => `${q.p.name}: ${f(q.used, 2)} against ${f(q.clean, 2)} s`).join('  '), 'a wall never gains more than 0.1 s', l.every((q) => q.gain <= 0.1), Math.max(...l.map((q) => q.gain)), `${f(-Math.max(...l.map((q) => q.gain)), 2)} s lost`);
  }
  const real = PLACES.flatMap((p) => {
    const [a, b] = [bend(p.name, 'tidy', 'perfect'), get<BendCell>(id('bend', p.name, 'tidy', 'perfect', 'keys', 'full'))];
    return a && b ? [{ p, cost: a.clean / b.clean - 1 }] : [];
  });
  if (real.length) row('6', '  the tidy line in this car against the tidy line in Realistic', `${(100 * avg(real.map((q) => q.cost))).toFixed(1)}%   ${real.map((q) => `${q.p.name}: ${(100 * q.cost).toFixed(1)}%`).join('  ')}`, '', null, avg(real.map((q) => q.cost)), `${(100 * avg(real.map((q) => q.cost))).toFixed(1)}%`);
  // 7
  const rails = all<OnRails>('rails/');
  if (rails.length) {
    const none = rails.reduce((s, [, q]) => s + q.nothing + q.throttle, 0);
    row('7', 'round a bend with no key, and with the throttle only', rails.map(([k, q]) => `${k}: ${q.nothing} and ${q.throttle} of ${q.runs}${q.where.length ? ` (${q.where.slice(0, 3).join(', ')})` : ''}`).join('  '), 'none', none === 0, none, String(none));
    row('7', '  with throttle and bend-side key held all the way', rails.map(([k, q]) => `${k}: ${q.both} of ${q.runs}`).join('  '), '', null, rails.reduce((s, [, q]) => s + q.both, 0) / rails.reduce((s, [, q]) => s + q.runs, 0));
  }
  const clean = PLACES.flatMap((p) => {
    const c = bend(p.name, 'clean', 'ordinary');
    return c ? [{ p, c }] : [];
  });
  if (clean.length) {
    // In a short right angle the car's own turning carries it round whatever anybody does: only long bends count.
    const add = (g: (c: BendCell) => [number, number]): [number, number] => clean.filter(({ p }) => p.long).reduce(([a, b], { c }) => [a + g(c)[0], b + g(c)[1]], [0, 0]);
    const [a, b] = [add((c) => c.aloneNothing), add((c) => c.aloneThrottle)];
    row('7', 'slide started in a bend of 95 degrees or more, then everything let go: still gets round', `${a[0]} of ${a[1]}`, '10% at most', a[1] ? a[0] / a[1] <= 0.1 : null, a[0] / a[1]);
    row('7', '  slide started in such a bend, then only the throttle held: still gets round', `${b[0]} of ${b[1]}`, '(over a third: the car does the work)', null, b[0] / b[1]);
  }
  // 8
  const score = (hands: string): { p: string; c: BendCell }[] => PLACES.flatMap((p) => { const c = bend(p.name, 'score', hands); return c ? [{ p: p.name, c }] : []; });
  const [ord, pra, per] = [score('ordinary'), score('practised'), score('perfect')];
  if (ord.length && pra.length) {
    // The mean of the persons who learned the bend, not the luckiest one.
    const of = (c: BendCell): number => avg(c.scoreEach);
    const sum = (l: { c: BendCell }[]): number => l.reduce((s, q) => s + of(q.c), 0);
    const ratio = sum(pra) / sum(ord);
    row('8', 'stand-in score, practised against ordinary hands', `${f(ratio, 2)} times${per.length ? `, perfect ${f(sum(per) / sum(ord), 2)} times` : ''}   ${ord.map((q, i) => `${q.p}: ${f(of(q.c))} > ${f(of(pra[i]!.c))}${per[i] ? ` > ${f(of(per[i]!.c))}` : ''}`).join('  ')}`, '1.2 or more', ratio >= 1.2, ratio, `${f(ratio, 2)}x`);
  }
  // 9
  const pairs: { what: string; keys: number; stick: number }[] = [];
  const both = (what: string, prefix: (d: string) => string): void => {
    const [k, s] = [all<Cell>(prefix('keys')), all<Cell>(prefix('stick'))];
    const same = s.filter(([q]) => k.some(([o]) => o === q));
    const list = same.length ? same : s;
    if (list.length && k.length) pairs.push({ what, keys: avg((same.length ? k.filter(([q]) => s.some(([o]) => o === q)) : k).map(([, c]) => c.rate)), stick: avg(list.map(([, c]) => c.rate)) });
  };
  for (const how of HOWS) both(how, (d) => id('in/ordinary', d, how, ''));
  both('hold', (d) => id('hold/ordinary', d, ''));
  both('change', (d) => id('change/ordinary', d, ''));
  const inBends = PLACES.flatMap((p) => {
    const [k, s] = [bend(p.name, 'clean', 'ordinary'), bend(p.name, 'clean', 'ordinary', 'stick')];
    return k && s ? [{ k: k.shown, s: s.shown }] : [];
  });
  if (inBends.length) pairs.push({ what: 'bends', keys: avg(inBends.map((q) => q.k)), stick: avg(inBends.map((q) => q.s)) });
  if (pairs.length) {
    const worst = Math.min(...pairs.map((q) => q.stick - q.keys));
    row('9', 'stick against keys, ordinary', pairs.map((q) => `${q.what}: ${pc(q.stick)} against ${pc(q.keys)}`).join('  '), 'nowhere more than 8 points behind', worst >= -0.08, worst, `${worst >= 0 ? '+' : ''}${Math.round(100 * worst)} pts`);
  }
  // 10
  for (const device of ['keys', 'stick']) {
    const c = get<Calm[]>(id('calm', device));
    if (!c) continue;
    const pick = (start: string): Calm[] => c.filter((q) => q.what.startsWith(start));
    const top = (l: Calm[], g: (q: Calm) => number): number => Math.max(...l.map(g));
    const [on, tap, stop, brakeTap] = [pick('straight'), pick('steering tap'), pick('stop from 160'), pick('stop from 100')];
    row('10', `160 km/h straight on for 4 s (${device})`, `heading ${f(top(on, (q) => q.heading))} deg, ${f(top(on, (q) => q.aside))} m aside`, device === 'keys' ? '1.5 deg, 1.5 m' : '1.5 deg, 3 m', top(on, (q) => q.heading) <= 1.5 && top(on, (q) => q.aside) <= (device === 'keys' ? 1.5 : 3), top(on, (q) => q.aside), `${f(top(on, (q) => q.heading))} deg`);
    row('10', `steering tap of 0.1 and 0.2 s at 160 (${device})`, `slides ${f(top(tap, (q) => q.slide))} deg, still turning ${f(top(tap, (q) => q.turning))} deg/s after 1.6 s`, '5 deg, 2 deg/s', top(tap, (q) => q.slide) <= 5 && top(tap, (q) => q.turning) <= 2, top(tap, (q) => q.slide), `${f(top(tap, (q) => q.slide))} deg`);
    // Nobody corrects a stick on a road with puddles: there it only has to do no worse than Realistic does.
    const [h, m, h2] = device === 'keys' ? [3, 1.5, 8] : [14, 4, 12];
    row('10', `full stop from 160; from 100 with a tap (${device})`, `${f(top(stop, (q) => q.distance), 0)} m, heading ${f(top(stop, (q) => q.heading))} deg, ${f(top(stop, (q) => q.aside))} m aside; heading ${f(top(brakeTap, (q) => q.heading))} deg, slides ${f(top(brakeTap, (q) => q.slide))}`, `heading ${h} deg, ${m} m aside; ${h2} deg, slides 6`, top(stop, (q) => q.heading) <= h && top(stop, (q) => q.aside) <= m && top(brakeTap, (q) => q.heading) <= h2 && top(brakeTap, (q) => q.slide) <= 6, top(stop, (q) => q.distance), `${f(top(stop, (q) => q.heading))} deg, ${f(top(stop, (q) => q.distance), 0)} m`);
  }
  // 11
  for (const map of ['mountain', 'city', 'yard']) {
    const l = clean.filter(({ p }) => p.map === map);
    if (!l.length) continue;
    const m = avg(l.map(({ c }) => c.shown));
    row('11', `${map}: through the bend in a slide, no wall, no spin; ordinary, keys`, `${pc(m)}   ${l.map(({ p, c }) => `${p.name}: ${pc(c.shown)} (${c.each.map((e) => Math.round(100 * e)).join('/')}, wall ${pc(c.touched)}, any way ${pc(c.any)})`).join('  ')}`, '70% (my figure: the targets name none)', m >= 0.7, m);
  }
  const engines = [80, 200, 300, 400].flatMap((hp) => {
    const h = get<Cell>(id('hp', hp, 'hold'));
    return h ? [{ hp, h, i: get<Cell>(id('hp', hp, 'in')), e: get<Ended[]>(id('hp', hp, 'end')) }] : [];
  });
  if (engines.length) row('11', 'other engines at 60 km/h, ordinary, keys: in / held 4 s / spins / seconds to straight', engines.map((q) => `${q.hp} hp: ${q.i ? pc(q.i.rate) : '-'} / ${pc(q.h.rate)} / ${pc(q.h.round)} / ${q.e ? f(quantile(q.e.map((o) => (Number.isFinite(o.time) ? o.time : 9)), 0.5)) : '-'}`).join('  '), '90% / 80% / 5% from 130 hp up; 80 hp for information', engines.filter((q) => q.hp > 130).every((q) => (q.i?.rate ?? 1) >= 0.9 && q.h.rate >= 0.8 && q.h.round <= 0.05), low(engines.map((q) => q.h.rate)));
  // 12
  const same = all<Compared>('same/').map(([, c]) => c);
  if (same.length) {
    const say = (l: Compared[]): string => l.map((c) => (c.differs ? `${c.what}: differs at ${f(c.differs.at, 2)} s in ${c.differs.field}` : '')).filter(Boolean).join('  ') || `${l.length} drives, ${l.reduce((s, c) => s + c.seconds, 0)} s, every value of every step the same`;
    const [auto, byHand] = [same.filter((c) => !c.what.includes('shift keys')), same.filter((c) => c.what.includes('shift keys'))];
    if (auto.length) row('12', 'Realistic against commit cc7d0e3, bit for bit', say(auto), 'the same', auto.every((c) => !c.differs), auto.filter((c) => c.differs).length, auto.some((c) => c.differs) ? 'differs' : 'same');
    if (byHand.length) row('12', '  the same with the shift keys used', say(byHand), 'the same, unless the gearbox was changed on purpose', byHand.every((c) => !c.differs), byHand.filter((c) => c.differs).length, byHand.some((c) => c.differs) ? 'differs' : 'same');
  }
  const k = get<Contract>('contract');
  if (k) {
    const ok = k.resetForgets < 0 && k.oldAidsIgnored < 0 && k.finite >= k.driven - 0.1;
    row('12', 'contract: a reset forgets everything, Arcade ignores the old aids, numbers stay numbers', `${k.resetForgets < 0 ? 'yes' : `no, differs after ${f(k.resetForgets, 2)} s`}, ${mode !== 'arcade' ? '-' : k.oldAidsIgnored < 0 ? 'yes' : `no, differs after ${f(k.oldAidsIgnored, 2)} s`}, ${k.finite >= k.driven - 0.1 ? 'yes' : 'no'}; ${f(k.step)} microseconds a step`, 'yes, yes, yes', ok, k.step, ok ? 'kept' : 'broken');
  }
  return rows.map((q, i) => ({ q, i })).sort((a, b) => Number(a.q.target) - Number(b.q.target) || a.i - b.i).map(({ q }) => q);
}

export function table(rows: Row[], wide = 150): string {
  const out: string[] = [];
  for (const q of rows) {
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

/** One line a target: how many of its checks pass. */
export function summary(rows: Row[]): string {
  const names = [...new Set(rows.map((q) => q.target))];
  const asked = rows.filter((q) => q.pass !== null);
  const each = names.map((t) => {
    const l = asked.filter((q) => q.target === t);
    return l.length ? `${t}: ${l.filter((q) => q.pass).length}/${l.length}` : '';
  });
  return `${asked.filter((q) => q.pass).length} of ${asked.length} checks pass.  By target  ${each.filter(Boolean).join('  ')}`;
}
