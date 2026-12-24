import { randomBytes, randomInt } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  CODE_ALPHABET, CODE_LENGTH, LEASE_MS, LOBBY_PATH, MAX_MATCH_LENGTH, MAX_SDP_LENGTH,
  type LobbyError, type LobbyRequest, type LobbyResponse,
} from '../../src/lobby/coordination.ts';

const MAX_ROOMS = 32;
const MAX_BODY = 96 * 1024; // Also allow JSON escapes in the description.
const status = { invalid: 400, denied: 403, missing: 404, full: 409, mismatch: 409, stale: 409, unready: 409, busy: 429 };

function failure(error: LobbyError, message: string): LobbyResponse {
  return { ok: false, error, message };
}

interface Seat {
  token: string;
  expires: number;
}

interface Room {
  match: string;
  epoch: number;
  host: Seat;
  guest?: Seat;
  ready: boolean;
  promoting: boolean;
  offer: string | null;
  answer: string | null;
}

function seat(now: number): Seat {
  return { token: randomBytes(32).toString('hex'), expires: now + LEASE_MS };
}

function changePair(room: Room, guest?: Seat): void {
  room.epoch++;
  room.guest = guest;
  room.ready = false;
  room.offer = room.answer = null;
}

function valid(body: unknown): body is LobbyRequest {
  if (!body || typeof body !== 'object') return false;
  const { action, match, code, token, epoch, signaled, sdp } = body as Record<string, unknown>;
  if (action === 'create' || action === 'join') {
    if (typeof match !== 'string' || !match.trim() || match.length > MAX_MATCH_LENGTH || /[\x00-\x1F\x7F]/.test(match)) return false;
    if (action === 'create') return true;
  }
  if (typeof code !== 'string' || code.length !== CODE_LENGTH || ![...code].every(c => CODE_ALPHABET.includes(c))) return false;
  if (action === 'join') return true;
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return false;
  const hasEpoch = typeof epoch === 'number' && Number.isSafeInteger(epoch) && epoch > 0;
  if (action === 'poll') return (epoch === undefined || hasEpoch) && (signaled === undefined || typeof signaled === 'boolean');
  if (!hasEpoch) return false;
  if (action === 'offer' || action === 'answer') {
    return typeof sdp === 'string' && sdp.length <= MAX_SDP_LENGTH && !!sdp.trim() && !sdp.includes('\0');
  }
  return action === 'leave' || action === 'handoff' || action === 'ready';
}

/** One local dev/preview process owns all rooms. Restarting the process closes them. */
export function createCoordinator(now: () => number = Date.now) {
  const rooms = new Map<string, Room>();
  let cleanup: NodeJS.Timeout | undefined;

  function depart(code: string, room: Room): void {
    if (!room.guest || !room.ready) {
      rooms.delete(code);
      return;
    }
    room.host = room.guest;
    room.promoting = true;
    changePair(room);
  }

  function sweep(time: number): void {
    for (const [code, room] of rooms) {
      // Check both seats before considering a transfer. A dead standby cannot inherit.
      if (room.guest && room.guest.expires <= time) changePair(room);
      if (room.host.expires <= time) depart(code, room);
    }
    if (rooms.size && !cleanup) {
      cleanup = setTimeout(() => {
        cleanup = undefined;
        sweep(now());
      }, LEASE_MS);
      cleanup.unref();
    }
  }

  function dispatch(request: LobbyRequest): LobbyResponse {
    const time = now();
    sweep(time);
    if (request.action === 'create') {
      if (rooms.size >= MAX_ROOMS) return failure('busy', 'All lobby slots are in use. Try again shortly.');
      let code: string;
      do {
        code = Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
      } while (rooms.has(code));
      const host = seat(time);
      rooms.set(code, { match: request.match, epoch: 1, host, ready: false, promoting: false, offer: null, answer: null });
      sweep(time);
      return { ok: true, state: { code, token: host.token, role: 'host', epoch: 1, paired: false, ready: false, sdp: null } };
    }

    const { code } = request;
    const room = rooms.get(code);
    if (!room) return failure('missing', 'This lobby has closed or the invite code is incorrect.');
    if (request.action === 'join') {
      if (room.match !== request.match) return failure('mismatch', 'Both drivers need the same game build, track and rules.');
      if (room.guest) return failure('full', 'Both seats are already taken.');
      if (room.promoting) return failure('busy', 'The new host is taking over. Try again shortly.');
      changePair(room, seat(time));
    }

    const member = request.action === 'join' ? room.guest
      : room.host.token === request.token ? room.host
      : room.guest?.token === request.token ? room.guest : undefined;
    if (!member) return failure('denied', 'Your seat is no longer active. Join again with an invite.');
    const host = member === room.host;
    if (request.action !== 'join' && request.action !== 'poll' && request.epoch !== room.epoch) {
      return failure('stale', 'Lobby membership changed. Refresh the lobby before continuing.');
    }
    switch (request.action) {
      case 'poll':
        // Open the other seat only once the successor has seen the new authority epoch.
        if (host && request.epoch === room.epoch) room.promoting = false;
        break;
      case 'handoff':
      case 'leave':
        if (request.action === 'handoff') {
          if (!host) return failure('denied', 'Only the host can hand over the lobby.');
          if (!room.ready) return failure('unready', 'Wait for the guest to accept a recovery checkpoint.');
          // Direct packets can still reach a guest who has lost access to this coordinator.
          // Keep the owner until the guest can observe the new epoch before its lease expires.
          if (!room.guest || room.guest.expires - time < LEASE_MS / 2) {
            return failure('unready', 'Wait for the guest to reconnect before transferring.');
          }
        }
        if (host) depart(code, room);
        else changePair(room);
        return { ok: true, state: null };
      case 'ready':
        if (host) return failure('denied', 'Only the guest can confirm a checkpoint.');
        if (!room.ready && !room.answer) return failure('unready', 'Finish connecting before confirming recovery.');
        room.ready = true;
        room.offer = room.answer = null;
        break;
      case 'offer':
      case 'answer':
        if (host !== (request.action === 'offer')) return failure('denied', 'The other driver sends this description.');
        if (!room.guest || room.ready || (!host && !room.offer)) return failure('unready', 'This lobby is not waiting for that description.');
        if (room[request.action] && room[request.action] !== request.sdp) return failure('invalid', 'A different description was already sent.');
        room[request.action] = request.sdp;
        break;
    }
    member.expires = time + LEASE_MS;
    const sent = request.action === 'poll' && request.signaled && request.epoch === room.epoch;
    return { ok: true, state: {
      code, token: member.token, role: host ? 'host' : 'guest', epoch: room.epoch,
      paired: !!room.guest, ready: room.ready, sdp: sent ? null : host ? room.answer : room.offer,
    } };
  }

  // Keep all limits process-wide so many different client addresses cannot grow a counter table.
  let windowEnd = 0;
  let requests = 0;
  let invites = 0;
  let pending = 0;
  return function lobby(req: IncomingMessage, res: ServerResponse, next: () => void): void {
    const path = req.url?.split('?', 1)[0];
    if (!path?.endsWith(LOBBY_PATH)) return next();

    function reply(result: LobbyResponse): void {
      res.writeHead(result.ok ? 200 : status[result.error], {
        'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify(result));
    }

    const { origin, host } = req.headers;
    const secure = 'encrypted' in req.socket && req.socket.encrypted;
    if (!host || origin !== (secure ? 'https://' : 'http://') + host) {
      return reply(failure('denied', 'Open the lobby from the game server.'));
    }
    if (req.method !== 'POST' || path !== req.url || req.headers['content-encoding']
      || !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? '')) {
      return reply(failure('invalid', 'Send a JSON POST without query parameters.'));
    }
    const time = now();
    if (time >= windowEnd) {
      windowEnd = time + 1000;
      requests = invites = 0;
    }
    const busy = failure('busy', 'Too many lobby requests. Please wait a moment.');
    if (++requests > 256 || pending >= 64) return reply(busy);
    const tooLarge = failure('invalid', 'Lobby request is too large.');
    if (Number(req.headers['content-length']) > MAX_BODY) return reply(tooLarge);

    pending++;
    const chunks: Buffer[] = [];
    let size = 0;
    const timeout = setTimeout(() => req.destroy(), 5000);
    req.once('close', () => {
      clearTimeout(timeout);
      pending--;
    });
    req.on('data', (chunk: Buffer) => {
      if (size > MAX_BODY) return;
      size += chunk.length;
      if (size > MAX_BODY) return reply(tooLarge);
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (size > MAX_BODY) return;
      let body: unknown;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        return reply(failure('invalid', 'Invalid lobby JSON.'));
      }
      if (!valid(body)) return reply(failure('invalid', 'Check the invite code and lobby request fields.'));
      if ((body.action === 'join' || body.action === 'create') && ++invites > 16) return reply(busy);
      reply(dispatch(body));
    });
  };
}
