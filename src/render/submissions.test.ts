import type { WebGPURenderer } from 'three/webgpu';
import { beforeEach, describe, expect, it } from 'vitest';
import { Submissions } from './submissions';

/** A graphics card that notes what reaches it, and a back end that draws the way three.js does. */
function card() {
  const log: string[] = [];
  const buffers = new Map<object, object>();
  const queue = {
    submit: (list: string[]) => void log.push(list.join('+')),
    writeBuffer: (to: { name: string }) => void log.push(`write ${to.name}`),
    writeTexture: (to: { texture: string }) => void log.push(`picture ${to.texture}`),
    copyExternalImageToTexture: (to: { texture: string }) => void log.push(`picture ${to.texture}`),
  };
  const device = { queue, createCommandEncoder: () => ({}) };
  const backend = {
    device,
    get: (binding: object) => ({ buffer: buffers.get(binding) }),
    draw() {},
    createBindings() {},
    updateTexture: (texture: { name: string }) => queue.writeTexture({ texture: texture.name }),
    updateAttribute: (attribute: { name: string }) => queue.writeBuffer({ name: attribute.name }),
    destroyTexture: () => void log.push('destroy'),
    destroyAttribute: () => void log.push('destroy'),
    destroyUniformBuffer: () => void log.push('destroy'),
  };
  const submissions = new Submissions({ backend } as unknown as WebGPURenderer);
  const back = backend as unknown as Record<string, (...args: unknown[]) => void>;

  const block = (name: string, texture?: object) => {
    const binding = { isUniformBuffer: true };
    const buffer = { name };
    buffers.set(binding, buffer);
    const group = { bindings: [binding, ...(texture ? [{ texture }] : [])] };
    back.createBindings!(group, [group], '', 0);
    return { group, write: () => { submissions.beforeWrite(buffer); log.push(`write ${name}`); } };
  };
  const draw = (groups: object[], vertices: object[] = [], index: object | null = null) =>
    back.draw!({ getBindings: () => groups, getVertexBuffers: () => vertices, getIndex: () => index }, {});
  /** One `render()`: `during` happens while the pass is being written down. */
  const pass = (name: string, during: () => void = () => {}) => {
    device.createCommandEncoder();
    during();
    queue.submit([name]);
  };
  return { log, submissions, back, block, draw, pass, queue };
}
let c: ReturnType<typeof card>;
beforeEach(() => {
  c = card();
});

describe('submissions', () => {
  it('go out at once until they are held, and then together and in order', () => {
    c.pass('a');
    c.submissions.hold();
    c.pass('b');
    c.pass('c');
    expect(c.log).toEqual(['a']);
    c.submissions.release();
    c.pass('d');
    expect(c.log).toEqual(['a', 'b+c', 'd']);
  });

  it('go out before a write to uniforms that a waiting pass reads, and only then', () => {
    const [one, two] = [c.block('one'), c.block('two')];
    c.submissions.hold();
    c.pass('a', () => c.draw([one.group]));
    two.write();
    c.pass('b', () => c.draw([two.group]));
    one.write();
    c.pass('c', () => c.draw([one.group]));
    c.submissions.release();
    expect(c.log).toEqual(['write two', 'a+b', 'write one', 'c']);
  });

  it('remember what a pass has read that was interrupted by another', () => {
    const [one, two] = [c.block('one'), c.block('two')];
    c.submissions.hold();
    c.pass('outer', () => {
      c.draw([one.group]);
      c.pass('inner', () => c.draw([two.group]));
      two.write(); // Sends the inner pass; the outer one is not finished.
    });
    one.write();
    c.submissions.release();
    expect(c.log).toEqual(['inner', 'write two', 'outer', 'write one']);
  });

  it('wait for a picture and for vertices that nobody has read yet', () => {
    const [seen, unseen] = [{ name: 'seen', renderTarget: null }, { name: 'unseen', renderTarget: null }];
    const [used, unused, index] = [{ name: 'used' }, { name: 'unused' }, { name: 'index' }];
    const { group } = c.block('one', seen);
    c.submissions.hold();
    const drawAll = () => c.draw([group], [used], index);
    c.pass('a', drawAll);
    c.back.updateTexture!(unseen);
    c.back.updateAttribute!(unused);
    expect(c.log).toEqual(['picture unseen', 'write unused']);
    c.back.updateTexture!(seen);
    c.pass('b', drawAll);
    c.back.updateAttribute!(used);
    c.pass('c', drawAll);
    c.back.updateAttribute!(index);
    expect(c.log.slice(2)).toEqual(['a', 'picture seen', 'b', 'write used', 'c', 'write index']);
  });

  it('go out before a picture that passes draw into is written, and before a write nobody announced', () => {
    c.submissions.hold();
    c.pass('a');
    c.back.updateTexture!({ name: 'target', renderTarget: {} });
    c.pass('b');
    c.queue.writeBuffer({ name: 'unknown' });
    c.pass('c');
    c.queue.copyExternalImageToTexture({ texture: 'unknown' });
    expect(c.log).toEqual(['a', 'picture target', 'b', 'write unknown', 'c', 'picture unknown']);
  });

  it('go out before anything is destroyed', () => {
    c.submissions.hold();
    c.pass('a');
    c.back.destroyTexture!({});
    c.pass('b');
    c.back.destroyUniformBuffer!({});
    expect(c.log).toEqual(['a', 'destroy', 'b', 'destroy']);
  });

  it('start afresh after a pass that broke off', () => {
    const one = c.block('one');
    c.submissions.hold();
    expect(() => c.pass('broken', () => { c.draw([one.group]); throw new Error('lost'); })).toThrow('lost');
    c.submissions.release();
    c.submissions.hold();
    c.pass('a');
    one.write();
    c.submissions.release();
    expect(c.log).toEqual(['write one', 'a']);
  });

  it('are told of every delivery just before it goes out', () => {
    c.submissions.beforeSubmit = () => void c.log.push('uniforms');
    c.pass('a');
    c.submissions.hold();
    c.pass('b');
    c.pass('c');
    c.submissions.release();
    c.submissions.flush();
    expect(c.log).toEqual(['uniforms', 'a', 'uniforms', 'b+c']);
  });
});
