/**
 * Fewer writes of shader constants to the graphics card.
 *
 * three.js writes every uniform that has changed by itself, a few numbers at a time, and writes every array of
 * uniforms again for each draw whether it has changed or not: the matrices of a set of lamp posts that never move are
 * sent sixty times a second. That made some 380 writes a frame in the city, and each one is a message to another
 * process and a copy between two draws. Here a block of uniforms is written once, from the first number that changed
 * to the last, and an array only when it holds something new. The card ends up with the same bytes.
 */
import type { WebGPURenderer } from 'three/webgpu';

/** What is used of a `Binding` of three.js 0.188 that holds numbers. */
export interface Numbers {
  /** The copy on this side: always what the card should hold. */
  readonly buffer: Float32Array | Int32Array | Uint32Array;
  /** What has changed, in elements of `buffer`. Empty: nobody knows, all of it may have. */
  readonly updateRanges: readonly { readonly start: number; readonly count: number }[];
  /** A block of single uniforms, which keeps track of its own changes. Otherwise an array that belongs to a node. */
  readonly isUniformsGroup?: boolean;
}

interface Backend {
  readonly device: GPUDevice;
  get(binding: Numbers): { buffer: GPUBuffer };
  updateBinding(binding: Numbers): void;
}

/** Changes how one renderer sends its uniforms. Call it once, after `init()`. */
export function joinUniformWrites(three: WebGPURenderer): void {
  const backend = three.backend as unknown as Backend;
  const { queue } = backend.device;
  const plain = backend.updateBinding.bind(backend);
  /** What each array was when it was last sent. By the card's buffer: a new one starts out empty. */
  const sent = new WeakMap<GPUBuffer, Sent>();

  backend.updateBinding = (binding) => {
    const { buffer: numbers, updateRanges: ranges } = binding;
    const n = ranges.length;
    if (binding.isUniformsGroup === true && n > 0) {
      let from = Infinity;
      let to = 0;
      for (let i = 0; i < n; i++) {
        const { start, count } = ranges[i]!;
        if (start < from) from = start;
        if (start + count > to) to = start + count;
      }
      // What lies between two changes is what the card has already.
      queue.writeBuffer(backend.get(binding).buffer, from * 4, numbers as Float32Array<ArrayBuffer>, from, to - from);
      return;
    }
    if (n > 0 || numbers.BYTES_PER_ELEMENT !== 4) return plain(binding);
    const { buffer } = backend.get(binding);
    const before = sent.get(buffer);
    if (before?.numbers === numbers) {
      if (same(before.now, before.copy)) return;
      before.copy.set(before.now);
    } else {
      const now = new Uint32Array(numbers.buffer, numbers.byteOffset, numbers.length);
      sent.set(buffer, { numbers, now, copy: now.slice() });
    }
    plain(binding);
  };
}

/** `now` is `numbers` seen as whole numbers: that tells 0 from -0, and one NaN from another. */
interface Sent {
  readonly numbers: Numbers['buffer'];
  readonly now: Uint32Array;
  readonly copy: Uint32Array;
}

function same(a: Uint32Array, b: Uint32Array): boolean {
  const n = a.length;
  // Eight at a time: the matrices of a few hundred lamp posts pass through here, and nearly always they are the same.
  let i = 0;
  for (; i + 8 <= n; i += 8) {
    if (((a[i]! ^ b[i]!) | (a[i + 1]! ^ b[i + 1]!) | (a[i + 2]! ^ b[i + 2]!) | (a[i + 3]! ^ b[i + 3]!)
      | (a[i + 4]! ^ b[i + 4]!) | (a[i + 5]! ^ b[i + 5]!) | (a[i + 6]! ^ b[i + 6]!) | (a[i + 7]! ^ b[i + 7]!)) !== 0) return false;
  }
  for (; i < n; i++) if (a[i] !== b[i]) return false;
  return true;
}
