/**
 * Several runs of the yardstick side by side.
 *   node --import tsx tools/handling/arcade/compare.ts a.json b.json c.json [--all]     --all: the lines without a target too
 *   node --import tsx tools/handling/arcade/compare.ts a.json --long                    the whole table of one run again
 */
import { readFileSync } from 'node:fs';
import { summary, table, verdict, type Results, type Row } from './verdict.ts';
import type { Mode } from './load.ts';

interface File {
  copy: string;
  mode: Mode;
  power: number;
  version: string;
  quick: boolean;
  errors: string[];
  results: Results;
}
/** Numbers that JSON does not know were written as words. */
const revive = (_k: string, v: unknown): unknown => (v === 'NaN' ? NaN : v === 'Infinity' ? Infinity : v === '-Infinity' ? -Infinity : v);
const paths = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const files = paths.map((p) => JSON.parse(readFileSync(p, 'utf8'), revive) as File);
// Judged again by the rules of today, so that older runs compare fairly.
const rows = files.map((f) => verdict(f.results, f.mode));
if (process.argv.includes('--long')) {
  files.forEach((f, i) => console.log(`${f.copy} at ${f.version}, mode ${f.mode}, ${f.power} hp${f.quick ? ', QUICK' : ''}\n\n${table(rows[i]!)}\n\n${summary(rows[i]!)}\n`));
  process.exit(0);
}
const key = (r: Row): string => `${r.target}|${r.what}`;
const keys: string[] = [];
for (const l of rows) for (const r of l) if (!keys.includes(key(r)) && (r.pass !== null || process.argv.includes('--all'))) keys.push(key(r));
keys.sort((a, b) => Number(a.split('|')[0]) - Number(b.split('|')[0]));
const cell = (r: Row | undefined): string => (r ? `${r.pass === null ? '' : r.pass ? 'ok ' : 'NO '}${r.short}` : '-');
const heads = files.map((f) => `${f.copy.replace('browser-game-', '')} ${f.mode}${f.power === 130 ? '' : ` ${f.power} hp`}${f.quick ? ' quick' : ''}`);
console.log(`| | | ${heads.join(' | ')} |\n|---|---|${heads.map(() => '---|').join('')}`);
console.log(`| | version | ${files.map((f) => f.version).join(' | ')} |`);
for (const k of keys) {
  const found = rows.map((l) => l.find((r) => key(r) === k));
  console.log(`| ${k.split('|')[0]} | ${k.slice(k.indexOf('|') + 1).trim()} | ${found.map(cell).join(' | ')} |`);
}
const asked = rows.map((l) => l.filter((r) => r.pass !== null));
console.log(`| | **checks passed** | ${asked.map((l) => `${l.filter((r) => r.pass).length} of ${l.length}`).join(' | ')} |`);
console.log(`| | not measured (errors) | ${files.map((f) => f.errors.length).join(' | ')} |`);
