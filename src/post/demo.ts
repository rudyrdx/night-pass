/**
 * demos/post.html — the post module alone.
 *   ?fx=all | none | noise,glow,...   which effects run (exposure motionBlur glow lens noise smear)
 *   ?frame=150                        stop at this frame, for comparing the same picture
 *   ?mist=0.2&rain=0.4&light=1       weather 0..1, and a factor on every lamp
 *   ?from=260&look=0.6               start 260 m down the road, camera turned left (a wall is close there)
 *   ?cut=140                          at this frame, jump 6 s along the road and call post.cut()
 *   ?standby                          title-screen exposure hunting
 *   ?host=render                      use the real render module instead of the small one
 *   ?p={"maxGain":3}                  parameter overrides, JSON
 * Without ?frame the picture runs live with switches in the corner; R restarts the road with post.cut().
 */
import { PerspectiveCamera } from 'three/webgpu';
import { createBodycamEffects } from './index';
import type { BodycamParams } from './index';
import { createDemoScene } from './demo-parts/scene';
import { createMiniRenderer } from './demo-parts/miniRenderer';

const EFFECTS = ['exposure', 'motionBlur', 'glow', 'lens', 'noise', 'smear'] as const;
const query = new URLSearchParams(location.search);
const canvas = document.getElementById('view') as HTMLCanvasElement;
const stopAt = Number(query.get('frame') ?? 0);
const wanted = query.get('fx') ?? 'all';
const DT = 1 / 72;
const from = Number(query.get('from') ?? 0);
const cutAt = Number(query.get('cut') ?? -1);
const JUMP = 6 * 72;

const post = createBodycamEffects({ params: JSON.parse(query.get('p') ?? '{}') as Partial<BodycamParams> });
for (const name of EFFECTS) {
  post.params[`${name}On`] = wanted === 'all' || wanted.split(',').includes(name) ? 1 : 0;
}

const demo = await createDemoScene(Number(query.get('mist') ?? 0.2), Number(query.get('rain') ?? 0.4), Number(query.get('light') ?? 1));
demo.look = Number(query.get('look') ?? 0);
let render: (n: number) => void;
let info: () => unknown;
let meter: () => Promise<unknown>;
let cutHistory = (): void => {};
if (query.get('host') === 'render') {
  const { createRenderer } = await import('../render/index');
  const r = await createRenderer(canvas);
  r.scene.add(demo.scene);
  r.setEffects(post.build);
  await r.warmup(demo.at(0, DT));
  render = (n) => {
    const frame = demo.at(n * DT, DT);
    post.update(frame);
    r.render(frame);
  };
  cutHistory = () => r.cut();
  info = () => r.stats();
  meter = () => post.readMeter(r.renderer);
} else {
  const camera = new PerspectiveCamera(57, innerWidth / innerHeight, 0.05, 3000);
  const r = await createMiniRenderer(canvas, demo.scene, camera, post.build);
  render = (n) => {
    const frame = demo.at(n * DT, DT);
    const c = frame.camera;
    camera.position.set(...c.position);
    camera.quaternion.set(...c.orientation);
    camera.fov = (c.fovY * 180) / Math.PI;
    camera.updateProjectionMatrix();
    post.update(frame);
    r.render(frame);
  };
  cutHistory = () => r.cut();
  info = () => ({ ...r.three.info.render, ...r.three.info.memory });
  meter = () => post.readMeter(r.three);
}

if (stopAt === 0) {
  const panel = document.getElementById('panel')!;
  panel.hidden = false;
  for (const name of EFFECTS) {
    const label = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = post.params[`${name}On`] === 1;
    box.onchange = () => { post.params[`${name}On`] = box.checked ? 1 : 0; };
    label.append(box, ' ' + name);
    panel.append(label);
  }
}

addEventListener('keydown', (e) => {
  if (e.code !== 'KeyR') return;
  post.cut();
  cutHistory();
  n = 0;
});

let n = Math.round((from / 26) * 72);
const done = new Promise<unknown>((resolve) => {
  let k = 0;
  const tick = (): void => {
    if (query.has('standby')) post.params.standby = true;
    if (k === cutAt) {
      n += JUMP;
      post.cut();
      cutHistory();
    }
    render(n++);
    k++;
    if (stopAt > 0 && k > stopAt) resolve(meter().then((m) => ({ ...(m as object), ...(info() as object) })));
    else if (stopAt === 0 && n * DT * 26 > 480) { n = 0; requestAnimationFrame(tick); }
    else requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
});
(window as unknown as { __post: unknown }).__post = { done, params: post.params, info, meter };
