import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { LobbyRequest, LobbyResponse, LobbyState } from './coordination';
import type { PeerEvents } from './peer';
import { meeting, readAnswer, relayService, relayUrls } from './relay';

/** Trystero without a network: who joins the same name meets, asks and is asked. */
class Net {
  readonly names: string[] = [];
  readonly configs: Record<string, unknown>[] = [];
  relays = 1; // The state of the one relay socket: 1 is open.
  silent = false; // Nothing arrives, nobody is told.
  private readonly here = new Map<string, ReturnType<Net['seat']>>();
  private count = 0;

  private seat(id: string, name: string) {
    const handlers: Record<string, (data: unknown, context: { peerId: string }) => unknown> = {};
    const peers = new Map<string, RTCPeerConnection>();
    const on: Record<string, (event: Record<string, unknown>) => void> = {};
    return { id, name, handlers, peers, on };
  }

  private meet(a: ReturnType<Net['seat']>, b: ReturnType<Net['seat']>) {
    type End = ReturnType<typeof end>;
    const ends = [new Map<number, End>(), new Map<number, End>()];
    const net = this;
    function end(side: number, options: RTCDataChannelInit, label: string) {
      return { label, ordered: options.ordered, maxRetransmits: options.maxRetransmits ?? null, maxPacketLifeTime: null,
        readyState: 'open', bufferedAmount: 0, onclose: () => {}, onmessage: (_: { data: ArrayBuffer }) => {},
        send(data: ArrayBuffer) { if (!net.silent) setTimeout(() => ends[1 - side].get(options.id!)?.onmessage({ data }), 5); },
        close() {
          if (this.readyState === 'closed') return;
          this.readyState = 'closed';
          setTimeout(() => { const other = ends[1 - side].get(options.id!); if (other?.readyState === 'open') { other.readyState = 'closed'; other.onclose(); } }, 5);
        } };
    }
    const pc = (side: number) => ({ createDataChannel(label: string, options: RTCDataChannelInit) {
      const channel = end(side, options, label);
      ends[side].set(options.id!, channel);
      return channel;
    } }) as unknown as RTCPeerConnection;
    a.peers.set(b.id, pc(0));
    b.peers.set(a.id, pc(1));
  }

  fail(code: string) {
    for (const seat of this.here.values()) seat.on.onError?.({ code });
  }

  /** As when a page dies or the line breaks for good: each is told that the other one is gone. */
  part(id: string) {
    const seat = this.here.get(id);
    if (!seat) return;
    this.here.delete(id);
    for (const other of this.here.values()) if (other.peers.delete(id)) other.on.onPeerLeave?.({ peerId: id });
  }

  readonly api = {
    getRelaySockets: () => ({ relay: { readyState: this.relays } as WebSocket }),
    joinRoom: ((config: Record<string, unknown>, name: string) => {
      const seat = this.seat('peer' + ++this.count, name);
      this.names.push(name);
      this.configs.push(config);
      setTimeout(() => {
        for (const other of this.here.values()) if (other.name === name) this.meet(other, seat);
        this.here.set(seat.id, seat);
      }, 200);
      const deliver = (action: string, target: string, data: unknown) => {
        const other = this.here.get(target);
        if (this.silent || !other?.peers.has(seat.id)) return new Promise<never>(() => {});
        return new Promise(resolve => setTimeout(() => resolve(other.handlers[action]?.(data, { peerId: seat.id })), 20));
      };
      return {
        getPeers: () => Object.fromEntries([...seat.peers].map(([id, connection]) => [id, { connection }])),
        onError: (f: never) => { seat.on.onError = f; },
        onPeerLeave: (f: never) => { seat.on.onPeerLeave = f; },
        makeAction: (action: string) => ({
          onRequest: (f: never) => { seat.handlers[action] = f; },
          onMessage: (f: never) => { seat.handlers[action] = f; },
          request: (data: unknown, { target, timeoutMs }: { target: string; timeoutMs: number }) => Promise.race([
            deliver(action, target, data),
            new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), timeoutMs)),
          ]),
          send: (data: unknown, { target }: { target: string }) => deliver(action, target, data),
        }),
        leave: async () => { this.part(seat.id); },
      };
    }) as never,
  };
}

/** The slow way takes a third of a second each time, on a clock the tests do not hold. One test below does it for real. */
const quick = {
  getRandomValues: (array: Uint8Array<ArrayBuffer>) => webcrypto.getRandomValues(array),
  subtle: {
    importKey: async (_format: string, bytes: Uint8Array) => [...bytes],
    deriveBits: async (_how: unknown, key: number[], bits: number) =>
      Uint8Array.from({ length: bits / 8 }, (_, i) => key[i % key.length] * 31 + i * 7).buffer,
  },
};

let net: Net;
let date: number | undefined;
beforeEach(() => {
  vi.useFakeTimers();
  net = new Net();
  date = undefined;
  vi.stubGlobal('crypto', quick);
  vi.stubGlobal('RTCPeerConnection', function () { return { close() {} }; });
  vi.stubGlobal('fetch', async () => ({ headers: new Headers({ Date: new Date(date ?? Date.now()).toUTCString() }) }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function settle<T>(work: Promise<T>): Promise<T> {
  let done = false;
  void work.then(() => { done = true; }, () => { done = true; });
  while (!done) await vi.advanceTimersByTimeAsync(20);
  return work;
}

const match = 'build/city/arcade';
type Service = ReturnType<typeof relayService>;
const ask = (s: Service, request: LobbyRequest) => settle(s.ask(request));
async function state(answer: Promise<LobbyResponse>): Promise<LobbyState> {
  const result = await answer;
  if (!result.ok || !result.state) throw new Error(JSON.stringify(result));
  return result.state;
}
const at = ({ code, token, epoch }: LobbyState) => ({ code, token, epoch });
const poll = (s: Service, seat: LobbyState) => state(ask(s, { ...at(seat), action: 'poll' }));

async function create() {
  const service = relayService(net.api);
  expect(await settle(service.open())).toBeNull();
  return { service, seat: await state(ask(service, { action: 'create', match })) };
}
async function join(code: string) {
  const service = relayService(net.api);
  expect(await settle(service.open(code))).toBeNull();
  return { service, seat: await state(ask(service, { action: 'join', code, match })) };
}
function events() {
  return { signal: vi.fn(), open: vi.fn(), fast: vi.fn(), reliable: vi.fn(), fail: vi.fn() } satisfies PeerEvents;
}
/** Two drivers with their channels open. `ready`: the guest has a confirmed car. */
async function pair(ready = true) {
  const host = await create(), guest = await join(host.seat.code);
  host.seat = await poll(host.service, host.seat);
  const a = events(), b = events();
  const up = host.service.link(true, host.seat.epoch, a), down = guest.service.link(false, guest.seat.epoch, b);
  await vi.advanceTimersByTimeAsync(0);
  await ask(host.service, { ...at(host.seat), action: 'offer', sdp: a.signal.mock.calls[0][0] });
  down.receiveSignal((await poll(guest.service, guest.seat)).sdp!);
  await ask(guest.service, { ...at(guest.seat), action: 'answer', sdp: b.signal.mock.calls[0][0] });
  up.receiveSignal((await poll(host.service, host.seat)).sdp!);
  expect(a.open).toHaveBeenCalledTimes(1);
  expect(b.open).toHaveBeenCalledTimes(1);
  if (ready) guest.seat = await state(ask(guest.service, { ...at(guest.seat), action: 'ready' }));
  return { host: { ...host, events: a, peer: up }, guest: { ...guest, events: b, peer: down } };
}

it('brings two pages together under a code that no relay can read', async () => {
  const { host, guest } = await pair();
  expect(host.seat).toMatchObject({ role: 'host', epoch: 2, paired: true });
  expect(guest.seat).toMatchObject({ role: 'guest', epoch: 2, ready: true });
  expect(net.names[0]).toBe(net.names[1]);
  expect(net.names[0]).toMatch(/^[0-9a-f]{64}$/);
  expect(JSON.stringify([net.names, net.configs])).not.toContain(host.seat.code);
  expect(net.configs[0]).toMatchObject({ identity: 'none', maxReceiveBytes: 4096, password: expect.stringMatching(/^[0-9a-f]{64}$/) });
  expect(net.configs[0].password).not.toBe(net.names[0]);
  host.peer.sendReliable(new ArrayBuffer(3));
  guest.peer.sendFast(new ArrayBuffer(4));
  await vi.advanceTimersByTimeAsync(10);
  expect(guest.events.reliable).toHaveBeenCalledTimes(1);
  expect(host.events.fast).toHaveBeenCalledTimes(1);
});

it('makes name and password from the code, both far too long to guess', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const [a, b] = await Promise.all([meeting('ABCDEFGH'), meeting('ABCDEFGJ')]);
  // Two builds that differ here could never meet.
  expect(a.name).toBe('48dcd9e452efb92de49a7599c09e568b6b779cae5d024afcca70113835959e80');
  for (const text of [a.name, a.password, b.name, b.password]) expect(text).toMatch(/^[0-9a-f]{64}$/);
  expect(new Set([a.name, a.password, b.name, b.password]).size).toBe(4);
});

it('turns away a third driver, a stranger to the build and a code that nobody has open', async () => {
  const { host } = await pair();
  const third = relayService(net.api);
  expect(await settle(third.open(host.seat.code))).toBeNull();
  expect(await ask(third, { action: 'join', code: host.seat.code, match })).toMatchObject({ ok: false, error: 'full' });
  third.close();

  const waiting = await create();
  const other = relayService(net.api);
  expect(await settle(other.open(waiting.seat.code))).toBeNull();
  expect(await ask(other, { action: 'join', code: waiting.seat.code, match: 'older build' })).toMatchObject({ error: 'mismatch' });

  const start = performance.now();
  expect(await settle(relayService(net.api).open('ABCDEFGH'))).toMatchObject({ error: 'missing' });
  expect(performance.now() - start).toBeLessThan(31_000);
});

it.each(['leave', 'handoff'] as const)('hands the room to a ready guest on "%s", and a replacement finds it under the same code', async action => {
  const { host, guest } = await pair();
  expect(await ask(host.service, { ...at(host.seat), action })).toEqual({ ok: true, state: null });
  host.service.close();
  await vi.advanceTimersByTimeAsync(0);
  expect(guest.events.fail).toHaveBeenCalledTimes(1);
  const owner = await poll(guest.service, guest.seat);
  expect(owner).toMatchObject({ role: 'host', epoch: 3, paired: false, ready: false, code: host.seat.code, token: guest.seat.token });
  await poll(guest.service, owner);
  const next = await join(host.seat.code);
  expect(next.seat).toMatchObject({ role: 'guest', epoch: 4 });
  expect(await poll(guest.service, owner)).toMatchObject({ role: 'host', epoch: 4, paired: true });
});

it('ends the room for a guest without a confirmed car, and for both when the owner closes it', async () => {
  const early = await pair(false);
  early.host.service.close();
  await vi.advanceTimersByTimeAsync(0);
  expect(await ask(early.guest.service, { ...at(early.guest.seat), action: 'poll' })).toMatchObject({ error: 'missing' });

  const { host, guest } = await pair();
  expect(await ask(host.service, { ...at(host.seat), action: 'close' } as unknown as LobbyRequest)).toEqual({ ok: true, state: null });
  host.service.close();
  await vi.advanceTimersByTimeAsync(0);
  expect(await ask(guest.service, { ...at(guest.seat), action: 'poll' }))
    .toMatchObject({ error: 'missing', message: expect.stringContaining('closed') });
});

it('takes over from an owner who falls silent, before its own lease ends', async () => {
  const { guest } = await pair();
  const last = performance.now();
  await poll(guest.service, guest.seat);
  await vi.advanceTimersByTimeAsync(800);
  net.silent = true;
  const asked: string[] = [];
  let owner: LobbyState | undefined;
  while (!owner) {
    try {
      owner = await poll(guest.service, guest.seat);
    } catch {
      asked.push('no answer');
      await vi.advanceTimersByTimeAsync(300);
    }
  }
  expect(asked.length).toBeGreaterThan(0); // One lost answer is not the end.
  expect(owner).toMatchObject({ role: 'host', epoch: 3 });
  expect(performance.now() - last).toBeLessThan(6000);
});

it('rides out a silence of three seconds', async () => {
  const { guest } = await pair();
  net.silent = true;
  await expect(poll(guest.service, guest.seat)).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(1000);
  net.silent = false;
  expect(await poll(guest.service, guest.seat)).toMatchObject({ role: 'guest', epoch: 2, ready: true });
});

it('frees the seat of a guest who is gone at once', async () => {
  const { host, guest } = await pair();
  guest.service.close();
  await vi.advanceTimersByTimeAsync(0);
  expect(host.events.fail).toHaveBeenCalledTimes(1);
  expect(await poll(host.service, host.seat)).toMatchObject({ role: 'host', epoch: 3, paired: false });
  expect((await join(host.seat.code)).seat).toMatchObject({ epoch: 4 });
});

it('says why nothing comes of it: no relay, no direct route, a wrong clock', async () => {
  net.relays = 3;
  const start = performance.now();
  expect(await settle(relayService(net.api).open())).toMatchObject({ error: 'unavailable' });
  expect(await settle(relayService(net.api).open('ABCDEFGH'))).toMatchObject({ error: 'unavailable' });
  expect(performance.now() - start).toBeLessThan(23_000);
  const fast = relayService(net.api).open('ABCDEFGH');
  setTimeout(() => net.fail('relay-failed'), 500);
  expect(await settle(fast)).toMatchObject({ error: 'unavailable' });

  net.relays = 1;
  const stuck = relayService(net.api).open('ABCDEFGH');
  setTimeout(() => net.fail('peer-connect-failed'), 2000);
  expect(await settle(stuck)).toMatchObject({ error: 'blocked', message: expect.stringContaining('No direct connection') });

  date = Date.now() + 90_000;
  expect(await settle(relayService(net.api).open())).toMatchObject({ error: 'clock' });
  date = Date.now() - 25_000; // Alone it would do. It is the likely reason when nobody can be found.
  expect(await settle(relayService(net.api).open())).toBeNull();
  date = Date.now() - 90_000;
  expect(await settle(relayService(net.api).open('ABCDEFGH'))).toMatchObject({ error: 'clock' });
});

it('tells a waiting owner that somebody could not get through, and stops when it is over', async () => {
  const { service, seat } = await create();
  await vi.advanceTimersByTimeAsync(500);
  expect(await poll(service, seat)).not.toHaveProperty('trouble');
  net.fail('peer-connect-failed');
  expect(await poll(service, seat)).toMatchObject({ role: 'host', paired: false, trouble: 'blocked' });
  await vi.advanceTimersByTimeAsync(4000);
  await poll(service, seat);
  await join(seat.code);
  expect(await poll(service, seat)).not.toHaveProperty('trouble');
});

it('stops looking when the player gives up', async () => {
  const service = relayService(net.api);
  const open = service.open('ABCDEFGH');
  await vi.advanceTimersByTimeAsync(1000);
  const start = performance.now();
  service.close();
  await settle(open);
  expect(performance.now() - start).toBeLessThan(1000);
  await expect(service.ask({ action: 'join', code: 'ABCDEFGH', match })).rejects.toThrow();
});

it('takes an answer of the other page apart and believes nothing it cannot use', () => {
  const code = 'ABCDEFGH', token = 'a'.repeat(64);
  const seat: LobbyState = { code, token, role: 'guest', epoch: 4, paired: true, ready: false, sdp: null };
  const read = (change: object, before?: LobbyState) => readAnswer(JSON.stringify({ ok: true, state: { ...seat, ...change } }), code, before);
  expect(read({ extra: 1, code: 'other' })).toEqual({ ok: true, state: seat });
  expect(read({ sdp: 'channels' })).toMatchObject({ ok: true });
  for (const bad of [{ token: 'x' }, { epoch: 1.5 }, { epoch: 1e6 + 1 }, { epoch: '4' }, { role: 'owner' }, { paired: 1 }, { sdp: 'v=0' }, { ready: null }]) {
    expect(read(bad)).toBeNull();
  }
  expect(read({ epoch: 3 }, seat)).toBeNull(); // Never back.
  expect(read({ token: 'b'.repeat(64) }, seat)).toBeNull();
  expect(readAnswer(JSON.stringify({ ok: false, error: 'full', message: '<b>call this number</b>' }), code))
    .toEqual({ ok: false, error: 'full', message: 'Both seats are already taken.' });
  for (const junk of [null, 7, '', '{', '[]', 'null', '{"ok":false,"error":"toString"}', '{"ok":false}', '{"ok":true}', JSON.stringify('x'.repeat(2000))]) {
    expect(readAnswer(junk, code)).toBeNull();
  }
});

it('uses other relays only when a build names them', () => {
  expect(relayUrls('')).toBeUndefined();
  expect(relayUrls(undefined)).toBeUndefined();
  expect(relayUrls('https://no.example, wss://one.example ,ws://127.0.0.1:7777')).toEqual(['wss://one.example', 'ws://127.0.0.1:7777']);
});
