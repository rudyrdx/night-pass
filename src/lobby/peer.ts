import { MAX_SDP_LENGTH } from './coordination';

export interface PeerEvents {
  signal(sdp: string): void;
  open(): void;
  fast(bytes: ArrayBuffer): void;
  reliable(bytes: ArrayBuffer): void;
  fail(reason: string): void;
}

/** The link between the two cars. How it came about is nobody's business but this file's. */
export interface Peer {
  receiveSignal(sdp: string): void;
  sendFast(bytes: ArrayBuffer): boolean;
  sendReliable(bytes: ArrayBuffer): boolean;
  close(): void;
}

const FAST = 1200;
const RELIABLE = 16 * 1024;
/** From pairing to a working link, on either side. */
const CONNECT_MS = 20_000;
export const NO_ROUTE = 'No direct connection between your two networks. Some home, office and mobile networks do not allow one. Trying from another network can help.';

export const preparePeer = () => new RTCPeerConnection({ iceServers: [] });

/** Two channels, every message checked on arrival, and one way to end. `agreed`: whether the other side is known to be there. */
function pair(events: PeerEvents, agreed: boolean, end: () => void) {
  let fast: RTCDataChannel | undefined;
  let reliable: RTCDataChannel | undefined;
  let ready = false;
  let closed = false;
  const deadline = setTimeout(() => fail(NO_ROUTE), CONNECT_MS);
  // The other end can open both channels before our second open event.
  const early: ArrayBuffer[] = [];

  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(deadline);
    early.length = 0;
    end();
  }

  function fail(reason: string) {
    if (closed) return;
    close();
    events.fail(reason);
  }

  function checkOpen() {
    if (closed || ready || !agreed || fast?.readyState !== 'open' || reliable?.readyState !== 'open') return;
    ready = true;
    clearTimeout(deadline);
    events.open();
    for (const bytes of early) {
      if (!closed) events.reliable(bytes);
    }
    early.length = 0;
  }

  function attach(channel: RTCDataChannel) {
    if (closed) return;
    const quick = channel.label === 'fast';
    if (quick && !fast && !channel.ordered && channel.maxRetransmits === 0) fast = channel;
    else if (channel.label === 'reliable' && !reliable && channel.ordered &&
      channel.maxRetransmits === null && channel.maxPacketLifeTime === null) reliable = channel;
    else return fail('Unexpected lobby channel.');

    channel.binaryType = 'arraybuffer';
    channel.onopen = checkOpen;
    channel.onclose = () => fail('Lobby channel closed.');
    channel.onerror = () => fail('Lobby channel failed.');
    channel.onmessage = ({ data }) => {
      if (closed) return;
      if (!(data instanceof ArrayBuffer) || !data.byteLength || data.byteLength > (quick ? FAST : RELIABLE)) {
        return fail('Invalid lobby packet.');
      }
      if (ready) {
        if (quick) events.fast(data);
        else events.reliable(data);
      } else if (!quick) {
        // A lost first message can hold back the other channel. Only the newest state matters by then.
        if (early.length >= 4) early.shift();
        early.push(data);
      }
    };
    checkOpen();
  }

  // No application send queue. Skip obsolete poses and let the caller retry reliable data.
  function send(channel: RTCDataChannel | undefined, bytes: ArrayBuffer, limit: number): boolean {
    if (closed || !ready || channel?.readyState !== 'open' || !bytes.byteLength ||
      bytes.byteLength > limit || channel.bufferedAmount + bytes.byteLength > limit * 4) return false;
    try {
      channel.send(bytes);
      return true;
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'OperationError')) fail('Lobby send failed.');
      return false;
    }
  }

  return {
    attach, fail, close,
    get closed() { return closed; },
    get ready() { return ready; },
    agree() {
      agreed = true;
      checkOpen();
    },
    closeChannels() {
      fast?.close();
      reliable?.close();
    },
    sendFast: (bytes: ArrayBuffer) => send(fast, bytes, FAST),
    sendReliable: (bytes: ArrayBuffer) => send(reliable, bytes, RELIABLE),
  };
}

/** Play on one machine or one network: a connection of our own. The local coordinator carries one complete SDP per side. */
export function createPeer(host: boolean, events: PeerEvents, prepared?: RTCPeerConnection): Peer {
  let pc: RTCPeerConnection;
  let sent = false;
  let received = false;
  let grace: ReturnType<typeof setTimeout> | undefined;
  const link = pair(events, true, () => {
    clearTimeout(grace);
    pc?.close();
  });
  const { attach, fail } = link;

  function publish() {
    if (link.closed || sent || pc.iceGatheringState !== 'complete') return;
    const sdp = pc.localDescription?.sdp;
    if (!sdp || sdp.length > MAX_SDP_LENGTH || !/^a=candidate:/m.test(sdp)) {
      return fail('No usable direct connection candidates.');
    }
    sent = true;
    events.signal(sdp);
  }

  async function negotiate(remote?: string) {
    try {
      if (remote !== undefined) {
        await pc.setRemoteDescription({ type: host ? 'answer' : 'offer', sdp: remote });
        if (link.closed || host) return;
      }
      // With a remote offer this creates the answer. The host starts in stable state.
      await pc.setLocalDescription();
      publish();
    } catch {
      fail('Could not negotiate the direct connection.');
    }
  }

  function receiveSignal(sdp: string) {
    if (link.closed || received) return;
    if (!sdp || sdp.length > MAX_SDP_LENGTH || !/^m=application /m.test(sdp) || /^m=(?!application )/m.test(sdp)) {
      return fail('Expected a data-only lobby connection.');
    }
    received = true;
    void negotiate(sdp);
  }

  try {
    pc = prepared ?? preparePeer();
    pc.onicegatheringstatechange = publish;
    pc.onconnectionstatechange = () => {
      if (link.closed) return;
      const state = pc.connectionState;
      if (state === 'failed' || state === 'closed') fail(link.ready ? 'Direct connection lost.' : NO_ROUTE);
      else if (state === 'disconnected') grace ??= setTimeout(() => fail('Driver disconnected.'), 8000);
      else if (state === 'connected') {
        clearTimeout(grace);
        grace = undefined;
      }
    };
    pc.ondatachannel = ({ channel }) => attach(channel);
    if (host) {
      attach(pc.createDataChannel('fast', { ordered: false, maxRetransmits: 0 }));
      attach(pc.createDataChannel('reliable', { ordered: true }));
      void negotiate();
    }
  } catch {
    queueMicrotask(() => fail('WebRTC data channels are unavailable.'));
  }

  return { receiveSignal, sendFast: link.sendFast, sendReliable: link.sendReliable, close: link.close };
}

/** What stands in for a description when the connection is there already: "my two channels are open". */
export const CHANNELS = 'channels';

/**
 * The same two channels on a connection that somebody else made and keeps (relay.ts). Both sides name the same ids, so
 * the browsers have nothing to negotiate. The ids move on with every pairing: a channel of the one before may still be
 * closing. The owner says first that it has them, then the guest, and only then does either side send.
 */
export function openChannels(pc: RTCPeerConnection | null | undefined, host: boolean, epoch: number, events: PeerEvents) {
  const link = pair(events, false, () => link.closeChannels());
  const id = 100 + 2 * (epoch % 50);
  function open() {
    if (link.closed) return;
    try {
      link.attach(pc!.createDataChannel('fast', { negotiated: true, id, ordered: false, maxRetransmits: 0 }));
      link.attach(pc!.createDataChannel('reliable', { negotiated: true, id: id + 1, ordered: true }));
      if (!link.closed) events.signal(CHANNELS);
    } catch {
      link.fail('Driver disconnected.');
    }
  }
  if (host) queueMicrotask(open);
  let received = false;
  return {
    receiveSignal(text: string) {
      if (link.closed || received) return;
      received = true;
      if (text !== CHANNELS) return link.fail('Expected lobby channels.');
      if (!host) open();
      link.agree();
    },
    sendFast: link.sendFast,
    sendReliable: link.sendReliable,
    close: link.close,
    /** The keeper of the connection says that it has ended. A connection closed on this side tells its channels nothing. */
    lost: () => link.fail('Direct connection lost.'),
  } satisfies Peer & { lost(): void };
}
