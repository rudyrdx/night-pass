/**
 * A person learns one way of doing a thing. For every figure a family of plain ways is tried; the most promising are
 * tried more, and the three best are examined on fresh runs. The figure is the mean of those three, so a car that
 * obeys one exact recipe scores less than one that forgives.
 */
export interface Try {
  ok: boolean;
  /** How good it was beyond that, 0..1, to rank ways that succeed equally often. */
  worth: number;
  /** The car went round. */
  round: boolean;
  /** Any figures to average over the successful runs of the exam. */
  more?: Record<string, number>;
}

export interface Cell {
  /** Mean success of the three best ways, 0..1; each of them; how many runs that is. */
  rate: number;
  each: number[];
  runs: number;
  /** Share of all ways that worked in at least half of their first tries: how wide the door is. */
  any: number;
  ways: number;
  /** Share of the exam runs in which the car went round. */
  round: number;
  /** Medians over the successful exam runs, and the 10 to 90 % range. */
  more: Record<string, { mid: number; low: number; high: number }>;
  best: unknown;
}

export function quantile(list: number[], q: number): number {
  if (list.length === 0) return NaN;
  const l = [...list].sort((a, b) => a - b);
  const x = q * (l.length - 1);
  const i = Math.floor(x);
  return l[i]! + ((l[i + 1] ?? l[i]!) - l[i]!) * (x - i);
}

const mean = (l: Try[]): number => l.filter((t) => t.ok).length / l.length + 0.2 * (l.reduce((s, t) => s + t.worth, 0) / l.length);

export function learn<W>(ways: W[], run: (way: W, seed: number) => Try, o: { first: number; exam: number }): Cell {
  let seed = 1;
  const next = (way: W, n: number): Try[] => Array.from({ length: n }, () => run(way, seed++));
  const all = ways.map((way) => ({ way, tries: next(way, o.first) }));
  const any = all.filter((w) => w.tries.filter((t) => t.ok).length * 2 >= w.tries.length).length / ways.length;
  all.sort((a, b) => mean(b.tries) - mean(a.tries));
  const some = all.slice(0, 12);
  for (const w of some) w.tries.push(...next(w.way, 2 * o.first + 2));
  some.sort((a, b) => mean(b.tries) - mean(a.tries));
  const exam = some.slice(0, 3).map((w) => next(w.way, o.exam));
  const flat = exam.flat();
  const good = flat.filter((t) => t.ok);
  const more: Cell['more'] = {};
  for (const k of Object.keys(good[0]?.more ?? {})) {
    const l = good.map((t) => t.more![k]!).filter(Number.isFinite);
    more[k] = { mid: quantile(l, 0.5), low: quantile(l, 0.1), high: quantile(l, 0.9) };
  }
  const share = (l: Try[], f: (t: Try) => boolean): number => l.filter(f).length / l.length;
  return {
    rate: share(flat, (t) => t.ok),
    each: exam.map((l) => share(l, (t) => t.ok)),
    runs: flat.length,
    any,
    ways: ways.length,
    round: share(flat, (t) => t.round),
    more,
    best: some[0]!.way,
  };
}

/** Every combination of the listed values. */
export function mix<T extends Record<string, readonly unknown[]>>(lists: T): { [K in keyof T]: T[K][number] }[] {
  let out: Record<string, unknown>[] = [{}];
  for (const [k, values] of Object.entries(lists)) out = out.flatMap((o) => values.map((v) => ({ ...o, [k]: v })));
  return out as never;
}
