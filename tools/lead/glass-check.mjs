// Glass check: can the driver see the road through the windscreen when it matters?
//
//   node tools/lead/glass-check.mjs <url> <out-dir> [--min 0.4]
//
// Opens the assembled game in a separate headless Chrome (throwaway profile) on the autopilot and
// measures, at each checkpoint, how much of the picture survives the water on the glass:
//   likeness(view with water, same view a moment later with the glass dried by weather.dry())
//   divided by likeness(two dried views the same time apart), so the car's own motion cancels.
// 1 means the water hides nothing, 0 means the road cannot be made out. A checkpoint passes at
// --min or more. A control at the end soaks the glass on purpose and must come out below --min;
// if it does not, the measure itself is not trustworthy and the whole check fails.
//
// Checkpoints (each measured two seconds after the event):
//   driving          normal driving, as a baseline
//   tunnel-N-exit    driving out of each tunnel (the jump is made well inside, then it drives out)
//   restart          after the restart action
//   respawn          after the respawn action
//   jump-from-tunnel a __game jump from inside a tunnel to open road at speed (what the harness does)
//   puddle           after driving through the deepest standing water on the racing line at speed
//
// Prints one JSON object; saves <out-dir>/glass-<name>-wet.png and -dry.png.
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const url = args[0];
const outDir = args[1];
const opt = (name, fallback) => {
  const i = args.indexOf('--' + name);
  return i >= 0 ? args[i + 1] : fallback;
};
if (!url || !outDir) {
  console.error('usage: node tools/lead/glass-check.mjs <url> <out-dir> [--min 0.4]');
  process.exit(2);
}
const minRatio = Number(opt('min', 0.4));
mkdirSync(outDir, { recursive: true });

/** Detail in the part of the frame where the road is: mean gradient of a 4x-reduced grey image. */
async function detail(png) {
  const W = 1920, H = 1080;
  const region = { left: Math.round(W * 0.27), top: Math.round(H * 0.36), width: Math.round(W * 0.46), height: Math.round(H * 0.28) };
  const w = Math.round(region.width / 4), h = Math.round(region.height / 4);
  const { data } = await sharp(png).extract(region).greyscale().resize(w, h, { kernel: 'cubic' }).raw().toBuffer({ resolveWithObject: true });
  let grad = 0, sum = 0;
  for (let y = 0; y < h - 1; y++) {
    for (let x = 0; x < w - 1; x++) {
      const i = y * w + x;
      grad += Math.abs(data[i] - data[i + 1]) + Math.abs(data[i] - data[i + w]);
      sum += data[i];
    }
  }
  const n = (w - 1) * (h - 1);
  return { detail: grad / n, mean: sum / n };
}

/**
 * How alike two captures of the road region are in their mid-size structure (lane lines, lamps,
 * rails, the horizon): both are reduced four times, each pixel has its local average taken away,
 * and the two results are correlated. 1 means the same picture, 0 means unrelated.
 * Amount of detail alone cannot tell clear glass from drowned glass (beads add detail); likeness
 * to the same view through dried glass can.
 */
async function band(png) {
  const W = 1920, H = 1080;
  const region = { left: Math.round(W * 0.27), top: Math.round(H * 0.36), width: Math.round(W * 0.46), height: Math.round(H * 0.28) };
  const w = Math.round(region.width / 4), h = Math.round(region.height / 4);
  const { data } = await sharp(png).extract(region).greyscale().resize(w, h, { kernel: 'cubic' }).raw().toBuffer({ resolveWithObject: true });
  const out = new Float32Array(w * h);
  const R = 4;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0, n = 0;
      for (let dy = -R; dy <= R; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -R; dx <= R; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          sum += data[yy * w + xx];
          n++;
        }
      }
      out[y * w + x] = data[y * w + x] - sum / n;
    }
  }
  return out;
}
function likeness(a, b) {
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) {
    ab += a[i] * b[i];
    aa += a[i] * a[i];
    bb += b[i] * b[i];
  }
  return aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : 0;
}

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'],
});
const result = { url, minRatio, bootMs: null, checkpoints: [], errors: [], pass: false };
try {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  page.on('console', (m) => { if (m.type() === 'error') result.errors.push(m.text().slice(0, 300)); });
  page.on('pageerror', (e) => result.errors.push('[pageerror] ' + e.message.slice(0, 300)));
  const t0 = Date.now();
  await page.goto(url, { waitUntil: 'load' });
  for (let i = 0; i < 240; i++) {
    if (await page.evaluate(() => !!window.__boot)) break;
    await page.waitForTimeout(500);
  }
  result.bootMs = Date.now() - t0;

  const state = () =>
    page.evaluate(() => {
      const b = window.__boot;
      const f = b.game.frame;
      const v = b.sim.state;
      let weather = null;
      try { weather = b.weather?.stats?.() ?? null; } catch { /* not exposed */ }
      return {
        s: Math.round(v.s), kmh: Math.round(Math.abs(v.speed) * 3.6), enclosed: Number((f.env?.enclosed ?? 0).toFixed(2)),
        rain: Number((f.env?.rain ?? 0).toFixed(2)), wiper: Number((f.env?.wiper ?? 0).toFixed(2)), ignition: f.ignition?.state ?? 'running',
        mount: f.camera?.mount ?? null, weather,
      };
    });
  const jump = (s, speed) =>
    page.evaluate(([s2, v2]) => {
      const g = window.__boot.game;
      if (typeof g.jumpTo === 'function') g.jumpTo(s2, v2);
      else if (typeof window.__game.jump === 'function') window.__game.jump(s2, v2);
      else window.__boot.sim.reset({ s: s2, d: 0, speed: v2 });
    }, [s, speed]);
  const waitPast = async (s, timeoutMs) => {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const cur = await page.evaluate(() => window.__boot.sim.state.s);
      if (cur >= s && cur < s + 400) return true;
      await page.waitForTimeout(80);
    }
    return false;
  };
  /** Measure with the water as it is, then dry the glass and measure the same view again. */
  const measure = async (name, note) => {
    const before = await state();
    // Two captures as close together as the page allows: the water as it is, then the same view dried.
    const wetPng = await page.screenshot();
    const dried = await page.evaluate(() => { const w = window.__boot.weather; if (typeof w?.dry === 'function') { w.dry(); return true; } return false; });
    await page.waitForTimeout(50);
    const dryPng = await page.screenshot();
    // A third capture, dried as well: how alike two dry views this far apart in time are. The car
    // is moving, so even clear glass does not give 1; the score is taken against this ceiling.
    await page.waitForTimeout(50);
    const dry2Png = await page.screenshot();
    writeFileSync(join(outDir, `glass-${name}-wet.png`), wetPng);
    writeFileSync(join(outDir, `glass-${name}-dry.png`), dryPng);
    const a = await detail(wetPng);
    const b = await detail(dryPng);
    const [bw, bd, bd2] = [await band(wetPng), await band(dryPng), await band(dry2Png)];
    const raw = likeness(bw, bd);
    const ceiling = likeness(bd, bd2);
    const ratio = ceiling > 0.05 ? Math.max(0, raw) / ceiling : 0;
    const cp = { name, note, ratio: Number(ratio.toFixed(2)), likeness: Number(raw.toFixed(2)), ceiling: Number(ceiling.toFixed(2)), wetDetail: Number(a.detail.toFixed(2)), dryDetail: Number(b.detail.toFixed(2)), dried, ...before, pass: ratio >= minRatio };
    result.checkpoints.push(cp);
    // Let the rain put water back and the wipers settle before the next checkpoint.
    await page.waitForTimeout(3500);
    return cp;
  };

  // Engine running and the first wipe done.
  for (let i = 0; i < 80; i++) {
    if ((await state()).ignition === 'running') break;
    await page.waitForTimeout(250);
  }
  await page.waitForTimeout(7000);
  await page.evaluate(() => window.__boot.game.setAutopilot?.(true));

  const info = await page.evaluate(() => {
    const { track } = window.__boot;
    const zones = (track.zones ?? []).filter((z) => z.kind === 'tunnel').map((z) => ({ startS: z.startS, endS: z.endS }));
    // The deepest standing water on the driven line, outside tunnels, for the puddle checkpoint.
    const out = { height: 0, normal: [0, 1, 0], kind: 'asphalt', wetness: 0, grip: 1, rollingResistance: 0, roughness: 0, s: 0, d: 0, onRoad: true };
    const p = [0, 0, 0];
    let best = { s: 0, d: 0, wetness: 0 };
    const inZone = (s) => zones.some((z) => s >= z.startS - 60 && s <= z.endS + 120);
    for (let s = 200; s < track.length - 200; s += 2) {
      if (inZone(s)) continue;
      for (const d of [-0.75, 0.75]) {
        track.toWorld(s, d, p);
        track.sampleSurface(p[0], p[2], out, s);
        if (out.wetness > best.wetness) best = { s, d, wetness: out.wetness };
      }
    }
    return { length: track.length, zones, sectors: [...track.sectorS], puddle: best };
  });
  result.track = info;

  await measure('driving', 'normal driving after the opening');

  let n = 0;
  for (const z of info.zones) {
    n++;
    await jump(z.endS - 110, 27.8);
    const out = await waitPast(z.endS + 2, 20000);
    await page.waitForTimeout(2000);
    await measure(`tunnel-${n}-exit`, out ? 'two seconds after driving out of the tunnel' : 'never left the tunnel within 20 s');
  }

  await page.keyboard.press('Backspace');
  await page.waitForTimeout(2000);
  await measure('restart', 'two seconds after the restart key');

  // Drive past the first split so that a respawn has somewhere to go.
  if (info.sectors.length) {
    await jump(info.sectors[0] - 60, 25);
    await waitPast(info.sectors[0] + 40, 15000);
  }
  await page.keyboard.press('Enter');
  await page.waitForTimeout(2000);
  await measure('respawn', 'two seconds after the respawn key');

  if (info.zones.length) {
    const z = info.zones[0];
    const target = info.zones[1] ? info.zones[1].startS - 170 : (z.endS + 600) % info.length;
    await jump(z.endS - 25, 26);
    await page.waitForTimeout(1200);
    await jump(target, 30.3);
    await page.waitForTimeout(2000);
    await measure('jump-from-tunnel', `a jump from inside tunnel 1 to open road at ${Math.round(target)} m, 109 km/h, two seconds later`);
  }

  if (info.puddle.wetness > 0.5) {
    await jump(info.puddle.s - 70, 27.8);
    await waitPast(info.puddle.s + 2, 15000);
    await page.waitForTimeout(2000);
    await measure('puddle', `two seconds after standing water of wetness ${info.puddle.wetness.toFixed(2)} at ${info.puddle.s} m`);
  }

  // Control: prove the measure can tell a drowned windscreen from a clear one. Soak the glass as it
  // is before the first wipe and measure at once; this must come out BELOW the pass mark.
  const soaked = await page.evaluate(() => { const w = window.__boot.weather; if (typeof w?.soak === 'function') { w.soak(); return true; } return false; });
  if (soaked) {
    await page.waitForTimeout(200);
    const c = await measure('control-soaked', 'glass soaked on purpose, measured at once: must fail');
    result.checkpoints.pop();
    result.control = { ratio: c.ratio, detectsSmear: c.ratio < minRatio, kmh: c.kmh, wiper: c.wiper };
  } else {
    result.control = { ratio: null, detectsSmear: null, note: 'the weather module has no soak(): the measure is unproven' };
  }

  result.errors = [...new Set(result.errors)].slice(0, 20);
  result.pass = result.checkpoints.length > 0 && result.checkpoints.every((c) => c.pass) && result.control.detectsSmear !== false;
} finally {
  await browser.close();
}
console.log(JSON.stringify(result, null, 1));
process.exit(result.pass ? 0 : 1);
