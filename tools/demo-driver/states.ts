/** Turns a control recording into the stored round: what the car did, 60 times a second, joined at its ends. */
import { deflateRawSync } from 'node:zlib';
import { SIM_DT, type SimEvent, type Track, type Vec3, type VehicleSim } from '../../src/core/types';
import type { ControlRecording } from '../../src/game/api';
import { COLUMNS, FILE_VERSION, MAGIC, ORIENTATION, rotationOf, S, shapeOf, SMOOTH, WIDE, writeRow, type Header } from '../../src/game/demo-laps/layout';
import { mod } from '../../src/game/maths';
import { ControlPlayer, newControls } from '../../src/game/recording';
import { ROUND_FROM } from './lap';

export const HZ = 60;
const EVERY = 1 / SIM_DT / HZ;
/** Seconds before the end of the round over which it is led to the exact state it began in. */
export const JOIN_TIME = 1.5;

export interface Round {
  header: Omit<Header, 'zero' | 'unit'>;
  rows: Float64Array[];
  /** What the join had to close: metres along, to the side and up, degrees, m/s. */
  seam: { side: number; up: number; turn: number; speed: number; rpm: number };
}

/** `sim` is the car the recording was made with. */
export function recordRound(track: Track, sim: VehicleSim, recording: ControlRecording): Round {
  const { length } = track;
  sim.setAssists(recording.assists);
  sim.reset(recording.start);
  const v = sim.state;
  const player = new ControlPlayer(recording);
  const c = newControls();
  const from = track.startS + ROUND_FROM;
  const events: Header['events'] = [];
  const seen: SimEvent[] = [];
  const steps: Float64Array[] = [];
  let along = recording.start.s;
  let line = NaN;
  let duration = NaN;
  let last: Float64Array | null = null;
  while (!player.done && Number.isNaN(duration)) {
    const before = along;
    sim.step(player.next(c));
    along += mod(v.s - mod(along, length) + length / 2, length) - length / 2;
    seen.length = 0;
    sim.drainEvents(seen);
    if (v.scrape > 0 || seen.some((e) => e.type === 'impact')) throw new Error(`The lap touches a barrier at s ${v.s.toFixed(0)}`);
    if (along < from) continue;
    const row = new Float64Array(COLUMNS);
    writeRow(v, c, row);
    row[S] = along;
    const t = steps.length * SIM_DT;
    const part = (at: number) => t - SIM_DT + ((at - before) / (along - before)) * SIM_DT;
    if (before < track.startS + length && along >= track.startS + length) line = part(track.startS + length);
    const goal = (steps[0] ?? row)[S]! + length;
    if (steps.length > 0 && along >= goal) {
      duration = part(goal);
      const f = (duration - t) / SIM_DT + 1;
      last = steps[steps.length - 1]!.map((a, i) => (i < SMOOTH ? a + (row[i]! - a) * f : a));
    }
    for (const e of seen) if (steps.length > 0 && (last === null || t <= duration)) events.push([t, e]);
    if (last === null) steps.push(row);
  }
  if (!last || !recording.lap) throw new Error('The recording ends before the round does');

  const rows = steps.filter((_, i) => i % EVERY === 0);
  // The last full step may fall almost on the end.
  if (duration - (rows.length - 1) / HZ < 1e-4) rows.pop();
  rows.push(last);
  const hubs = v.wheels.map((w): Vec3 => {
    const d = w.position.map((p, i) => p - v.position[i]!) as Vec3;
    const [x, y, z, q] = v.orientation;
    // Into the body's axes, and down to full droop.
    const right = [1 - 2 * (y * y + z * z), 2 * (x * y + z * q), 2 * (x * z - y * q)];
    const up = [2 * (x * y - z * q), 1 - 2 * (x * x + z * z), 2 * (y * z + x * q)];
    const back = [2 * (x * z + y * q), 2 * (y * z - x * q), 1 - 2 * (x * x + y * y)];
    const dot = (a: number[]) => a[0]! * d[0] + a[1]! * d[1] + a[2]! * d[2];
    return [dot(right), dot(up) - w.compression, dot(back)];
  });
  return {
    header: {
      trackId: track.id,
      length,
      shape: shapeOf(track),
      key: recording.key,
      hz: HZ,
      rows: rows.length,
      duration,
      lineAt: line,
      lapTime: recording.lap.time,
      hubs,
      events,
    },
    rows,
    seam: join(rows, duration, length),
  };
}

/** Leads the end of the round to the state it began in, so that it goes round without a step. */
function join(rows: Float64Array[], duration: number, length: number): Round['seam'] {
  const first = rows[0]!;
  const last = rows[rows.length - 1]!;
  const flip = [0, 1, 2, 3].reduce((sum, k) => sum + first[ORIENTATION + k]! * last[ORIENTATION + k]!, 0) < 0;
  const gap = new Float64Array(SMOOTH);
  for (let c = 0; c < SMOOTH; c++) gap[c] = first[c]! - last[c]!;
  if (flip) for (let k = ORIENTATION; k < ORIENTATION + 4; k++) gap[k] = -first[k]! - last[k]!;
  gap[S] = first[S]! + length - last[S]!;
  // A wheel comes round to the same spokes: what is missing to a full turn is spread over the whole round.
  const wheels = [0, 1, 2, 3].map(rotationOf);
  const turns = wheels.map((c) => gap[c]! + 2 * Math.PI * Math.round(-gap[c]! / (2 * Math.PI)));
  for (const c of wheels) gap[c] = 0;
  rows.forEach((row, i) => {
    const t = i === rows.length - 1 ? duration : i / HZ;
    const x = Math.max(0, 1 - (duration - t) / JOIN_TIME);
    const w = x * x * (3 - 2 * x);
    for (let c = 0; c < SMOOTH; c++) row[c]! += gap[c]! * w;
    wheels.forEach((c, k) => (row[c]! += (turns[k]! * t) / duration));
  });
  const q = Math.hypot(...[0, 1, 2, 3].map((k) => gap[ORIENTATION + k]!));
  return { side: gap[26]!, up: gap[1]!, turn: (2 * q * 180) / Math.PI, speed: Math.hypot(gap[7]!, gap[8]!, gap[9]!), rpm: gap[16]! };
}

/** The whole file, see `demo-laps/layout.ts`. */
export function packRound({ header, rows }: Round): Uint8Array {
  const n = rows.length;
  const zero: number[] = [];
  const unit: number[] = [];
  const planes: Uint8Array[] = [];
  for (let c = 0; c < COLUMNS; c++) {
    let low = Infinity;
    let high = -Infinity;
    for (const row of rows) {
      low = Math.min(low, row[c]!);
      high = Math.max(high, row[c]!);
    }
    const wide = WIDE.has(c);
    const size = c >= SMOOTH ? 1 : wide ? 1e-5 : Math.max((high - low) / 32000, 1e-9);
    zero.push(c >= SMOOTH ? 0 : low);
    unit.push(size);
    const bytes = new Uint8Array((wide ? 4 : 2) * n);
    let before = 0;
    rows.forEach((row, r) => {
      const now = Math.round((row[c]! - zero[c]!) / size);
      const by = now - before;
      before = now;
      let z = by < 0 ? -2 * by - 1 : 2 * by;
      for (let p = 0; p < bytes.length / n; p++, z = Math.floor(z / 256)) bytes[p * n + r] = z % 256;
      if (z > 0) throw new Error(`Column ${c} jumps by more than its width at row ${r}`);
    });
    planes.push(bytes);
  }
  const packed = deflateRawSync(Buffer.concat(planes), { level: 9 });
  const head = new TextEncoder().encode(JSON.stringify({ ...header, zero, unit } satisfies Header));
  const file = new Uint8Array(12 + head.length + packed.length);
  const view = new DataView(file.buffer);
  view.setUint32(0, MAGIC, true);
  view.setUint32(4, FILE_VERSION, true);
  view.setUint32(8, head.length, true);
  file.set(head, 12);
  file.set(packed, 12 + head.length);
  return file;
}
