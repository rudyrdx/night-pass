import { expect, it } from 'vitest';
import { toggle } from './dom';

it('an element is shown and hidden as asked, and only touched when that changes', () => {
  const heard: boolean[] = [];
  const show = toggle({ set hidden(now: boolean) { heard.push(now); } } as HTMLElement);
  for (const shown of [false, false, true, true, true, false, true]) show(shown);
  expect(heard).toEqual([true, false, true, false]);
});
