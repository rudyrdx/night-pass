import { LEASE_MS, type LobbyMember, type LobbyRequest, type LobbyState } from './coordination';
import type { Drive } from './drive';
import { ended, expired, refused, silent, unreached } from './messages';
import { readTransfer, transfer } from './packets';
import type { Peer } from './peer';
import type { LobbyService } from './service';

const REQUEST_MS = 2200;
const POLL_MS = 800;
/** While the direct connection is being made: at first both wait for every step of it. */
const HURRY_MS = 200;
const HURRY_FOR = 10_000;
// A final in-flight owner request can renew the lease after the direct connection drops.
const RECOVERY_MS = LEASE_MS + REQUEST_MS + POLL_MS;
const TRANSFER_MS = 2500;
/** A host may look away for this long while the invitation is on its way to the other driver. */
export const AWAY_MS = 10 * 60_000;
/** How long a notice stays on the picture. */
export const NOTICE_MS = 8000;

const hidden = () => typeof document !== 'undefined' && document.hidden;

/** The coordinator alone changes the host and pairing. Timers can only suspend or close a seat. */
export class Room {
  private state?: LobbyState;
  private peer?: Peer;
  /** This pairing has had its peer connection. There is one attempt for each. */
  private linked = false;
  private connected = false;
  /** The two were connected at some time in this pairing. */
  private met = false;
  private signaled = false;
  private offer?: string;
  private lastCheckpoint = 0;
  private lastOpen = 0;
  private nextPoll = 0;
  private leaseEnd = 0;
  private wallEnd = 0;
  private refresh = false;
  private busy = false;
  private exit?: 'leave' | 'close' | 'handoff';
  private transfer?: { tick: number; until?: number };
  private ended = false;
  private interrupted = 0;
  private pairedAt = 0;
  private lastPump = 0;
  private lastWall = 0;
  private awaySince = 0;
  private notice = '';
  private noticeEnd = 0;
  /** Why a guest lost the direct connection, for the message when nothing comes of it. */
  private lost = '';

  constructor(
    private readonly drive: Pick<Drive, 'membership' | 'connect' | 'disconnect' | 'fast' | 'reliable' | 'playable' | 'finalTick'>,
    /** `code`: the room goes on, and this driver can join it again with that. */
    private readonly onEnd: (message: string, code?: string) => void,
    private readonly service: LobbyService,
  ) {}

  async enter(match: string, code?: string) {
    try {
      // All that takes its time comes before the lease and the driving clock start.
      const failure = await this.service.open(code);
      if (this.ended) return;
      // Whoever could not get in for now need not write the code again.
      if (failure) return this.finish(refused(failure), code);
    } catch (error) {
      if (this.ended) return;
      console.warn('[lobby] could not open', error);
      return this.finish('This browser cannot connect to another one. Try Chrome or Edge, and see that nothing switches WebRTC off.', code);
    }
    const start = performance.now(), wall = Date.now();
    this.lastPump = start;
    this.lastWall = wall;
    try {
      const result = await this.service.ask(code ? { action: 'join', code, match } : { action: 'create', match });
      if (this.ended) {
        if (result.ok && result.state) this.goodbye(result.state);
        return;
      }
      if (!result.ok) return this.finish(refused(result), code);
      if (!result.state) return this.finish(silent(true), code);
      this.apply(result.state, start, wall);
    } catch (error) {
      if (this.ended) return;
      console.warn('[lobby] no answer', error);
      this.finish(silent(navigator.onLine !== false), code);
    }
  }

  private member(): LobbyMember {
    return { code: this.state!.code, token: this.state!.token };
  }

  private say(text: string) {
    this.notice = text;
    // Longer texts are for reading, not for a glance.
    this.noticeEnd = performance.now() + Math.max(NOTICE_MS, text.length * 100);
  }

  private apply(state: LobbyState, sent: number, wall: number) {
    if (performance.now() >= sent + LEASE_MS || Date.now() >= wall + LEASE_MS) {
      return this.finish(silent(true), state.role === 'guest' ? state.code : undefined);
    }
    const before = this.state;
    const changed = before?.epoch !== state.epoch;
    const promoted = before?.role === 'guest' && state.role === 'host';
    this.state = state;
    // Start at the time the request left this browser. Never extend a lease by a delayed response.
    this.leaseEnd = sent + LEASE_MS;
    this.wallEnd = wall + LEASE_MS;
    if (changed) {
      if (this.exit === 'handoff') this.exit = undefined; // Never hand off to a replacement.
      // Of a driver who never got through, the notice about that says more. It stays.
      if (promoted) this.say('The other driver left. The room is yours now.');
      else if (state.paired) this.say('');
      else if (before?.paired && this.met) this.say('The other driver left.');
      this.dropLink();
      this.offer = undefined;
      this.linked = this.signaled = this.met = false;
      this.interrupted = 0;
      this.pairedAt = performance.now();
      if (promoted && (!this.lastCheckpoint || performance.now() - this.lastCheckpoint > RECOVERY_MS + REQUEST_MS)) {
        return this.stop('The other driver left, and the copy of your car is too old to go on with. Create a new room.');
      }
      this.lastCheckpoint = 0;
      this.drive.membership(state.epoch, state.role);
      if (promoted || this.exit) this.nextPoll = 0;
    }
    if (state.trouble) this.say(unreached(true));
    this.pair(state);
    if (this.peer && !this.signaled && state.sdp) {
      this.signaled = true;
      this.peer.receiveSignal(state.sdp);
    }
  }

  /**
   * Starts the direct connection, once both are there for it: it has only so long to come about. A host who is still
   * looking at another window makes no offer, and a guest waits for the offer.
   */
  private pair(state: LobbyState) {
    if (!state.paired || this.linked || this.exit || (state.role === 'host' ? hidden() : !state.sdp)) return;
    this.linked = true;
    const current = () => !this.ended && this.peer === peer;
    const live = () => current() && this.authorized;
    const peer = this.service.link(state.role === 'host', state.epoch, {
      signal: sdp => {
        if (!live()) return;
        this.offer = sdp;
        this.nextPoll = 0;
      },
      open: () => {
        if (!live()) return;
        this.connected = this.met = true;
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
        // Also during a handoff: if the coordinator refuses it, this room goes on without the link.
        if (!current()) return;
        console.warn('[lobby] direct connection:', reason);
        this.lost = this.connected ? 'The connection to the other driver was lost. Join again: the code is filled in.' : unreached(false);
        if (state.role === 'host') this.say(this.connected ? 'The connection to the other driver was lost.' : unreached(true));
        else if (this.connected) this.say('The connection to the other driver was lost.');
        this.dropLink(state.role === 'guest');
        this.interrupted = performance.now();
        this.nextPoll = 0;
      },
    });
    this.peer = peer;
  }

  private transferMessage(state: LobbyState, tick: number) {
    if (state.role === 'host') {
      if (this.transfer?.until === undefined || this.transfer.tick !== tick || performance.now() >= this.transfer.until) return;
      this.transfer = undefined;
      this.exit = 'handoff';
    } else {
      if (this.drive.finalTick() !== tick || hidden()) return;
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

  /**
   * Nobody else could take this room over yet, so its host may look away: the seat is renewed although nothing drives.
   * Once a guest is ready, a page out of sight gives way to the guest instead.
   */
  get waiting() {
    return !this.ended && this.state?.role === 'host' && !this.state.ready;
  }

  /** Called by the fixed-step driver, and while a waiting host is out of sight. A frozen page cannot renew its own authority. */
  pump(now: number) {
    const s = this.state;
    if (!s || this.ended) return;
    // A sleeping computer may stop the first of the two clocks.
    const away = Math.max(now - this.lastPump, Date.now() - this.lastWall) > LEASE_MS / 2;
    this.lastPump = now;
    this.lastWall = Date.now();
    if (now >= this.leaseEnd || Date.now() >= this.wallEnd) {
      const kept = s.role === 'guest' || s.ready;
      return this.finish(expired(away, kept), kept ? s.code : undefined);
    }
    if (hidden()) {
      this.awaySince ||= now;
      if (now - this.awaySince >= AWAY_MS) return this.stop('You were away for ten minutes, so the room was closed. Create a new one.');
    } else {
      this.awaySince = 0;
      this.pair(s);
    }
    if (this.transfer?.until !== undefined && now >= this.transfer.until) {
      this.transfer = undefined;
      this.say('The other driver did not confirm. You still have the room. Try again in a moment.');
    }
    if (!this.busy && now >= this.nextPoll) void this.poll(s, now);
  }

  /** Until the next poll, ms. */
  private rhythm(state: LobbyState, now: number): number {
    if (this.transfer) return 100;
    return state.paired && !state.ready && !hidden() && now - this.pairedAt < HURRY_FOR ? HURRY_MS : POLL_MS;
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
    this.nextPoll = sent + this.rhythm(state, sent);
    try {
      const result = await this.service.ask(request);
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
          this.say(result.message);
          return;
        }
        if (result.error === 'busy') return;
        return this.finish(ended(result), result.error === 'denied' ? state.code : undefined);
      }
      if (!result.state) {
        return this.finish(request.action === 'handoff' ? 'You left. The other driver has the room now.'
          : request.action === 'close' || state.role === 'host' ? 'You closed the room.' : 'You left the room.');
      }
      if (request.action === 'offer' || request.action === 'answer') this.offer = undefined;
      this.refresh = false;
      this.apply(result.state, sent, wall);
      // A slow poll can itself contain the promotion. Only a fresh guest decision can time out recovery.
      if (result.state.role === 'guest' && request.action === 'poll') {
        if (this.interrupted && (!this.lastCheckpoint || sent - this.interrupted > RECOVERY_MS)) {
          return this.stop(this.lost, true);
        }
        if (this.connected && sent - (this.lastCheckpoint || this.lastOpen) > RECOVERY_MS) {
          return this.stop('The host’s game stopped answering. Join again when they are back: the code is filled in.', true);
        }
      }
    } catch {
      // One failed request does not grant or revoke authority. Retry while the last lease is valid.
      this.nextPoll = performance.now() + 300;
    } finally {
      this.busy = false;
    }
  }

  /** `handoff` first makes sure that the other driver has this very moment. `close` ends the room for both. */
  leave(how: 'leave' | 'close' | 'handoff' = 'leave') {
    if (!this.state) return this.finish(''); // Still on the way in.
    if (this.ended || this.exit) return;
    if (how === 'handoff') {
      if (!this.active || this.state.role !== 'host' || !this.state.ready || !this.connected) return;
      const tick = this.drive.finalTick();
      if (tick === undefined || !this.peer?.sendReliable(transfer(this.state.epoch, tick, false))) {
        this.say('The connection is busy. Try again in a moment.');
        return;
      }
      this.transfer = { tick, until: performance.now() + TRANSFER_MS };
    } else this.exit = how;
    this.nextPoll = 0;
  }

  /** Best effort on navigation. Expiry covers a frozen tab, process exit, or a lost POST. */
  stop(message: string, rejoin = false) {
    if (this.ended) return;
    this.finish(message, rejoin ? this.state?.code : undefined, this.state);
  }

  private goodbye({ code, token, epoch }: LobbyState) {
    void this.service.ask({ action: 'leave', code, token, epoch }, true).catch(() => {}).finally(() => this.service.close());
  }

  /** `code`: the room can be joined again with it. `seat`: still ours, to be given back. */
  private finish(message: string, code?: string, seat?: LobbyState) {
    if (this.ended) return;
    this.ended = true;
    this.dropLink();
    if (seat) this.goodbye(seat);
    else this.service.close();
    this.onEnd(message, code);
  }

  status() {
    const s = this.state;
    const ready = !!s?.ready && this.connected;
    // No offer after some seconds: the host has not come back from sending the code yet.
    const alone = s?.role === 'guest' && !this.linked && performance.now() - this.pairedAt > 5000;
    const message = !s ? 'Opening room' : this.transfer ? 'Confirming transfer' : this.exit ? 'Leaving room' : !s.paired ? 'Waiting for driver'
      : this.interrupted ? 'Checking membership' : alone ? 'Waiting for the host to come back to the game' : !this.connected ? 'Connecting'
      : !ready ? 'Synchronizing' : !this.drive.playable ? 'Waiting for host' : 'Tandem';
    const note = performance.now() < this.noticeEnd ? this.notice : '';
    return { code: s?.code, role: s?.role, epoch: s?.epoch, paired: !!s?.paired, ready, message, note };
  }
}
