// The practice yard with real keys and a made-up controller, in one headless Chrome: mark, return, stations, pause
// screen. Prints one line per check; exit code 1 if one fails.
//   node tools/track-yard/keys.mjs <url of the game without ?map>
import { launch, openPage, sleep, waitBoot } from '../qa/lib.mjs';

const base = process.argv[2];
if (!base) {
  console.error('usage: node tools/track-yard/keys.mjs <url>');
  process.exit(2);
}
const { browser, context } = await launch();
let bad = 0;
const check = (ok, what, more = '') => {
  if (!ok) bad++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${more === '' ? '' : `  (${more})`}`);
};
try {
  const address = (q) => `${base}${base.includes('?') ? '&' : '?'}${q}`;
  // A controller that can be pressed from here.
  await context.addInitScript(() => {
    const buttons = Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 }));
    const pad = { id: 'Xbox 360 Controller (XInput STANDARD GAMEPAD)', index: 0, connected: true, mapping: 'standard', axes: [0, 0, 0, 0], buttons, timestamp: 1, vibrationActuator: null };
    window.__pad = { on: false, press: (i, v) => { Object.assign(buttons[i], { pressed: v > 0, touched: v > 0, value: v }); pad.timestamp++; } };
    navigator.getGamepads = () => (window.__pad.on ? [pad] : []);
  });
  const { page, log } = await openPage(context, address('map=yard'));
  await waitBoot(page);
  const look = () => page.evaluate(() => {
    const { game, sim } = window.__boot;
    const [x, , z] = sim.state.position;
    return { x, z, kmh: Math.hypot(sim.state.velocity[0], sim.state.velocity[2]) * 3.6, mark: game.practice?.now.mark, clip: game.lap.clip, paused: game.paused, lap: game.lap.phase,
      text: [...document.querySelectorAll('.np-osd .np-chars')].filter((c) => c.offsetParent).map((c) => c.dataset.text) };
  });
  const near = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
  const { keyboard } = page;
  check(await page.evaluate(() => !document.querySelector('.np-watch')), 'no demo is offered');
  await keyboard.down('KeyW');
  await sleep(6000);
  let at = await look();
  check(at.kmh > 30, 'W starts the engine and drives off', `${at.kmh.toFixed(0)} km/h`);
  await keyboard.press('Enter');
  await sleep(100);
  const { mark } = await look();
  check(!!mark && mark.speed * 3.6 > 30, 'Enter marks the place', `${(mark?.speed * 3.6).toFixed(0)} km/h`);
  check((await look()).text.some((t) => /^MARK/.test(t)), 'and says so');
  let worst = 0;
  for (let i = 0; i < 5; i++) {
    await sleep(700 + i * 300);
    // From the key press to the first frame drawn with the car back at the mark.
    const ms = await page.evaluate((m) => new Promise((done) => {
      const t = performance.now();
      const off = window.__boot.game.onFrame(() => {
        const [x, , z] = window.__boot.sim.state.position;
        if (Math.hypot(x - m.x, z - m.z) > 3) return;
        off();
        done(performance.now() - t);
      });
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Backspace', key: 'Backspace', bubbles: true, cancelable: true }));
      window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Backspace', key: 'Backspace', bubbles: true }));
    }), mark);
    worst = Math.max(worst, ms);
  }
  at = await look();
  check(near(at, mark) < 8 && Math.abs(at.kmh / 3.6 - mark.speed) < 3, 'Backspace goes back there, five times running', `slowest ${worst.toFixed(0)} ms to the frame`);
  check(!at.paused && at.lap === 'waiting', 'without a pause and without a lap clock');
  await keyboard.up('KeyW');
  await keyboard.press('Enter');
  await keyboard.press('Enter');
  await sleep(100);
  check((await look()).mark === null, 'Enter twice forgets the mark');
  await sleep(1600);
  const seen = [];
  for (let i = 0; i < 6; i++) {
    await keyboard.press('Backspace');
    await sleep(250);
    seen.push((await look()).text[2] ?? '');
  }
  check(new Set(seen).size === 5 && seen[0] === seen[5], 'Backspace again and again goes round the five stations', seen.join(', '));

  await page.evaluate(() => { window.__pad.on = true; window.dispatchEvent(Object.assign(new Event('gamepadconnected'), { gamepad: navigator.getGamepads()[0] })); });
  const button = async (i) => {
    await page.evaluate((b) => window.__pad.press(b, 1), i);
    await sleep(120);
    await page.evaluate((b) => window.__pad.press(b, 0), i);
    await sleep(120);
  };
  await button(3);
  const padMark = (await look()).mark;
  check(!!padMark, 'the Y button marks');
  await page.evaluate(() => window.__pad.press(7, 1));
  await sleep(2500);
  await page.evaluate(() => window.__pad.press(7, 0));
  const gone = near(await look(), padMark);
  await button(8);
  check(gone > 10 && near(await look(), padMark) < 6, 'the Back button goes back', `from ${gone.toFixed(0)} m away`);

  await keyboard.press('Escape');
  await sleep(500);
  const pause = await page.evaluate(() => [...document.querySelectorAll('.np-pause .np-chars')].filter((c) => c.offsetParent).map((c) => c.dataset.text));
  check(pause.includes('BEST THROUGH THE BENDS'), 'the pause screen has the bends');
  check(!pause.some((t) => /BRONZE|SILVER|GOLD|BEST LAP|WATCH DEMO|GHOST/.test(t)), 'and no laps, medals, ghost or demo');
  check(pause.some((t) => /MARK THIS PLACE/.test(t)) && pause.some((t) => /BACK TO THE MARK/.test(t)), 'the two keys are listed by what they do here');
  check(log.errors.length === 0, 'no console errors', log.errors.slice(0, 3).join(' | '));

  // From the setting on another map.
  const other = await openPage(context, address('map=city'));
  await waitBoot(other.page);
  const name = await other.page.evaluate(async () => {
    window.__boot.game.start();
    window.__boot.game.pause();
    await new Promise((r) => setTimeout(r, 400));
    return document.querySelector('button[aria-label^="Map:"]').getAttribute('aria-label');
  });
  check(name === 'Map: Glass District', 'the city calls itself what it did', name);
  await Promise.all([other.page.waitForNavigation({ timeout: 60000 }), other.page.evaluate(() => document.querySelector('button[aria-label^="Map:"]').click())]).catch((e) => check(false, 'choosing the next map loads the page again', e.message));
  await sleep(500);
  await waitBoot(other.page);
  check((await other.page.evaluate(() => window.__boot?.map)) === 'yard', 'the entry after the city is the yard');
  check(other.log.errors.length === 0, 'no console errors there either', other.log.errors.slice(0, 3).join(' | '));
} finally {
  await browser.close();
}
process.exitCode = bad ? 1 : 0;
