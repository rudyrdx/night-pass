// node --import tsx tools/lobby/conditions.mjs
// Synthetic application messages only. No sockets, rendering, wall-clock latency or transport overhead.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { SIM_HZ } from '../../src/core/types.ts';
import { newControls } from '../../src/game/recording.ts';
import { Drive } from '../../src/lobby/drive.ts';
import { readCorrection } from '../../src/lobby/packets.ts';
import { createVehicleSim, DEFAULT_ASSISTS } from '../../src/sim/index.ts';
import { captureVehicle } from '../../src/sim/checkpoint.ts';
import { createCityTrack } from '../../src/track-city/index.ts';
import { acquire } from '../harness/lib/lock.mjs';

const SEED = 20261224;
const TICKS = 3 * SIM_HZ;
// Nominal RTT (ms), uniform one-way jitter (±ms), independent fast loss (%), extra input outage.
const profiles = [
  [0, 0, 0], [50, 0, 0], [100, 0, 0], [200, 0, 0],
  [100, 20, 0], [100, 20, 1], [100, 20, 5], [200, 20, 5],
  [100, 20, 0, true],
];

function random(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

async function run(track, [rttMs, jitterMs, lossPct, burst = false]) {
  const rules = { ...DEFAULT_ASSISTS, drive: 'realistic', autoShift: false };
  const host = new Drive(track, createVehicleSim(track), rules, 'host');
  const guest = new Drive(track, createVehicleSim(track), rules, 'guest');
  host.membership(1, 'host');
  guest.membership(1, 'guest');
  const queue = [];
  const errors = [];
  let tick = 0, peakPending = 0, last;

  // Each direction has its own timing and loss streams, restarted for every profile.
  function channel(to, seed) {
    const timing = random(seed), loss = random(seed + 1);
    let ordered = 0;
    const count = { fast: 0, lost: 0 };
    function send(bytes, reliable) {
      const ms = rttMs / 2 + (2 * timing() - 1) * jitterMs;
      let due = tick + Math.max(0, Math.round(ms * SIM_HZ / 1000));
      if (reliable) {
        // Ordered delivery within this direction, no retransmission or congestion model.
        ordered = due = Math.max(ordered, due);
      } else {
        count.fast++;
        if (loss() * 100 < lossPct || (burst && to === host && tick >= 184 && tick <= 196)) {
          count.lost++;
          return true; // Accepted by the sender, lost in transit.
        }
      }
      queue.push({ to, due, reliable, bytes });
      return true;
    }
    return { count, sendFast: bytes => send(bytes, false), sendReliable: bytes => send(bytes, true) };
  }

  function deliver() {
    // Stable order breaks ties between messages arriving on the same simulated tick.
    queue.sort((a, b) => a.due - b.due);
    while (queue.length && queue[0].due <= tick) {
      const { to, reliable, bytes } = queue.shift();
      if (!reliable) to.fast(bytes, tick * 1000 / SIM_HZ);
      else if (to === host) host.reliable(bytes); // Redundant one-shot inputs.
      else {
        assert(guest.reliable(bytes), 'Guest rejected a host checkpoint');
        last = readCorrection(bytes, 1);
        if (last.tick > 0) errors.push(guest.stats().correctionMetres);
      }
    }
  }

  const up = channel(host, SEED), down = channel(guest, SEED + 2);
  guest.connect(up);
  host.connect(down);
  // Start both clocks after the initial checkpoint. Exclude setup from all traffic counts.
  tick = queue[0].due;
  deliver();
  assert(guest.playable);
  const setup = host.stats().bytesSent;
  const throttle = { ...newControls(), throttle: 1 };
  for (tick = 1; tick <= TICKS; tick++) {
    const braking = tick > 180 && tick <= 216;
    guest.step({ ...throttle, analog: true, steer: 0.15 * Math.sin(tick / 35),
      brake: braking ? 1 : 0, throttle: braking ? 0 : 1, shiftUp: tick === 252 }, false);
    peakPending = Math.max(peakPending, guest.stats().pending);
    deliver();
    host.step(throttle, false);
    deliver();
    host.events.length = guest.events.length = 0;
    if (tick % 24 === 0) await sleep(20);
  }

  // Interrupt immediately, leaving traffic in flight. Compare every checkpoint word after promotion.
  const h = host.stats(), g = guest.stats();
  assert(errors.length && last.ack > 0 && g.pending > 0);
  guest.disconnect();
  guest.membership(2, 'host');
  assert.equal(guest.stats().tick, last.tick);
  assert.equal(guest.stats().pending, 0);
  assert.deepStrictEqual(captureVehicle(guest.car), last.car);
  errors.sort((a, b) => a - b);
  return {
    rttMs, jitterMs, lossPct, burst, inputs: up.count, poses: down.count,
    hostAck: h.ack, guestAck: g.ack, gaps: h.missing, pending: g.pending, peakPending,
    checkpoints: errors.length, correctionP95m: errors[Math.ceil(errors.length * 0.95) - 1],
    correctionMaxM: errors.at(-1), guestBytes: g.bytesSent, hostBytes: h.bytesSent - setup,
    recoveredTick: last.tick, exact: true,
  };
}

const release = acquire('synthetic lobby conditions', 120_000);
if (!release) throw new Error('Another Night Pass measurement is running.');
try {
  const track = createCityTrack();
  console.log(JSON.stringify({ seed: SEED, ticks: TICKS, hz: SIM_HZ, map: track.id,
    method: 'Synthetic fast loss, ordered reliable delivery, tick-rounded delays. Burst drops guest fast messages at ticks 184–196. Sent payload bytes exclude setup. Exact checks the last delivered checkpoint.' }));
  for (const profile of profiles) console.log(JSON.stringify(await run(track, profile)));
} finally {
  release();
}
