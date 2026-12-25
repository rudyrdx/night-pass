// A graphics device that draws nothing but keeps track of what every picture was made from. Each
// buffer holds its bytes; each texture holds a fingerprint of everything that went into it: the
// shaders, the state, the bytes of every buffer and the fingerprints of every texture that each draw
// read at the moment the queue reached it. The fingerprint of the canvas is therefore the same for
// two builds exactly when the card was asked for the same picture, in whatever order or however many
// pieces the calls were sent. (Timers are left out. A picture file counts by its size.)

import { gpu as counting } from './device.mjs';

const words = (view) => new Uint32Array(view.buffer, view.byteOffset, view.byteLength >> 2);
/** 2 x 32 bits over whole numbers. */
function mix(numbers, a = 0x9e3779b9, b = 0x7f4a7c15) {
  for (let i = 0; i < numbers.length; i++) {
    a = Math.imul(a ^ numbers[i], 0x85ebca6b); a ^= a >>> 13;
    b = Math.imul(b ^ numbers[i], 0xc2b2ae35); b = (b << 15) | (b >>> 17); b = (b + a) | 0;
  }
  return (a >>> 0).toString(36) + '.' + (b >>> 0).toString(36);
}
const text = (s) => { const n = new Uint32Array(s.length); for (let i = 0; i < s.length; i++) n[i] = s.charCodeAt(i); return mix(n); };
const hash = (...parts) => text(parts.join('|'));

/** For reports: how often something happened that a real card would mind. */
export const complaints = [];

/**
 * How two builds are compared. Usually to the letter. `byName`: a uniform may have moved to another block. Then a shader
 * counts by its text without the declarations and with the block's name taken out, and its constants by name and value.
 */
export const options = { byName: false, /** With a function here: told of every draw, as its shaders' fingerprint and what it read. */ onDraw: null };

const SIZES = { f32: [4, 4], i32: [4, 4], u32: [4, 4], bool: [4, 4], vec2: [8, 8], vec3: [16, 12], vec4: [16, 16], mat3x3: [16, 48], mat4x4: [16, 64] };
/** What a shader declares: by "group,binding" the variable, and where each value of its block lies. */
function declared(code) {
  const structs = new Map();
  for (const [, name, body] of code.matchAll(/struct (\w+) \{([^}]*)\}/g)) {
    let at = 0;
    const members = [];
    for (const [, member, type] of body.matchAll(/(\w+)\s*:\s*(\w+)/g)) {
      const layout = SIZES[type];
      if (!layout) { members.length = 0; break; }
      at = Math.ceil(at / layout[0]) * layout[0];
      members.push([member, at, layout[1]]);
      at += layout[1];
    }
    structs.set(name, members);
  }
  const vars = new Map();
  for (const [, b, g, uniform, name, type] of code.matchAll(/@binding\(\s*(\d+)\s*\)\s*@group\(\s*(\d+)\s*\)\s*var(<uniform>)?\s*(\w+)\s*:\s*(\w+)/g)) vars.set(`${g},${b}`, { name, members: uniform && structs.get(type)?.length ? structs.get(type) : null });
  return vars;
}
const BLOCKS = /\b(?:object|render|frame)\.(?=\w)/g;
const plainText = (code) => code.replace(/struct (?:object|render|frame)Struct \{[^}]*\}\s*;?/g, '').replace(/@binding\([^)]*\)\s*@group\([^)]*\)\s*var<uniform>\s*(?:object|render|frame)\s*:[^;]*;/g, '').replace(/@binding\(\s*\d+\s*\)\s*@group\(\s*\d+\s*\)/g, '@slot').replace(BLOCKS, '').replace(/\s+/g, ' ');

class Buffer {
  constructor(d) { this.size = d.size; this.label = d.label; this.usage = d.usage; this.bytes = new Uint8Array((d.size + 3) & ~3); this.own = null; this.gone = false; }
  get print() { return (this.own ??= mix(words(this.bytes))); }
  write(at, bytes) { if (at + bytes.length > this.bytes.length) complaints.push(`write past the end of ${this.label}`); this.bytes.set(bytes, at); this.own = null; }
  getMappedRange(offset = 0, size = this.size - offset) { this.part = { offset, copy: this.bytes.slice(offset, offset + size).buffer }; return this.part.copy; }
  mapAsync() { return Promise.resolve(); }
  unmap() { if (this.part) { this.write(this.part.offset, new Uint8Array(this.part.copy)); this.part = null; } }
  destroy() { this.gone = true; }
}
class Texture {
  constructor(d) {
    const { size } = d;
    this.width = size.width ?? size[0]; this.height = size.height ?? size[1] ?? 1; this.depthOrArrayLayers = size.depthOrArrayLayers ?? size[2] ?? 1;
    this.format = d.format; this.usage = d.usage; this.mipLevelCount = d.mipLevelCount ?? 1; this.sampleCount = d.sampleCount ?? 1; this.dimension = d.dimension ?? '2d'; this.label = d.label;
    this.what = [this.width, this.height, this.depthOrArrayLayers, this.format, this.mipLevelCount, this.sampleCount].join('x');
    this.held = new Map(); // level,layer -> fingerprint
    this.gone = false;
  }
  put(level, layer, print) { this.held.set(level * 4096 + layer, print); }
  see(level, layer) { return this.held.get(level * 4096 + layer) ?? 'empty'; }
  createView(d = {}) { return new View(this, d); }
  destroy() { this.gone = true; }
}
class View {
  constructor(t, d) {
    this.t = t; this.level = d.baseMipLevel ?? 0; this.levels = d.mipLevelCount ?? t.mipLevelCount - this.level; this.layer = d.baseArrayLayer ?? 0;
    this.layers = d.arrayLayerCount ?? (d.dimension === '2d' ? 1 : t.depthOrArrayLayers - this.layer); this.form = `${d.dimension ?? ''}${d.aspect ?? ''}${d.format ?? ''}`;
  }
  get print() {
    const { t } = this, out = [t.what, this.form, this.level, this.layer];
    for (let l = this.level; l < this.level + this.levels; l++) for (let k = this.layer; k < this.layer + this.layers; k++) out.push(t.see(l, k));
    return hash(...out);
  }
}
/** The bytes that are bound: where in a buffer they lie makes no difference to a shader. */
const bound = ({ buffer, offset = 0, size }) => buffer.bytes.subarray(offset, offset + (size ?? buffer.size - offset));
const seen = (r) => (r instanceof View ? r.print : r instanceof Texture ? r.createView().print : r.buffer ? (r.offset === undefined && r.size === undefined ? r.buffer.print : mix(words(bound(r)))) : r.print);
const checkGone = (r) => { const x = r instanceof View ? r.t : r.buffer ?? r; if (x.gone) complaints.push(`used after destroy: ${x.label ?? x.what}`); };

/** Remembers what it is told; `run` does it when the queue gets there. */
class Pass {
  constructor(d) { this.d = d; this.list = []; }
  setPipeline(p) { this.list.push(['p', p]); }
  setBindGroup(i, g, o) { this.list.push(['g', i, g, o ? [...o].join() : '']); }
  setVertexBuffer(i, b, o = 0) { this.list.push(['v', i, b, o]); }
  setIndexBuffer(b, f, o = 0) { this.list.push(['i', b, f, o]); }
  setViewport(...a) { this.list.push(['s', 'viewport', a.join()]); }
  setScissorRect(...a) { this.list.push(['s', 'scissor', a.join()]); }
  setBlendConstant(c) { this.list.push(['s', 'blend', JSON.stringify(c)]); }
  setStencilReference(r) { this.list.push(['s', 'stencil', r]); }
  draw(...a) { this.list.push(['d', 'draw' + a.join()]); }
  drawIndexed(...a) { this.list.push(['d', 'indexed' + a.join()]); }
  executeBundles(l) { this.list.push(['b', [...l]]); }
  end() {}
  finish() { return this; }
}
export class BundleEncoder extends Pass {}
function play(list, out, state) {
  let pipeline = null, index = null;
  const groups = [], vertices = [];
  for (const [kind, a, b, c] of list) {
    if (kind === 'p') pipeline = a;
    else if (kind === 'g') groups[a] = b;
    else if (kind === 'v') vertices[a] = [b, c];
    else if (kind === 'i') index = [a, b, c];
    else if (kind === 's') state[a] = b;
    else if (kind === 'b') for (const bundle of a) play(bundle.list, out, state);
    else {
      const parts = [pipeline.print, a, JSON.stringify(state)];
      for (const g of groups) if (g) for (const e of g.entries) checkGone(e.resource);
      if (options.byName) { const read = named(pipeline, groups); parts.push(read); options.onDraw?.(pipeline.print, read); }
      else for (const g of groups) if (g) parts.push(g.entries.map((e) => e.binding + ':' + seen(e.resource)).join());
      for (const v of vertices) if (v) { checkGone(v[0]); parts.push(v[0].print + '+' + v[1]); }
      if (index && a.startsWith('indexed')) parts.push(index[0].print + index[1] + index[2]);
      out.push(hash(...parts));
    }
  }
}
/** Everything a draw reads, by the names its shaders have for it, in alphabetical order. */
function named(pipeline, groups) {
  const out = new Set();
  for (const vars of pipeline.vars) for (const [slot, { name, members }] of vars) {
    const [g, b] = slot.split(',').map(Number);
    const resource = groups[g]?.entries.find((e) => e.binding === b)?.resource;
    if (!resource) { complaints.push(`nothing bound to ${name}`); continue; }
    if (!members) { out.add(`${name}=${seen(resource)}`); continue; }
    const bytes = bound(resource);
    for (const [member, at, size] of members) out.add(`${member}=${mix(words(bytes.subarray(at, at + size)))}`);
  }
  return [...out].sort().join();
}
class Encoder {
  constructor() { this.list = []; }
  beginRenderPass(d) {
    const copy = { colors: [...d.colorAttachments].map((a) => a && { ...pick(a) }), depth: d.depthStencilAttachment && { ...pick(d.depthStencilAttachment) } };
    const p = new Pass(copy); this.list.push(['pass', p]); return p;
  }
  beginComputePass() { throw new Error('No compute in this model'); }
  copyBufferToBuffer(a, x, b, y, n) { this.list.push(['buffer', a, x, b, y, n]); }
  copyTextureToTexture(a, b, size) { this.list.push(['texture', { ...a }, { ...b }, JSON.stringify(size)]); }
  copyTextureToBuffer() {} copyBufferToTexture() {} resolveQuerySet() {}
  finish() { return this; }
}
const pick = (a) => { const o = {}; for (const k of ['view', 'resolveTarget', 'loadOp', 'storeOp', 'clearValue', 'depthLoadOp', 'depthStoreOp', 'depthClearValue', 'depthReadOnly']) if (a[k] !== undefined) o[k] = k === 'clearValue' ? { ...a[k] } : a[k]; return o; };
const asView = (v) => (v instanceof View ? v : v.createView());

const queue = {
  submits: 0,
  submit(list) {
    this.submits++;
    for (const e of list) for (const [kind, a, x, b, y, n] of e.list) {
      if (kind === 'buffer') b.write(y, a.bytes.slice(x, x + n));
      else if (kind === 'texture') x.texture.put(x.mipLevel ?? 0, x.origin?.z ?? 0, hash(a.texture.see(a.mipLevel ?? 0, a.origin?.z ?? 0), b, JSON.stringify(a.origin ?? 0), JSON.stringify(x.origin ?? 0)));
      else {
        const { colors, depth } = a.d, draws = [];
        const targets = colors.filter(Boolean).map((c) => ({ v: asView(c.view), load: c.loadOp, clear: c.clearValue, keep: c.storeOp, resolve: c.resolveTarget && asView(c.resolveTarget) }));
        if (depth) targets.push({ v: asView(depth.view), load: depth.depthLoadOp, clear: depth.depthClearValue, keep: depth.depthStoreOp });
        for (const t of targets) checkGone(t.v);
        play(a.list, draws, {});
        const drawn = hash(...draws, ...targets.map((t) => t.v.t.what + t.load + t.keep));
        const before = targets.map((t) => (t.load === 'load' ? t.v.t.see(t.v.level, t.v.layer) : JSON.stringify(t.clear)));
        targets.forEach((t, i) => t.v.t.put(t.v.level, t.v.layer, hash(i, drawn, ...before)));
      }
    }
  },
  writeBuffer(buffer, at, data, from = 0, size) {
    const step = data.BYTES_PER_ELEMENT ?? 1, bytes = data.buffer ? new Uint8Array(data.buffer, data.byteOffset + from * step, (size ?? data.length - from) * step) : new Uint8Array(data, from, size ?? data.byteLength - from);
    if (bytes.length % 4 || at % 4) complaints.push('a write that is not in fours');
    buffer.write(at, bytes);
  },
  writeTexture(d, data, layout, size) {
    const bytes = data.buffer ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
    const part = bytes.slice(0, bytes.length & ~3);
    // Only what is written over a part of the texture leaves something of what was there.
    const { x = 0, y = 0, z = 0 } = d.origin ?? {}, level = d.mipLevel ?? 0;
    const [w, h] = Array.isArray(size) ? size : [size.width, size.height ?? 1];
    const whole = x === 0 && y === 0 && w >= Math.max(1, d.texture.width >> level) && h >= Math.max(1, d.texture.height >> level);
    d.texture.put(level, z, hash(mix(words(part)), JSON.stringify(layout), whole ? '' : JSON.stringify([x, y, w, h]) + d.texture.see(level, z)));
  },
  copyExternalImageToTexture(s, d) { d.texture.put(d.mipLevel ?? 0, d.origin?.z ?? 0, hash('image', s.source.width, s.source.height, s.source.tag ?? '', s.flipY ?? '')); },
  onSubmittedWorkDone: () => Promise.resolve(),
};

const plain = (d) => JSON.stringify(d, (k, v) => (k === 'label' || k === 'layout' ? undefined : k === 'module' ? v.print : v));
class ModelDevice {
  constructor(features, limits) { this.features = features; this.limits = limits; }
  queue = queue;
  lost = new Promise(() => {});
  adapterInfo = { vendor: 'none', architecture: 'none' };
  createBuffer(d) { return new Buffer(d); }
  createTexture(d) { return new Texture(d); }
  createSampler(d) { return { print: 'sampler' + plain(d ?? {}) }; }
  createBindGroup(d) { return { entries: [...d.entries].map((e) => ({ binding: e.binding, resource: e.resource.buffer instanceof Buffer ? { ...e.resource } : e.resource })) }; }
  createBindGroupLayout(d) { return { entries: d.entries }; }
  createPipelineLayout() { return {}; }
  createShaderModule(d) { return { print: text(options.byName ? plainText(d.code) : d.code), vars: declared(d.code), getCompilationInfo: async () => ({ messages: [] }) }; }
  createRenderPipeline(d) { return { print: text(plain(d)), vars: [d.vertex.module, d.fragment?.module].filter(Boolean).map((m) => m.vars), getBindGroupLayout: () => ({}) }; }
  createRenderPipelineAsync(d) { return Promise.resolve(this.createRenderPipeline(d)); }
  createCommandEncoder() { return new Encoder(); }
  createRenderBundleEncoder() { return new BundleEncoder(); }
  createQuerySet(d) { return { count: d.count, destroy() {} }; }
  pushErrorScope() {} popErrorScope() { return Promise.resolve(null); } addEventListener() {} removeEventListener() {} destroy() {}
}
/** What navigator.gpu is. */
export const gpu = {
  getPreferredCanvasFormat: () => 'bgra8unorm',
  wgslLanguageFeatures: new Set(),
  requestAdapter: async () => { const { features, limits } = await counting.requestAdapter(); return { features, limits, info: {}, isFallbackAdapter: false, requestDevice: async () => new ModelDevice(features, limits) }; },
};
/** A canvas's getContext('webgpu'). `print()` is the fingerprint of what stands on it. */
export function canvasContext(canvas) {
  let current = null;
  return {
    canvas, configure() {}, unconfigure() {}, getConfiguration: () => null,
    getCurrentTexture() { if (!current || current.width !== canvas.width || current.height !== canvas.height) current = new Texture({ size: [canvas.width, canvas.height], format: 'bgra8unorm' }); return current; },
    print: () => current?.see(0, 0) ?? 'empty',
  };
}
