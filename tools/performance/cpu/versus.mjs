// Two builds on the same drive, taking turns: a second of one, a second of the other, in turned order
// (a b, b a, a b ...), so that whatever else the machine is doing falls on both alike.
//   node tools/performance/cpu/versus.mjs <build a> <build b> [--map city] [--quality low] [--pairs 40]
// For each part: the medians, and the median of the differences within a pair with the middle half of them.
// "processor time used" is what the system charged each process for, over the whole run: waiting for a processor that
// somebody else has is not in it, the collector and the compiler of the engine are.
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const opt = (name, usual) => { const i = args.indexOf('--' + name); return i < 0 ? usual : args[i + 1]; };
const map = opt('map', 'city'), quality = opt('quality', 'low'), mount = opt('mount', 'head'), pairs = Number(opt('pairs', 40));
const drive = fileURLToPath(new URL('./drive.mjs', import.meta.url));

const start = async (dist) => {
  const child = fork(drive, [dist, '--map', map, '--quality', quality, '--mount', mount, '--batches', String(pairs)], { execArgv: ['--max-semi-space-size=32'] });
  let heard = () => {};
  child.on('message', (m) => heard(m));
  child.on('exit', (c) => { if (c) { console.error(`${dist} ended with ${c}`); process.exit(1); } });
  const next = () => new Promise((resolve) => { heard = resolve; });
  await next();
  return { ask: async (what) => { const answer = next(); child.send(what); return answer; } };
};
const a = await start(args[0]), b = await start(args[1]);
const runs = [[], []];
for (let i = 0; i < pairs; i++) for (const k of i % 2 ? [1, 0] : [0, 1]) runs[k].push(await [a, b][k].ask('go'));
const ends = [await a.ask('done'), await b.ask('done')];

const at = (x, q) => { const s = [...x].sort((p, r) => p - r); return s[Math.min(s.length - 1, Math.floor(s.length * q))]; };
console.log(`${map} ${quality} ${mount}, ${pairs} pairs of 60 frames; car ${ends[0].hash === ends[1].hash ? 'the same' : 'DIFFERENT'}, errors ${ends[0].errors} and ${ends[1].errors}`);
console.log('ms a frame'.padEnd(24), 'a'.padStart(8), 'b'.padStart(8), ' b less a (middle half)');
const line = (name, get) => {
  const x = runs[0].map(get), y = runs[1].map(get), d = x.map((v, i) => y[i] - v);
  console.log(name.padEnd(24), at(x, 0.5).toFixed(4).padStart(8), at(y, 0.5).toFixed(4).padStart(8), `${at(d, 0.5) < 0 ? '' : '+'}${at(d, 0.5).toFixed(4)}`.padStart(9), `(${at(d, 0.25).toFixed(4)} to ${at(d, 0.75).toFixed(4)})`, `${d.filter((v) => v < 0).length}/${pairs} faster`);
};
line('all', (r) => r.total);
const mean = (x) => x.reduce((s, r) => s + r.used, 0) / x.length;
const [ua, ub] = [mean(runs[0]), mean(runs[1])];
console.log('processor time used'.padEnd(24), ua.toFixed(4).padStart(8), ub.toFixed(4).padStart(8), `${ub < ua ? '' : '+'}${(ub - ua).toFixed(4)}`.padStart(9), `(${((100 * (ub - ua)) / ua).toFixed(1)}%)`);
for (const k of Object.keys(runs[0][0].modules)) line(k, (r) => r.modules[k]);
process.exit(0);
