import { MAX_SDP_LENGTH } from './coordination';

export interface PeerEvents {
  signal(sdp: string): void;
  open(): void;
  fast(bytes: ArrayBuffer): void;
  reliable(bytes: ArrayBuffer): void;
  fail(reason: string): void;
}

const FAST = 1200;
const RELIABLE = 16 * 1024;
/** From pairing to a working connection, on either side. */
const CONNECT_MS = 20_000;
/** Gathering can wait many seconds for a network adapter or a server that never answers. Go with what is there by then. */
const GATHER_MS = 2500;
const NO_ROUTE = 'No direct connection between your two networks. Some home, office and mobile networks do not allow one. Trying from another network can help.';

/** They tell a browser the address its network shows to the outside. They see that address and nothing of the game. */
const STUN = 'stun:stun.cloudflare.com:3478,stun:stun.l.google.com:19302';

/**
 * VITE_LOBBY_STUN, set for a build: addresses separated by commas, or "none". Without it a build that has a lobby
 * service uses the list above. Local play needs no such server and asks none.
 */
export function iceServers(env: Partial<ImportMetaEnv> = import.meta.env): RTCIceServer[] {
  const list: string = env.VITE_LOBBY_STUN || (env.VITE_LOBBY_URL ? STUN : 'none');
  const urls = list.split(',').map(url => url.trim()).filter(url => /^stuns?:[a-z0-9.-]+(:\d{1,5})?$/i.test(url));
  return urls.length ? [{ urls }] : [];
}

export const preparePeer = () => new RTCPeerConnection({ iceServers: iceServers() });

/** One direct, data-only link per pairing. The coordinator carries one complete SDP per side. */
export function createPeer(host: boolean, events: PeerEvents, prepared?: RTCPeerConnection) {
  let pc: RTCPeerConnection;
  let fast: RTCDataChannel | undefined;
  let reliable: RTCDataChannel | undefined;
  let sent = false;
  let received = false;
  let ready = false;
  let closed = false;
  let grace: ReturnType<typeof setTimeout> | undefined;
  let gathering: ReturnType<typeof setTimeout> | undefined;
  const deadline = setTimeout(() => fail(NO_ROUTE), CONNECT_MS);
  // The other end can open both channels before our second open event.
  const early: ArrayBuffer[] = [];

  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(deadline);
    clearTimeout(grace);
    clearTimeout(gathering);
    early.length = 0;
    pc?.close();
  }

  function fail(reason: string) {
    if (closed) return;
    close();
    events.fail(reason);
  }

  function checkOpen() {
    if (closed || ready || fast?.readyState !== 'open' || reliable?.readyState !== 'open') return;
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

  function publish(late = false) {
    if (closed || sent || (!late && pc.iceGatheringState !== 'complete')) return;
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
        if (closed || host) return;
      }
      // With a remote offer this creates the answer. The host starts in stable state.
      await pc.setLocalDescription();
      publish();
      if (!closed && !sent) gathering = setTimeout(() => publish(true), GATHER_MS);
    } catch {
      fail('Could not negotiate the direct connection.');
    }
  }

  function receiveSignal(sdp: string) {
    if (closed || received) return;
    if (!sdp || sdp.length > MAX_SDP_LENGTH || !/^m=application /m.test(sdp) || /^m=(?!application )/m.test(sdp)) {
      return fail('Expected a data-only lobby connection.');
    }
    received = true;
    void negotiate(sdp);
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

  try {
    pc = prepared ?? preparePeer();
    pc.onicegatheringstatechange = () => publish();
    pc.onconnectionstatechange = () => {
      if (closed) return;
      const state = pc.connectionState;
      if (state === 'failed' || state === 'closed') fail(ready ? 'Direct connection lost.' : NO_ROUTE);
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

  return {
    receiveSignal,
    sendFast: (bytes: ArrayBuffer) => send(fast, bytes, FAST),
    sendReliable: (bytes: ArrayBuffer) => send(reliable, bytes, RELIABLE),
    close,
  };
}
