/**
 * All the constants of all shaders in one large buffer on the graphics card, written in one go.
 *
 * three.js gives every block of uniforms and every array of them a buffer of its own. It writes each changed uniform by
 * itself, and each array again at every draw whether it has changed or not: the matrices of lamp posts that never move
 * went out sixty times a second. That made some 380 writes a frame in the city. Each one is a message to another
 * process, and on the card a copy that has to be finished before the first draw may start.
 *
 * Here the blocks are places on a sheet. What changes is noted on a copy of the sheet on this side, and just before the
 * passes that read it are submitted, the changed stretches go out: a handful of writes. The shaders read the same bytes.
 */
import type { WebGPURenderer } from 'three/webgpu';
import type { Submissions } from './submissions';

/** Bytes. A block starts at a multiple of STEP: no card asks for more. */
const SHEET = 1 << 18;
const STEP = 256;
/** Unchanged bytes between two changes that are sent along rather than starting another write. */
const GAP = 4096;

/** What is used of a `Binding` of three.js 0.188 that holds numbers. */
export interface Numbers {
  readonly byteLength: number;
  /** The copy on this side: always what the card should hold. */
  readonly buffer: Float32Array | Int32Array | Uint32Array;
  /** What has changed, in elements of `buffer`. Empty: nobody knows, all of it may have. */
  readonly updateRanges: readonly { readonly start: number; readonly count: number }[];
}
interface Backend {
  readonly device: GPUDevice;
  get(binding: Numbers): { buffer?: Place };
  createUniformBuffer(binding: Numbers): void;
  updateBinding(binding: Numbers): void;
}

/** Stands where three.js keeps the buffer of a block. */
class Place {
  /** The numbers last copied from, seen as whole numbers: that tells 0 from -0, and one NaN from another. */
  private numbers?: Numbers['buffer'];
  private view!: Uint32Array;
  /** `at` and `words` in whole numbers of four bytes. */
  constructor(readonly sheet: Sheet, readonly at: number, readonly words: number, readonly destroy: () => void) {}

  see(numbers: Numbers['buffer']): Uint32Array {
    if (this.numbers !== numbers) {
      this.numbers = numbers;
      this.view = new Uint32Array(numbers.buffer, numbers.byteOffset, Math.min(this.words, numbers.length));
    }
    return this.view;
  }
}

class Sheet {
  readonly words: Uint32Array;
  /** 1 for every STEP that the card does not have yet as it is here. */
  readonly changed: Uint8Array;
  /** First free word. */
  end = 0;
  constructor(readonly buffer: GPUBuffer) {
    this.words = new Uint32Array(buffer.size / 4);
    this.changed = new Uint8Array(buffer.size / STEP);
  }

  mark(from: number, to: number): void {
    const last = Math.floor(((to - 1) * 4) / STEP);
    for (let i = Math.floor((from * 4) / STEP); i <= last; i++) this.changed[i] = 1;
  }
}

/** Keeps the uniforms of one renderer. Create it once, after `init()` and before anything is drawn. */
export class UniformSheets {
  private readonly sheets: Sheet[] = [];
  /** Places given back, by size. */
  private readonly free = new Map<number, Place[]>();
  private readonly device: GPUDevice;

  constructor(three: WebGPURenderer, submissions: Submissions) {
    const backend = three.backend as unknown as Backend;
    const device = (this.device = backend.device);

    backend.createUniformBuffer = (binding) => {
      backend.get(binding).buffer ??= this.take(binding.byteLength);
    };
    const createBindGroup = device.createBindGroup.bind(device);
    device.createBindGroup = (descriptor) => {
      for (const entry of descriptor.entries as GPUBindGroupEntry[]) {
        const place = (entry.resource as { buffer?: unknown }).buffer;
        if (place instanceof Place) entry.resource = { buffer: place.sheet.buffer, offset: place.at * 4, size: place.words * 4 };
      }
      return createBindGroup(descriptor);
    };
    backend.updateBinding = (binding) => {
      const place = backend.get(binding).buffer!;
      const now = place.see(binding.buffer);
      const ranges = binding.updateRanges;
      if (ranges.length === 0) {
        if (same(now, place)) return;
        submissions.beforeWrite(place);
        put(now, place, 0, now.length);
        return;
      }
      submissions.beforeWrite(place);
      for (let i = 0; i < ranges.length; i++) put(now, place, ranges[i]!.start, Math.min(now.length, ranges[i]!.start + ranges[i]!.count));
    };
    submissions.beforeSubmit = () => this.send();
  }

  /** A stretch of zeros, like a new buffer. */
  private take(bytes: number): Place {
    const room = (Math.ceil(bytes / STEP) * STEP) / 4;
    const words = Math.ceil(bytes / 4);
    const left = this.free.get(words)?.pop();
    if (left) {
      left.sheet.words.fill(0, left.at, left.at + words);
      left.sheet.mark(left.at, left.at + words);
      return new Place(left.sheet, left.at, words, left.destroy);
    }
    let sheet = this.sheets[this.sheets.length - 1];
    if (!sheet || sheet.end + room > sheet.words.length) {
      // 8 = COPY_DST, 64 = UNIFORM: the names are not there before a page has WebGPU.
      sheet = new Sheet(this.device.createBuffer({ label: `uniforms ${this.sheets.length}`, size: Math.max(SHEET, room * 4), usage: 8 | 64 }));
      this.sheets.push(sheet);
    }
    const place: Place = new Place(sheet, sheet.end, words, () => {
      const list = this.free.get(words);
      if (list) list.push(place);
      else this.free.set(words, [place]);
    });
    sheet.end += room;
    return place;
  }

  /** What has changed goes to the card. */
  private send(): void {
    for (const { buffer, words, changed, end } of this.sheets) {
      const steps = (end * 4) / STEP;
      for (let from = 0; from < steps; from++) {
        if (changed[from] === 0) continue;
        let to = from + 1;
        for (let i = to; i < steps && i - to <= GAP / STEP; i++) if (changed[i] !== 0) to = i + 1;
        changed.fill(0, from, to);
        this.device.queue.writeBuffer(buffer, from * STEP, words, (from * STEP) / 4, ((to - from) * STEP) / 4);
        from = to;
      }
    }
  }
}

function put(numbers: Uint32Array, { sheet, at }: Place, from: number, to: number): void {
  const { words } = sheet;
  for (let i = from; i < to; i++) words[at + i] = numbers[i]!;
  if (to > from) sheet.mark(at + from, at + to);
}

function same(a: Uint32Array, { sheet, at }: Place): boolean {
  const b = sheet.words;
  const n = a.length;
  // Eight at a time: the matrices of a few hundred things that stand still pass through here.
  let i = 0;
  for (; i + 8 <= n; i += 8) {
    const k = at + i;
    if (((a[i]! ^ b[k]!) | (a[i + 1]! ^ b[k + 1]!) | (a[i + 2]! ^ b[k + 2]!) | (a[i + 3]! ^ b[k + 3]!)
      | (a[i + 4]! ^ b[k + 4]!) | (a[i + 5]! ^ b[k + 5]!) | (a[i + 6]! ^ b[k + 6]!) | (a[i + 7]! ^ b[k + 7]!)) !== 0) return false;
  }
  for (; i < n; i++) if (a[i] !== b[at + i]) return false;
  return true;
}
