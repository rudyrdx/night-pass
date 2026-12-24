/**
 * The lobby without a server of ours. Trystero lets the two browsers find each other over public relays and connects
 * them directly. The rules of the room (rooms.ts) run in the owner's page, and the guest asks them over that connection.
 * If the owner is gone, a guest who has a confirmed car goes on with the same room in its own page.
 *
 * Trystero carries the short questions and answers of the room and nothing else. The cars have two channels of their
 * own on the same connection (peer.ts). Whatever the other browser says is checked here or in rooms.ts first.
 */
import { getRelaySockets, joinRoom, type MessageAction, type RequestAction, type Room as Meeting } from 'trystero';
import { LEASE_MS, type LobbyError, type LobbyRequest, type LobbyResponse, type LobbyState } from './coordination';
import { CHANNELS, NO_ROUTE, openChannels, preparePeer } from './peer';
import { createRooms, newCode, type LobbyFailure, type Rooms } from './rooms';
import type { LobbyService } from './service';

const APP = 'rudyrdx.github.io/night-pass';
const ROUNDS = 600_000;
/** Until one relay answers at least. */
const RELAYS_MS = 10_000;
/** Until the owner is found and connected. A route that does not work shows after some 15 to 25 seconds. */
const FIND_MS = 30_000;
const ANSWER_MS = 2000;
/** An owner who leaves so many milliseconds of questions unanswered is gone. The guest's own lease must still hold then. */
const SILENT_MS = LEASE_MS - 1600;
/** One more with every driver who comes or goes. Beyond this somebody made it up, and it would not fit the packets for long. */
const LAST_EPOCH = 1e6;
/** The relays pass on what is a minute old at most, by each browser's own clock. */
const CLOCK_MS = 60_000;
/** How long a waiting owner is told that somebody could not get through. */
const NOTICE_MS = 20_000;

const SELF = 'self';
const OWNER = 'owner?';
const CLOSED = 'closed';

type Trouble = LobbyError | 'unavailable' | 'blocked' | 'clock';
/** Our own words for every answer. What the other browser writes is never shown. */
const TEXT: Record<Trouble, string> = {
  missing: 'Nobody has this room open. Check the code, and ask the other driver to stay in the room.',
  full: 'Both seats are already taken.',
  mismatch: 'Both drivers need the same version of the game, the same course, handling and gearbox.',
  busy: 'The room is busy. Try again in a moment.',
  denied: 'Your seat is no longer active. Join again with the code.',
  stale: 'The room has changed.',
  unready: 'The other driver is not ready for that yet.',
  invalid: 'The room did not understand this request.',
  unavailable: 'No connection to the relays that bring two drivers together. Check your internet connection, or try again later.',
  blocked: NO_ROUTE,
  clock: 'The clock of this device is wrong by more than a minute, and the relays need it. Set it and try again.',
};
const GONE = 'The other driver has closed the room.';
const trouble = (error: Trouble, message = TEXT[error]): LobbyFailure => ({ ok: false, error: error as LobbyError, message });

/**
 * Where the two meet. The relays see the name only as a plain SHA-256, and whoever runs one has all the time in the
 * world to guess eight characters. So name and password both come from the code the slow way.
 */
export async function meeting(code: string) {
  const text = (s: string) => new TextEncoder().encode(s);
  const key = await crypto.subtle.importKey('raw', text(code), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: text(APP), iterations: ROUNDS }, key, 512));
  const hex = Array.from(bits, b => b.toString(16).padStart(2, '0')).join('');
  return { name: hex.slice(0, 64), password: hex.slice(64) };
}

/** How far this device's clock is off, by the site's own server. 0 if that cannot be told. */
async function clockError(): Promise<number> {
  try {
    const { headers } = await fetch(import.meta.env.BASE_URL, {
      method: 'HEAD', cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(4000),
    });
    const date = Date.parse(headers.get('Date') ?? ''), now = Date.now();
    // An answer out of a cache can be older by its age.
    return Math.max(0, date - now, now - date - (Number(headers.get('Age')) || 0) * 1000) || 0;
  } catch {
    return 0;
  }
}

/** Relays of our own, if ever needed: addresses separated by commas, set for a build. Trystero's list otherwise. */
export function relayUrls(list: unknown = import.meta.env.VITE_LOBBY_RELAYS): string[] | undefined {
  const urls = String(list || '').split(',').map(url => url.trim()).filter(url => /^wss?:\/\//.test(url));
  return urls.length ? urls : undefined;
}

/** An answer of the owner's page, taken apart and put together again. Null if it is not one. */
export function readAnswer(text: unknown, code: string, before?: LobbyState): LobbyResponse | null {
  if (typeof text !== 'string' || text.length > 1024) return null;
  let answer: Record<string, unknown> | null;
  try {
    answer = JSON.parse(text);
  } catch {
    return null;
  }
  if (!answer || typeof answer !== 'object') return null;
  if (answer.ok === false) {
    const { error } = answer;
    return typeof error === 'string' && Object.hasOwn(TEXT, error) ? trouble(error as Trouble) : null;
  }
  if (answer.ok !== true) return null;
  if (answer.state === null) return { ok: true, state: null };
  if (!answer.state || typeof answer.state !== 'object') return null;
  const { token, role, epoch, paired, ready, sdp } = answer.state as Record<string, unknown>;
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token) || (before && token !== before.token)) return null;
  if (typeof epoch !== 'number' || !Number.isSafeInteger(epoch) || epoch < (before?.epoch ?? 1) || epoch > LAST_EPOCH) return null;
  if ((role !== 'host' && role !== 'guest') || typeof paired !== 'boolean' || typeof ready !== 'boolean') return null;
  if (sdp !== null && sdp !== CHANNELS) return null;
  return { ok: true, state: { code, token, role, epoch, paired, ready, sdp } };
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** `net` is Trystero. The tests bring their own. */
export function relayService(net = { joinRoom, getRelaySockets }): LobbyService {
  let meet: Meeting | undefined;
  let desk: RequestAction<string, string>;
  let notice: MessageAction<string>;
  let code = '';
  let match = '';
  /** The rules, while this page owns the room. */
  let rooms: Rooms | undefined;
  /** The peer that owns it, while this page is the guest, and what it said last. */
  let owner = '';
  let seat: LobbyState | undefined;
  let confirmed = false;
  let unanswered = 0;
  /** When a direct connection to somebody last failed. */
  let blocked = 0;
  let shut = false;
  let closed = false;
  let link: (ReturnType<typeof openChannels> & { id: string }) | undefined;
  let endOwner = () => {};
  const ownerGone = new Promise<null>(resolve => { endOwner = () => resolve(null); });

  const reachable = () => Object.values(net.getRelaySockets()).some(socket => socket.readyState === 1);

  function left(id: string) {
    if (link?.id === id) link.lost();
    rooms?.gone(id);
    if (id === owner) endOwner();
  }

  /** Questions from the other browser. */
  function serve(question: unknown, id: string): string {
    if (question === OWNER) return rooms ? 'yes' : 'no';
    if (!rooms || typeof question !== 'string') return JSON.stringify(trouble('missing'));
    return JSON.stringify(rooms.welcome(id) ?? rooms.answer(question, id));
  }

  /** The owner is gone. Go on with its room if there is a car to go on with, as the coordinator would decide. */
  function takeOver(request: LobbyRequest): LobbyResponse {
    owner = '';
    if (!seat || !confirmed || shut || seat.epoch >= LAST_EPOCH) return trouble('missing', GONE);
    rooms = createRooms(Date.now, 1, () => code);
    rooms.take(seat, match, SELF);
    return rooms.answer(JSON.stringify(request), SELF);
  }

  async function find(failed: () => Trouble | undefined): Promise<LobbyFailure | null> {
    const start = performance.now();
    const next = new Map<string, number>();
    while (!closed && performance.now() - start < FIND_MS) {
      for (const id of Object.keys(meet!.getPeers())) {
        if ((next.get(id) ?? 0) > performance.now()) continue;
        const answer = await desk.request(OWNER, { target: id, timeoutMs: ANSWER_MS }).catch(() => '');
        if (closed) break;
        if (answer === 'yes') {
          owner = id;
          return null;
        }
        next.set(id, performance.now() + 1000); // Another guest. It may own the room soon.
      }
      const reason = failed();
      if (reason) return trouble(reason);
      if (performance.now() - start > RELAYS_MS && !reachable()) return trouble('unavailable');
      await sleep(100);
    }
    return trouble('missing');
  }

  return {
    async open(invite) {
      try {
        preparePeer().close(); // The first one can block the main thread. Not in the middle of a drive.
      } catch {
        return trouble('unavailable', 'WebRTC is unavailable in this browser.');
      }
      code = invite ?? newCode();
      const clock = clockError();
      const { name, password } = await meeting(code);
      if (closed) return trouble('missing');
      let failed: Trouble | undefined;
      try {
        // No identity is kept, and no more is taken in than a question or an answer needs.
        meet = net.joinRoom({ appId: APP, password, identity: 'none', maxReceiveBytes: 4096,
          relayConfig: { warnOnRelayFailure: false, ...(relayUrls() && { urls: relayUrls() }) } }, name);
        meet.onError(({ code: reason }) => {
          if (reason === 'relay-failed') failed = 'unavailable';
          else if (reason === 'peer-connect-failed') blocked = performance.now();
        });
        meet.onPeerLeave(({ peerId }) => left(peerId));
        desk = meet.makeAction<string, string>('desk', { kind: 'request' });
        desk.onRequest((question, { peerId }) => serve(question, peerId));
        notice = meet.makeAction<string>('notice');
        notice.onMessage((text, { peerId }) => {
          if (peerId !== owner || text !== CLOSED) return;
          shut = true;
          endOwner();
        });
      } catch {
        return trouble('unavailable');
      }

      let result: LobbyFailure | null = null;
      if (invite) {
        // It may have been somebody else, whose page hung. Give the owner's a moment more.
        result = await find(() => failed ?? (blocked && performance.now() - blocked > 3000 ? 'blocked' : undefined));
      } else {
        rooms = createRooms(Date.now, 1, () => code);
        const start = performance.now();
        while (!closed && !failed && !reachable() && performance.now() - start < RELAYS_MS) await sleep(50);
        if (!reachable()) result = trouble('unavailable');
      }
      // Two clocks a little off in opposite ways are too much together.
      const off = await clock;
      return off > CLOCK_MS || (result?.error === 'missing' && off > CLOCK_MS / 3) ? trouble('clock') : result;
    },

    async ask(request) {
      if (closed) throw new Error('The lobby is closed');
      if (request.action === 'create' || request.action === 'join') match = request.match;
      if (rooms) {
        const guest = rooms.guest(code);
        const result = rooms.answer(JSON.stringify(request), SELF);
        // Leaving hands the room to the guest. Closing has to be said, or it would do the same.
        if ((request as { action: string }).action === 'close' && result.ok && guest) {
          await Promise.race([notice.send(CLOSED, { target: guest }).catch(() => {}), sleep(300)]);
        }
        // Somebody found this room and could not get through. The owner would wait and never know.
        const missed = result.ok && result.state && !result.state.paired && blocked && performance.now() - blocked < NOTICE_MS;
        return missed ? { ok: true, state: Object.assign(result.state!, { trouble: 'blocked' }) } : result;
      }
      if (request.action === 'ready') confirmed = true;
      unanswered ||= performance.now();
      const silent = setTimeout(endOwner, unanswered + SILENT_MS - performance.now());
      try {
        const text = owner && await Promise.race([
          ownerGone, desk.request(JSON.stringify(request), { target: owner, timeoutMs: ANSWER_MS })]);
        if (!text) return takeOver(request);
        const answer = readAnswer(text, code, seat);
        if (!answer) throw new Error('Not an answer');
        unanswered = 0;
        if (!answer.ok || !answer.state) return answer;
        if (answer.state.role === 'host') return takeOver(request); // The old owner said so itself.
        if (seat?.epoch !== answer.state.epoch) confirmed = false;
        return { ok: true, state: seat = answer.state };
      } finally {
        clearTimeout(silent);
      }
    },

    link(host, epoch, events) {
      const id = (host ? rooms?.guest(code) : owner) ?? '';
      link = Object.assign(openChannels(meet?.getPeers()[id]?.connection, host, epoch, events), { id });
      return link;
    },

    close() {
      if (closed) return;
      closed = true;
      endOwner();
      void meet?.leave().catch(() => {});
    },
  };
}
