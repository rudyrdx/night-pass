// Drive demos/music.html in the installed Chrome: node tests/music/browser-check.mjs <base url> <screenshot.png>
import { chromium } from 'playwright-core';
const [base, shot] = process.argv.slice(2);
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
try {
  const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
  // Other people's edits must not reload the page in the middle of the check.
  await page.routeWebSocket(/.*/, () => {});
  const logs = [];
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && logs.push(`[${m.type()}] ${m.text()}`));
  page.on('pageerror', (e) => logs.push('[pageerror] ' + e.message));
  await page.goto(base + '/demos/music.html');
  await page.waitForFunction('window.music');
  const t0 = Date.now();
  await page.evaluate('music.ready');
  console.log('first track ready after ms', Date.now() - t0);
  const level = () => page.evaluate(() => { const b = new Float32Array(2048); scope.getFloatTimeDomainData(b); return +Math.sqrt(b.reduce((s, v) => s + v * v, 0) / b.length).toFixed(4); });
  const stats = () => page.evaluate(() => { const s = context.playbackStats ?? context.playoutStats; const o = {}; if (s) for (const k in s) if (typeof s[k] === 'number') o[k] = +s[k].toFixed(4); return { ...o, state: context.state, t: +context.currentTime.toFixed(2), ...music.position, title: music.current.title }; });
  console.log('before play', await level());
  await page.click('#play');
  await page.waitForTimeout(20000);
  console.log('after 20 s', await level(), JSON.stringify(await stats()));
  if (shot) await page.screenshot({ path: shot });
  await page.click('#play'); await page.waitForTimeout(400);
  console.log('stopped', await level());
  await page.click('#play'); await page.waitForTimeout(800);
  console.log('resumed', await level(), JSON.stringify(await stats()));
  for (let i = 0; i < 4; i++) {
    await page.click('#next'); await page.waitForTimeout(5000);
    console.log('next', await level(), JSON.stringify(await page.evaluate('({ ...music.position, title: music.current.title, inTracks: music.tracks.includes(music.current) })')));
  }
  // The other tape, then its next track; both are written out on demand, so wait for the sound.
  const heard = () => page.waitForFunction(() => { const b = new Float32Array(2048); scope.getFloatTimeDomainData(b); return b.some((v) => Math.abs(v) > 0.01); }, null, { timeout: 60000 });
  for (const act of [() => page.selectOption('#tape', 'trance'), () => page.click('#next'), () => page.selectOption('#tape', 'synthwave')]) {
    await act(); await page.waitForTimeout(300);
    const t = Date.now(); await heard();
    console.log('tape', await page.evaluate('music.tape + " / " + music.current.title + " of " + music.tracks.length'), 'sounds after ms', Date.now() - t, JSON.stringify(await stats()));
  }
  await page.fill('#volume', '0'); await page.waitForTimeout(700);
  console.log('volume 0', await level());
  // The same processor inside an offline context: cost on this machine, next to a plain native yardstick.
  const cost = await page.evaluate(async () => {
    const { createMusic } = await import('/src/music/index.ts');
    const yard = async () => {
      const ac = new OfflineAudioContext(2, 48000 * 20, 48000);
      for (let i = 0; i < 20; i++) { const o = new OscillatorNode(ac, { type: 'sawtooth', frequency: 110 + i * 7 }); const f = new BiquadFilterNode(ac, { frequency: 1200 }); const g = new GainNode(ac, { gain: 0.03 }); o.connect(f).connect(g).connect(ac.destination); o.start(); }
      const t = performance.now(); await ac.startRendering(); return +((performance.now() - t) / 200).toFixed(2);
    };
    const ac = new OfflineAudioContext(2, 48000 * 120, 48000);
    const m = await createMusic({ context: ac });
    m.output.connect(ac.destination); await m.ready; m.play(); await new Promise((r) => setTimeout(r, 200));
    const y1 = await yard(); const t = performance.now(); const buf = await ac.startRendering(); const ms = performance.now() - t; const y2 = await yard();
    const d = buf.getChannelData(0); let pk = 0, sq = 0; for (const v of d) { pk = Math.max(pk, Math.abs(v)); sq += v * v; }
    return { musicPctOfOneCore: +(ms / 1200).toFixed(2), yardstick20OscPct: [y1, y2], peak: +pk.toFixed(4), rms: +Math.sqrt(sq / d.length).toFixed(4) };
  });
  console.log('offline', JSON.stringify(cost));
  console.log('logs', JSON.stringify(logs));
} finally { await browser.close(); }
