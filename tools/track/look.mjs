// Contact sheet of the raw track geometry from the preview page.
//   node tools/track/look.mjs <base url> <out.jpg> <query> [<query> ...]
import { chromium } from 'playwright-core';
import sharp from 'sharp';

const [base, out, ...views] = process.argv.slice(2);
const W = 1000;
const H = 562;
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
try {
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  page.on('pageerror', (e) => console.log('[pageerror]', e.message));
  await page.goto(`${base}/tools/track/preview.html?top=1`, { timeout: 90000 });
  await page.waitForFunction(() => window.__view, null, { timeout: 90000 });
  const shots = [];
  for (const v of views) {
    await page.evaluate((q) => new Promise((r) => (window.__view(q), requestAnimationFrame(() => requestAnimationFrame(r)))), v);
    await page.waitForTimeout(250);
    shots.push(await page.screenshot());
  }
  const cols = views.length > 1 ? 2 : 1;
  const rows = Math.ceil(views.length / cols);
  await sharp({ create: { width: W * cols, height: H * rows, channels: 3, background: '#000' } })
    .composite(shots.map((input, i) => ({ input, left: (i % cols) * W, top: Math.floor(i / cols) * H })))
    .jpeg({ quality: 84 })
    .toFile(out);
  console.log(JSON.stringify(await page.evaluate(() => window.__info)));
} finally {
  await browser.close();
}
