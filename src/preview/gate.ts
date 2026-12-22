/**
 * The first script of the page. Decides what to show before anything heavy is loaded:
 *
 *   a computer                 the game
 *   a phone or a tablet        a choice of maps; choosing one starts the demo of it, full screen
 *   no WebGPU                  a message
 *
 * ?play=1 gives the game itself, on any device. ?demo=1 the demo of the map in ?map= (or the usual one).
 * ?preview=1 the choice of maps, on any device.
 */
import { asked, CHOSEN, handheld, onScreenLeft, takeScreen } from './device';

/** No news from the boot for this long means that there will be none, ms. */
const SILENCE = 150_000;

const page = () => import('./page');
const line = document.getElementById('boot-line');

/** Whether there is a graphics card to draw with. A browser may know WebGPU and still have none. */
async function canDraw(): Promise<boolean> {
  try {
    return !!(await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' }));
  } catch {
    return false;
  }
}

function play(): void {
  const state = window as Window & { __game?: unknown; __bootStage?: string };
  let last: string | undefined;
  let since = performance.now();
  const watch = window.setInterval(() => {
    if (state.__game) return window.clearInterval(watch);
    if (state.__bootStage !== last || document.hidden) {
      last = state.__bootStage;
      since = performance.now();
    } else if (performance.now() - since > SILENCE) {
      window.clearInterval(watch);
      void page().then((p) => p.showCannotRun(`No answer at: ${last ?? 'loading'}`));
    }
  }, 2000);
  import('../main').catch((e: unknown) => {
    window.clearInterval(watch);
    console.error('[boot] the game could not be loaded', e);
    void page().then((p) => p.showCannotRun(String(e), p.NOT_LOADED));
  });
}

async function choose(): Promise<void> {
  if (line) line.hidden = true;
  const { showChoices, showCannotRun } = await page();
  if (!(await canDraw())) return showCannotRun();
  showChoices((map) => {
    if (handheld) void takeScreen();
    const address = new URL(location.href);
    address.searchParams.delete('preview');
    address.searchParams.set('demo', '1');
    address.searchParams.set('map', map);
    history.pushState(CHOSEN, '', address);
    window.addEventListener('popstate', () => location.reload());
    if (line) line.hidden = false;
    play();
  });
}

if (handheld) {
  document.documentElement.classList.add('handheld');
  // Leaving the full screen is how one leaves the demo.
  onScreenLeft(() => location.replace(import.meta.env.BASE_URL));
}
if (asked('play')) play();
else if (asked('preview') || (handheld && !asked('demo'))) void choose();
else if (!navigator.gpu) {
  if (line) line.hidden = true;
  void page().then((p) => p.showCannotRun());
} else play();
