// Reference-footage grabber for the realism study (thinker T9).
//
//   node tools/realism/grab.mjs search "<query>"
//       prints the first results: id, length, channel, title
//   node tools/realism/grab.mjs frames <videoId> <label> <t1,t2,...>
//       saves one PNG per timestamp (seconds) at the video's own resolution
//
// Frames are private study reference. They are written OUTSIDE the repository,
// under the user profile, and must never be copied into the repository or the game.
// Uses its own Chrome with a throwaway profile (the harness launcher).
import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { launchChrome } from '../harness/lib/browser.mjs';

const OUT = join(process.env.USERPROFILE, '.claude', 'projects', 'A--browser-game', 'reference', 'real-footage');
mkdirSync(OUT, { recursive: true });

const [mode, a, b, c] = process.argv.slice(2);
if (!mode) {
  console.error('usage: grab.mjs search "<query>" | frames <videoId> <label> <t1,t2,...>');
  process.exit(2);
}

const { browser, close } = await launchChrome({ headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
// Never leave a Chrome behind: give up on a stuck page after a fixed time.
setTimeout(async () => { console.log('gave up: time limit'); await close(); process.exit(3); }, Number(process.env.GRAB_LIMIT_MS ?? 240000));
try {
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 }, locale: 'en-US' });
  // Skips the cookie-consent interstitial where one is shown.
  await ctx.addCookies([{ name: 'SOCS', value: 'CAISNQgDEitib3FfaWRlbnRpdHlmcm9udGVuZHVpc2VydmVyXzIwMjMwODI5LjA3X3AxGgJlbiACGgYIgLC_pwY', domain: '.youtube.com', path: '/' }]);
  const page = await ctx.newPage();

  const passConsent = async () => {
    if (/consent\.(youtube|google)\.com/.test(page.url())) {
      const btn = page.locator('button:has-text("Reject all"), button:has-text("Accept all")').first();
      if (await btn.count()) { await btn.click(); await page.waitForLoadState('load'); }
    }
  };

  if (mode === 'search') {
    await page.goto('https://www.youtube.com/results?search_query=' + encodeURIComponent(a), { waitUntil: 'load' });
    await passConsent();
    await page.waitForTimeout(1500);
    const rows = await page.evaluate(() => {
      const out = [];
      const walk = (o) => {
        if (!o || typeof o !== 'object') return;
        if (o.videoRenderer && o.videoRenderer.videoId) {
          const v = o.videoRenderer;
          out.push({ id: v.videoId, len: v.lengthText?.simpleText ?? '?', ch: v.ownerText?.runs?.[0]?.text ?? '?', title: v.title?.runs?.[0]?.text ?? '?' });
        }
        for (const k in o) walk(o[k]);
      };
      walk(window.ytInitialData);
      return out.slice(0, 14);
    });
    if (!rows.length) console.log('no results parsed; url=' + page.url() + ' title=' + (await page.title()));
    for (const r of rows) console.log(`${r.id} | ${r.len.padStart(8)} | ${r.ch.slice(0, 26).padEnd(26)} | ${r.title.slice(0, 90)}`);
  } else if (mode === 'frames') {
    const id = a, label = b, times = c.split(',').map(Number);
    for (const t of times) {
      // A fresh page per frame, opened at the timestamp: seeking inside a loaded page proved unreliable.
      await page.goto(`https://www.youtube.com/watch?v=${id}&t=${Math.round(t)}s`, { waitUntil: 'load' });
      await passConsent();
      try { await page.waitForSelector('video', { timeout: 20000 }); } catch { console.log(`t=${t}: no video element`); continue; }
      const r = await page.evaluate(async (t) => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const player = document.getElementById('movie_player');
        const v = document.querySelector('video');
        const state = () => ({ ad: !!player?.classList.contains('ad-showing'), at: v.currentTime, w: v.videoWidth, ready: v.readyState, paused: v.paused });
        try { player?.setPlaybackQualityRange?.('hd1080', 'hd1080'); } catch {}
        try { v.muted = true; } catch {}
        v.play().catch(() => {});
        let ok = false;
        for (let i = 0; i < 80; i++) {
          if (player?.classList.contains('ad-showing')) {
            document.querySelector('.ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-skip-ad-button')?.click();
          } else if (v.videoWidth && v.readyState >= 2 && v.currentTime >= t - 1 && v.currentTime <= t + 60) { ok = true; break; }
          else if (v.paused) v.play().catch(() => {});
          await sleep(500);
        }
        if (!ok) return { err: 'not showing the video at this time', state: state() };
        await sleep(1800); // let the player reach the requested quality
        v.pause();
        await sleep(150);
        const c = document.createElement('canvas');
        c.width = v.videoWidth; c.height = v.videoHeight;
        c.getContext('2d').drawImage(v, 0, 0);
        let url;
        try { url = c.toDataURL('image/png'); } catch (e) { return { err: String(e), state: state() }; }
        return { url, w: c.width, h: c.height, at: v.currentTime, title: document.title,
                 author: document.querySelector('ytd-channel-name a, #owner #text a')?.textContent?.trim() ?? '' };
      }, t);
      if (r.err || !r.w) { console.log(`t=${t}: ${r.err ?? 'empty frame'} ${JSON.stringify(r.state ?? {})}`); continue; }
      const name = `${label}-${id}-${String(Math.round(t)).padStart(4, '0')}s.png`;
      writeFileSync(join(OUT, name), Buffer.from(r.url.split(',')[1], 'base64'));
      appendFileSync(join(OUT, 'SOURCES.md'), `| ${name} | https://www.youtube.com/watch?v=${id}&t=${Math.round(r.at)}s | ${Math.round(r.at)} s | ${r.w}x${r.h} | ${r.author.replace(/\|/g, '/')} | ${r.title.replace(' - YouTube', '').replace(/\|/g, '/')} |\n`);
      console.log(`saved ${name} ${r.w}x${r.h} at ${r.at.toFixed(1)}s`);
    }
  }
} finally {
  await close();
}
// The connection to the killed browser can keep the event loop alive; leave explicitly.
process.exit(0);
