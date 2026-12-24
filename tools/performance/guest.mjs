// Serialized by page.evaluate into a blank, same-origin Chrome page. No game boot, drawing,
// prediction or takeover. The real owner runs both vehicles. Wire layout: src/lobby/packets.ts.
export async function bot({ code, match, endpoint, controls = [] }) {
  if (new URL(endpoint, location.href).origin !== location.origin) throw new Error('Expected a local lobby endpoint');
  if (!Array.isArray(controls) || controls.some(row => !Array.isArray(row) || row.length !== 5 ||
    !row.every(Number.isFinite) || Math.abs(row[0]) > 1 || row.slice(1, 4).some(v => v < 0 || v > 1) ||
    !Number.isInteger(row[4]) || row[4] < 0 || row[4] > 15)) throw new Error('Invalid guest control tape');

  const pc = new RTCPeerConnection({ iceServers: [] });
  const idle = [0, 0, 0, 0, 0];
  let member, fast, reliable, heartbeat, watchdog, sender, leaving;
  let checkpoint = -1, latest = -1, poseTick = -1, ack = 0, sequence = 0, first = Infinity;
  let lastCheckpoint = 0, lastSend = 0, ready = false, closed = false, error = null;
  const counts = { poses: 0, checkpoints: 0, sent: 0, skipped: 0, bytesSent: 0, bytesReceived: 0 };
  const stats = () => ({
    ...counts, ready, error, tick: latest, checkpoint, ack, sequence, pending: sequence - ack,
    tapeTicks: Math.min(controls.length, Math.max(0, ack - first + 1)),
  });

  async function post(action, extra = {}) {
    const response = await fetch(endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'omit', redirect: 'error',
      body: JSON.stringify({ ...member, action, ...extra }), signal: AbortSignal.timeout(2200),
    });
    const result = await response.json();
    if (!result.ok) throw new Error('Guest request rejected');
    return result.state;
  }

  function leave() {
    if (closed) return leaving;
    closed = true;
    ready = false;
    clearTimeout(heartbeat);
    clearInterval(watchdog);
    clearInterval(sender);
    pc.close();
    leaving = member ? post('leave').catch(() => { error ??= 'Guest leave failed'; }) : Promise.resolve();
    return leaving;
  }

  function fail(reason) {
    if (closed) return;
    error = reason;
    void leave();
  }

  // ID n normally runs one tick after n-1. Do not replace commands already queued on the owner.
  function start(hostTick) {
    if (!ready || first !== Infinity || (hostTick !== undefined && !Number.isSafeInteger(hostTick))) {
      throw new Error('Guest tape cannot start');
    }
    first = Math.max(sequence + 1, ack + (hostTick ?? latest) - checkpoint);
    return checkpoint + first - ack;
  }

  function packet(last, count) {
    const data = new DataView(new ArrayBuffer(12 + 33 * count));
    data.setUint16(0, 1, true); // Protocol 1
    data.setUint8(2, 1); // INPUT
    data.setUint32(4, member.epoch, true);
    data.setUint32(8, last, true);
    for (let i = 0; i < count; i++) {
      const row = controls[last - count + 1 + i - first] ?? idle;
      const at = 12 + 33 * i;
      for (let j = 0; j < 4; j++) data.setFloat64(at + 8 * j, row[j], true);
      data.setUint8(at + 32, row[4]); // up, down, analog, reset
    }
    return data.buffer;
  }

  function send(channel, bytes, limit) {
    if (channel.bufferedAmount + bytes.byteLength > limit) return counts.skipped++;
    try {
      channel.send(bytes);
      counts.sent++;
      counts.bytesSent += bytes.byteLength;
    } catch {
      fail('Guest send failed');
    }
  }

  // Send independently of the owner's frames and pose arrivals. Estimate its command cursor
  // from each checkpoint, bounded by the same pending window and bundle size as Drive.step.
  function sendInputs() {
    if (closed || checkpoint < 0 || fast?.readyState !== 'open' || reliable?.readyState !== 'open') return;
    lastSend = performance.now();
    const elapsedTicks = Math.floor((lastSend - lastCheckpoint) * 120 / 1000);
    const target = Math.min(ack + 96, sequence + 12, ack + elapsedTicks + 12);
    while (sequence < target) {
      sequence++;
      if (controls[sequence - first]?.[4] & 11) send(reliable, packet(sequence, 1), 65536);
    }
    send(fast, packet(sequence, Math.min(12, sequence - ack)), 4800);
  }

  pc.ondatachannel = ({ channel }) => {
    const quick = channel.label === 'fast';
    if (quick && !fast && !channel.ordered && channel.maxRetransmits === 0) fast = channel;
    else if (channel.label === 'reliable' && !reliable && channel.ordered &&
      channel.maxRetransmits === null && channel.maxPacketLifeTime === null) reliable = channel;
    else return fail('Unexpected guest channel');
    channel.binaryType = 'arraybuffer';
    channel.onclose = channel.onerror = () => fail('Guest channel lost');
    channel.onmessage = ({ data }) => {
      if (closed) return;
      if (!(data instanceof ArrayBuffer) || (quick ? data.byteLength !== 64 :
        data.byteLength < 28 || data.byteLength > 16384 || (data.byteLength - 20) % 8)) return fail('Unexpected guest packet');
      counts.bytesReceived += data.byteLength;
      const view = new DataView(data);
      if (view.getUint16(0, true) !== 1 || view.getUint16(2, true) !== (quick ? 2 : 3) ||
        view.getUint32(4, true) !== member.epoch) return fail('Guest protocol mismatch');
      const tick = view.getUint32(8, true);
      if (quick) {
        counts.poses++;
        // A reliable checkpoint for this tick can arrive before its unordered pose.
        if (tick <= poseTick) return;
        poseTick = tick;
        latest = Math.max(latest, tick);
      } else {
        const next = view.getUint32(12, true);
        if (tick < checkpoint || next < ack || next > tick || view.getUint32(16, true) > next ||
          view.getFloat64(20, true) !== 1) return fail('Invalid guest checkpoint');
        counts.checkpoints++;
        checkpoint = tick;
        latest = Math.max(latest, tick);
        ack = next;
        sequence = Math.max(ack, sequence);
        lastCheckpoint = performance.now();
        if (!sender) {
          sendInputs();
          sender = setInterval(sendInputs, 1000 / 30);
        }
      }
    };
  };

  async function poll() {
    try {
      const state = await post('poll', { signaled: true });
      if (closed) return;
      if (state.role !== 'guest' || state.epoch !== member.epoch || !state.ready) return fail('Guest pairing changed');
      heartbeat = setTimeout(poll, 800);
    } catch {
      fail('Guest heartbeat failed');
    }
  }

  try {
    const until = performance.now() + 20000;
    let state = await post('join', { code, match });
    member = { code, token: state.token, epoch: state.epoch };
    let offered = false, answered = false;
    while (!closed && performance.now() < until) {
      if (state.role !== 'guest' || state.epoch !== member.epoch) break;
      if (!offered && state.sdp) {
        await pc.setRemoteDescription({ type: 'offer', sdp: state.sdp });
        await pc.setLocalDescription();
        offered = true;
      }
      if (offered && !answered && pc.iceGatheringState === 'complete') {
        state = await post('answer', { sdp: pc.localDescription.sdp });
        answered = true;
      }
      if (answered && checkpoint >= 0 && fast?.readyState === 'open' && reliable?.readyState === 'open') {
        state = await post('ready');
        if (closed || !state.ready || state.role !== 'guest' || state.epoch !== member.epoch) break;
        ready = true;
        heartbeat = setTimeout(poll, 800);
        watchdog = setInterval(() => {
          const now = performance.now();
          if (now - lastCheckpoint > 3000) return fail('Guest checkpoints stalled');
        }, 100);
        window.__guest = { stats, start, leave };
        return stats();
      }
      await new Promise(resolve => setTimeout(resolve, 100));
      if (!closed) state = await post('poll', { signaled: offered });
    }
  } catch {
    error ??= 'Guest negotiation failed';
  }
  await leave();
  throw new Error(error ?? 'Guest connection timed out');
}
