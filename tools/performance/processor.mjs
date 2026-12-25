// What the processor does during the drive, in the real browser: a profile of the page's main thread to open in Chrome's
// developer tools, a list of the costliest functions, and how busy each thread of the browser is per frame, the one that
// passes the drawing on to the graphics card among them. Use a build made with `vite build --minify false`.
//
//   node tools/performance/processor.mjs --build dist-plain --maps city --sizes low:1280x720 --out folder
//
// Options: --maps, --sizes, --mounts, --drives, --query as in profile.mjs     --seconds 20
//          --threads   only the threads, for comparing two builds (an ordinary build will do)
//          --js        something to run in the page after the start; @file reads it from there
//          --graphics  only what the main thread of the browser's graphics process does, by name
import fs from 'node:fs';
import path from 'node:path';
import { intervals } from './profile.mjs';
import { drive, openBuild, options, quietWindow, sized } from './stand.mjs';

/** Time in each function itself, ms: [{ name, url, line, ms }], costliest first. */
export function ownTimes(profile) {
  const nodes = new Map(profile.nodes.map((n) => [n.id, { ...n.callFrame, ms: 0 }]));
  profile.samples.forEach((id, i) => { nodes.get(id).ms += profile.timeDeltas[i] / 1000; });
  const byPlace = new Map();
  for (const n of nodes.values()) {
    const key = `${n.functionName}|${n.url}|${n.lineNumber}`;
    const old = byPlace.get(key);
    if (old) old.ms += n.ms;
    else byPlace.set(key, { name: n.functionName || '(unnamed)', url: n.url.split('/').at(-1), line: n.lineNumber + 1, ms: n.ms });
  }
  return [...byPlace.values()].sort((a, b) => b.ms - a.ms);
}

/** Busy time of each thread, ms, from the browser's own trace. */
export function threads(trace) {
  const names = new Map(), busy = new Map();
  for (const e of trace.traceEvents) {
    const id = `${e.pid}/${e.tid}`;
    if (e.name === 'thread_name') names.set(id, e.args.name);
    // Only the outermost task of a thread: tasks do not overlap there.
    if (e.ph === 'X' && e.name === 'ThreadControllerImpl::RunTask') busy.set(id, (busy.get(id) ?? 0) + (e.tdur ?? e.dur) / 1000);
  }
  return [...busy].map(([id, ms]) => ({ thread: names.get(id) ?? id, id, ms })).sort((a, b) => b.ms - a.ms);
}

/** Own time by name of what one thread did, ms: events lie inside one another, and each counts only what is not in a smaller one. */
export function inside(trace, threadName) {
  const thread = trace.traceEvents.find((e) => e.name === 'thread_name' && e.args.name === threadName);
  if (!thread) return [];
  const events = trace.traceEvents.filter((e) => e.ph === 'X' && e.pid === thread.pid && e.tid === thread.tid).sort((a, b) => a.ts - b.ts || (b.dur ?? 0) - (a.dur ?? 0));
  const own = new Map(), open = [];
  for (const e of events) {
    while (open.length && open.at(-1).end <= e.ts) open.pop();
    const ms = (e.dur ?? 0) / 1000, row = own.get(e.name) ?? own.set(e.name, { name: e.name, cat: e.cat, ms: 0, times: 0 }).get(e.name);
    row.ms += ms;
    row.times++;
    if (open.length) open.at(-1).row.ms -= ms;
    open.push({ end: e.ts + (e.dur ?? 0), row });
  }
  return [...own.values()].sort((a, b) => b.ms - a.ms);
}

const GPU = ['gpu', 'gpu.service', 'disabled-by-default-gpu.service', 'gpu.dawn', 'disabled-by-default-gpu.dawn', 'viz', 'disabled-by-default-viz.gpu_composite_time', 'skia.gpu'];

async function main() {
  const o = options(process.argv.slice(2), { build: '', maps: 'city', sizes: 'low:1280x720', mounts: 'head', drives: '', query: '', seconds: '20', out: '.', wait: '10', threads: false, graphics: false, js: '' });
  fs.mkdirSync(o.out, { recursive: true });
  await quietWindow('processor profile', async (browser) => {
    for (const map of o.maps.split(',')) {
      const tape = await drive(o.drives || path.join(o.build, '..'), map, browser, o.build);
      for (const spec of o.sizes.split(',')) {
        const [quality, size] = spec.split(':');
        for (const mount of o.mounts.split(',')) {
          const game = await openBuild(browser, o.build, { map, quality, ...sized(size), query: o.query });
          try {
            if (o.js) await game.page.evaluate((code) => { new Function(code)(); }, o.js.startsWith('@') ? fs.readFileSync(o.js.slice(1), 'utf8') : o.js);
            const run = () => game.page.evaluate(([t, a, b, m]) => window.__drive.realtime(t, a, b, m), [tape, 480, 480 + 120 * Number(o.seconds), mount]);
            const name = path.join(o.out, `${map}-${quality}-${size}-${mount}`);
            // First the threads, undisturbed by the profiler; then the profile.
            await browser.startTracing(game.page, { categories: ['toplevel', '__metadata', ...(o.graphics ? GPU : [])] });
            const plain = await run();
            const trace = JSON.parse((await browser.stopTracing()).toString());
            const each = intervals(plain.rows), n = plain.rows.length;
            const head = `${map} ${quality} ${size} ${mount}: ${n} frames, ${each.fps.toFixed(1)} a second, p50 ${each.p50.toFixed(1)} p95 ${each.p95.toFixed(1)} p99 ${each.p99.toFixed(1)}, over 24 ms ${each.over24.toFixed(2)}%; frame on the main thread ${each.cpu.toFixed(2)} ms, draw call ${each.render.toFixed(2)}, simulation ${each.sim.toFixed(3)}`;
            const busy = ['threads, busy ms a frame while driving:', ...threads(trace).slice(0, 10).map((t) => `  ${(t.ms / n).toFixed(3).padStart(8)}  ${t.thread}`)];
            if (o.graphics) {
              const rows = inside(trace, 'CrGpuMain');
              console.log([head, ...busy.slice(0, 4), 'main thread of the graphics process, own time, ms a frame, and how often a frame:',
                ...rows.slice(0, 40).map((r) => `  ${(r.ms / n).toFixed(4).padStart(8)} ${(r.times / n).toFixed(1).padStart(7)}  ${r.name}  (${r.cat})`)].join('\n'));
              continue;
            }
            if (o.threads) {
              console.log([head, ...busy].join('\n'));
              continue;
            }
            const cdp = await game.page.context().newCDPSession(game.page);
            await cdp.send('Profiler.enable');
            await cdp.send('Profiler.setSamplingInterval', { interval: 100 });
            await cdp.send('Profiler.start');
            const profiled = await run();
            const { profile } = await cdp.send('Profiler.stop');
            fs.writeFileSync(name + '.cpuprofile', JSON.stringify(profile));
            const own = ownTimes(profile), frames = profiled.rows.length;
            const lines = [head, ...busy,
              'functions, own time, ms a frame:', ...own.filter((x) => !/^\((idle|program)\)$/.test(x.name)).slice(0, 70).map((x) => `  ${(x.ms / frames).toFixed(4).padStart(8)}  ${x.name}  ${x.url ? `${x.url}:${x.line}` : '(browser)'}`)];
            fs.writeFileSync(name + '.txt', lines.join('\n') + '\n');
            console.log(lines.slice(0, 40).join('\n'));
          } finally {
            await game.close();
          }
        }
      }
    }
  }, { minutes: Number(o.wait) });
}

if (import.meta.url === new URL(`file:///${process.argv[1].replace(/\\/g, '/')}`).href) {
  // Said out loud: a page that was still opening when another failed would keep the process alive.
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 2;
  }).finally(() => process.exit());
}
