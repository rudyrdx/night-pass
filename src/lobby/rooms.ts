/**
 * The rooms: who sits in which seat, for how long, and what may be passed on to the other seat.
 * It knows nothing of Node, Vite or how a request got here. It has two homes: the owner's page (relay.ts) and, for play
 * on one machine, the local server (tools/lobby/coordinator.ts). They read the request and say who is calling.
 * Everything lives in memory and is gone when a room ends.
 */
import {
  CODE_ALPHABET, CODE_LENGTH, LEASE_MS, MAX_MATCH_LENGTH, MAX_SDP_LENGTH,
  type LobbyError, type LobbyMember, type LobbyRequest, type LobbyResponse, type LobbyState,
} from './coordination.ts';

export const MAX_BODY = 96 * 1024; // Also allow JSON escapes in the description.
export const STATUS: Record<string, number> = { invalid: 400, denied: 403, missing: 404, full: 409, mismatch: 409, stale: 409, unready: 409, busy: 429 };

/** From one network: twice what four rooms full of drivers send while they connect. */
const REQUESTS_PER_SECOND = 100;
const INVITES_PER_10_S = 10;
const ROOMS_PER_CALLER = 4;
/** One seat. The game asks ten times a second at most. */
const SEAT_PER_SECOND = 20;
/** From everybody without a seat. A seat never competes with these. */
const VISITS_PER_SECOND = 256;
const VISITOR_INVITES_PER_SECOND = 16;

/** The owner ends the room for both drivers. "leave" hands it to a guest who is ready. */
type Request = LobbyRequest | (LobbyMember & { action: 'close'; epoch: number });

interface Seat {
  token: string;
  caller: string;
  expires: number;
  asked: number;
  since: number;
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

export type LobbyFailure = Extract<LobbyResponse, { ok: false }>;

export function failure(error: LobbyError, message: string): LobbyFailure {
  return { ok: false, error, message };
}

/** One network per IPv4 address or IPv6 /64, which is the least a provider gives to one household. */
export function network(address: string): string {
  const v4 = /(?:^|:)(\d+\.\d+\.\d+\.\d+)$/.exec(address);
  if (v4) return v4[1]!;
  const [head = '', tail] = address.toLowerCase().split('%', 1)[0]!.split('::');
  const groups = head ? head.split(':') : [];
  if (tail !== undefined) {
    const end = tail ? tail.split(':') : [];
    while (groups.length + end.length < 8) groups.push('0');
    groups.push(...end);
  }
  return groups.slice(0, 4).map(g => g.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

/** So many per key in each stretch of time. The table is emptied with every stretch and can never grow large. */
function allowance(ms: number, most: number) {
  const used = new Map<string, number>();
  let end = -Infinity;
  return (key: string, time: number) => {
    if (time >= end || time < end - ms || used.size >= 10_000) {
      end = time + ms;
      used.clear();
    }
    const n = (used.get(key) ?? 0) + 1;
    used.set(key, n);
    return n <= most;
  };
}

const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));

function seat(now: number, caller: string): Seat {
  const token = Array.from(random(32), b => b.toString(16).padStart(2, '0')).join('');
  return { token, caller, expires: now + LEASE_MS, asked: 0, since: now };
}

function changePair(room: Room, guest?: Seat): void {
  room.epoch++;
  room.guest = guest;
  room.ready = false;
  room.offer = room.answer = null;
}

function valid(body: unknown): body is Request {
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
  return action === 'leave' || action === 'handoff' || action === 'ready' || action === 'close';
}

// The alphabet has 32 characters, so five bits of a byte pick one evenly.
export const newCode = () => Array.from(random(CODE_LENGTH), b => CODE_ALPHABET[b & 31]).join('');

export type Rooms = ReturnType<typeof createRooms>;

export function createRooms(now: () => number = Date.now, most = 32, pick = newCode) {
  const rooms = new Map<string, Room>();
  const requests = allowance(1000, REQUESTS_PER_SECOND);
  const invites = allowance(10_000, INVITES_PER_10_S);
  const visits = allowance(1000, VISITS_PER_SECOND);
  const visitorInvites = allowance(1000, VISITOR_INVITES_PER_SECOND);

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
  }

  function create(match: string, caller: string, time: number): LobbyResponse {
    let own = 0;
    for (const room of rooms.values()) if (room.host.caller === caller) own++;
    if (own >= ROOMS_PER_CALLER) return failure('busy', 'Too many rooms are open from your network. Close one first.');
    if (rooms.size >= most) return failure('busy', 'All lobby slots are in use. Try again shortly.');
    let code: string;
    do code = pick();
    while (rooms.has(code));
    const host = seat(time, caller);
    rooms.set(code, { match, epoch: 1, host, ready: false, promoting: false, offer: null, answer: null });
    return { ok: true, state: { code, token: host.token, role: 'host', epoch: 1, paired: false, ready: false, sdp: null } };
  }

  function join(room: Room, match: string, caller: string, time: number) {
    if (room.match !== match) return failure('mismatch', 'Both drivers need the same game build, track and rules.');
    if (room.guest) return failure('full', 'Both seats are already taken.');
    if (room.promoting) return failure('busy', 'The new host is taking over. Try again shortly.');
    changePair(room, seat(time, caller));
    return null;
  }

  /** The seat this token belongs to, if any. Only its holder and this module know it. */
  function holder(request: Request): Seat | undefined {
    if (!('token' in request)) return;
    const room = rooms.get(request.code);
    return room?.host.token === request.token ? room.host
      : room?.guest?.token === request.token ? room.guest : undefined;
  }

  function dispatch(request: Request, caller: string, time: number): LobbyResponse {
    if (request.action === 'create') return create(request.match, caller, time);
    const { code } = request;
    const room = rooms.get(code);
    if (!room) return failure('missing', 'This lobby has closed or the invite code is incorrect.');
    if (request.action === 'join') {
      const refused = join(room, request.match, caller, time);
      if (refused) return refused;
    }

    const member = request.action === 'join' ? room.guest : holder(request);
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
      case 'close':
        if (!host) return failure('denied', 'Only the host can close the lobby.');
        rooms.delete(code);
        return { ok: true, state: null };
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

  /** A driver renews with the token of a seat. Nothing that callers without one do may use up what a seat needs. */
  function admit(request: Request, caller: string, time: number): LobbyResponse | null {
    const busy = failure('busy', 'Too many lobby requests. Please wait a moment.');
    const member = holder(request);
    if (member) {
      if (time - member.since >= 1000 || time < member.since) {
        member.since = time;
        member.asked = 0;
      }
      return ++member.asked > SEAT_PER_SECOND ? busy : null;
    }
    if (!visits('', time)) return busy;
    if (request.action !== 'join' && request.action !== 'create') return null;
    if (!invites(caller, time)) return failure('busy', 'Too many tries from your network. Wait a moment and try again.');
    return visitorInvites('', time) ? null : busy;
  }

  return {
    /** Ask before reading a body. Counts against this caller only. */
    welcome(caller: string): LobbyResponse | null {
      return requests(caller, now()) ? null : failure('busy', 'Too many requests from your network. Please wait a moment.');
    },

    answer(text: string, caller: string): LobbyResponse {
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        return failure('invalid', 'Invalid lobby JSON.');
      }
      if (!valid(body)) return failure('invalid', 'Check the invite code and lobby request fields.');
      const time = now();
      sweep(time);
      return admit(body, caller, time) ?? dispatch(body, caller, time);
    },

    /** The guest of an owner who is gone goes on with the same code and seat, as if the owner had left here. */
    take({ code, token, epoch }: LobbyState, match: string, caller: string): void {
      const time = now();
      rooms.set(code, { match, epoch: epoch + 1, host: { ...seat(time, caller), token }, ready: false, promoting: true, offer: null, answer: null });
    },

    /** Who sits in the guest's seat of this room. */
    guest: (code: string) => rooms.get(code)?.guest?.caller,

    /** This caller's connection has ended. No need to wait until the lease of a guest's seat runs out. */
    gone(caller: string): void {
      for (const room of rooms.values()) if (room.guest?.caller === caller) changePair(room);
    },

    /** Drops what has run out. Returns the number of rooms still open. */
    sweep(): number {
      sweep(now());
      return rooms.size;
    },
  };
}
