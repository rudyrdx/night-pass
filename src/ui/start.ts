import { CharLine } from './chargen';
import { controlLines, type Hints } from './controls';
import { button, chars, el } from './dom';

/**
 * Standby: the title, one line saying what to press, and the driving keys, in
 * the camera's own lettering. All of it stands in the bottom left corner,
 * over the dark of the door: the lamps, the road and the dials stay clear.
 */
export function createStart(
  hints: Hints,
  start: () => void,
  mapName = '',
  /** Watch the car drive itself instead. Offered in the other corner, out of the way. */
  watch?: () => void,
): { element: HTMLElement; /** Again: other keys, other letters on them, or a controller. */ refresh(): void } {
  const title = new CharLine(3);
  title.set('Night Pass');
  const press = new CharLine();
  const keys = el('div', 'np-startkeys');
  const refresh = () => {
    press.set('Press ', [hints.pad ? 'any button' : 'any key', 'amber'], ' to drive');
    keys.replaceChildren(...controlLines(hints.driving()));
  };
  refresh();
  const element = el(
    'section',
    'np-start',
    el(
      'div',
      'np-corner',
      el('h1', '', title.element),
      ...(mapName ? [chars([mapName, 'dim'])] : []),
      press.element,
      keys,
    ),
  );
  element.addEventListener('pointerdown', start);
  if (watch) {
    const demo = button('Watch demo', watch, chars(['> Watch demo', 'dim']));
    demo.className = 'np-watch';
    demo.addEventListener('pointerdown', (e) => e.stopPropagation()); // Everywhere else a click starts the game.
    element.append(demo);
  }
  return { element, refresh };
}
