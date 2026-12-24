import type { IncomingMessage, ServerResponse } from 'node:http';
import { LEASE_MS, LOBBY_PATH, type LobbyResponse } from '../../src/lobby/coordination.ts';
import { createRooms, failure, MAX_BODY, network, STATUS } from '../../src/lobby/rooms.ts';

/** Bodies still on their way, from one address and from all. A slow sender can only use up its own share. */
const OPEN_PER_CALLER = 16;
const OPEN = 256;

/** One local dev/preview process owns all rooms. Restarting the process closes them. */
export function createCoordinator(
  now: () => number = Date.now,
  caller = (req: IncomingMessage) => network(req.socket.remoteAddress ?? ''),
) {
  const rooms = createRooms(now);
  const open = new Map<string, number>();
  let pending = 0;
  let cleanup: NodeJS.Timeout | undefined;

  function tidy(): void {
    if (!rooms.sweep() || cleanup) return;
    cleanup = setTimeout(() => {
      cleanup = undefined;
      tidy();
    }, LEASE_MS);
    cleanup.unref();
  }

  return function lobby(req: IncomingMessage, res: ServerResponse, next: () => void): void {
    const path = req.url?.split('?', 1)[0];
    if (!path?.endsWith(LOBBY_PATH)) return next();

    function reply(result: LobbyResponse): void {
      res.writeHead(result.ok ? 200 : STATUS[result.error], {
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
    const from = caller(req);
    const refused = rooms.welcome(from);
    if (refused) return reply(refused);
    const mine = open.get(from) ?? 0;
    if (pending >= OPEN || mine >= OPEN_PER_CALLER) return reply(failure('busy', 'Too many lobby requests. Please wait a moment.'));
    const tooLarge = failure('invalid', 'Lobby request is too large.');
    if (Number(req.headers['content-length']) > MAX_BODY) return reply(tooLarge);

    pending++;
    open.set(from, mine + 1);
    const chunks: Buffer[] = [];
    let size = 0;
    const timeout = setTimeout(() => req.destroy(), 5000);
    req.once('close', () => {
      clearTimeout(timeout);
      pending--;
      const left = open.get(from)! - 1;
      if (left) open.set(from, left);
      else open.delete(from);
    });
    req.on('data', (chunk: Buffer) => {
      if (size > MAX_BODY) return;
      size += chunk.length;
      if (size > MAX_BODY) return reply(tooLarge);
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (size > MAX_BODY) return;
      reply(rooms.answer(Buffer.concat(chunks).toString('utf8'), from));
      tidy();
    });
  };
}
