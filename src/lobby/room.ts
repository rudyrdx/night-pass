import {
  LEASE_MS, LOBBY_PATH, type LobbyMember, type LobbyRequest, type LobbyResponse, type LobbyState,
} from './coordination';
import type { Drive } from './drive';
import { readTransfer, transfer } from './packets';
import { createPeer, preparePeer } from './peer';

const REQUEST_MS = 2200;
const POLL_MS = 800;
// A final in-flight owner request can renew the lease after the direct connection drops.
const RECOVERY_MS = LEASE_MS + REQUEST_MS + POLL_MS;
const TRANSFER_MS = 2500;

async function post(request: LobbyRequest, keepalive = false): Promise<LobbyResponse> {
  const response = await fetch(import.meta.env.BASE_URL + LOBBY_PATH.slice(1), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'omit',
    body: JSON.stringify(request), signal: AbortSignal.timeout(REQUEST_MS), keepalive, redirect: 'error',
  });
  if (!response.headers.get('Content-Type')?.includes('application/json')) throw new Error('Lobby service unavailable');
  return response.json();
}

/** The coordinator alone changes the host and pairing. Timers can only suspend or close a seat. */
export class Room {
  private state?: LobbyState;
  private peer?: ReturnType<typeof createPeer>;
  private prepared?: RTCPeerConnection;
  private connected = false;
  private signaled = false;
  private offer?: string;
  private lastCheckpoint = 0;
  private lastOpen = 0;
  private nextPoll = 0;
  private leaseEnd = 0;
  private wallEnd = 0;
  private refresh = false;
  private busy = false;
  private exit?: 'leave' | 'handoff';
  private transfer?: { tick: number; until?: number };
  private ended = false;
  private interrupted = 0;
  private note = '';

  constructor(
    private readonly drive: Pick<Drive, 'membership' | 'connect' | 'disconnect' | 'fast' | 'reliable' | 'playable' | 'finalTick'>,
    private readonly onEnd: (message: string) => void,
  ) {}

  async enter(match: string, code?: string) {
    // The first RTCPeerConnection can block the main thread. Prepare it after opt-in,
    // before the lease and driving clock start. No offer until a second driver joins.
    try {
      this.prepared = preparePeer();
    } catch {
      return this.finish('WebRTC is unavailable in this browser.');
    }
    const start = performance.now(), wall = Date.now();
    try {
      const result = await post(code ? { action: 'join', code, match } : { action: 'create', match });
      if (!result.ok) return this.finish(result.message);
      if (!result.state) return this.finish('Could not open the lobby.');
      if (this.ended) {
        const { code, token, epoch } = result.state;
        void post({ action: 'leave', code, token, epoch }, true).catch(() => {});
        return;
      }
      this.apply(result.state, start, wall);
    } catch {
      this.finish('Cannot reach the lobby service. Start the game with pnpm lobby.');
    }
  }

  private member(): LobbyMember {
    return { code: this.state!.code, token: this.state!.token };
  }

  private apply(state: LobbyState, sent: number, wall: number) {
    if (performance.now() >= sent + LEASE_MS || Date.now() >= wall + LEASE_MS) {
      return this.finish('Lobby confirmation arrived too late.');
    }
    const changed = this.state?.epoch !== state.epoch;
    const promoted = this.state?.role === 'guest' && state.role === 'host';
    this.state = state;
    // Start at the time the request left this browser. Never extend a lease by a delayed response.
    this.leaseEnd = sent + LEASE_MS;
    this.wallEnd = wall + LEASE_MS;
    if (changed) {
      if (this.exit === 'handoff') this.exit = undefined; // Never hand off to a replacement.
      this.dropLink();
      this.offer = undefined;
      this.signaled = false;
      this.interrupted = 0;
      this.note = promoted ? 'You took over at the last confirmed tick.' : '';
      if (promoted && (!this.lastCheckpoint || performance.now() - this.lastCheckpoint > RECOVERY_MS + REQUEST_MS)) {
        return this.stop('The recovery copy is too old. Start another room.');
      }
      this.lastCheckpoint = 0;
      this.drive.membership(state.epoch, state.role);
      if (promoted || this.exit) this.nextPoll = 0;
      if (state.paired) this.pair(state);
    }
    if (this.peer && !this.signaled && state.sdp) {
      this.signaled = true;
      this.peer.receiveSignal(state.sdp);
    }
  }

  private pair(state: LobbyState) {
    const live = () => this.peer === peer && this.authorized;
    const peer = createPeer(state.role === 'host', {
      signal: sdp => {
        if (!live()) return;
        this.offer = sdp;
        this.nextPoll = 0;
      },
      open: () => {
        if (!live()) return;
        this.connected = true;
        this.lastOpen = performance.now();
        this.drive.connect(peer);
      },
      fast: bytes => { if (live()) this.drive.fast(bytes, performance.now()); },
      reliable: bytes => {
        if (!live()) return;
        const tick = readTransfer(bytes, state.epoch, state.role === 'host');
        if (tick !== undefined) return this.transferMessage(state, tick);
        if (!this.drive.reliable(bytes)) return;
        // After acknowledging the final tick, only a newer correction proves the
        // owner resumed driving instead of completing the handoff.
        if (state.role === 'guest' && this.transfer) {
          const confirmed = this.drive.finalTick();
          if (confirmed !== undefined && confirmed > this.transfer.tick) this.transfer = undefined;
        }
        if (!this.lastCheckpoint) this.nextPoll = 0;
        this.lastCheckpoint = performance.now();
      },
      fail: reason => {
        if (!live()) return;
        this.dropLink(state.role === 'guest');
        this.note = reason;
        this.interrupted = performance.now();
        this.nextPoll = 0;
      },
    }, this.prepared);
    this.prepared = undefined;
    this.peer = peer;
  }

  private transferMessage(state: LobbyState, tick: number) {
    if (state.role === 'host') {
      if (this.transfer?.until === undefined || this.transfer.tick !== tick || performance.now() >= this.transfer.until) return;
      this.transfer = undefined;
      this.exit = 'handoff';
    } else {
      if (this.drive.finalTick() !== tick || (typeof document !== 'undefined' && document.hidden)) return;
      if (!this.peer?.sendReliable(transfer(state.epoch, tick, true))) return;
      this.transfer = { tick };
    }
    this.nextPoll = 0;
  }

  private dropLink(keepReceipt = false) {
    if (!keepReceipt) this.transfer = undefined;
    this.peer?.close();
    this.peer = undefined;
    this.connected = false;
    this.drive.disconnect();
  }

  private get authorized() {
    return !this.ended && !this.refresh && !this.exit && performance.now() < this.leaseEnd && Date.now() < this.wallEnd;
  }

  get active() {
    return this.authorized && !this.transfer;
  }

  /** Called by the fixed-step driver. A frozen page cannot renew its own authority. */
  pump(now: number) {
    const s = this.state;
    if (!s || this.ended) return;
    if (now >= this.leaseEnd || Date.now() >= this.wallEnd) return this.finish('Lobby lease expired. Rejoin with the invite code.');
    if (this.transfer?.until !== undefined && now >= this.transfer.until) {
      this.transfer = undefined;
      this.note = 'Could not confirm the transfer. Check the connection and try again.';
    }
    if (!this.busy && now >= this.nextPoll) void this.poll(s, now);
  }

  private async poll(state: LobbyState, sent: number) {
    this.busy = true;
    const wall = Date.now();
    const base = { ...this.member(), epoch: state.epoch };
    const request: LobbyRequest = this.refresh ? { ...base, action: 'poll' }
      : this.exit ? { ...base, action: this.exit }
      : this.offer ? { ...base, action: state.role === 'host' ? 'offer' : 'answer', sdp: this.offer }
      : !state.ready && this.lastCheckpoint ? { ...base, action: 'ready' }
      : { ...base, action: 'poll', signaled: this.signaled };
    this.nextPoll = sent + (this.transfer ? 100 : state.paired && !state.ready ? 200 : POLL_MS);
    try {
      const result = await post(request);
      if (this.ended) return;
      if (!result.ok) {
        if (result.error === 'stale') {
          this.offer = undefined;
          this.refresh = true;
          this.nextPoll = 0;
          return;
        }
        if (request.action === 'handoff' && result.error === 'unready') {
          this.exit = undefined;
          this.note = result.message;
          return;
        }
        if (result.error === 'busy') return;
        return this.finish(result.message);
      }
      if (!result.state) return this.finish(request.action === 'handoff' ? 'Host transferred. You left the room.' : 'You left the room.');
      if (request.action === 'offer' || request.action === 'answer') this.offer = undefined;
      this.refresh = false;
      this.apply(result.state, sent, wall);
      // A slow poll can itself contain the promotion. Only a fresh guest decision can time out recovery.
      if (result.state.role === 'guest' && request.action === 'poll') {
        if (this.interrupted && (!this.lastCheckpoint || sent - this.interrupted > RECOVERY_MS)) {
          return this.stop(this.note || 'The direct connection was lost.');
        }
        if (this.connected && sent - (this.lastCheckpoint || this.lastOpen) > RECOVERY_MS) {
          return this.stop('The host stopped sending confirmed state.');
        }
      }
    } catch {
      // One failed request does not grant or revoke authority. Retry while the last lease is valid.
      this.nextPoll = performance.now() + 300;
    } finally {
      this.busy = false;
    }
  }

  leave(handoff = false) {
    if (!this.state || this.ended || this.exit) return;
    if (handoff) {
      if (!this.active || this.state.role !== 'host' || !this.state.ready || !this.connected) return;
      const tick = this.drive.finalTick();
      if (tick === undefined || !this.peer?.sendReliable(transfer(this.state.epoch, tick, false))) {
        this.note = 'Connection busy. Wait a moment before transferring.';
        return;
      }
      this.transfer = { tick, until: performance.now() + TRANSFER_MS };
    } else this.exit = 'leave';
    this.nextPoll = 0;
  }

  /** Best effort on navigation. Expiry covers a frozen tab, process exit, or a lost POST. */
  stop(message: string) {
    if (this.ended) return;
    if (this.state) void post({ action: 'leave', ...this.member(), epoch: this.state.epoch }, true).catch(() => {});
    this.finish(message);
  }

  private finish(message: string) {
    if (this.ended) return;
    this.ended = true;
    this.prepared?.close();
    this.prepared = undefined;
    this.dropLink();
    this.onEnd(message);
  }

  status() {
    const s = this.state;
    const ready = !!s?.ready && this.connected;
    const message = !s ? 'Opening room' : this.transfer ? 'Confirming transfer' : this.exit ? 'Leaving room' : !s.paired ? 'Waiting for driver'
      : this.interrupted ? 'Checking membership' : !this.connected ? 'Connecting'
      : !ready ? 'Synchronizing' : !this.drive.playable ? 'Waiting for host' : 'Tandem';
    return { code: s?.code, role: s?.role, epoch: s?.epoch, paired: !!s?.paired, ready, message, note: this.note };
  }
}
