// Contact sheet of the raw city geometry from the preview page, with one Chrome that is closed at the end.
//   node tools/track-city/look.mjs <base url> <out.jpg> <query> [<query> ...]
import { chromium } from 'playwright-core';
import sharp from 'sharp';

const [base, out, ...views] = process.argv.slice(2);
const W = 900;
const H = 506;
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
try {
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  page.on('pageerror', (e) => console.log('[pageerror]', e.message));
  await page.goto(`${base}/tools/track-city/preview.html`, { timeout: 90000 });
  await page.waitForFunction(() => window.__view, null, { timeout: 90000 });
  const shots = [];
  for (const v of views) {
    await page.evaluate((q) => new Promise((r) => (window.__view(q), requestAnimationFrame(() => requestAnimationFrame(r)))), v);
    await page.waitForTimeout(200);
    const label = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="24"><text x="8" y="18" font-family="Arial" font-size="16" fill="#fff" stroke="#000" stroke-width="3" paint-order="stroke">${v.replace(/&/g, '  ')}</text></svg>`);
    shots.push(await sharp(await page.screenshot()).composite([{ input: label, left: 0, top: 0 }]).png().toBuffer());
  }
  const cols = views.length > 1 ? 2 : 1;
  await sharp({ create: { width: W * cols, height: H * Math.ceil(views.length / cols), channels: 3, background: '#000' } })
    .composite(shots.map((input, i) => ({ input, left: (i % cols) * W, top: Math.floor(i / cols) * H })))
    .jpeg({ quality: 84 })
    .toFile(out);
  console.log(JSON.stringify(await page.evaluate(() => window.__info)));
} finally {
  await browser.close();
}
