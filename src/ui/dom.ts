/** Small helpers for building elements. */
import { CharLine, type Run } from './chargen';

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (children.length) e.append(...children);
  return e;
}

/** A button. `label` is what a screen reader says; the visible text is camera text. */
export function button(label: string, onClick: () => void, ...children: Node[]): HTMLButtonElement {
  const b = el('button', '', ...children);
  b.type = 'button';
  b.setAttribute('aria-label', label);
  b.addEventListener('click', onClick);
  return b;
}

/** A line of camera text that does not change. */
export function chars(...runs: Run[]): HTMLCanvasElement {
  const line = new CharLine();
  line.set(...runs);
  return line.element;
}
