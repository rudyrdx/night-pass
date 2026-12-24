import { afterEach, expect, it, vi } from 'vitest';
import type { LobbyRequest, LobbyResponse, LobbyState } from './coordination';
import type { PeerEvents } from './peer';
import { transfer } from './packets';
import { AWAY_MS, NOTICE_MS, Room } from './room';
import type { LobbyService, Peer } from './service';

const link = vi.fn((_host: boolean, _epoch: number, _events: PeerEvents): Peer => ({
  close: vi.fn(), receiveSignal: vi.fn(), sendFast: vi.fn(() => true), sendReliable: vi.fn(() => true),
}));

const guest: LobbyState = { code: 'ABCDEFGH', token: 'test-seat', role: 'guest', epoch: 2, paired: true, ready: true, sdp: 'offer' };
const host: LobbyState = { ...guest, role: 'host' };
const confirmed = (state: LobbyState | null): LobbyResponse => ({ ok: true, state });
const flush = () => vi.advanceTimersByTimeAsync(0);

async function join(state: LobbyState) {
  vi.useFakeTimers();
  await vi.advanceTimersByTimeAsync(10);
  const calls: LobbyRequest[] = [];
  const replies: ((value: LobbyResponse) => void)[] = [];
  const service: LobbyService = {
    open: async () => null,
    ask(request) {
      calls.push(request);
      return new Promise(resolve => replies.push(resolve));
    },
    link,
    close: vi.fn(),
  };
  async function reply(result: LobbyResponse) {
    replies.shift()!(result);
    await flush();
  }
  const end = vi.fn();
  const drive = { membership: vi.fn(), connect: vi.fn(), disconnect: vi.fn(), reliable: () => true, fast: vi.fn(),
    playable: true, finalTick: vi.fn(() => 237) };
  const room = new Room(drive, end, service);
  const joined = room.enter('match', state.role === 'host' ? undefined : state.code);
  await flush();
  await reply(confirmed(state));
  await joined;
  const events = link.mock.calls.at(-1)?.[2]!;
  async function poll(ms = 0) {
    await vi.advanceTimersByTimeAsync(ms);
    room.pump(performance.now());
    await flush();
  }
  return { drive, room, calls, reply, end, events, poll, close: service.close };
}

afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('waits out a late host renewal and accepts a promotion in flight when the recovery deadline passes', async () => {
  const { drive, room, events, poll, reply, end, calls } = await join(guest);
  events.open();
  events.reliable(new ArrayBuffer(1));
  events.fail('disconnected');
  await poll(3000);
  await reply(confirmed(guest));
  await poll(2600);
  await reply(confirmed(guest));
  await poll(2000); // At 7.6 s the owner's last poll, delivered at 2 s, still covers its seat.
  await reply(confirmed(guest));
  await poll(800);
  await poll(1200); // The 8.4 s poll is still in flight at 9.6 s.
  expect(end).not.toHaveBeenCalled();
  expect(room.status().role).toBe('guest');
  await reply(confirmed({ ...host, epoch: 3, paired: false, ready: false }));
  expect(drive.membership).toHaveBeenLastCalledWith(3, 'host');
  expect(room.active).toBe(true);
  await poll();
  expect(calls.at(-1)).toMatchObject({ action: 'poll', epoch: 3 });
  events.open(); // a late callback from the retired connection
  expect(drive.connect).toHaveBeenCalledTimes(1);
});

it('retries a stale leave with a refreshed epoch and no transfer to a replacement', async () => {
  const { room, poll, calls, reply, end } = await join(host);
  room.leave();
  await poll();
  expect(calls.at(-1)).toMatchObject({ action: 'leave', epoch: 2 });
  await reply({ ok: false, error: 'stale', message: 'refresh' });
  await poll();
  expect(calls.at(-1)?.action).toBe('poll');
  await reply(confirmed({ ...host, epoch: 4, ready: false }));
  expect(room.active).toBe(false);
  await poll(810);
  expect(calls.at(-1)).toMatchObject({ action: 'leave', epoch: 4 });
  await reply(confirmed(null));
  expect(end).toHaveBeenCalledOnce();
});

it('preserves the seat after a refused transfer and cancels a stale transfer', async () => {
  const { room, poll, calls, reply, end, events, drive } = await join(host);
  events.open();
  room.leave('handoff');
  events.reliable(transfer(2, 237, true));
  await poll();
  expect(calls.at(-1)?.action).toBe('handoff');
  await reply({ ok: false, error: 'unready', message: 'please wait' });
  expect(room.active).toBe(true);
  expect(room.status().note).toBe('please wait');
  room.leave('handoff');
  events.reliable(transfer(2, 237, true));
  await poll();
  await reply({ ok: false, error: 'stale', message: 'refresh' });
  room.leave('handoff');
  expect(drive.finalTick).toHaveBeenCalledTimes(2);
  await poll();
  await reply(confirmed({ ...host, epoch: 4 }));
  await poll(810);
  expect(calls.at(-1)?.action).toBe('poll');
  expect(end).not.toHaveBeenCalled();
});

it('requires the correct receipt from this pairing and resumes instead of transferring on timeout', async () => {
  const { room, poll, calls, reply, events } = await join(host);
  events.open();
  room.leave('handoff');
  expect(room.active).toBe(false);
  events.reliable(transfer(1, 237, true));
  events.reliable(transfer(2, 235, true));
  await poll();
  expect(calls.at(-1)?.action).toBe('poll');
  await reply(confirmed(host));
  await poll(2600);
  expect(room.active).toBe(true);
  events.reliable(transfer(2, 237, true));
  await reply(confirmed(host));
  await poll(800);
  expect(calls.some(c => c.action === 'handoff')).toBe(false);
});

it('cancels a receipted handoff when an outstanding heartbeat reports a different pairing', async () => {
  const { room, events, poll, calls, reply } = await join(host);
  events.open();
  await poll();
  room.leave('handoff');
  events.reliable(transfer(2, 237, true));
  expect(room.status().message).toBe('Leaving room');
  await reply(confirmed({ ...host, epoch: 4, ready: false }));
  events.fail('old peer');
  events.reliable(transfer(2, 237, true));
  expect(room.active).toBe(true);
  expect(room.status()).toMatchObject({ epoch: 4, message: 'Connecting' });
  await poll(800);
  expect(calls.at(-1)).toMatchObject({ action: 'poll', epoch: 4 });
});

it('resumes the host on peer loss and ignores a queued receipt from the closed link', async () => {
  const { room, events, poll, calls } = await join(host);
  events.open();
  room.leave('handoff');
  expect(room.active).toBe(false);
  events.fail('connection lost');
  events.reliable(transfer(2, 237, true));
  expect(room.active).toBe(true);
  expect(room.status().ready).toBe(false);
  await poll();
  expect(calls.at(-1)?.action).toBe('poll');
});

it('only acknowledges the final correction it actually holds', async () => {
  const { room, events } = await join(guest);
  events.open();
  const send = link.mock.results[0]!.value.sendReliable;
  events.reliable(transfer(2, 240, false));
  expect(send).not.toHaveBeenCalled();
  events.reliable(transfer(2, 237, false));
  expect(send).toHaveBeenCalledExactlyOnceWith(transfer(2, 237, true));
  expect(room.active).toBe(false);
});

it('keeps the guest frozen through a slow handoff and link loss until promotion', async () => {
  const { room, events, poll, reply, drive } = await join(guest);
  events.open();
  events.reliable(new ArrayBuffer(1));
  events.reliable(transfer(2, 237, false));
  await poll(2600); // The owner may still be waiting on the coordinator.
  await reply(confirmed(guest));
  expect(room.active).toBe(false);
  events.fail('owner left');
  expect(room.active).toBe(false);
  await poll(3600);
  await reply(confirmed({ ...host, epoch: 3, paired: false, ready: false }));
  expect(drive.membership).toHaveBeenLastCalledWith(3, 'host');
  expect(room.active).toBe(true);
});

it('resumes an acknowledging guest only after the original owner advances past the final tick', async () => {
  const { room, events, poll, reply, drive } = await join(guest);
  events.open();
  events.reliable(new ArrayBuffer(1));
  events.reliable(transfer(2, 237, false));
  await poll(2600);
  await reply(confirmed(guest));
  events.reliable(new ArrayBuffer(1)); // Still at the same tick.
  expect(room.active).toBe(false);
  drive.finalTick.mockReturnValue(238);
  events.reliable(new ArrayBuffer(1));
  expect(room.active).toBe(true);
  expect(room.status().role).toBe('guest');
});

it('does not acknowledge a matching final tick while hidden or after the lease expires', async () => {
  const { events } = await join(guest);
  events.open();
  const send = link.mock.results[0]!.value.sendReliable;
  vi.stubGlobal('document', { hidden: true });
  events.reliable(transfer(2, 237, false));
  vi.stubGlobal('document', { hidden: false });
  vi.setSystemTime(Date.now() + 6500);
  events.reliable(transfer(2, 237, false));
  expect(send).not.toHaveBeenCalled();
});

it('blocks transfer before the first pump after suspension even when the monotonic timer did not advance', async () => {
  const { room, poll, end, drive, events } = await join(host);
  events.open();
  vi.setSystemTime(Date.now() + 6500);
  expect(room.active).toBe(false);
  room.leave('handoff');
  expect(drive.finalTick).not.toHaveBeenCalled();
  await poll();
  expect(end).toHaveBeenCalledWith(expect.stringMatching(/out of sight.*other driver has the room/), 'ABCDEFGH');
});

/** Out of sight or back again. */
const look = (hidden: boolean) => vi.stubGlobal('document', { hidden });
const waiting: LobbyState = { ...host, epoch: 1, paired: false, ready: false };

it('keeps the room of a waiting host who has gone to send the code, for ten minutes', async () => {
  const { room, poll, reply, end } = await join(waiting);
  look(true);
  for (let t = 0; t < AWAY_MS - 2000; t += 1000) {
    expect(room.waiting).toBe(true);
    await poll(1000);
    await reply(confirmed(waiting));
  }
  expect(end).not.toHaveBeenCalled();
  look(false);
  await poll(1000); // Once more in front of it, and the time begins again.
  await reply(confirmed(waiting));
  look(true);
  await poll(1000);
  await reply(confirmed(waiting));
  await poll(1500);
  await reply(confirmed(waiting));
  expect(end).not.toHaveBeenCalled();
  for (let t = 0; t < AWAY_MS; t += 1000) {
    await poll(1000);
    if (end.mock.calls.length) break;
    await reply(confirmed(waiting));
  }
  expect(end).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/ten minutes.*Create a new one/), undefined);
});

it('makes the offer only when the host is back, and gives way once a guest is ready', async () => {
  const { room, poll, reply, calls } = await join(waiting);
  look(true);
  await poll(1000);
  const made = link.mock.calls.length;
  await reply(confirmed({ ...waiting, epoch: 2, paired: true }));
  await poll(1000);
  await reply(confirmed({ ...waiting, epoch: 2, paired: true }));
  expect(link).toHaveBeenCalledTimes(made);
  expect(room.status()).toMatchObject({ paired: true, message: 'Connecting' });
  look(false);
  await poll(1000);
  expect(link).toHaveBeenCalledTimes(made + 1);
  link.mock.calls.at(-1)![2].signal('offer');
  await reply(confirmed({ ...waiting, epoch: 2, paired: true }));
  await poll(1);
  expect(calls.at(-1)).toMatchObject({ action: 'offer', sdp: 'offer' });
  await reply(confirmed({ ...host, epoch: 2 }));
  expect(room.waiting).toBe(false);
});

it('lets a guest wait for the offer, and says for whom', async () => {
  const joined = { ...guest, ready: false, sdp: null };
  const { room, poll, reply } = await join(joined);
  expect(link).not.toHaveBeenCalled();
  for (let i = 0; i < 6; i++) {
    await poll(1000);
    await reply(confirmed(joined));
  }
  expect(room.status().message).toBe('Waiting for the host to come back to the game');
  await poll(1000);
  await reply(confirmed({ ...joined, sdp: 'offer' }));
  expect(link).toHaveBeenCalledOnce();
  expect(link.mock.results[0]!.value.receiveSignal).toHaveBeenCalledExactlyOnceWith('offer');
});

it('does not send anybody to a room that is gone', async () => {
  const alone = await join(waiting);
  await alone.poll(6100);
  expect(alone.end).toHaveBeenCalledWith(expect.stringMatching(/closed. Create a new one/), undefined);
  vi.useRealTimers();
  const second = await join(guest);
  await second.poll(6100);
  expect(second.end).toHaveBeenCalledWith(expect.stringMatching(/Join again/), 'ABCDEFGH');
});

it('takes a notice off the picture after a while', async () => {
  const { room, poll, reply, events } = await join(host);
  events.open();
  await poll();
  await reply(confirmed({ ...host, epoch: 3, paired: false, ready: false }));
  expect(room.status().note).toBe('The other driver left.');
  await poll(NOTICE_MS - 3000);
  expect(room.status().note).not.toBe('');
  await reply(confirmed({ ...host, epoch: 3, paired: false, ready: false }));
  await poll(3000);
  expect(room.status().note).toBe('');
});

it('tells a host why nobody appeared, also after the guest has given up', async () => {
  const { room, poll, reply, events } = await join({ ...host, ready: false });
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  events.fail('no way');
  warn.mockRestore();
  await poll();
  await reply(confirmed({ ...host, epoch: 3, paired: false, ready: false }));
  expect(room.status()).toMatchObject({ message: 'Waiting for driver', note: expect.stringMatching(/could not connect.*code still works/) });
});

it('notices a link lost during a handoff that is then refused', async () => {
  const { room, events, poll, reply } = await join(host);
  events.open();
  room.leave('handoff');
  events.reliable(transfer(2, 237, true));
  await poll();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  events.fail('gone');
  warn.mockRestore();
  await reply({ ok: false, error: 'unready', message: 'please wait' });
  expect(room.status()).toMatchObject({ ready: false, message: 'Checking membership' });
});

/** A room whose service the test answers for by itself. */
function opening(service: Partial<LobbyService>) {
  vi.useFakeTimers();
  const end = vi.fn();
  const drive = { membership: vi.fn(), connect: vi.fn(), disconnect: vi.fn(), reliable: () => true, fast: vi.fn(), playable: true, finalTick: () => 0 };
  const all = { open: async () => null, ask: vi.fn(async () => confirmed(guest)), link, close: vi.fn(), ...service };
  return { room: new Room(drive, end, all), end, service: all };
}

it('can be given up while it is still looking, and hands back a seat that arrives too late', async () => {
  let found!: (value: null) => void;
  const looking = opening({ open: () => new Promise(resolve => { found = resolve; }) });
  const first = looking.room.enter('match', 'ABCDEFGH');
  looking.room.leave();
  expect(looking.end).toHaveBeenCalledExactlyOnceWith('', undefined);
  expect(looking.service.close).toHaveBeenCalledOnce();
  found(null);
  await first;
  expect(looking.service.ask).not.toHaveBeenCalled();

  let answer!: (value: LobbyResponse) => void;
  const ask = vi.fn((_request: LobbyRequest, _last?: boolean) => new Promise<LobbyResponse>(resolve => { answer = resolve; }));
  const late = opening({ ask });
  const second = late.room.enter('match', 'ABCDEFGH');
  await flush();
  late.room.leave();
  answer(confirmed(guest));
  await second;
  expect(ask).toHaveBeenLastCalledWith({ action: 'leave', code: 'ABCDEFGH', token: 'test-seat', epoch: 2 }, true);
  expect(late.end).toHaveBeenCalledOnce();
});

it('counts the seat from the answer, not from the search for the host, and keeps the code when it fails', async () => {
  const slow = opening({ open: async () => (await vi.advanceTimersByTimeAsync(25_000), null) });
  await slow.room.enter('match', 'ABCDEFGH');
  expect(slow.room.active).toBe(true);
  for (const error of ['unavailable', 'blocked', 'clock', 'missing'] as const) {
    const failed = opening({ open: async () => ({ ok: false, error, message: '' }) });
    await failed.room.enter('match', 'ABCDEFGH');
    expect(failed.service.ask).not.toHaveBeenCalled();
    expect(failed.end).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^[A-Z].+\.$/), 'ABCDEFGH');
    expect(failed.service.close).toHaveBeenCalledOnce();
  }
});

it('leaves the service once, after the last word', async () => {
  const { room, poll, reply, close, end } = await join(host);
  room.stop('Bye.');
  expect(end).toHaveBeenCalledOnce();
  expect(close).not.toHaveBeenCalled(); // The seat is still being given back.
  await reply(confirmed(null));
  expect(close).toHaveBeenCalledOnce();
  room.stop('Bye.');
  await poll();
  expect(close).toHaveBeenCalledOnce();
});

it('tells a waiting host that somebody could not get through', async () => {
  const { room, poll, reply } = await join(waiting);
  await poll();
  await reply(confirmed({ ...waiting, trouble: 'blocked' }));
  expect(room.status()).toMatchObject({ message: 'Waiting for driver', note: expect.stringMatching(/could not connect/) });
});
