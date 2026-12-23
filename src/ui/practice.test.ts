import { describe, expect, it } from 'vitest';
import type { BendResult, SlideResult } from '../game/api';
import { ACTION_LABELS, DEFAULT_BINDINGS, padRows } from '../input';
import { printable } from './chargen';
import { allControls, drivingControls, padControls, PRACTICE_NAMES } from './controls';
import { bendText, liveText, slideText } from './practice';

const slide: SlideResult = { time: 2.44, angle: 0.663, speedIn: 15.8, speedOut: 13.6, spun: false, slot: null };
const bend: BendResult = { id: 'hairpin', name: 'Hairpin', time: 6.424, best: 6.1, isBest: false, wide: 0 };

describe('camera text of the practice map', () => {
  it('says angle and speed in fixed columns', () => {
    expect(liveText(0.5585, 15.83)).toBe('Slide  32°   57 km/h');
    expect(liveText(0, 0)).toHaveLength(liveText(1.9, 30).length);
  });
  it('sums up a slide, with the slot only where there is one', () => {
    expect(slideText(slide)).toBe('Last  2.4 s  max 38°  in 57  out 49');
    expect(slideText({ ...slide, slot: 0.637 })).toBe('Last  2.4 s  max 38°  in 57  out 49  slot 64%');
    expect(slideText({ ...slide, spun: true })).toMatch(/spun$/);
  });
  it('sums up a bend', () => {
    expect(bendText(bend)).toBe('Hairpin  6.42  best 6.10');
    expect(bendText({ ...bend, best: null, isBest: true })).toBe('Hairpin  6.42');
    expect(bendText({ ...bend, time: 6, isBest: true })).toBe('Hairpin  6.00  best, was 6.10');
    expect(bendText({ ...bend, wide: 0.62 })).toBe('Hairpin  6.42  over the line 0.6 m');
    expect(bendText({ ...bend, wide: 0.01 })).toContain('0.1 m');
  });
  it('can print all of it', () => {
    for (const text of [liveText(0.5, 20), slideText({ ...slide, slot: 1, spun: true }), bendText({ ...bend, wide: 1 }), bendText({ ...bend, isBest: true })]) {
      expect(printable(text)).toBe(text.toUpperCase());
    }
  });
});

describe('the two keys that mean something else there', () => {
  it('are named for what they do, and the ghost key is not listed', () => {
    const list = allControls(DEFAULT_BINDINGS, PRACTICE_NAMES);
    expect(list).toContainEqual({ keys: 'Backspace', action: 'Back to the mark' });
    expect(list).toContainEqual({ keys: 'Enter', action: 'Mark this place' });
    expect(list.some((c) => c.action === ACTION_LABELS.toggleGhost)).toBe(false);
    expect(drivingControls(DEFAULT_BINDINGS, PRACTICE_NAMES).map((c) => c.keys)).toEqual(['W', 'S', 'A', 'D', 'Space', 'Enter', 'Backspace', 'Esc']);
  });
  it('are on the controller too', () => {
    const list = padControls(padRows(), 'driving', PRACTICE_NAMES);
    expect(list.filter((c) => /mark/i.test(c.action)).map((c) => c.keys)).toEqual(['Back', 'Y']);
    expect(padControls(padRows(), 'all', PRACTICE_NAMES)).toHaveLength(padRows().length - 1);
  });
  it('keep their usual names everywhere else', () => {
    expect(allControls(DEFAULT_BINDINGS)).toContainEqual({ keys: 'Backspace', action: ACTION_LABELS.restartLap });
    expect(padControls(padRows(), 'driving').some((c) => c.action === ACTION_LABELS.respawn)).toBe(false);
  });
});
