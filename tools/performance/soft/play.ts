// @ts-nocheck
/**
 * Draws one scenario with the renderer and the post chain of one copy of the game, on the software device.
 *
 *   node --import tsx tools/performance/soft/play.ts <copy of the game> <scenario,scenario..|all> <folder for the pictures>
 *
 * compare.ts runs it for two copies and compares. The canvas is kept as it was before it was rounded to 8 bits.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { dataOf, half, install, levelsOf, state } from './device';
import { SCENARIOS } from './scenarios';
import { makeScene } from './street';

export async function play(tree: string, name: string) {
  const s = SCENARIOS[name];
  const { canvas } = install({ width: s.w, height: s.h });
  const from = (file: string) => import(pathToFileURL(path.resolve(tree, file)).href);
  const { createRenderer, neutralFrame } = await from('src/render/index.ts');
  const { createBodycamEffects } = await from('src/post/index.ts');
  const { QUALITY } = await from('src/render/quality.ts');
  const r = await createRenderer(canvas, s.quality ? { quality: s.quality } : {});
  const fx = createBodycamEffects(s.quality === 'low' ? { motionTaps: QUALITY.low.blurTaps } : {});
  Object.assign(fx.params, s.params ?? {});
  r.setEffects(fx.build);
  if (s.overlay === 'same') r.addOverlay((i) => i.below);
  const paint = makeScene(s.seed ?? 1, s);
  const frame = neutralFrame();
  frame.ignition = { state: 'running', time: 5 };
  frame.dt = s.dt ?? 1 / 60;
  frame.camera.mount = s.mount ?? 'head';
  frame.camera.fovY = s.fovY ?? 1.05;
  frame.vehicle.speed = s.speed ?? 25;
  let n = 0, view = null;
  const jitter = r.upscaler.jitter.value;
  state.nanStays = s.nanStays ?? true;
  state.scene = (color, velocity, depth) => {
    const n0 = n;
    const [c, v, d] = [color, velocity, depth].map((t) => { const l = levelsOf(t)[0]; dataOf(l); return l; });
    paint(c, v, d, n * frame.dt, { ...view, jx: jitter.x, jy: jitter.y });
    if (s.broken) for (let i = 0; i < c.data.length; i += 4) {
      const n = (Math.imul(i / 4 + 7919 * (n0 + 1), 2654435761) >>> 0) % 4000;
      if (n >= 4) continue;
      if (s.broken === 'colours') c.data[i + (n % 3)] = [NaN, Infinity, -3, NaN][n];
      else v.data[i + (n % 2)] = [Infinity, -Infinity, NaN, Infinity][n];
    }
    for (let i = 0; i < c.data.length; i++) { c.data[i] = half(c.data[i]); v.data[i] = half(v.data[i]); }
  };
  const pictures = [];
  const keep = new Set(s.keep ?? [s.frames - 1]);
  for (n = 0; n < s.frames; n++) {
    const t = n * frame.dt, a = s.shake ?? 1, turn = 2 * Math.PI;
    const wave = (f, p) => Math.sin(t * f * turn + p) * a, slope = (f, p) => Math.cos(t * f * turn + p) * f * turn * a;
    view = {
      tan: Math.tan(frame.camera.fovY / 2), aspect: s.w / s.h, dt: frame.dt,
      yaw: 0.05 * wave(0.4, 0) + (s.turn ?? 0) * t, pitch: 0.01 * wave(1.7, 1), yawRate: 0.05 * slope(0.4, 0) + (s.turn ?? 0), pitchRate: 0.01 * slope(1.7, 1),
      shakeX: 0.004 * wave(5, 2), shakeY: 0.006 * wave(7, 0), shakeVX: 0.004 * slope(5, 2) * frame.dt, shakeVY: 0.006 * slope(7, 0) * frame.dt,
    };
    frame.camera.angularVelocity = [0.4 * wave(7, 0.3), 0.3 * wave(5, 0.9), 0.5 * wave(3, 0.1)];
    frame.camera.velocity = [0, 0, -(s.speed ?? 25)];
    frame.camera.shutter = 0.8;
    frame.env = { ...frame.env, rain: s.rain ?? 0.5, mist: s.mist ?? 0.4, enclosed: s.enclosed ?? 0, time: t };
    s.each?.({ n, frame, fx, r });
    if (s.cuts?.includes(n)) { fx.cut(); r.cut(); }
    if (s.sizes?.[n]) r.resize(...s.sizes[n]);
    fx.update(frame);
    state.passes.length = 0;
    r.render(frame);
    await null;
    if (keep.has(n)) pictures.push({ name: `${name}-${n}`, w: state.raw.w, h: state.raw.h, raw: state.raw.data, passes: state.passes.map((p) => ({ ...p })) });
  }
  state.scene = null;
  r.dispose();
  fx.dispose();
  return pictures;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [tree = '.', names = 'all', out = 'pictures'] = process.argv.slice(2);
  mkdirSync(out, { recursive: true });
  for (const n of names === 'all' ? Object.keys(SCENARIOS) : names.split(',')) for (const p of await play(tree, n)) {
    writeFileSync(`${out}/${p.name}.f32`, Buffer.from(p.raw.buffer));
    writeFileSync(`${out}/${p.name}.json`, JSON.stringify({ w: p.w, h: p.h, passes: p.passes }));
  }
  process.exit(0);
}
