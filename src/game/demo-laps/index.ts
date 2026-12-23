/**
 * The recorded demo laps, one per map, sideways through the bends: what the car did, sixty times a
 * second, not what was done to the controls. So they look the same in every browser, although each
 * browser's sines differ in the last digit and a simulated slide would soon end somewhere else.
 *
 *   const lap = await loadDemoLap('mountain', import.meta.env.BASE_URL, track);
 *   t += dt;
 *   lap.sample(t, state);                    // instead of sim.step(controls)
 *   lap.controls(t, controls);
 *   lap.events(t - dt, t, simEvents);
 *
 * Time runs on for ever: the lap goes round without a seam. Made by
 * `node --import tsx tools/demo-driver/make.ts`, which has to run again after a change to a course,
 * and should after one to the car; `tests/game/demo-laps.test.ts` fails until it has.
 */
import { clamp } from '../../core/math';
import { download } from '../../core/net';
import type { Controls, SimEvent, Track, VehicleState } from '../../core/types';
import { COLUMNS, FILE_VERSION, MAGIC, ORIENTATION, readControls, readRow, sameCourse, SMOOTH, WIDE, type Header } from './layout';

export interface DemoLap {
  /** Seconds for one round. */
  readonly duration: number;
  /** Lap time from line to line, seconds: `duration` but for the rounding of the seam. */
  readonly lapTime: number;
  /** Time in the round at which the car crosses the start line. The round itself begins a little after the line. */
  readonly lineAt: number;
  readonly trackId: string;
  /** Version of the course and the car it was recorded on. */
  readonly key: string;
  /** Fills in the car at a time, any time from 0 on. Allocates nothing. */
  sample(t: number, out: VehicleState): void;
  /** The pedals and the stick at that time, as a player's controls. */
  controls(t: number, out: Controls): void;
  /**
   * Adds what happened after `from` up to and including `to`, in order: the same events
   * `sim.drainEvents` gives, here `shift`, now and then `bottomOut` or `landing`, never `impact`.
   * The objects belong to the lap: do not change them.
   */
  events(from: number, to: number, out: SimEvent[]): void;
}

const FILES: Readonly<Record<string, string>> = {
  mountain: 'mountain-lap.bin',
  'night-pass': 'mountain-lap.bin',
  city: 'city-lap.bin',
};

/**
 * Fetches the lap of a map, by its map id or its track's id. `baseUrl` is the folder the game is
 * served from. With `track`, a lap recorded on another version of the course is refused. Fails with
 * a readable message if there is no lap, or it does not fit.
 */
export async function loadDemoLap(mapId: string, baseUrl: string, track?: Track): Promise<DemoLap> {
  const file = FILES[mapId];
  if (!file) throw new Error(`There is no demo lap for the map ${mapId}`);
  const answer = await download(`${baseUrl.replace(/\/?$/, '/')}demo/${file}`);
  if (!answer.ok) throw new Error(`The demo lap ${file} could not be fetched: ${answer.status}`);
  return openDemoLap(await answer.arrayBuffer(), track);
}

/** The same from the bytes of the file. */
export async function openDemoLap(file: ArrayBuffer, track?: Track): Promise<DemoLap> {
  const view = new DataView(file);
  if (file.byteLength < 12 || view.getUint32(0, true) !== MAGIC) throw new Error('This is not a demo lap');
  if (view.getUint32(4, true) !== FILE_VERSION) throw new Error('This demo lap has another file version: make it again');
  const size = view.getUint32(8, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(file, 12, size))) as Header;
  if (track && !sameCourse(header, track)) {
    throw new Error(`The demo lap was recorded on another version of the ${track.name} course: run tools/demo-driver/make.ts`);
  }
  const packed = new Blob([new Uint8Array(file, 12 + size)]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Player(header, unpack(new Uint8Array(await new Response(packed).arrayBuffer()), header));
}

/** All values, row after row. */
function unpack(bytes: Uint8Array, { rows, zero, unit }: Header): Float64Array {
  const data = new Float64Array(rows * COLUMNS);
  let at = 0;
  for (let c = 0; c < COLUMNS; c++) {
    const planes = WIDE.has(c) ? 4 : 2;
    let value = 0;
    for (let r = 0; r < rows; r++) {
      let z = 0;
      for (let p = 0; p < planes; p++) z += bytes[at + p * rows + r]! * 256 ** p;
      value += z % 2 === 1 ? -(z + 1) / 2 : z / 2;
      data[r * COLUMNS + c] = zero[c]! + unit[c]! * value;
    }
    at += planes * rows;
  }
  return data;
}

class Player implements DemoLap {
  readonly duration: number;
  readonly lapTime: number;
  readonly lineAt: number;
  readonly trackId: string;
  readonly key: string;
  private readonly row = new Float64Array(COLUMNS);

  constructor(
    private readonly header: Header,
    private readonly data: Float64Array,
  ) {
    ({ duration: this.duration, lapTime: this.lapTime, lineAt: this.lineAt, trackId: this.trackId, key: this.key } = header);
  }

  sample(t: number, out: VehicleState): void {
    this.blend(t);
    readRow(this.row, this.header.hubs, this.header.length, out);
    out.time = t;
  }

  controls(t: number, out: Controls): void {
    this.blend(t);
    readControls(this.row, out);
  }

  events(from: number, to: number, out: SimEvent[]): void {
    const { duration, header } = this;
    for (let round = Math.floor(from / duration); round * duration <= to; round++) {
      for (const [at, event] of header.events) {
        const time = round * duration + at;
        if (time > from && time <= to) out.push(event);
      }
    }
  }

  /** The row at a time, between the two recorded ones either side of it. */
  private blend(t: number): void {
    const { row, data, duration } = this;
    const { hz, rows } = this.header;
    const time = t - duration * Math.floor(t / duration);
    // The last row is where the first one comes round again, a little less than a full step after the one before.
    // A time on a row is that row, whatever the last digit of the product says.
    const i = Math.min(Math.floor(time * hz + 1e-6), rows - 2);
    const from = i / hz;
    const f = clamp((time - from) / (i === rows - 2 ? duration - from : 1 / hz), 0, 1);
    const a = i * COLUMNS;
    const b = a + COLUMNS;
    let turn = 0;
    for (let k = ORIENTATION; k < ORIENTATION + 4; k++) turn += data[a + k]! * data[b + k]!;
    for (let c = 0; c < SMOOTH; c++) {
      const to = turn < 0 && c >= ORIENTATION && c < ORIENTATION + 4 ? -data[b + c]! : data[b + c]!;
      row[c] = data[a + c]! + (to - data[a + c]!) * f;
    }
    for (let c = SMOOTH; c < COLUMNS; c++) row[c] = data[a + c]!;
  }
}
