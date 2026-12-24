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

export const preparePeer = () => new RTCPeerConnection({ iceServers: [] });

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
  const deadline = setTimeout(() => fail('Direct connection timed out. Try the same local network.'), 20_000);
  // The other end can open both channels before our second open event.
  const early: ArrayBuffer[] = [];

  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(deadline);
    clearTimeout(grace);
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
        if (early.length >= 4) return fail('Too many packets before connection.');
        early.push(data);
      }
    };
    checkOpen();
  }

  function publish() {
    if (closed || sent || pc.iceGatheringState !== 'complete') return;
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
    pc.onicegatheringstatechange = publish;
    pc.onconnectionstatechange = () => {
      if (closed) return;
      const state = pc.connectionState;
      if (state === 'failed' || state === 'closed') fail('Direct connection lost.');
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
