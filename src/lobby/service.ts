import { LOBBY_PATH, type LobbyRequest, type LobbyResponse } from './coordination';
import { createPeer, preparePeer, type Peer, type PeerEvents } from './peer';
import { relayService } from './relay';
import { failure, type LobbyFailure } from './rooms';

const REQUEST_MS = 2200;

/** How a room is reached. The rules are the same everywhere (rooms.ts), the way to them is not. */
export interface LobbyService {
  /** All that can take long and needs no seat yet: reach the relays, find the owner. A failure to show, or null to go on. */
  open(code?: string): Promise<LobbyFailure | null>;
  /** Rejects when no answer came. That grants and revokes nothing: ask again while the lease holds. `last`: the page is going away. */
  ask(request: LobbyRequest, last?: boolean): Promise<LobbyResponse>;
  /** The link to the driver this seat is paired with. */
  link(host: boolean, epoch: number, events: PeerEvents): Peer;
  /** Once, at the end. Also ends an `open` that is still looking. */
  close(): void;
}

/** `pnpm lobby`: the coordinator of the local server, for play on one machine or one network. Nobody else is asked. */
export function localService(): LobbyService {
  let prepared: RTCPeerConnection | undefined;
  return {
    async open() {
      // The first RTCPeerConnection can block the main thread. Prepare it before the lease and the driving clock start.
      try {
        prepared = preparePeer();
        return null;
      } catch {
        return failure('denied', 'WebRTC is unavailable in this browser.');
      }
    },
    async ask(request, last = false) {
      const response = await fetch(import.meta.env.BASE_URL + LOBBY_PATH.slice(1), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'omit',
        body: JSON.stringify(request), signal: AbortSignal.timeout(REQUEST_MS), keepalive: last, redirect: 'error',
      });
      if (!response.headers.get('Content-Type')?.includes('application/json')) throw new Error('Lobby service unavailable');
      return response.json();
    },
    link(host, _epoch, events) {
      const peer = createPeer(host, events, prepared);
      prepared = undefined;
      return peer;
    },
    close() {
      prepared?.close();
      prepared = undefined;
    },
  };
}

export const lobbyService = (): LobbyService => import.meta.env.MODE === 'lobby' ? localService() : relayService();
