// How long the main thread works on each frame of a drive, module by module.
//   node tools/performance/cpu/drive.mjs <build folder> [--map city] [--quality low] [--batches 30] [--mount head]
//     [--profile out.cpuprofile] [--heap] [--json]
// To compare two builds use versus.mjs, which lets them take turns.
// The build is best made with `vite build --minify false`, so that a profile shows names.
// The drive is the same every time: the autopilot's controls, recorded first, then handed to the
// game as if a player held them. The hash of the car at the end says whether two builds drove alike.
import inspector from 'node:inspector';
import { writeFileSync } from 'node:fs';
import { PerformanceObserver } from 'node:perf_hooks';
import { boot } from './boot.mjs';
import { calls, reset } from './device.mjs';
import { frame, resetPage, resetSound, sound, written } from './page.mjs';

const args = process.argv.slice(2);
const opt = (name, usual) => { const i = args.indexOf('--' + name); return i < 0 ? usual : args[i + 1]?.startsWith('--') || args[i + 1] === undefined ? true : args[i + 1]; };
const map = opt('map', 'city'), quality = opt('quality', 'low'), batches = Number(opt('batches', 30)), mount = opt('mount', 'head');
const FRAMES = 60, WARM = Number(opt('warm', 1200)), DT = 1000 / 60;
process.on('unhandledRejection', (e) => { console.error('unhandled', e); process.exitCode = 1; });

const [width, height] = quality === 'low' ? [1280, 720] : [1920, 1080];
const b = await boot(args[0], { map, quality, width, height });
const { game, input, sim, renderer, audio, camera, effects, modules, names } = b;
const errors = [];
const { error } = console;
console.error = (...a) => { errors.push(a); error(...a); };

// The controls of the drive. The yard has no lap: a slow snake across it.
const steps = Math.ceil((WARM + batches * FRAMES) * 2.02) + 240;
let tape = [];
game.stop();
if (map !== 'yard') {
  game.setAutopilot(true);
  game.jumpTo(180, 18);
  game.stop();
  game.stepSim(steps);
  for (const [n, steer, throttle, brake, handbrake, flags] of game.getReplay('current').runs) {
    for (let i = 0; i < n; i++) tape.push({ steer, throttle, brake, handbrake, shiftUp: !!(flags & 1), shiftDown: !!(flags & 2), analog: !!(flags & 4) });
  }
  game.setAutopilot(false);
} else {
  for (let i = 0; i < steps; i++) tape.push({ steer: 0.35 * Math.sin(i / 240), throttle: 0.45, brake: 0, handbrake: 0, shiftUp: false, shiftDown: false, analog: true });
}
game.setAssists({ drive: 'realistic', autoShift: true, autoClutch: true, stability: false }); // the autopilot's car
if (mount !== 'head') game.setCamera(mount);
if (map !== 'yard') game.jumpTo(180, 18);
else { game.start(); game.restart(); }
let at = 0;
const sample = input.sample;
input.sample = function () { sample.call(this); return tape[Math.min(at++, tape.length - 1)]; };

// Timers around the modules' own functions, from outside.
const spent = new Map();
const wrap = (name, owner, key) => {
  const f = owner?.[key];
  if (typeof f !== 'function') return;
  spent.set(name, 0);
  owner[key] = function (...a) {
    const t = performance.now();
    try { return f.apply(this, a); } finally { spent.set(name, spent.get(name) + performance.now() - t); }
  };
};
if (!opt('profile') && !opt('heap')) {
  wrap('simulation steps', sim, 'step');
  wrap('input', input, 'drainEvents'); // sample() runs inside the steps' loop
  wrap('camera', camera, 'update');
  modules.forEach((m, i) => wrap(names[i], m, 'update'));
  wrap('post', effects, 'update');
  wrap('render, all', renderer, 'render');
  wrap('  scene and overlay', renderer.renderer, 'render');
  wrap('  reflections', renderer.reflections, 'render');
  wrap('  upscaler', renderer.upscaler, 'render');
  wrap('  set-up', renderer, 'beginFrame');
  wrap('audio', audio, 'update');
  const listeners = [...game.frameListeners];
  game.frameListeners.clear();
  listeners.forEach((f, i) => {
    const o = { f };
    if (i > 0) wrap(`interface ${i}`, o, 'f');
    game.frameListeners.add((...a) => o.f(...a));
  });
}

let now = b.now;
game.run();
const go = async (n) => {
  let busy = 0;
  for (let i = 0; i < n; i++) {
    now += DT;
    const t = performance.now();
    frame(now);
    busy += performance.now() - t;
    await new Promise(setImmediate); // timers, answers of the device
  }
  return busy / n;
};
await go(WARM);

const median = (x) => { const s = [...x].sort((p, q) => p - q); return s[s.length >> 1]; };
const at10 = (x, q) => { const s = [...x].sort((p, r) => p - r); return s[Math.min(s.length - 1, Math.floor(s.length * q))]; };
const session = new inspector.Session();
const post = (m, p) => new Promise((res, rej) => session.post(m, p, (e, r) => (e ? rej(e) : res(r))));

if (process.send) {
  // Driven by versus.mjs: one batch at a time, when it is this build's turn.
  process.on('message', async (what) => {
    if (what === 'done') { process.send({ hash: game.stats().hash, errors: errors.length }); setTimeout(() => process.exit(0), 50); return; }
    for (const k of spent.keys()) spent.set(k, 0);
    const before = process.cpuUsage();
    const total = await go(FRAMES);
    const { user, system } = process.cpuUsage(before);
    process.send({ total, used: (user + system) / 1000 / FRAMES, modules: Object.fromEntries([...spent].map(([k, v]) => [k, v / FRAMES])) });
  });
  process.send('ready');
  await new Promise(() => {});
} else if (opt('profile')) {
  session.connect();
  await post('Profiler.enable');
  await post('Profiler.setSamplingInterval', { interval: 100 });
  await post('Profiler.start');
  await go(batches * FRAMES);
  const { profile } = await post('Profiler.stop');
  writeFileSync(opt('profile'), JSON.stringify(profile));
} else if (opt('heap')) {
  session.connect();
  await post('HeapProfiler.enable');
  await post('HeapProfiler.startSampling', { samplingInterval: 2048, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
  await go(batches * FRAMES);
  const { profile } = await post('HeapProfiler.stopSampling');
  const own = new Map();
  const walk = (n, path) => {
    const f = n.callFrame, key = `${f.functionName || '(anonymous)'} ${f.url.split('/').at(-1).replace(/-[\w-]{8}\.js$/, '')}:${f.lineNumber + 1}`;
    if (n.selfSize) { const e = own.get(key) ?? { size: 0, from: new Map() }; e.size += n.selfSize; const p = path.slice(-3).join(' < '); e.from.set(p, (e.from.get(p) ?? 0) + n.selfSize); own.set(key, e); }
    for (const c of n.children) walk(c, [...path, f.functionName || '(anonymous)']);
  };
  walk(profile.head, []);
  const n = batches * FRAMES;
  const all = [...own.entries()].sort((x, y) => y[1].size - x[1].size);
  console.log('bytes a frame', Math.round(all.reduce((s, [, e]) => s + e.size, 0) / n));
  for (const [k, e] of all.slice(0, Number(opt('top', 45)))) console.log(String(Math.round(e.size / n)).padStart(7), k, '   from', [...e.from.entries()].sort((x, y) => y[1] - x[1]).slice(0, 2).map(([p, s]) => `${p} ${Math.round(s / n)}`).join(' | '));
} else {
  const gcs = [];
  new PerformanceObserver((l) => { for (const e of l.getEntries()) gcs.push([e.detail.kind, e.duration]); }).observe({ entryTypes: ['gc'] });
  const rows = new Map([...spent.keys()].map((k) => [k, []]));
  const totals = [];
  const longest = [];
  reset(); resetSound(); resetPage();
  let grown = 0, grownFrames = 0;
  for (let i = 0; i < batches; i++) {
    for (const k of spent.keys()) spent.set(k, 0);
    const seen = gcs.length, heap = process.memoryUsage().heapUsed;
    const slow = [];
    let busy = 0;
    for (let j = 0; j < FRAMES; j++) { const t = await go(1); busy += t; slow.push(t); }
    totals.push(busy / FRAMES);
    longest.push(Math.max(...slow));
    for (const [k, v] of spent) rows.get(k).push(v / FRAMES);
    const more = process.memoryUsage().heapUsed - heap;
    if (gcs.length === seen && more > 0) { grown += more; grownFrames += FRAMES; }
  }
  const n = batches * FRAMES;
  const per = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v).map(([k, v]) => [k, +(v / n).toFixed(2)]));
  const out = {
    map, quality, mount, hash: game.stats().hash, impacts: game.stats().impacts, errors: errors.length,
    total: median(totals), low: at10(totals, 0.1), high: at10(totals, 0.9), longest: median(longest),
    modules: Object.fromEntries([...rows].map(([k, v]) => [k, median(v)])),
    allocated: grownFrames ? Math.round(grown / grownFrames) : null,
    gc: { minor: gcs.filter(([k]) => k === 1).length, other: gcs.filter(([k]) => k !== 1).length, ms: gcs.reduce((s, [, d]) => s + d, 0) / n },
    calls: per(calls), sound: per(sound), page: per(written),
  };
  if (opt('json')) console.log(JSON.stringify(out));
  else {
    console.log(`${map} ${quality} ${mount}: ${out.total.toFixed(3)} ms a frame (10 to 90%: ${out.low.toFixed(3)} to ${out.high.toFixed(3)}), longest of 60 ${out.longest.toFixed(2)}; car ${out.hash}, impacts ${out.impacts}, errors ${out.errors}`);
    for (const [k, v] of rows) console.log(`  ${k.padEnd(22)} ${median(v).toFixed(4)}   (${at10(v, 0.1).toFixed(4)} to ${at10(v, 0.9).toFixed(4)})`);
    console.log(`  allocated a frame: ${out.allocated} bytes; collections: ${out.gc.minor} small, ${out.gc.other} other, ${out.gc.ms.toFixed(4)} ms a frame`);
    console.log('  graphics calls a frame:', out.calls);
    console.log('  sound calls a frame:', out.sound, ' page:', out.page);
  }
}
process.exit(process.exitCode ?? 0);
