/**
 * The first script of the page. Decides what to show before anything heavy is loaded:
 *
 *   a computer                 the game
 *   a phone or a tablet        a choice of maps; choosing one starts the demo of it, full screen
 *   no WebGPU                  a message
 *
 * The demo is a film (./video). It needs no WebGPU and nothing of the game. When it cannot be shown, the game
 * drives itself instead, as with ?demo=live.
 *
 * ?play=1 gives the game itself, on any device. ?demo=1 the film of the map in ?map= (or the usual one), ?video=hq
 * or ?video=light a certain version of it. ?demo=live the live demo. ?preview=1 the choice of maps, on any device.
 */
import { DEFAULT_MAP, MAP_IDS } from '../core/project';
import { asked, choicesAddress, CHOSEN, handheld, onScreenLeft, takeScreen } from './device';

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

/** Changes one parameter of the address; null takes it away. */
function readdress(name: string, value: string | null): void {
  const address = new URL(location.href);
  if (value === null) address.searchParams.delete(name);
  else address.searchParams.set(name, value);
  history.replaceState(history.state, '', address);
}

type Films = typeof import('./video');
const films = (): Promise<Films> => import('./video').then(async (v) => (await v.versionReady, v));

/** Shows the film of a map. Called without waiting for anything, so that it still counts as part of the tap. */
function show({ playFilm }: Films, map: string, tapped: boolean): void {
  if (line) line.hidden = true;
  const choices = choicesAddress();
  const onKey = (e: KeyboardEvent): void => film.key(e);
  const film = playFilm(map, {
    tapped,
    ...(choices ? { back: 'Maps' } : {}),
    onEnd(how) {
      window.removeEventListener('keydown', onKey, { capture: true });
      if (how !== 'failed') {
        if (choices) return location.replace(choices);
        readdress('demo', null);
      } else readdress('demo', 'live');
      if (line) line.hidden = false;
      void canDraw().then((yes) => (yes ? play() : page().then((p) => p.showCannotRun())));
    },
  });
  window.addEventListener('keydown', onKey, { capture: true });
  // A film opened by its address takes a phone's whole screen with the first tap, which also brings the sound.
  if (handheld && !tapped) film.video.parentElement!.addEventListener('pointerup', () => void takeScreen());
}

/** The map of the address or the one played last, like the game itself. */
function chosenMap(): string {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem('np.map');
  } catch {
    /* blocked */
  }
  const wanted = (new URLSearchParams(location.search).get('map') ?? saved ?? '').toLowerCase();
  return (MAP_IDS as readonly string[]).includes(wanted) ? wanted : DEFAULT_MAP;
}

async function choose(): Promise<void> {
  if (line) line.hidden = true;
  const [{ showChoices }, video] = await Promise.all([page(), films()]);
  showChoices((map) => {
    if (handheld) void takeScreen();
    const address = new URL(location.href);
    address.searchParams.delete('preview');
    address.searchParams.set('demo', '1');
    address.searchParams.set('map', map);
    history.pushState(CHOSEN, '', address);
    window.addEventListener('popstate', () => location.reload());
    show(video, map, true);
  });
}

if (handheld) {
  document.documentElement.classList.add('handheld');
  // Leaving the full screen is how one leaves the demo.
  onScreenLeft(() => location.replace(import.meta.env.BASE_URL));
}
const { searchParams } = new URL(location.href);
if (asked('play')) play();
else if (asked('demo') && searchParams.get('demo') !== 'live') void films().then((video) => show(video, chosenMap(), false));
else if (asked('preview') || (handheld && !asked('demo'))) void choose();
else if (!navigator.gpu) {
  if (line) line.hidden = true;
  void page().then((p) => p.showCannotRun());
} else play();
