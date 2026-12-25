// Whether two builds ask the graphics card for the same pictures, frame by frame, on the same drive.
//   node tools/performance/cpu/same-picture.mjs <build a> <build b> [--map city] [--quality low] [--frames 240] [--by-name]
// --by-name: uniforms may have moved between the blocks of a shader (see `options` in model.mjs).
// Each build runs in a process of its own on the model device (model.mjs) and prints a fingerprint of
// every finished frame; the parent compares them. The drive changes camera, lights and window size.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const opt = (name, usual) => { const i = args.indexOf('--' + name); return i < 0 ? usual : args[i + 1]; };
const map = opt('map', 'city'), quality = opt('quality', 'low'), frames = Number(opt('frames', 240));

if (opt('one')) {
  const graphics = await import('./model.mjs');
  graphics.options.byName = args.includes('--by-name');
  const { boot } = await import('./boot.mjs');
  const { frame } = await import('./page.mjs');
  const b = await boot(opt('one'), { map, quality, graphics, exact: true });
  const { game, renderer } = b;
  const canvas = renderer.canvas ?? document.getElementById('view');
  let now = 1e6;
  let seed = 7;
  Math.random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  if (map !== 'yard') { game.setAutopilot(true); game.jumpTo(Number(opt('from', 180)), 18); } else game.start();
  game.setSettings({ rain: 0.7 });
  game.run();
  const out = [];
  for (let i = 0; i < frames; i++) {
    if (i === Math.floor(frames * 0.35)) game.setCamera('dash');
    if (i === Math.floor(frames * 0.5)) game.setCamera('bumper');
    if (i === Math.floor(frames * 0.65)) game.setCamera('head');
    if (i === Math.floor(frames * 0.8)) renderer.resize(1000, 600);
    frame((now += 1000 / 60));
    await new Promise(setImmediate);
    out.push(canvas.getContext('webgpu').print());
  }
  process.stdout.write('\n@@' + JSON.stringify({ out, car: game.stats().hash, complaints: graphics.complaints.slice(0, 5), submits: b.renderer.renderer.backend.device.queue.submits }) + '\n');
  process.exit(0);
}

const run = (dist) => {
  const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--one', dist, '--map', map, '--quality', quality, '--frames', String(frames), '--from', opt('from', '180'), ...(args.includes('--by-name') ? ['--by-name'] : [])], { encoding: 'utf8', maxBuffer: 1e8 });
  const line = r.stdout.split('\n').find((l) => l.startsWith('@@'));
  if (!line) throw new Error(r.stdout.slice(-2000) + r.stderr.slice(-3000));
  if (r.stderr.trim()) console.error(r.stderr.trim().slice(0, 1500));
  return JSON.parse(line.slice(2));
};
const [a, b] = [run(args[0]), run(args[1])];
const wrong = a.out.findIndex((p, i) => p !== b.out[i]);
const differing = a.out.filter((p, i) => p !== b.out[i]).length;
console.log(`${map} ${quality}: ${frames} frames, ${new Set(a.out).size} different pictures; ${differing ? `${differing} DIFFER, the first is frame ${wrong}` : 'all the same'}; car ${a.car === b.car ? 'the same' : 'DIFFERENT'}; submits ${a.submits} and ${b.submits}`);
for (const x of [a, b]) if (x.complaints.length) console.log('complaints:', x.complaints);
process.exit(differing || a.car !== b.car ? 1 : 0);
