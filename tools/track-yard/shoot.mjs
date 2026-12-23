// Pictures of the practice yard from the driving seat, in one headless Chrome that is closed at the end.
//   node tools/track-yard/shoot.mjs <url of the game> <folder> [--look 0..1] [name ...]
// Without names it takes them all. The car is put down by the game's own practice tools; nothing is driven.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { launchChrome } from '../harness/lib/browser.mjs';

const args = process.argv.slice(2);
/** --look 0: the clean picture, to see what the tape hides. */
const look = args.includes('--look') ? Number(args.splice(args.indexOf('--look'), 2)[1]) : null;
const [url, folder, ...only] = args;
if (!url || !folder) {
  console.error('usage: node tools/track-yard/shoot.mjs <url> <folder> [name ...]');
  process.exit(2);
}
mkdirSync(folder, { recursive: true });
const DEG = Math.PI / 180;
/** Place, compass angle, km/h, and how long to let it roll before the picture, seconds. */
const VIEWS = {
  grid: null,
  circle: { x: 30, z: 44, compass: 0, kmh: 30, roll: 0.5 },
  fan: { x: 30, z: 9, compass: 0, kmh: 20, roll: 0.5 },
  eight: { x: -100, z: 88, compass: 0, kmh: 30, roll: 0.5 },
  hairpin: { x: -112, z: -152, compass: 90, kmh: 60, roll: 0.4 },
  'hairpin-turn': { x: -14, z: -152, compass: 90, kmh: 40, roll: 0.5 },
  sweeper: { x: -82, z: 156, compass: 90, kmh: 60, roll: 0.4 },
  'sweeper-turn': { x: 14, z: 156, compass: 90, kmh: 40, roll: 0.5 },
  corner: { x: 152, z: -130, compass: 180, kmh: 60, roll: 0.4 },
  'corner-turn': { x: 152, z: -34, compass: 180, kmh: 40, roll: 0.5 },
  open: { x: -40, z: 110, compass: 250, kmh: 60, roll: 0.5 },
  edge: { x: 60, z: -215, compass: 20, kmh: 20, roll: 0.5 },
  /** With real keys: round the circle to the left, a pull of the handbrake, then everything let go. */
  slide: { x: 30, z: 34, compass: 0, kmh: 52, keys: true },
  /** Through the hairpin by a small driver of its own, to the line after it. */
  bend: { x: -112, z: -152, compass: 90, kmh: 70, lane: 0 },
  /** A cone about to be hit, and lying there. */
  knocked: { x: 27, z: 22, compass: 0, kmh: 40, roll: 0.9 },
};

const { browser, close } = await launchChrome({ args: ['--autoplay-policy=no-user-gesture-required'] });
try {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  const logs = [];
  page.on('console', (m) => m.type() === 'error' && logs.push(m.text()));
  page.on('pageerror', (e) => logs.push('[pageerror] ' + e.message));
  await page.goto(url);
  await page.waitForFunction(() => window.__boot && window.__bootStage.startsWith('running'), null, { timeout: 120000 });
  if (look !== null) await page.evaluate((v) => { window.__boot.effects.params.look = v; }, look);
  const names = only.length ? only : Object.keys(VIEWS);
  for (const name of names) {
    const v = VIEWS[name];
    if (v === undefined) throw new Error('no view called ' + name);
    await page.evaluate((view) => {
      const g = window.__boot.game;
      if (g.phase === 'title') g.start();
      g.ignition.state = 'running';
      if (view) {
        g.beginAt({ x: view.x, z: view.z, heading: view.heading, speed: view.kmh / 3.6 });
        window.__boot.renderer.cut?.();
      }
    }, v && { ...v, heading: -v.compass * DEG });
    if (v?.keys) {
      const { keyboard } = page;
      const snap = (part) => page.screenshot({ path: join(folder, `${name}-${part}.jpg`), type: 'jpeg', quality: 88 });
      await keyboard.down('KeyW');
      await page.waitForTimeout(1300);
      await keyboard.down('KeyA');
      await page.waitForTimeout(250);
      await keyboard.down('Space');
      await page.waitForTimeout(350);
      await keyboard.up('Space');
      await page.waitForTimeout(450);
      await snap('during');
      await keyboard.up('KeyA');
      await keyboard.up('KeyW');
      await page.waitForTimeout(3000);
      await snap('after');
      console.log(name, JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('.np-osd .np-chars')].map((c) => c.dataset.text))));
      continue;
    }
    if (v?.lane !== undefined) {
      await page.evaluate(({ lane, x, z }) => {
        const { input, track, sim, game } = window.__boot;
        const bend = track.yard.bends[lane];
        const f = { x: 0, z: 0, tx: 0, tz: 0, curvature: 0 };
        const p = { u: 0, d: 0 };
        let u = bend.from;
        const own = input.sample;
        input.sample = () => {
          const { position: at, orientation: q, speed } = sim.state;
          u = bend.project(at[0], at[2], 14, p)?.u ?? u;
          bend.frameAt(u + 4 + speed * 0.45, f);
          const nx = -2 * (q[0] * q[2] + q[3] * q[1]);
          const nz = 2 * (q[0] * q[0] + q[1] * q[1]) - 1;
          const dx = f.x - at[0];
          const dz = f.z - at[2];
          const off = Math.atan2(nx * dz - nz * dx, nx * dx + nz * dz);
          let limit = 25;
          for (let k = 0; k < 45; k += 3) limit = Math.min(limit, Math.sqrt(4.6 / Math.max(1e-3, Math.abs(bend.frameAt(u + k, f).curvature)) + 2 * 4 * k));
          return { steer: Math.max(-1, Math.min(1, off * 3)), throttle: speed < limit - 0.5 ? 0.6 : 0, brake: speed > limit + 0.5 ? 0.6 : 0, handbrake: 0, shiftUp: false, shiftDown: false, analog: true };
        };
        window.__undo = () => { input.sample = own; };
      }, v);
      const snap = (part) => page.screenshot({ path: join(folder, `${name}-${part}.jpg`), type: 'jpeg', quality: 88 });
      const at = (u) => page.waitForFunction(([i, to]) => {
        const p = { u: 0, d: 0 };
        const [x, , z] = window.__boot.sim.state.position;
        return (window.__boot.track.yard.bends[i].project(x, z, 14, p)?.u ?? -1e3) > to;
      }, [v.lane, u], { timeout: 40000 });
      await at(2);
      await snap('in');
      await at(20);
      await snap('middle');
      await page.waitForFunction(() => window.__boot.game.practice.bends.some((b) => b.best !== null) || [...document.querySelectorAll('.np-osd .np-chars')].some((c) => /OVER THE LINE/.test(c.dataset.text ?? '')), null, { timeout: 20000 });
      await page.waitForTimeout(200);
      await snap('after');
      await page.evaluate(() => window.__undo());
      console.log(name, JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('.np-osd .np-chars')].map((c) => c.dataset.text))));
      continue;
    }
    if (v) {
      await page.waitForTimeout(v.roll * 1000);
      await page.evaluate(() => window.__boot.game.pause());
      // The pause panel is not part of the view.
      await page.evaluate(() => { document.querySelector('.np-pause').style.visibility = 'hidden'; });
      await page.evaluate(() => window.__boot.game.setSettings({}));
      await page.waitForTimeout(700);
    } else await page.waitForTimeout(3000);
    await page.screenshot({ path: join(folder, `${name}.jpg`), type: 'jpeg', quality: 88 });
    await page.evaluate(() => { document.querySelector('.np-pause').style.visibility = ''; window.__boot.game.resume(); });
    console.log(name, JSON.stringify(await page.evaluate(() => {
      const r = window.__boot.renderer.stats();
      const [x, , z] = window.__boot.sim.state.position;
      return { x: +x.toFixed(1), z: +z.toFixed(1), kmh: +(window.__boot.sim.state.speed * 3.6).toFixed(0), draws: r.drawCalls, scene: r.sceneDrawCalls, gpuMs: r.gpuMs && +r.gpuMs.toFixed(1), passes: Object.fromEntries(Object.entries(r.gpuPasses ?? {}).map(([k, v]) => [k, +v.toFixed(1)])) };
    })));
  }
  if (logs.length) console.log('ERRORS', logs.slice(0, 20));
} finally {
  await close();
}
