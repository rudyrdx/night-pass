import { expect, it } from 'vitest';
import { CODE_ALPHABET, CODE_LENGTH } from './coordination';
import { ACROSS, isCode, letterAt, plainCode } from './remote';

it('reaches every letter from the first one with the four directions, and stays in the table', () => {
  expect(CODE_ALPHABET.length % ACROSS).toBe(0);
  const seen = new Set([0]);
  for (const at of seen) {
    for (const direction of ['up', 'down', 'left', 'right'] as const) {
      const next = letterAt(at, direction);
      expect(CODE_ALPHABET[next]).toBeDefined();
      const back = ({ up: 'down', down: 'up', left: 'right', right: 'left' } as const)[direction];
      expect(letterAt(next, back)).toBe(at);
      seen.add(next);
    }
  }
  expect(seen.size).toBe(CODE_ALPHABET.length);
  expect([letterAt(0, 'left'), letterAt(0, 'up')]).toEqual([ACROSS - 1, CODE_ALPHABET.length - ACROSS]);
});

it('takes a code the way people write it', () => {
  expect(plainCode(' abcd-efgh\n')).toBe('ABCDEFGH');
  expect(plainCode('ab cd 23 45')).toBe('ABCD2345');
  expect(isCode('ABCD2345')).toBe(true);
  // I, O, 0 and 1 are not in it: too easily taken for one another.
  for (const bad of ['', 'ABCD234', 'ABCD23456', 'ABCD234O', 'ABCD2341', 'ABCD-345']) expect(isCode(bad), bad).toBe(false);
  expect(plainCode('ABCDEFGH')).toHaveLength(CODE_LENGTH);
});
