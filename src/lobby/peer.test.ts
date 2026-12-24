import { afterEach, expect, it, vi } from 'vitest';
import { createPeer, openChannels } from './peer';

const sdp = 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=candidate:example\r\n';

function setup(host: boolean) {
  vi.useFakeTimers();
  const channel = (label: string, options: RTCDataChannelInit) => ({
    label, ordered: options.ordered, maxRetransmits: options.maxRetransmits ?? null, maxPacketLifeTime: null,
    readyState: 'connecting', bufferedAmount: 0, send: vi.fn(),
    onopen: () => {}, onmessage: (_event: { data: unknown }) => {},
  });
  const channels: ReturnType<typeof channel>[] = [];
  const pc = {
    iceGatheringState: 'gathering', localDescription: { sdp }, connectionState: 'connecting',
    setLocalDescription: vi.fn(async () => {}), setRemoteDescription: vi.fn(async () => {}),
    close: vi.fn(), onicegatheringstatechange: () => {}, onconnectionstatechange: () => {},
    ondatachannel: (_event: { channel: ReturnType<typeof channel> }) => {},
    createDataChannel(label: string, options: RTCDataChannelInit) {
      const result = channel(label, options);
      channels.push(result);
      return result;
    },
  };
  vi.stubGlobal('RTCPeerConnection', function () { return pc; });
  const events = { signal: vi.fn(), open: vi.fn(), fast: vi.fn(), reliable: vi.fn(), fail: vi.fn() };
  return { pc, channel, channels, events, peer: createPeer(host, events) };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('publishes once after gathering and applies a polled answer once', async () => {
  const { pc, peer, events } = setup(true);
  await Promise.resolve();
  expect(events.signal).not.toHaveBeenCalled();
  pc.iceGatheringState = 'complete';
  pc.onicegatheringstatechange();
  pc.onicegatheringstatechange();
  expect(events.signal).toHaveBeenCalledExactlyOnceWith(sdp);
  peer.receiveSignal(sdp);
  peer.receiveSignal(sdp);
  expect(pc.setRemoteDescription).toHaveBeenCalledExactlyOnceWith({ type: 'answer', sdp });
  peer.close();
});

it('answers on the guest and holds early reliable data until both channels open', async () => {
  const { pc, channel, peer, events, channels } = setup(false);
  expect(channels).toHaveLength(0);
  pc.iceGatheringState = 'complete';
  peer.receiveSignal(sdp);
  peer.receiveSignal(sdp);
  await vi.advanceTimersByTimeAsync(0);
  expect(pc.setRemoteDescription).toHaveBeenCalledExactlyOnceWith({ type: 'offer', sdp });
  expect(events.signal).toHaveBeenCalledExactlyOnceWith(sdp);
  const reliable = channel('reliable', { ordered: true });
  reliable.readyState = 'open';
  pc.ondatachannel({ channel: reliable });
  const data = new ArrayBuffer(16);
  reliable.onmessage({ data });
  expect(events.reliable).not.toHaveBeenCalled();
  const fast = channel('fast', { ordered: false, maxRetransmits: 0 });
  fast.readyState = 'open';
  pc.ondatachannel({ channel: fast });
  fast.onopen();
  expect(events.open).toHaveBeenCalledTimes(1);
  expect(events.reliable).toHaveBeenCalledExactlyOnceWith(data);
  fast.onmessage({ data: new ArrayBuffer(1201) });
  expect(events.fast).not.toHaveBeenCalled();
  expect(events.fail).toHaveBeenCalledTimes(1);
});

it('bounds each outbound message and skips congested sends', () => {
  const { peer, channels: [fast, reliable], events } = setup(true);
  expect(fast).toMatchObject({ ordered: false, maxRetransmits: 0 });
  expect(reliable).toMatchObject({ ordered: true, maxRetransmits: null });
  fast.readyState = 'open';
  fast.onopen();
  expect(peer.sendFast(new ArrayBuffer(1))).toBe(false);
  reliable.readyState = 'open';
  reliable.onopen();
  expect(peer.sendFast(new ArrayBuffer(1200))).toBe(true);
  expect(peer.sendReliable(new ArrayBuffer(16384))).toBe(true);
  expect(peer.sendFast(new ArrayBuffer(1201))).toBe(false);
  expect(peer.sendReliable(new ArrayBuffer(16385))).toBe(false);
  fast.bufferedAmount = 4800;
  reliable.bufferedAmount = 65536;
  expect(peer.sendFast(new ArrayBuffer(1))).toBe(false);
  expect(peer.sendReliable(new ArrayBuffer(1))).toBe(false);
  expect(fast.send).toHaveBeenCalledTimes(1);
  expect(reliable.send).toHaveBeenCalledTimes(1);
  expect(events.fail).not.toHaveBeenCalled();
  peer.close();
});

it('ignores pending negotiation after intentional shutdown', async () => {
  const { pc, peer, events } = setup(false);
  peer.receiveSignal(sdp);
  peer.close();
  peer.close();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(pc.close).toHaveBeenCalledTimes(1);
  expect(pc.setLocalDescription).not.toHaveBeenCalled();
  expect(events.fail).not.toHaveBeenCalled();
});

it('times out a silent peer once, with a reason a player can use', () => {
  const { pc, events } = setup(false);
  vi.advanceTimersByTime(19_999);
  expect(events.fail).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(events.fail).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('No direct connection between your two networks'));
  expect(pc.close).toHaveBeenCalledTimes(1);
});

it('tells a connection that never came about from one that was lost', () => {
  const never = setup(true);
  never.pc.connectionState = 'failed';
  never.pc.onconnectionstatechange();
  expect(never.events.fail).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('No direct connection'));
  const lost = setup(true);
  for (const channel of lost.channels) {
    channel.readyState = 'open';
    channel.onopen();
  }
  lost.pc.connectionState = 'failed';
  lost.pc.onconnectionstatechange();
  expect(lost.events.fail).toHaveBeenCalledExactlyOnceWith('Direct connection lost.');
});

it('keeps the newest states while the second channel is still missing', () => {
  const { channels: [fast, reliable], events, peer } = setup(true);
  reliable.readyState = 'open';
  reliable.onopen();
  const states = Array.from({ length: 9 }, (_, i) => new ArrayBuffer(i + 1));
  for (const data of states) reliable.onmessage({ data });
  expect(events.fail).not.toHaveBeenCalled();
  fast.readyState = 'open';
  fast.onopen();
  expect(events.reliable.mock.calls.map(([data]) => data.byteLength)).toEqual([6, 7, 8, 9]);
  peer.close();
});

/** One connection that is already there, and what both sides make on it. */
function shared(epoch = 7) {
  vi.useFakeTimers();
  const made: ReturnType<typeof ends>[] = [];
  function ends(label: string, options: RTCDataChannelInit) {
    return { label, id: options.id, ordered: options.ordered, maxRetransmits: options.maxRetransmits ?? null, maxPacketLifeTime: null,
      readyState: 'open', bufferedAmount: 0, send: vi.fn(), close: vi.fn(), onmessage: (_event: { data: unknown }) => {} };
  }
  const pc = { close: vi.fn(), createDataChannel: vi.fn((label: string, options: RTCDataChannelInit) => {
    const channel = ends(label, options);
    made.push(channel);
    return channel;
  }) };
  const side = (host: boolean) => {
    const events = { signal: vi.fn(), open: vi.fn(), fast: vi.fn(), reliable: vi.fn(), fail: vi.fn() };
    return { events, peer: openChannels(pc as unknown as RTCPeerConnection, host, epoch, events) };
  };
  return { pc, made, side };
}

it('opens the same two channels on a connection that is there, owner first, and waits for the guest', async () => {
  const { made, side, pc } = shared();
  const host = side(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(made).toMatchObject([
    { label: 'fast', id: 114, ordered: false, maxRetransmits: 0 }, { label: 'reliable', id: 115, ordered: true, maxRetransmits: null }]);
  expect(host.events.signal).toHaveBeenCalledExactlyOnceWith('channels');
  // An open channel here says nothing about the other side.
  expect(host.events.open).not.toHaveBeenCalled();
  expect(host.peer.sendReliable(new ArrayBuffer(8))).toBe(false);

  const guest = side(false);
  await vi.advanceTimersByTimeAsync(0);
  expect(made).toHaveLength(2);
  guest.peer.receiveSignal('channels');
  guest.peer.receiveSignal('channels');
  expect(made).toHaveLength(4);
  expect(made[2]).toMatchObject({ label: 'fast', id: 114 });
  expect(guest.events.signal).toHaveBeenCalledExactlyOnceWith('channels');
  expect(guest.events.open).toHaveBeenCalledTimes(1);
  host.peer.receiveSignal('channels');
  expect(host.events.open).toHaveBeenCalledTimes(1);
  expect(host.peer.sendReliable(new ArrayBuffer(8))).toBe(true);
  made[3].onmessage({ data: new ArrayBuffer(16385) });
  expect(guest.events.fail).toHaveBeenCalledExactlyOnceWith('Invalid lobby packet.');
  host.peer.close();
  for (const channel of made) expect(channel.close).toHaveBeenCalledTimes(1);
  expect(pc.close).not.toHaveBeenCalled(); // Not ours. The next pairing may use it.
});

it('ends once when the connection is gone, was never there or the other side says something else', async () => {
  const { side } = shared();
  const lost = side(true);
  await vi.advanceTimersByTimeAsync(0);
  lost.peer.lost();
  lost.peer.lost();
  expect(lost.events.fail).toHaveBeenCalledExactlyOnceWith('Direct connection lost.');
  const other = side(false);
  other.peer.receiveSignal(sdp);
  expect(other.events.fail).toHaveBeenCalledTimes(1);
  const events = { signal: vi.fn(), open: vi.fn(), fast: vi.fn(), reliable: vi.fn(), fail: vi.fn() };
  openChannels(undefined, true, 1, events);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(events.fail).toHaveBeenCalledTimes(1);
  expect(events.signal).not.toHaveBeenCalled();
});
