import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addWorklet, download, importing, net, PAUSES, STALL, whenQuiet, within } from './net';

/** A file on its way: the test decides when each piece of it comes. */
function answer(size: number, status = 200, headers: Record<string, string> = {}) {
  let way!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (c) => void (way = c) });
  return {
    response: new Response(body, { status, headers: { 'content-type': 'audio/wav', 'content-length': String(size), ...headers } }),
    piece: (bytes: number, value = 1) => way.enqueue(new Uint8Array(bytes).fill(value)),
    end: () => way.close(),
    breakOff: () => way.error(new TypeError('network error')),
  };
}

/** What became of a promise so far. */
function watch<T>(p: Promise<T>) {
  const seen: { value?: T; error?: Error } = {};
  p.then((value) => (seen.value = value), (error: Error) => (seen.error = error));
  return seen;
}

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const never = () => new Promise<never>(() => {});

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(net, { moves: 0, asked: 0, done: 0, askedAt: 0, unsized: 0, arrived: 0, expected: 0, lost: [] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('waiting', () => {
  it('goes on for as long as anything arrives, however slowly', async () => {
    let finish!: (v: string) => void;
    const seen = watch(within(new Promise<string>((r) => (finish = r)), 30_000, 'road'));
    for (let minute = 0; minute < 20; minute++) {
      await pass(25_000);
      net.moves++;
    }
    expect(seen).toEqual({});
    finish('here');
    await pass(0);
    expect(seen.value).toBe('here');
  });

  it('ends when nothing has arrived for the given time', async () => {
    const seen = watch(within(never(), 30_000, 'road factory'));
    await pass(20_000);
    net.moves++;
    await pass(29_000);
    expect(seen.error).toBeUndefined();
    await pass(3_000);
    expect(seen.error?.message).toBe('road factory did not finish: nothing arrived for 30 s');
  });

  it('passes an error on at once', async () => {
    const seen = watch(within(Promise.reject(new Error('broken')), 30_000, 'road'));
    await pass(0);
    expect(seen.error?.message).toBe('broken');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not take a page that was busy or asleep for a quiet connection', async () => {
    const then = vi.fn();
    whenQuiet(30_000, then);
    await pass(5_000);
    // The clock jumps an hour with no beat in between.
    const now = performance.now();
    vi.spyOn(performance, 'now').mockImplementation(() => now + 3_600_000);
    await vi.advanceTimersToNextTimerAsync();
    expect(then).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});

describe('a download', () => {
  it('counts what arrives, and hands over the whole file', async () => {
    const file = answer(6);
    vi.stubGlobal('fetch', async () => file.response);
    const seen = watch(download('/a.wav'));
    expect(net).toMatchObject({ asked: 1, done: 0, unsized: 1 });
    await pass(0);
    expect(net).toMatchObject({ unsized: 0, arrived: 0, expected: 6 });
    file.piece(4, 7);
    await pass(0);
    expect(net).toMatchObject({ done: 0, arrived: 4, expected: 6 });
    const { moves } = net;
    file.piece(2, 9);
    file.end();
    await pass(0);
    expect(net.moves).toBeGreaterThan(moves);
    expect(net).toMatchObject({ done: 1, arrived: 6, expected: 6, lost: [] });
    expect(seen.value!.headers.get('content-type')).toBe('audio/wav');
    expect([...new Uint8Array(await seen.value!.arrayBuffer())]).toEqual([7, 7, 7, 7, 9, 9]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('never fails while it moves: a piece every 15 s for ten minutes', async () => {
    const file = answer(40);
    const fetched = vi.fn(async () => file.response);
    vi.stubGlobal('fetch', fetched);
    const seen = watch(within(download('/slow.wav'), 30_000, 'audio factory'));
    for (let i = 0; i < 40; i++) {
      await pass(15_000);
      file.piece(1);
    }
    file.end();
    await pass(0);
    expect(seen.value?.ok).toBe(true);
    expect(fetched).toHaveBeenCalledTimes(1);
  });

  it('does not count the packed size of a file that is unpacked here', async () => {
    const file = answer(3, 200, { 'content-encoding': 'gzip' });
    vi.stubGlobal('fetch', async () => file.response);
    const seen = watch(download('/a.json'));
    file.piece(10);
    await pass(0);
    expect(net).toMatchObject({ arrived: 10, unsized: 1 });
    file.end();
    await pass(0);
    expect(seen.value?.ok).toBe(true);
    expect(net).toMatchObject({ arrived: 10, expected: 10, unsized: 0 });
  });

  it('is asked for again when it breaks off, and is whole on the second try', async () => {
    const first = answer(100);
    const second = answer(100);
    const fetched = vi.fn().mockResolvedValueOnce(first.response).mockResolvedValueOnce(second.response);
    vi.stubGlobal('fetch', fetched);
    const seen = watch(download('/a.wav'));
    first.piece(60);
    await pass(0);
    expect(net.arrived).toBe(60);
    first.breakOff();
    await pass(0);
    expect(net).toMatchObject({ arrived: 0, expected: 100, done: 0 });
    expect(fetched).toHaveBeenCalledTimes(1);
    await pass(PAUSES[0]);
    expect(fetched).toHaveBeenCalledTimes(2);
    second.piece(100);
    second.end();
    await pass(0);
    expect((await seen.value!.arrayBuffer()).byteLength).toBe(100);
    expect(net).toMatchObject({ arrived: 100, expected: 100, done: 1, lost: [] });
  });

  it('is broken off and asked for again when nothing arrives any more', async () => {
    const good = answer(1);
    const fetched = vi
      .fn()
      .mockImplementationOnce((_: string, { signal }: RequestInit) => new Promise((_, reject) => signal!.addEventListener('abort', () => reject(signal!.reason as Error))))
      .mockResolvedValueOnce(good.response);
    vi.stubGlobal('fetch', fetched);
    const seen = watch(download('/a.wav'));
    await pass(STALL - 1000);
    expect(fetched).toHaveBeenCalledTimes(1);
    await pass(2000 + PAUSES[0]);
    expect(fetched).toHaveBeenCalledTimes(2);
    good.piece(1);
    good.end();
    await pass(0);
    expect(seen.value?.ok).toBe(true);
  });

  it('is lost after the last try', async () => {
    const fetched = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    vi.stubGlobal('fetch', fetched);
    const seen = watch(download('/a.wav'));
    await pass(PAUSES.reduce((a, b) => a + b, 0) - 1);
    expect(seen.error).toBeUndefined();
    await pass(1);
    expect(seen.error?.message).toBe('/a.wav did not arrive: Failed to fetch');
    expect(fetched).toHaveBeenCalledTimes(1 + PAUSES.length);
    expect(net).toMatchObject({ done: 1, unsized: 0, expected: 0, lost: ['/a.wav'] });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('is asked for again when the server is out of order, but not when there is no such file', async () => {
    const fetched = vi.fn().mockResolvedValueOnce(answer(0, 503).response);
    const missing = answer(9, 404);
    missing.piece(9);
    missing.end();
    fetched.mockResolvedValueOnce(missing.response);
    vi.stubGlobal('fetch', fetched);
    const seen = watch(download('/a.wav'));
    await pass(PAUSES[0]);
    expect(seen.value?.status).toBe(404);
    await pass(60_000);
    expect(fetched).toHaveBeenCalledTimes(2);
    expect(net.lost).toEqual([]);
  });
});

describe('a script', () => {
  it('is asked for again when it did not arrive', async () => {
    const load = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch dynamically imported module: http://x/road.js')).mockResolvedValueOnce('module');
    const seen = watch(importing<string>(load));
    await pass(PAUSES[0] - 1);
    expect(load).toHaveBeenCalledTimes(1);
    await pass(1);
    expect(seen.value).toBe('module');
  });

  it('fails at once when it arrived and does not work', async () => {
    const load = vi.fn().mockRejectedValue(new TypeError('x is not a function'));
    const seen = watch(importing(load));
    await pass(0);
    expect(seen.error?.message).toBe('x is not a function');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('gets another address in a worklet, which remembers the one that failed', async () => {
    const addModule = vi.fn().mockRejectedValueOnce(new DOMException('Network error', 'AbortError')).mockResolvedValue(undefined);
    const context = { audioWorklet: { addModule } } as unknown as BaseAudioContext;
    const added = addWorklet(context, '/worklet.js');
    await pass(PAUSES[0]);
    await added;
    expect(addModule.mock.calls.flat()).toEqual(['/worklet.js', '/worklet.js?again=1']);
  });
});
