/**
 * Two plain pages in the camera's own lettering, for devices that do not start with the game itself: the choice of
 * a map for the demo, and the message that the game cannot run here. Loads nothing of the game but the letters.
 */
import './page.css';
import { FEEDBACK_URL, MAP_IDS, SOURCE_URL } from '../core/project';
import { CharLine } from '../ui/chargen';
import { button, chars, el } from '../ui/dom';
import { handheld } from './device';

const CHOICES: Record<string, string> = { mountain: 'Night mountain', city: 'Night city' };

function link(text: string, address: string, newTab = true): HTMLAnchorElement {
  const a = el('a', '', text);
  a.href = address;
  if (newTab) {
    a.target = '_blank';
    a.rel = 'noopener';
  }
  return a;
}

/** The whole screen. A second call replaces the first. */
function show(...content: Node[]): HTMLElement {
  document.querySelector('.pv')?.remove();
  document.getElementById('boot-line')?.setAttribute('hidden', '');
  const title = new CharLine(3);
  title.set('Night Pass');
  const page = el('main', 'pv', el('h1', '', title.element), ...content);
  document.body.append(page);
  return page;
}

/** `pick` runs inside the tap: only there may a page take the full screen. */
export function showChoices(pick: (map: string) => void): void {
  const choices = MAP_IDS.map((id) => {
    const name = CHOICES[id] ?? id;
    return button(name, () => {
      page.remove();
      pick(id);
    }, chars(['> ', 'dim'], name));
  });
  const page = show(
    el('p', '', 'A wet road at night. Pick one and the car drives itself, live in this browser. To drive it yourself, open this page on a computer.'),
    el('nav', '', ...choices),
    el(
      'footer',
      '',
      link('Source', SOURCE_URL),
      link('Feedback', FEEDBACK_URL),
      link('Credits', `${import.meta.env.BASE_URL}CREDITS.txt`),
      ...(handheld ? [link('Drive with a controller', '?play=1', false)] : []),
    ),
  );
}

const NOT_HERE = 'This device cannot run the game. It needs a computer with a graphics card and a current Chrome or Edge.';
export const NOT_LOADED = 'The game did not load. Check the connection and open the page again.';

/** `detail`: what went wrong, for a report. */
export function showCannotRun(detail = '', text = NOT_HERE): void {
  show(
    el('p', '', text),
    ...(detail ? [el('p', 'pv-detail', detail.slice(0, 160))] : []),
    el('footer', '', link(SOURCE_URL.replace(/^https:\/\//, ''), SOURCE_URL)),
  );
}
