/** Same-origin JSON POST. Credentials and session descriptions stay in the body. */
export const LOBBY_PATH = '/_lobby';
export const LEASE_MS = 6000;
export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const CODE_LENGTH = 8;
export const MAX_MATCH_LENGTH = 256;
export const MAX_SDP_LENGTH = 65536;

export type LobbyRole = 'host' | 'guest';
export type LobbyMember = { code: string; token: string };
export type LobbyRequest =
  | { action: 'create'; match: string }
  | { action: 'join'; code: string; match: string }
  | (LobbyMember & (
    | { action: 'poll'; epoch?: number; signaled?: boolean }
    | { action: 'leave' | 'handoff' | 'ready'; epoch: number }
    | { action: 'offer' | 'answer'; epoch: number; sdp: string }
  ));

export type LobbyState = LobbyMember & {
  role: LobbyRole;
  epoch: number;
  paired: boolean;
  /** The guest has accepted a usable checkpoint in this epoch. */
  ready: boolean;
  /** The other seat's description, if still needed. */
  sdp: string | null;
};

export type LobbyError = 'invalid' | 'denied' | 'missing' | 'full' | 'mismatch' | 'stale' | 'unready' | 'busy';
export type LobbyResponse =
  | { ok: true; state: LobbyState | null } // null after leave or handoff
  | { ok: false; error: LobbyError; message: string };
