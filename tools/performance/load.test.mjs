import { expect, it } from 'vitest';
import { loadGuard, quiet } from './load.mjs';

const sample = (load, freeGiB = 8) => ({ load, freeGiB });
const wait = async () => {};

it('requires three consecutive quiet samples before launch', async () => {
  const loads = [18, 26, 59, 28, 21, 30, 45];
  await expect(quiet(() => sample(loads.shift()), wait)).resolves.toEqual(sample(30));
  expect(loads).toEqual([45]);
  for (const value of [sample(31), sample(10, 3.99), sample(NaN)]) {
    await expect(quiet(() => value, wait)).rejects.toThrow('No quiet');
  }
});

it('stops immediately on a severe spike, memory pressure or a lost CPU reading', () => {
  for (const value of [sample(90), sample(94.98), sample(10, 3.59), sample(NaN), sample(20, NaN)]) {
    expect(loadGuard()(value)).toBe(true);
  }
});

it('stops after two consecutive high samples and resets the count on recovery', () => {
  const stop = loadGuard();
  expect([75, 74, 76, 87].map(load => stop(sample(load)))).toEqual([false, false, false, true]);
});
