import { LOBBY_PATH, type LobbyRequest, type LobbyResponse } from './coordination';
import { createPeer, preparePeer, type PeerEvents } from './peer';

export type LobbyFailure = Extract<LobbyResponse, { ok: false }>;
export type Peer = ReturnType<typeof createPeer>;

/** Whoever brings the two drivers together and keeps the seats. */
export interface LobbyService {
  /** All that can take long and needs no seat. A failure to show, or null to go on. */
  open(code?: string): Promise<LobbyFailure | null>;
  /** One request. Rejects when there is no answer: try again while the lease holds. `last`: the page is going away. */
  ask(request: LobbyRequest, last?: boolean): Promise<LobbyResponse>;
  /** The direct connection of one pairing. */
  link(host: boolean, epoch: number, events: PeerEvents): Peer;
  /** Once, at the end. */
  close(): void;
}

/** The coordinator that `pnpm lobby` runs beside the game. */
export function lobbyService(): LobbyService {
  let prepared: RTCPeerConnection | undefined;
  return {
    async open() {
      prepared = preparePeer();
      return null;
    },
    async ask(request, last = false) {
      const response = await fetch(import.meta.env.BASE_URL + LOBBY_PATH.slice(1), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'omit',
        body: JSON.stringify(request), signal: AbortSignal.timeout(2200), keepalive: last, redirect: 'error',
      });
      if (!response.headers.get('Content-Type')?.includes('application/json')) throw new Error('Not the lobby service');
      return response.json() as Promise<LobbyResponse>;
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
