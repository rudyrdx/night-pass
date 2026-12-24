import { afterEach, expect, it, vi } from 'vitest';
import type { LobbyRequest, LobbyResponse, LobbyState } from './coordination';
import type { PeerEvents } from './peer';
import { transfer } from './packets';
import { Room } from './room';

const mocks = vi.hoisted(() => ({
  preparePeer: vi.fn(() => ({ close: vi.fn() })),
  createPeer: vi.fn((_host: boolean, _events: PeerEvents) => ({
    close: vi.fn(), receiveSignal: vi.fn(), sendReliable: vi.fn(() => true),
  })),
}));
vi.mock('./peer', () => mocks);

const guest: LobbyState = { code: 'ABCDEFGH', token: 'test-seat', role: 'guest', epoch: 2, paired: true, ready: true, sdp: null };
const host: LobbyState = { ...guest, role: 'host' };
const confirmed = (state: LobbyState | null): LobbyResponse => ({ ok: true, state });
const flush = () => vi.advanceTimersByTimeAsync(0);

async function join(state: LobbyState) {
  vi.useFakeTimers();
  await vi.advanceTimersByTimeAsync(10);
  const calls: LobbyRequest[] = [];
  const replies: ((value: LobbyResponse) => void)[] = [];
  vi.stubGlobal('fetch', (_url: string, init: RequestInit) => {
    calls.push(JSON.parse(init.body as string));
    return new Promise<LobbyResponse>(resolve => replies.push(resolve)).then(value =>
      new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } }));
  });
  async function reply(result: LobbyResponse) {
    replies.shift()!(result);
    await flush();
  }
  const end = vi.fn();
  const drive = { membership: vi.fn(), connect: vi.fn(), disconnect: vi.fn(), reliable: () => true, fast: vi.fn(),
    playable: true, finalTick: vi.fn(() => 237) };
  const room = new Room(drive, end);
  const joined = room.enter('match', state.role === 'host' ? undefined : state.code);
  await reply(confirmed(state));
  await joined;
  const events = mocks.createPeer.mock.calls.at(-1)?.[1]!;
  async function poll(ms = 0) {
    await vi.advanceTimersByTimeAsync(ms);
    room.pump(performance.now());
    await flush();
  }
  return { drive, room, calls, reply, end, events, poll };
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
  room.leave(true);
  events.reliable(transfer(2, 237, true));
  await poll();
  expect(calls.at(-1)?.action).toBe('handoff');
  await reply({ ok: false, error: 'unready', message: 'please wait' });
  expect(room.active).toBe(true);
  expect(room.status().note).toBe('please wait');
  room.leave(true);
  events.reliable(transfer(2, 237, true));
  await poll();
  await reply({ ok: false, error: 'stale', message: 'refresh' });
  room.leave(true);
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
  room.leave(true);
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
  room.leave(true);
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
  room.leave(true);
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
  const send = mocks.createPeer.mock.results[0].value.sendReliable;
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
  const send = mocks.createPeer.mock.results[0].value.sendReliable;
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
  room.leave(true);
  expect(drive.finalTick).not.toHaveBeenCalled();
  await poll();
  expect(end).toHaveBeenCalledWith(expect.stringMatching(/expired/));
});
