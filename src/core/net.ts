/**
 * The game's own downloads, and how long to wait for them.
 *
 * A first visit fetches tens of megabytes. No fixed time is right for that: long enough for a slow connection is far
 * too long for a dead one. So files are fetched through `download`, which notes every piece that arrives, and whoever
 * waits gives up only after a time in which nothing has arrived at all: see `within`.
 *
 * Scripts, worklets and style sheets are fetched by the browser. All that can be seen of them is that one is there.
 */

/** Pauses before each further try of something that did not arrive, ms. */
export const PAUSES = [1000, 4000, 10_000] as const;
/** A download is broken off and asked for again when nothing has arrived for this long, not even for another one. */
export const STALL = 20_000;
/** How often the clock of `whenQuiet` is read, ms. */
const BEAT = 1000;

export const net = {
  /** Goes up whenever anything arrives. */
  moves: 0,
  /** Files asked for through `download`, and how many of them have an outcome. */
  asked: 0,
  done: 0,
  /** When the last file was asked for, by performance.now(). */
  askedAt: 0,
  /** Files on their way whose size is not known: not begun, or packed, as the lists are that lead to more files. */
  unsized: 0,
  /** Bytes here, and bytes of all files whose size is known. */
  arrived: 0,
  expected: 0,
  /** Addresses that did not arrive in the end, because of the connection or a server out of order. */
  lost: [] as string[],
};

if (typeof document !== 'undefined') {
  const arrived = (e: PerformanceEntry): boolean => (e as PerformanceResourceTiming).encodedBodySize > 0;
  new PerformanceObserver((list) => {
    if (list.getEntries().some(arrived)) net.moves++;
  }).observe({ type: 'resource' });
}

/**
 * Calls back once nothing has arrived for `ms`, counted from now. Returns how to call it off. Only time in which the
 * page was awake counts: after a long computation or a sleep of the machine, what has arrived is still in the queue.
 */
export function whenQuiet(ms: number, then: () => void): () => void {
  let { moves } = net;
  let last = performance.now();
  let quiet = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    quiet = net.moves === moves ? quiet + Math.min(now - last, 2 * BEAT) : 0;
    ({ moves } = net);
    last = now;
    if (quiet < ms) return;
    clearInterval(timer);
    then();
  }, BEAT);
  return () => clearInterval(timer);
}

/** The outcome of `work`, or an error once nothing has arrived for `ms` and it is still not done. */
export function within<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const callOff = whenQuiet(ms, () => reject(new Error(`${what} did not finish: nothing arrived for ${ms / 1000} s`)));
    work.then(resolve, reject).finally(callOff);
  });
}

/** Tries again, after a pause, what failed for a reason that may pass. */
async function persist<T>(work: (tries: number) => Promise<T>, mayPass: (e: unknown) => boolean): Promise<T> {
  for (let tries = 0; ; tries++) {
    try {
      return await work(tries);
    } catch (e) {
      const pause = PAUSES[tries];
      if (pause === undefined || !mayPass(e)) throw e;
      await new Promise((resolve) => setTimeout(resolve, pause));
    }
  }
}

/** The file did not arrive, or the server was out of order. */
class NotArrived extends Error {}

interface Tally {
  arrived: number;
  size: number;
  sized: boolean;
}

function count(file: Tally, arrived: number, size: number): void {
  net.arrived += arrived - file.arrived;
  net.expected += size - file.size;
  file.arrived = arrived;
  file.size = size;
}

function sized(file: Tally): void {
  if (!file.sized) net.unsized--;
  file.sized = true;
}

async function fetchOnce(url: string, file: Tally): Promise<Response> {
  const cut = new AbortController();
  const callOff = whenQuiet(STALL, () => cut.abort(new Error(`nothing arrived for ${STALL / 1000} s`)));
  try {
    const answer = await fetch(url, { signal: cut.signal });
    net.moves++;
    const { status, statusText, headers } = answer;
    if (status >= 500 || status === 429 || status === 408) throw new Error(`status ${status}`);
    // The length of a file that was packed for the way says nothing about the bytes that come out here.
    const size = headers.has('content-encoding') ? 0 : Number(headers.get('content-length') ?? 0);
    count(file, 0, size);
    if (size > 0) sized(file);
    const pieces: Uint8Array<ArrayBuffer>[] = [];
    const reader = answer.body?.getReader();
    for (let piece = await reader?.read(); piece && !piece.done; piece = await reader!.read()) {
      net.moves++;
      pieces.push(piece.value);
      const arrived = file.arrived + piece.value.length;
      count(file, arrived, Math.max(file.size, arrived));
    }
    return new Response(new Blob(pieces), { status, statusText, headers });
  } catch (e) {
    cut.abort(); // Of an answer that was no use, the rest is not wanted.
    count(file, 0, file.size);
    throw new NotArrived(`${url} did not arrive: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    callOff();
  }
}

/**
 * Like `fetch`, for a file of the game: resolves when the whole file is here, whatever the server said about it. One
 * that breaks off, or that the server cannot give just now, is asked for again before it counts as lost.
 */
export async function download(url: string): Promise<Response> {
  const file: Tally = { arrived: 0, size: 0, sized: false };
  net.asked++;
  net.unsized++;
  net.askedAt = performance.now();
  try {
    return await persist(() => fetchOnce(url, file), (e) => e instanceof NotArrived);
  } catch (e) {
    count(file, 0, 0);
    net.lost.push(url);
    throw e;
  } finally {
    sized(file);
    net.done++;
  }
}

/** What Chrome, Firefox, Safari and Vite say when a script or its style sheet did not arrive. */
const NO_SCRIPT = /dynamically imported module|importing a module script|unable to preload css/i;

/** `load` is a dynamic import: tried again if the script did not arrive, but not if it did and failed. */
export const importing = <T>(load: () => Promise<T>): Promise<T> =>
  persist(load, (e) => e instanceof Error && NO_SCRIPT.test(e.message));

/** Adds a worklet. The browser remembers for good that an address failed, so each further try uses another one. */
export const addWorklet = (context: BaseAudioContext, url: string): Promise<void> =>
  persist(
    (tries) => context.audioWorklet.addModule(tries ? `${url}${url.includes('?') ? '&' : '?'}again=${tries}` : url),
    (e) => (e as Error).name === 'AbortError',
  );
