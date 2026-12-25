import type { WebGPURenderer } from 'three/webgpu';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Submissions } from './submissions';
import { UniformSheets, type Numbers } from './uploads';

type Buffer = { size: number; bytes: Uint8Array };
type Bound = { buffer: Buffer; offset: number; size: number };

/** A card that keeps its buffers in memory, and the parts of three.js that hand over uniforms. */
function card() {
  const data = new Map<Numbers, { buffer?: { destroy(): void } }>();
  const log: string[] = [];
  const device = {
    createBuffer: ({ size }: { size: number }): Buffer => ({ size, bytes: new Uint8Array(size) }),
    createBindGroup: ({ entries }: { entries: { resource: Bound }[] }) => entries.map((e) => e.resource),
    queue: {
      writeBuffer(buffer: Buffer, at: number, words: Uint32Array, from: number, count: number) {
        log.push('write');
        buffer.bytes.set(new Uint8Array(words.buffer, words.byteOffset + from * 4, count * 4), at);
      },
    },
  };
  const backend = {
    device,
    get: (binding: Numbers) => data.get(binding) ?? data.set(binding, {}).get(binding)!,
    createUniformBuffer(_: Numbers) {},
    updateBinding(_: Numbers) {},
  };
  const submissions = { beforeWrite: () => void log.push('announced'), beforeSubmit: () => {} };
  new UniformSheets({ backend } as unknown as WebGPURenderer, submissions as unknown as Submissions);
  return {
    log,
    /** Makes room for a block and binds it: what a shader sees. */
    bind(binding: Numbers): Bound {
      backend.createUniformBuffer(binding);
      return device.createBindGroup({ entries: [{ resource: { buffer: backend.get(binding).buffer } as unknown as Bound }] })[0]!;
    },
    update: (binding: Numbers) => backend.updateBinding(binding),
    drop(binding: Numbers) {
      backend.get(binding).buffer!.destroy();
      data.delete(binding);
    },
    submit: () => submissions.beforeSubmit(),
    writes: () => log.filter((what) => what === 'write').length,
  };
}
const block = (length: number, updateRanges: { start: number; count: number }[] = []) => {
  const buffer = new Float32Array(length);
  return { buffer, updateRanges, byteLength: buffer.byteLength };
};
const bytes = ({ buffer }: Numbers) => [...new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)];
const seen = ({ buffer, offset, size }: Bound) => [...buffer.bytes.subarray(offset, offset + size)];

let seed: number;
const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
let c: ReturnType<typeof card>;
beforeEach(() => {
  c = card();
  seed = 5;
});

describe('uniforms on a shared sheet', () => {
  it('are what each shader sees, whichever of them change', () => {
    const blocks = Array.from({ length: 900 }, (_, i) => block(4 * (1 + ((i * 7) % 40)))); // More than fits on one sheet.
    const bound = blocks.map(c.bind);
    expect(new Set(bound.map((b) => b.buffer)).size).toBe(2);
    for (const b of bound) expect(b.offset % 256).toBe(0);
    for (let turn = 0; turn < 60; turn++) {
      for (let n = Math.floor(random() * 80); n > 0; n--) {
        const one = blocks[Math.floor(random() * blocks.length)]!;
        one.updateRanges.length = 0;
        // Uniforms of four numbers each, some of them, in any order.
        const all = one.buffer.length / 4;
        for (let k = Math.floor(random() * all), m = 1 + Math.floor(random() * 4); m > 0; m--, k = (k + 3) % all) {
          for (let i = 0; i < 4; i++) one.buffer[k * 4 + i] = random();
          one.updateRanges.push({ start: k * 4, count: 4 });
        }
        c.update(one);
      }
      c.submit();
      if (turn % 6 === 0) blocks.forEach((one, i) => expect(seen(bound[i]!)).toEqual(bytes(one)));
    }
  });

  it('go out in one write when they lie together, and not at all when nothing changed', () => {
    const blocks = Array.from({ length: 50 }, () => block(16, [{ start: 0, count: 16 }]));
    const bound = blocks.map(c.bind);
    for (const one of blocks) {
      one.buffer.fill(random());
      c.update(one);
    }
    expect(c.writes()).toBe(0);
    c.submit();
    c.submit();
    expect(c.writes()).toBe(1);
    blocks.forEach((one, i) => expect(seen(bound[i]!)).toEqual(bytes(one)));
  });

  it('of an array count as changed only when a byte is different', () => {
    const lamps = block(20);
    const bound = c.bind(lamps);
    lamps.buffer.set([1, 2, 0, 4], 13);
    for (let i = 0; i < 5; i++) c.update(lamps);
    expect(c.log).toEqual(['announced']);
    c.submit();
    c.update(lamps);
    lamps.buffer[15] = -0; // Not the same bytes as 0.
    c.update(lamps);
    c.submit();
    expect(c.log).toEqual(['announced', 'write', 'announced', 'write']);
    expect(seen(bound)).toEqual(bytes(lamps));
    // Another array in its place.
    (lamps as { buffer: Float32Array }).buffer = new Float32Array(20).fill(7);
    c.update(lamps);
    c.submit();
    expect(seen(bound)).toEqual(bytes(lamps));
  });

  it('are announced before they change, so that waiting passes can leave with the old ones', () => {
    const one = block(4, [{ start: 0, count: 4 }]);
    const bound = c.bind(one);
    one.buffer.fill(1);
    c.update(one);
    c.submit();
    const old = seen(bound);
    let left: number[] = [];
    c.log.push = (...what) => {
      if (what[0] === 'announced') {
        c.submit();
        left = seen(bound);
      }
      return 0;
    };
    one.buffer.fill(2);
    c.update(one);
    expect(left).toEqual(old);
  });

  it('only go as far as a node names them itself', () => {
    const own = block(16, [{ start: 0, count: 2 }, { start: 12, count: 2 }]);
    own.buffer.fill(3);
    const bound = c.bind(own);
    c.update(own);
    c.submit();
    expect([...new Float32Array(Uint8Array.from(seen(bound)).buffer)]).toEqual([3, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3, 3, 0, 0]);
  });

  it('start from zero in a place that somebody else has left', () => {
    const [old, neighbour] = [block(8, [{ start: 0, count: 8 }]), block(8, [{ start: 0, count: 8 }])];
    const first = c.bind(old);
    const beside = c.bind(neighbour);
    old.buffer.fill(9);
    neighbour.buffer.fill(5);
    c.update(old);
    c.update(neighbour);
    c.submit();
    c.drop(old);
    const next = block(8, [{ start: 4, count: 4 }]);
    const second = c.bind(next);
    expect([second.buffer, second.offset]).toEqual([first.buffer, first.offset]);
    next.buffer.fill(1, 4);
    c.update(next);
    c.submit();
    expect(seen(second)).toEqual(bytes(next));
    expect(seen(beside)).toEqual(bytes(neighbour));
  });
});
