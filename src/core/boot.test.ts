import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { bootReport, build, insist, insistOn, PartMissing } from './boot';
import { net } from './net';

// `sim` stands for any part of the game: its real module is imported, its factory is the test's.
const make = (factory: () => unknown) => build<unknown>('sim', factory, () => 'stand-in', undefined, 60_000);
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(async () => {
  await import('../sim'); // Outside the false clock: this takes as long as it takes.
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  insistOn(() => false);
  for (const name of Object.keys(bootReport)) delete bootReport[name];
});

/** Lets the import of the module go through, which is not on the false clock. */
async function begun(factory: ReturnType<typeof vi.fn>): Promise<void> {
  await vi.waitFor(() => expect(factory).toHaveBeenCalled());
}

it('waits for a part as long as files arrive', async () => {
  let finish!: (v: string) => void;
  const factory = vi.fn(() => new Promise((r) => (finish = r)));
  const built = make(factory);
  await begun(factory);
  for (let i = 0; i < 20; i++) {
    await pass(50_000);
    net.moves++;
  }
  finish('real');
  await expect(built).resolves.toBe('real');
  expect(bootReport.sim?.status).toBe('real');
});

it('puts a stand-in in the place of a part that hangs while nothing arrives', async () => {
  const factory = vi.fn(() => new Promise(() => {}));
  let result: unknown;
  void make(factory).then((v) => (result = v));
  await begun(factory);
  await pass(55_000);
  expect(result).toBeUndefined();
  await pass(7_000);
  expect(result).toBe('stand-in');
  expect(bootReport.sim).toMatchObject({ status: 'failed', note: 'Error: sim factory did not finish: nothing arrived for 60 s' });
});

it('ends the boot instead when the part is insisted on', async () => {
  insistOn((name) => name === 'sim');
  const factory = vi.fn(() => {
    throw new Error('no such file');
  });
  const error = await make(factory).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(PartMissing);
  expect(error).toMatchObject({ part: 'sim', why: 'Error: no such file' });
  expect(() => insist()).toThrow(PartMissing);
  expect(() => insist('road')).not.toThrow();
});
