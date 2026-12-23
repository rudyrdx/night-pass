/**
 * Plain pages in the camera's own lettering: the choice of a map for the demo, on devices that do not start with
 * the game itself, and the messages that the game cannot run here or did not load. Loads nothing of the game but
 * the letters.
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
    el('p', '', 'A wet road at night. Pick one and watch the car go round, sideways. To drive it yourself, open this page on a computer.'),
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
const NOT_LOADED = 'The game did not finish loading. Most often that is the connection. The files that arrived are kept, so another try is quicker.';

const reason = (detail: string): Node[] => (detail ? [el('p', 'pv-detail', detail.slice(0, 160))] : []);

/** `detail`: what went wrong, for a report. */
export function showCannotRun(detail = ''): void {
  show(el('p', '', NOT_HERE), ...reason(detail), el('footer', '', link(SOURCE_URL.replace(/^https:\/\//, ''), SOURCE_URL)));
}

/** Part of the game did not arrive. Only the player starts it again: by itself it could go round for ever. */
export function showNotLoaded(detail: string): void {
  const again = button('Try again', () => location.reload(), chars(['> ', 'dim'], 'Try again'));
  show(el('p', '', NOT_LOADED), el('nav', '', again), ...reason(detail));
  again.focus();
}
