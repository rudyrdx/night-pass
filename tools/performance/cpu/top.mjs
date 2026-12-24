// The functions a drive's profile spent its time in: own time, and with everything they called.
//   node tools/performance/cpu/top.mjs out.cpuprofile <frames> [how many] [--under name]
import { readFileSync } from 'node:fs';
const [file, frames, top = 50] = process.argv.slice(2);
const under = process.argv.includes('--under') ? process.argv[process.argv.indexOf('--under') + 1] : null;
const p = JSON.parse(readFileSync(file, 'utf8'));
const byId = new Map(p.nodes.map((n) => [n.id, n]));
const own = new Map();
p.samples.forEach((id, i) => own.set(id, (own.get(id) ?? 0) + p.timeDeltas[i]));
const key = (n) => `${n.callFrame.functionName || '(anonymous)'} ${n.callFrame.url.split('/').at(-1).replace(/-[\w-]{8}\.js$/, '')}:${n.callFrame.lineNumber + 1}`;
const self = new Map(), whole = new Map(), callers = new Map();
const walk = (n, stack, inside) => {
  const k = key(n), t = own.get(n.id) ?? 0;
  const here = inside || (under && n.callFrame.functionName === under);
  let sum = t;
  const first = !stack.includes(k);
  if (!under || here) self.set(k, (self.get(k) ?? 0) + t);
  stack.push(k);
  for (const c of n.children ?? []) sum += walk(byId.get(c), stack, here);
  stack.pop();
  if (first && (!under || here)) whole.set(k, (whole.get(k) ?? 0) + sum);
  const from = stack.at(-1);
  if (from) { const m = callers.get(k) ?? new Map(); m.set(from, (m.get(from) ?? 0) + sum); callers.set(k, m); }
  return sum;
};
walk(p.nodes[0], [], false);
const n = Number(frames) * 1000;
const print = (title, m) => {
  console.log(title);
  for (const [k, v] of [...m].sort((a, b) => b[1] - a[1]).slice(0, Number(top))) console.log(`${(v / n).toFixed(4)}  ${k.padEnd(56)} ${[...(callers.get(k) ?? [])].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([c, t]) => `< ${c} ${(t / n).toFixed(3)}`).join('  ')}`);
};
print('own time, ms a frame', self);
print('\nwith what they called, ms a frame', whole);
