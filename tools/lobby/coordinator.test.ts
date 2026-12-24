import { createServer } from 'node:http';
import { connect } from 'node:net';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CODE_ALPHABET, CODE_LENGTH, LEASE_MS, MAX_MATCH_LENGTH, MAX_SDP_LENGTH,
  type LobbyMember, type LobbyRequest, type LobbyResponse, type LobbyState } from '../../src/lobby/coordination';
import { createCoordinator } from './coordinator';

const match = 'local-build|city|11|arcade';
let time: number;
let origin: string;
let server: ReturnType<typeof createServer>;

beforeEach(async () => {
  time = 0;
  const lobby = createCoordinator(() => time);
  server = createServer((req, res) => lobby(req, res, () => res.writeHead(404).end()));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a loopback server');
  origin = 'http://127.0.0.1:' + address.port;
});

afterEach(async () => {
  time += LEASE_MS;
  await new Promise<void>(resolve => server.close(() => resolve()));
});

async function post(body: string, from = origin, type = 'application/json', path = '/night-pass/_lobby'): Promise<LobbyResponse> {
  const response = await fetch(origin + path, {
    method: 'POST', headers: { Origin: from, 'Content-Type': type }, body,
  });
  expect(response.headers.get('cache-control')).toBe('no-store');
  const result = await response.json() as LobbyResponse;
  expect(response.ok).toBe(result.ok);
  return result;
}

const send = (request: LobbyRequest) => post(JSON.stringify(request));
const poll = ({ code, token }: LobbyMember) => state({ action: 'poll', code, token });
const create = () => state({ action: 'create', match });
const join = (code: string) => state({ action: 'join', match, code });
const auth = ({ code, token, epoch }: LobbyState) => ({ code, token, epoch });

async function state(request: LobbyRequest): Promise<LobbyState> {
  const result = await send(request);
  if (!result.ok) throw new Error(result.message);
  if (!result.state) throw new Error('Expected active membership');
  return result.state;
}

async function pair(ready = false) {
  const created = await create();
  const guest = await join(created.code);
  const host = await poll(created);
  if (ready) {
    await state({ ...auth(host), action: 'offer', sdp: 'offer' });
    await state({ ...auth(guest), action: 'answer', sdp: 'answer' });
    await state({ ...auth(guest), action: 'ready' });
  }
  return { host, guest };
}

it('assigns private seats, checks compatibility and binds tokens to the room', async () => {
  const host = await create();
  expect(host.code.length).toBe(CODE_LENGTH);
  expect([...host.code].every(c => CODE_ALPHABET.includes(c))).toBe(true);
  expect(host).toMatchObject({ role: 'host', paired: false, ready: false });
  const request = { action: 'join', code: host.code, match } as const;
  expect(await send({ ...request, match: 'other' })).toMatchObject({ error: 'mismatch' });
  const guest = await join(host.code);
  expect(guest.token).not.toBe(host.token);
  expect(guest).toMatchObject({ role: 'guest', epoch: host.epoch + 1, paired: true });
  expect(await send(request)).toMatchObject({ error: 'full' });
  const other = await create();
  expect(await send({ action: 'poll', code: host.code, token: other.token })).toMatchObject({ error: 'denied' });
  expect(await send({ ...auth(host), action: 'leave' })).toMatchObject({ error: 'stale' });
});

it('retains the owner if the successor has stopped renewing its lease', async () => {
  const { host, guest } = await pair(true);
  time += LEASE_MS / 2 + 1;
  const request = { ...auth(host), action: 'handoff' } as const;
  expect(await send(request)).toMatchObject({ error: 'unready' });
  expect(await poll(host)).toMatchObject({ role: 'host', epoch: host.epoch });
  await poll(guest);
  expect(await send(request)).toMatchObject({ ok: true, state: null });
  expect(await poll(guest)).toMatchObject({ role: 'host', epoch: host.epoch + 1 });
});

it('only exchanges complete descriptions between opposite seats in the current epoch', async () => {
  const { host, guest } = await pair();
  const offer = { ...auth(host), action: 'offer', sdp: 'offer' } as const;
  const answer = { ...auth(guest), action: 'answer', sdp: 'answer' } as const;
  expect(await send(answer)).toMatchObject({ error: 'unready' });
  expect(await send({ ...offer, token: guest.token })).toMatchObject({ error: 'denied' });
  expect((await state(offer)).sdp).toBeNull();
  expect(await send({ ...offer, sdp: 'replacement' })).toMatchObject({ error: 'invalid' });
  const seen = { ...auth(guest), action: 'poll', signaled: true } as const;
  expect((await state(seen)).sdp).toBeNull();
  expect((await state({ ...seen, epoch: guest.epoch - 1 })).sdp).toBe('offer');
  expect((await state(answer)).sdp).toBe('offer');
  expect((await poll(host)).sdp).toBe('answer');
  expect(await send({ ...auth(host), action: 'ready' })).toMatchObject({ error: 'denied' });
  expect(await state({ ...auth(guest), action: 'ready' })).toMatchObject({ ready: true, sdp: null });
  expect(await poll(host)).toMatchObject({ ready: true, sdp: null });
  expect(await send(offer)).toMatchObject({ error: 'unready' });
});

it.each(['leave', 'handoff', 'expiry'] as const)('promotes only a live standby on host %s', async reason => {
  const { host, guest } = await pair(true);
  if (reason === 'expiry') {
    time = LEASE_MS - 1;
    expect((await poll(guest)).role).toBe('guest');
    time = LEASE_MS;
  } else {
    expect(await send({ ...auth(host), action: reason })).toEqual({ ok: true, state: null });
  }
  expect(await send({ action: 'join', code: host.code, match })).toMatchObject({ error: 'busy' });
  const owner = await poll(guest);
  expect(owner).toMatchObject({ epoch: guest.epoch + 1, role: 'host', paired: false, ready: false, sdp: null });
  expect(await send({ ...auth(host), action: 'poll' })).toMatchObject({ error: 'denied' });
  expect(await send({ ...auth(guest), action: 'leave' })).toMatchObject({ error: 'stale' });
  expect(await send({ action: 'join', code: host.code, match })).toMatchObject({ error: 'busy' });
  await state({ ...auth(owner), action: 'poll' });
  const replacement = await join(host.code);
  expect(replacement).toMatchObject({ epoch: owner.epoch + 1, role: 'guest', ready: false, sdp: null });
});

it('blocks unprepared handoff and closes the lobby if the host leaves anyway', async () => {
  const { host, guest } = await pair();
  expect(await send({ ...auth(guest), action: 'ready' })).toMatchObject({ error: 'unready' });
  expect(await send({ ...auth(host), action: 'handoff' })).toMatchObject({ error: 'unready' });
  expect(await send({ ...auth(host), action: 'leave' })).toEqual({ ok: true, state: null });
  expect(await send({ ...auth(guest), action: 'poll' })).toMatchObject({ error: 'missing' });
});

it.each(['leave', 'expiry'] as const)('clears prior recovery rights on guest %s', async reason => {
  const { host, guest } = await pair(true);
  if (reason === 'expiry') {
    time = LEASE_MS - 1;
    await poll(host);
    time = LEASE_MS;
  } else await send({ ...auth(guest), action: reason });
  expect(await poll(host)).toMatchObject({ role: 'host', epoch: host.epoch + 1, paired: false, ready: false });
  const replacement = await join(host.code);
  time += LEASE_MS / 2;
  await poll(replacement);
  time += LEASE_MS / 2;
  expect(await send({ ...auth(replacement), action: 'poll' })).toMatchObject({ error: 'missing' });
});

it('rejects cross-origin, malformed, oversized and query-based requests and passes unrelated URLs through', async () => {
  expect((await fetch(origin + '/elsewhere')).status).toBe(404);
  const body = JSON.stringify({ action: 'create', match });
  expect(await post(body, 'https://other.invalid')).toMatchObject({ error: 'denied' });
  expect(await post(body, origin, 'text/plain')).toMatchObject({ error: 'invalid' });
  expect(await post(body, origin, 'application/json', '/_lobby?x=1')).toMatchObject({ error: 'invalid' });
  for (const input of ['{', 'null', 'x'.repeat(100000)]) expect(await post(input)).toMatchObject({ error: 'invalid' });
  expect(await send({ action: 'create', match: 'x'.repeat(MAX_MATCH_LENGTH + 1) })).toMatchObject({ error: 'invalid' });
  const { host } = await pair();
  expect(await send({ ...auth(host), action: 'offer', sdp: 'x'.repeat(MAX_SDP_LENGTH + 1) })).toMatchObject({ error: 'invalid' });
});

it('still answers the drivers while a stranger holds open every request it can', async () => {
  const lobby = createCoordinator(() => time, req => String(req.headers['x-caller'] ?? 'home'));
  const shared = createServer((req, res) => lobby(req, res, () => res.writeHead(404).end()));
  await new Promise<void>(resolve => shared.listen(0, '127.0.0.1', resolve));
  const { port } = shared.address() as { port: number };
  const host = '127.0.0.1:' + port;
  let refused = 0;
  const held = Array.from({ length: 80 }, () => {
    const socket = connect(port, '127.0.0.1');
    socket.on('error', () => {});
    socket.on('data', data => { if (String(data).startsWith('HTTP/1.1 429')) refused++; });
    socket.write(`POST /_lobby HTTP/1.1\r\nHost: ${host}\r\nOrigin: http://${host}\r\nX-Caller: stranger\r\n`
      + 'Content-Type: application/json\r\nContent-Length: 100\r\n\r\n{');
    return socket;
  });
  try {
    await vi.waitFor(() => expect(refused).toBe(80 - 16));
    const response = await fetch(`http://${host}/_lobby`, {
      method: 'POST', headers: { Origin: `http://${host}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'create', match }),
    });
    expect(await response.json()).toMatchObject({ ok: true, state: { role: 'host' } });
  } finally {
    for (const socket of held) socket.destroy();
    await new Promise<void>(resolve => shared.close(() => resolve()));
  }
});
