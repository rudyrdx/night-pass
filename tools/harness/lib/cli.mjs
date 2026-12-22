// Small command-line helpers shared by the harness tools.
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** `--name value`, `--name=value`, and bare flags listed in `flags`. The rest is positional. */
export function parseArgs(argv, flags = []) {
  const opts = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      positional.push(a);
      continue;
    }
    const eq = a.indexOf('=');
    const name = a.slice(2, eq > 0 ? eq : undefined);
    if (eq > 0) opts[name] = a.slice(eq + 1);
    else if (flags.includes(name)) opts[name] = true;
    else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) opts[name] = argv[++i];
    else throw new Error(`--${name} needs a value`);
  }
  return { opts, positional };
}

export function rejectUnknown(opts, known) {
  const bad = Object.keys(opts).filter((k) => !known.includes(k));
  if (bad.length) throw new Error(`unknown option ${bad.map((b) => '--' + b).join(', ')}; known: ${known.map((k) => '--' + k).join(' ')}`);
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function table(rows, headers) {
  const all = [headers, ...rows].map((r) => r.map((c) => String(c ?? '-')));
  const widths = headers.map((_, i) => Math.max(...all.map((r) => r[i].length)));
  const line = (r) => r.map((c, i) => c.padEnd(widths[i])).join('  ').trimEnd();
  return [line(all[0]), widths.map((w) => '-'.repeat(w)).join('  '), ...all.slice(1).map(line)].join('\n');
}

export function percentile(sorted, p) {
  if (!sorted.length) return null;
  const x = (sorted.length - 1) * p;
  const i = Math.floor(x);
  return sorted[i] + (sorted[Math.min(i + 1, sorted.length - 1)] - sorted[i]) * (x - i);
}

export const round = (v, digits = 2) => (typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(digits)) : v);

/** True when the module at `url` is the script node was started with. */
export const isMain = (url) => !!process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(url).toLowerCase();
