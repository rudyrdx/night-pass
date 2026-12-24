import { readFileSync } from 'node:fs';
import { beforeEach, expect, it } from 'vitest';
import { LEASE_MS, type LobbyResponse, type LobbyState } from './coordination';
import { createRooms, network } from './rooms';

const match = 'build|city|arcade';
let time: number;
let rooms: ReturnType<typeof createRooms>;

beforeEach(() => {
  time = 1000;
  rooms = createRooms(() => time);
});

const ask = (body: object, caller = 'home') => rooms.answer(JSON.stringify(body), caller);
const seat = ({ code, token, epoch }: LobbyState) => ({ code, token, epoch });
function state(result: LobbyResponse): LobbyState {
  if (!result.ok) throw new Error(result.message);
  if (!result.state) throw new Error('Expected a seat');
  return result.state;
}
const create = (caller?: string) => state(ask({ action: 'create', match }, caller));
const join = (code: string, caller?: string) => state(ask({ action: 'join', code, match }, caller));

it('needs nothing from Node or the page it is reached from', () => {
  const source = ['src/lobby/rooms.ts', 'src/lobby/coordination.ts'].map(f => readFileSync(f, 'utf8')).join();
  expect([...source.matchAll(/from '([^']+)'/g)].map(m => m[1])).toEqual(['./coordination.ts']);
  expect(source).not.toMatch(/\b(process|Buffer|NodeJS|window|document|setTimeout|console)\b/);
});

it('counts one IPv4 address or one IPv6 /64 as one caller', () => {
  expect(network('203.0.113.7')).toBe('203.0.113.7');
  expect(network('::ffff:203.0.113.7')).toBe('203.0.113.7');
  expect(network('2001:DB8:0:12:aaaa::1')).toBe('2001:db8:0:12::/64');
  expect(network('2001:db8::12:0:0:0:1')).toBe('2001:db8:0:12::/64');
  expect(network('2001:db8:0:0012:1:2:3:4')).toBe('2001:db8:0:12::/64');
  expect(network('2001:db8:0:13::1')).not.toBe(network('2001:db8:0:12::1'));
  expect(network('fe80::1%eth0')).toBe(network('fe80::2%eth1'));
  expect(network('::1')).toBe('0:0:0:0::/64');
});

it('keeps both seats alive while strangers without one ask as fast as they can', () => {
  const host = create(), guest = join(host.code, 'friend');
  const lie = { action: 'poll', code: host.code, token: '0'.repeat(64) };
  for (let second = 0; second < 10; second++) {
    time += 1000;
    const answers = new Set<string>();
    for (let i = 0; i < 400; i++) {
      const caller = 'stranger ' + i % 8;
      const refused = rooms.welcome(caller);
      const result = refused ?? ask(i % 2 ? lie : { action: 'join', code: 'AAAAAAAA', match }, caller);
      if (!result.ok) answers.add(result.error);
    }
    expect(answers).toContain('busy');
    expect(rooms.welcome('home')).toBeNull();
    expect(state(ask({ ...seat(guest), action: 'poll' }, 'friend'))).toMatchObject({ role: 'guest', paired: true });
    expect(state(ask({ ...seat(guest), token: host.token, action: 'poll' })).role).toBe('host');
  }
  // One network alone is stopped before its body is read.
  time += 1000;
  let read = 0;
  for (let i = 0; i < 500; i++) if (!rooms.welcome('stranger 0')) read++;
  expect(read).toBe(100);
  expect(rooms.welcome('home')).toBeNull();
});

it('does not let one network fill the rooms or use up the tries of others', () => {
  const own = Array.from({ length: 4 }, () => create('stranger'));
  expect(ask({ action: 'create', match }, 'stranger')).toMatchObject({ error: 'busy', message: expect.stringContaining('your network') });
  const room = create('home');
  // The fifth try was the refused room. After ten of them every further one waits, right code or not.
  for (let i = 0; i < 5; i++) expect(ask({ action: 'join', code: 'AAAAAAAA', match }, 'stranger')).toMatchObject({ error: 'missing' });
  for (let i = 0; i < 30; i++) expect(ask({ action: 'join', code: room.code, match }, 'stranger')).toMatchObject({ error: 'busy' });
  expect(join(room.code, 'friend')).toMatchObject({ role: 'guest', paired: true });
  time += 5000;
  for (const s of own) state(ask({ ...seat(s), action: 'poll' }, 'stranger'));
  time += 5000;
  expect(ask({ action: 'create', match }, 'stranger')).toMatchObject({ error: 'busy' });
  expect(ask({ ...seat(own[0]!), action: 'close' }, 'stranger')).toEqual({ ok: true, state: null });
  create('stranger');
});

it('counts a room for the driver who took it over', () => {
  const lent = Array.from({ length: 4 }, () => {
    const host = create('first'), guest = join(host.code, 'second');
    const at = { epoch: guest.epoch, code: host.code };
    state(ask({ ...at, token: host.token, action: 'offer', sdp: 'o' }));
    state(ask({ ...at, token: guest.token, action: 'answer', sdp: 'a' }));
    state(ask({ ...at, token: guest.token, action: 'ready' }));
    return { ...at, token: host.token };
  });
  expect(ask({ action: 'create', match }, 'first')).toMatchObject({ error: 'busy' });
  for (const s of lent) expect(ask({ ...s, action: 'leave' }, 'first')).toEqual({ ok: true, state: null });
  create('first');
  expect(ask({ action: 'create', match }, 'second')).toMatchObject({ error: 'busy' });
});

it('slows a driver who floods without touching the other one', () => {
  const host = create(), guest = join(host.code, 'friend');
  const poll = { ...seat(guest), action: 'poll' };
  let served = 0;
  for (let i = 0; i < 60; i++) if (ask(poll, 'friend').ok) served++;
  expect(served).toBe(20);
  expect(state(ask({ ...poll, token: host.token })).role).toBe('host');
  time += 1000;
  expect(ask(poll, 'friend').ok).toBe(true);
});

it('closes a room for both drivers, on the word of the owner only', () => {
  const host = create(), guest = join(host.code);
  const at = { code: host.code, epoch: guest.epoch };
  expect(ask({ ...at, token: guest.token, action: 'close' })).toMatchObject({ error: 'denied' });
  expect(ask({ ...seat(host), action: 'close' })).toMatchObject({ error: 'stale' });
  state(ask({ ...at, token: host.token, action: 'offer', sdp: 'o' }));
  state(ask({ ...at, token: guest.token, action: 'answer', sdp: 'a' }));
  state(ask({ ...at, token: guest.token, action: 'ready' })); // "leave" would now make the guest the owner.
  expect(ask({ ...at, token: host.token, action: 'close' })).toEqual({ ok: true, state: null });
  expect(ask({ ...at, token: guest.token, action: 'poll' })).toMatchObject({ error: 'missing' });
  expect(rooms.sweep()).toBe(0);
});

it('goes on under the same code in another place, and seats a replacement there', () => {
  const host = create(), guest = join(host.code, 'friend');
  const next = createRooms(() => time, 1);
  next.take(guest, match, 'home');
  const poll = { ...seat(guest), action: 'poll' };
  const late = JSON.stringify({ ...seat(guest), action: 'ready' });
  expect(next.answer(late, 'home')).toMatchObject({ error: 'stale' });
  const invite = JSON.stringify({ action: 'join', code: host.code, match });
  expect(next.answer(invite, 'third')).toMatchObject({ error: 'busy' }); // Not before the new owner knows.
  const owner = state(next.answer(JSON.stringify(poll), 'home'));
  expect(owner).toMatchObject({ role: 'host', epoch: guest.epoch + 1, token: guest.token, paired: false, ready: false });
  next.answer(JSON.stringify({ ...poll, epoch: owner.epoch }), 'home');
  expect(state(next.answer(invite, 'third'))).toMatchObject({ role: 'guest', epoch: guest.epoch + 2 });
  expect(next.guest(host.code)).toBe('third');
  next.gone('home');
  expect(next.guest(host.code)).toBe('third');
  next.gone('third');
  expect(next.guest(host.code)).toBeUndefined();
  expect(state(next.answer(JSON.stringify(poll), 'home'))).toMatchObject({ paired: false, epoch: owner.epoch + 2 });
});

it('forgets a room when both leases have run out', () => {
  const host = create();
  join(host.code);
  expect(rooms.sweep()).toBe(1);
  time += LEASE_MS;
  expect(rooms.sweep()).toBe(0);
});
