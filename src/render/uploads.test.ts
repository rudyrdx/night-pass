import type { WebGPURenderer } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { joinUniformWrites, type Numbers } from './uploads';

/** A card that keeps its buffers in memory, and three.js's own way of writing to it. */
function card() {
  const memory = new Map<object, Uint8Array>();
  const buffers = new Map<Numbers, object>();
  let writes = 0;
  const queue = {
    writeBuffer(buffer: object, at: number, data: Float32Array, from = 0, count = data.length - from) {
      writes++;
      memory.get(buffer)!.set(new Uint8Array(data.buffer, data.byteOffset + from * 4, count * 4), at);
    },
  };
  const backend = {
    device: { queue },
    get: (binding: Numbers) => ({ buffer: buffers.get(binding) }),
    updateBinding(binding: Numbers) {
      const data = binding.buffer as Float32Array;
      if (binding.updateRanges.length === 0) return queue.writeBuffer(buffers.get(binding)!, 0, data);
      for (const { start, count } of binding.updateRanges) queue.writeBuffer(buffers.get(binding)!, start * 4, data, start, count);
    },
  };
  const give = (binding: Numbers) => {
    const buffer = {};
    buffers.set(binding, buffer);
    memory.set(buffer, new Uint8Array(binding.buffer.byteLength));
  };
  joinUniformWrites({ backend } as unknown as WebGPURenderer);
  return {
    give,
    send: (binding: Numbers) => backend.updateBinding(binding),
    holds: (binding: Numbers) => memory.get(buffers.get(binding)!)!,
    get writes() {
      return writes;
    },
  };
}
const bytes = (binding: Numbers) => new Uint8Array(binding.buffer.buffer, binding.buffer.byteOffset, binding.buffer.byteLength);
const array = (...numbers: number[]): Numbers => ({ buffer: new Float32Array(numbers), updateRanges: [] });

describe('writes of uniforms', () => {
  it('leave the card with what this side holds, in one write for each block', () => {
    const c = card();
    const buffer = new Float32Array(64);
    const updateRanges: { start: number; count: number }[] = [];
    const block: Numbers = { buffer, updateRanges, isUniformsGroup: true };
    c.give(block);
    let seed = 5;
    const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
    for (let turn = 1; turn <= 200; turn++) {
      updateRanges.length = 0;
      // Uniforms of four numbers each, in any order: some change, at least one.
      for (let k = Math.floor(random() * 16), n = 1 + Math.floor(random() * 6); n > 0; n--, k = (k + 5) % 16) {
        for (let i = 0; i < 4; i++) buffer[k * 4 + i] = random();
        updateRanges.push({ start: k * 4, count: 4 });
      }
      c.send(block);
      expect(c.holds(block)).toEqual(bytes(block));
      expect(c.writes).toBe(turn);
    }
  });

  it('send an array once, and again only when it holds something new', () => {
    const c = card();
    const lamps = array(1, 2, 0, 4);
    c.give(lamps);
    for (let i = 0; i < 5; i++) c.send(lamps);
    expect(c.writes).toBe(1);
    lamps.buffer[3] = 5;
    c.send(lamps);
    lamps.buffer[2] = -0; // Not the same bytes as 0.
    c.send(lamps);
    c.send(lamps);
    expect(c.writes).toBe(3);
    expect(c.holds(lamps)).toEqual(bytes(lamps));
  });

  it('send an array of zeros and one that was exchanged for another', () => {
    const c = card();
    const own = { buffer: new Float32Array(4), updateRanges: [] };
    c.give(own);
    c.send(own);
    own.buffer = new Float32Array([7, 7, 7, 7]);
    c.send(own);
    expect(c.holds(own)).toEqual(bytes(own));
  });

  it('send an array again to a buffer that was made anew', () => {
    const c = card();
    const lamps = array(1, 2, 3, 4);
    c.give(lamps);
    c.send(lamps);
    c.give(lamps);
    c.send(lamps);
    expect(c.holds(lamps)).toEqual(bytes(lamps));
  });

  it('leave the parts a node names itself to three.js', () => {
    const c = card();
    const own: Numbers = { buffer: new Float32Array(16).fill(3), updateRanges: [{ start: 0, count: 2 }, { start: 12, count: 2 }] };
    c.give(own);
    c.send(own);
    expect(c.writes).toBe(2);
    // The rest was never named: the card must not see it.
    expect([...new Float32Array(c.holds(own).buffer)]).toEqual([3, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3, 3, 0, 0]);
  });
});
