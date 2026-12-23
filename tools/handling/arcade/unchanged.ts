/**
 * Target 12: the Realistic car is the one of commit cc7d0e3, bit for bit. The old and the new car get the same keys,
 * on their own copies of the maps, and every value of the vehicle state is compared after every step.
 */
import type { Assists, Controls, SimEvent } from '../../../src/core/types.ts';
import { flatten, wild } from './calm.ts';
import { MODES, openLab, type MapName } from './load.ts';
import { DT, random } from './players.ts';
import { lapDriver } from './roads.ts';

export const BEFORE = 'cc7d0e3';

export interface Compared {
  what: string;
  seconds: number;
  /** Second at which the two first differ, and in what; null = never. */
  differs: { at: number; field: string; old: unknown; now: unknown } | null;
}

interface Drive {
  what: string;
  map: MapName;
  hp: number;
  assists: Partial<Assists>;
  /** What the new car is told besides: the old one knows no drive mode. */
  extra?: Partial<Assists>;
  stick: boolean;
  shifts?: boolean;
  /** 0: a careful lap; otherwise wild keys with this seed. */
  seed: number;
  seconds: number;
  /** The new car has been an Arcade car before. */
  after?: boolean;
}

const DRIVES: Drive[] = [
  { what: 'a lap of the mountain, keys', map: 'mountain', hp: 130, assists: MODES.full, stick: false, seed: 0, seconds: 170 },
  { what: 'a lap of the city, keys, drive: realistic', map: 'city', hp: 130, assists: MODES.full, extra: { drive: 'realistic' }, stick: false, seed: 0, seconds: 170 },
  { what: 'a lap of the city, stick', map: 'city', hp: 130, assists: MODES.full, stick: true, seed: 0, seconds: 170 },
  { what: 'wild keys, mountain', map: 'mountain', hp: 130, assists: MODES.full, stick: false, seed: 1, seconds: 120 },
  { what: 'wild stick, city', map: 'city', hp: 130, assists: MODES.full, stick: true, seed: 2, seconds: 120 },
  { what: 'wild keys, yard, 400 hp', map: 'yard', hp: 400, assists: MODES.full, stick: false, seed: 3, seconds: 120 },
  { what: 'wild keys, yard, 80 hp, after a time in Arcade', map: 'yard', hp: 80, assists: MODES.full, stick: false, seed: 4, seconds: 120, after: true },
  { what: 'wild keys, old Drift aids', map: 'mountain', hp: 130, assists: MODES.drift, stick: false, seed: 5, seconds: 90 },
  { what: 'wild stick, old aids off', map: 'city', hp: 130, assists: MODES.off, stick: true, seed: 6, seconds: 90 },
  { what: 'wild keys with the shift keys', map: 'mountain', hp: 130, assists: MODES.full, stick: false, shifts: true, seed: 7, seconds: 90 },
  { what: 'wild keys with the shift keys, automatic off', map: 'mountain', hp: 130, assists: { ...MODES.full, autoShift: false }, stick: false, shifts: true, seed: 8, seconds: 90 },
];
export const DRIVE_COUNT = DRIVES.length;

/** Names of the values `flatten` gives, for the report. */
function names(v: unknown, path = '', into: string[] = []): string[] {
  if (Array.isArray(v)) v.forEach((x, i) => names(x, `${path}[${i}]`, into));
  else if (v && typeof v === 'object') for (const k of Object.keys(v).sort()) names((v as Record<string, unknown>)[k], path ? `${path}.${k}` : k, into);
  else if (v !== undefined) into.push(path);
  return into;
}

/** Only what the old state has: a new field is no change. */
function like(old: unknown, now: unknown): unknown {
  if (Array.isArray(old)) return old.map((x, i) => like(x, (now as unknown[])[i]));
  if (old && typeof old === 'object') return Object.fromEntries(Object.keys(old).map((k) => [k, like((old as Record<string, unknown>)[k], (now as Record<string, unknown>)[k])]));
  return now;
}

export async function unchanged(oldRoot: string, newRoot: string, index: number): Promise<Compared> {
  const d = DRIVES[index]!;
  const old = await openLab(oldRoot, 'full', d.hp);
  const now = await openLab(newRoot, 'full', d.hp);
  const trackA = await old.track(d.map);
  const a = old.car(trackA, d.hp, d.assists);
  const b = now.car(await now.track(d.map), d.hp, { ...d.assists, ...d.extra });
  if (d.after) {
    const kept = b.getAssists();
    b.setAssists({ drive: 'arcade' });
    b.reset({ s: 100, d: 0, speed: 20 });
    const keys = wild(99, false);
    for (let i = 0; i < 20 / DT; i++) b.step(keys.next().value);
    b.setAssists({ ...kept, drive: 'realistic' });
  }
  const start = { s: trackA.gridS, d: 0, speed: d.seed ? 20 : 0 };
  a.reset(start);
  b.reset(start);
  a.drainEvents([]);
  b.drainEvents([]);
  const r = random(d.seed + 50);
  const keys = d.seed ? wild(d.seed, d.stick, d.shifts) : null;
  const pilot = d.seed ? null : lapDriver(trackA, d.stick);
  let again = 25;
  const ea: SimEvent[] = [];
  const eb: SimEvent[] = [];
  for (let i = 0; i < d.seconds / DT; i++) {
    // The driver of the lap looks at the old car only; the new one gets the recording.
    const c: Controls = keys ? { ...keys.next().value } : { ...pilot!(a.state) };
    a.step({ ...c });
    b.step({ ...c });
    const x = flatten(a.state);
    const y = flatten(like(a.state, b.state));
    for (let k = 0; k < x.length; k++) {
      if (!Object.is(x[k], y[k])) return { what: d.what, seconds: d.seconds, differs: { at: i * DT, field: names(a.state)[k] ?? '?', old: x[k], now: y[k] } };
    }
    if (i % 60 === 0) {
      ea.length = eb.length = 0;
      a.drainEvents(ea);
      b.drainEvents(eb);
      const [p, q] = [JSON.stringify(ea), JSON.stringify(eb)];
      if (p !== q) return { what: d.what, seconds: d.seconds, differs: { at: i * DT, field: 'events', old: p.slice(0, 200), now: q.slice(0, 200) } };
    }
    // Back on the road now and then, or a wild drive ends against one wall.
    again -= DT;
    if (d.seed && again <= 0) {
      again = 15 + 15 * r();
      const pose = { s: r() * trackA.length, d: r() * 4 - 2, speed: 5 + 35 * r() };
      a.reset(pose);
      b.reset(pose);
    }
  }
  return { what: d.what, seconds: d.seconds, differs: null };
}
