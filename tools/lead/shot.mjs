// Screenshot a page in the real, installed Chrome on this machine (real GPU).
//
//   node tools/lead/shot.mjs <url> <out.png | -> [--wait 3000] [--w 1920] [--h 1080]
//                                              [--eval "js expression"] [--headed] [--keys "KeyW,ArrowLeft"]
//
//   node tools/lead/shot.mjs gpu-check -        prints what GPU Chrome gets, no page needed
//
// Prints JSON: { gpu, eval, logs }. `logs` holds console errors, warnings and page errors.
// Chrome is closed before the script exits. The profile is a throwaway.
import { launchChrome } from '../harness/lib/browser.mjs';

const args = process.argv.slice(2);
const url = args[0];
const out = args[1];
const opt = (name, fallback) => {
  const i = args.indexOf('--' + name);
  return i >= 0 ? args[i + 1] : fallback;
};
const flag = (name) => args.includes('--' + name);
if (!url || !out) {
  console.error('usage: node tools/lead/shot.mjs <url|gpu-check> <out.png|-> [--wait ms] [--w px] [--h px] [--eval js] [--keys a,b] [--headed]');
  process.exit(2);
}

const width = Number(opt('w', 1920));
const height = Number(opt('h', 1080));
const wait = Number(opt('wait', 3000));

// Same launcher as the harness: its own Chrome process with a throwaway
// profile, no experimental flags (a player's Chrome has none), and a close
// that ends the process at once instead of waiting up to a minute for a
// graceful shutdown on a busy machine.
const { browser, close } = await launchChrome({
  headless: !flag('headed'),
  args: ['--autoplay-policy=no-user-gesture-required'],
});
try {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  const logs = [];
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') logs.push(`[${m.type()}] ${m.text()}`);
  });
  page.on('pageerror', (e) => logs.push('[pageerror] ' + e.message));

  if (url === 'gpu-check') {
    await page.route('https://np.test/**', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>gpu</title>' }));
    await page.goto('https://np.test/');
  } else {
    await page.goto(url, { waitUntil: 'load' });
  }

  const keys = opt('keys', '');
  if (keys) for (const k of keys.split(',')) await page.keyboard.down(k.trim());
  await page.waitForTimeout(wait);

  const gpu = await page.evaluate(async () => {
    const r = {};
    try {
      const gl = document.createElement('canvas').getContext('webgl2');
      const ext = gl && gl.getExtension('WEBGL_debug_renderer_info');
      r.webgl2 = gl ? (ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'yes') : null;
    } catch (e) { r.webgl2 = 'error: ' + e; }
    try {
      if (!navigator.gpu) r.webgpu = 'navigator.gpu missing';
      else {
        const a = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
        r.webgpu = a ? { vendor: a.info?.vendor, architecture: a.info?.architecture, device: a.info?.device, description: a.info?.description, fallback: a.info?.isFallbackAdapter ?? a.isFallbackAdapter, features: [...a.features].sort(), maxTextureDimension2D: a.limits.maxTextureDimension2D } : 'no adapter';
      }
    } catch (e) { r.webgpu = 'error: ' + e; }
    return r;
  });

  let evalResult;
  const expr = opt('eval', '');
  if (expr) {
    try { evalResult = await page.evaluate(expr); } catch (e) { evalResult = 'eval error: ' + e.message; }
  }
  if (keys) for (const k of keys.split(',')) await page.keyboard.up(k.trim());
  if (out !== '-') await page.screenshot({ path: out });
  // The page may hand back something that cannot be serialised (a scene graph, for example).
  let printable;
  try {
    printable = JSON.stringify({ gpu, eval: evalResult, logs: logs.slice(0, 60) }, null, 1);
  } catch (e) {
    printable = JSON.stringify({ gpu, eval: 'not serialisable: ' + e.message, logs: logs.slice(0, 60) }, null, 1);
  }
  console.log(printable);
} finally {
  await close();
}
