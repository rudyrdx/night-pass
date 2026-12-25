// @ts-nocheck
/**
 * A WebGPU device that draws full-screen passes on the processor, by running the shaders three.js made for them. No browser, no
 * graphics card. Targets are rounded to their real formats and textures filtered with 256 steps between two texels, as
 * cards do. Meshes are skipped; the scene's own pictures are painted by `state.scene`.
 */
import { compile } from './wgsl';

/** One pass that ran. `total`: what its pixels cost together (plain and slow operations, reads by kind). */
export interface SoftPass { name: string; w: number; h: number; targets: string[]; total: { alu: number; em: number; uni: number; sample: number; load: number; size: number } }

const noop = () => {};
const G = globalThis;
let id = 0;
const fr = Math.fround;
const SPLIT = 2 ** 42 + 1;
/** Rounds to a 16-bit float. */
export function half(x) {
  if (x !== x) return NaN;
  const a = Math.abs(x);
  if (a >= 65520) return x > 0 ? Infinity : -Infinity;
  if (a < 6.103515625e-5) return Math.round(x * 16777216) / 16777216;
  const c = x * SPLIT;
  return c - (c - x);
}
/** Rounds to an unsigned small float with `bits` of mantissa (r11g11b10). */
const small = (x, bits) => { if (!(x > 0)) return 0; if (x < 2 ** -14) { const s = 2 ** (14 + bits); return Math.round(x * s) / s; } const s = 2 ** (52 - bits) + 1; const c = Math.min(x, 65024) * s; return c - (c - Math.min(x, 65024)); };
const unorm = (x) => Math.round(Math.min(Math.max(x !== x ? 0 : x, 0), 1) * 255) / 255;
const WRITE = {
  rgba16float: (d, i, v) => { d[i] = half(v[0]); d[i + 1] = half(v[1]); d[i + 2] = half(v[2]); d[i + 3] = half(v[3]); },
  rg16float: (d, i, v) => { d[i] = half(v[0]); d[i + 1] = half(v[1]); d[i + 2] = 0; d[i + 3] = 1; },
  r16float: (d, i, v) => { d[i] = half(v[0]); d[i + 1] = 0; d[i + 2] = 0; d[i + 3] = 1; },
  rgba32float: (d, i, v) => { d[i] = v[0]; d[i + 1] = v[1]; d[i + 2] = v[2]; d[i + 3] = v[3]; },
  rg32float: (d, i, v) => { d[i] = v[0]; d[i + 1] = v[1]; d[i + 2] = 0; d[i + 3] = 1; },
  r32float: (d, i, v) => { d[i] = v[0]; d[i + 1] = 0; d[i + 2] = 0; d[i + 3] = 1; },
  rgba8unorm: (d, i, v) => { for (let k = 0; k < 4; k++) d[i + k] = unorm(v[k]); },
  bgra8unorm: (d, i, v) => { for (let k = 0; k < 4; k++) d[i + k] = unorm(v[k]); },
  rg11b10ufloat: (d, i, v) => { d[i] = small(v[0], 6); d[i + 1] = small(v[1], 6); d[i + 2] = small(v[2], 5); d[i + 3] = 1; },
};
export const BYTES = { rgba16float: 8, rg16float: 4, r16float: 2, rgba32float: 16, rg32float: 8, r32float: 4, rgba8unorm: 4, bgra8unorm: 4, depth32float: 4, rg11b10ufloat: 4 };

export const state = {
  /** Set by the runner: paints the scene's textures. (colour, velocity, depth textures) */
  scene: null as any,
  /** Which pipelines run. */
  runs: /Upscale|post_|Render |mipmap/,
  /** The fraction a card uses between two texels: 8 bits. 0 = as exact as floats allow. */
  filterSteps: 256,
  /**
   * What min(), max() and clamp() make of a broken number (NaN). WGSL leaves it open, and there are cards of both kinds: true = it
   * stays, false = the other number comes out, as with Direct3D. A picture may not depend on it.
   */
  nanStays: true,
  /** One entry per pass that ran: name, size, seconds, costs. */
  passes: [] as any[],
  /** Every draw: name, target; also of what is skipped. */
  draws: [] as any[],
  canvas: null as any,
  /** The last canvas picture before it was rounded to 8 bits. */
  raw: null as any,
  warned: new Set(),
  record: true,
  /** Also keep what every statement costs (LINES=1). */
  lines: !!process.env.LINES,
};
export function levelsOf(t) {
  if (!t.levels) t.levels = Array.from({ length: t.mipLevelCount }, (_, l) => { const w = Math.max(1, t.width >> l), h = Math.max(1, t.height >> l); return { w, h, data: null }; });
  return t.levels;
}
export const dataOf = (level) => (level.data ??= new Float32Array(level.w * level.h * 4));

function texture(d) {
  const s = Array.isArray(d.size) ? { width: d.size[0], height: d.size[1] ?? 1, depthOrArrayLayers: d.size[2] ?? 1 } : d.size;
  const t = { id: ++id, label: d.label ?? '', width: s.width, height: s.height ?? 1, depthOrArrayLayers: s.depthOrArrayLayers ?? 1, mipLevelCount: d.mipLevelCount ?? 1, sampleCount: d.sampleCount ?? 1, format: d.format, usage: d.usage, dimension: d.dimension ?? '2d', dead: false };
  t.createView = (v = {}) => { if (t.dead) throw new Error('view of a destroyed texture ' + t.label); return { texture: t, baseMipLevel: v.baseMipLevel ?? 0, mipLevelCount: v.mipLevelCount }; };
  t.destroy = () => { t.dead = true; t.levels = null; };
  return t;
}
function buffer(d) {
  const b = { id: ++id, label: d.label, size: d.size, usage: d.usage, mapState: 'unmapped', bytes: new ArrayBuffer(Math.ceil(d.size / 4) * 4) };
  b.getMappedRange = (o = 0, n) => (o === 0 && (n === undefined || n === d.size) ? b.bytes : new ArrayBuffer(n ?? d.size));
  b.unmap = noop; b.mapAsync = async () => {}; b.destroy = noop;
  return b;
}

const bits = (x) => {
  const h = half(x), a = Math.abs(h), sign = h < 0 || Object.is(h, -0) ? 0x8000 : 0;
  if (h !== h) return 0x7e00;
  if (a === Infinity) return sign | 0x7c00;
  if (a < 2 ** -14) return sign | Math.round(a * 2 ** 24);
  const e = Math.floor(Math.log2(a));
  return sign | ((e + 15) << 10) | Math.round((a / 2 ** e - 1) * 1024);
};
const fromBits = (n) => {
  const s = n & 0x8000 ? -1 : 1, e = (n >> 10) & 31, m = n & 1023;
  return e === 31 ? (m ? NaN : s * Infinity) : e === 0 ? s * m * 2 ** -24 : s * (1 + m / 1024) * 2 ** (e - 15);
};

const R = new Float64Array(4);
class View {
  constructor(v) { this.t = v.texture; const all = levelsOf(this.t); this.levels = all.slice(v.baseMipLevel, v.mipLevelCount ? v.baseMipLevel + v.mipLevelCount : undefined); }
  width(l = 0) { return this.levels[l].w; }
  height(l = 0) { return this.levels[l].h; }
}
const wrap = (i, n, mode) => (mode === 'repeat' ? ((i % n) + n) % n : i < 0 ? 0 : i >= n ? n - 1 : i);
function warn(text) { if (!state.warned.has(text)) { state.warned.add(text); console.log('  note:', text); } }
const LIMITS = {
  stays: { mn: (a, b) => (a !== a || b !== b ? NaN : b < a ? b : a), mx: (a, b) => (a !== a || b !== b ? NaN : a < b ? b : a) },
  goes: { mn: (a, b) => (a !== a ? b : b !== b || a <= b ? a : b), mx: (a, b) => (a !== a ? b : b !== b || a >= b ? a : b) },
};
const X = {
  R,
  cast(x, from, to) { const b = new DataView(new ArrayBuffer(4)); if (from === 'f32') b.setFloat32(0, x); else if (from === 'i32') b.setInt32(0, x); else b.setUint32(0, x); return to === 'f32' ? b.getFloat32(0) : to === 'i32' ? b.getInt32(0) : b.getUint32(0); },
  /** Two 16-bit floats in one whole number, and back. */
  pack(a, b) { return ((bits(b) << 16) | bits(a)) >>> 0; },
  unpack(u, i) { return fromBits((i ? u >>> 16 : u) & 0xffff); },
  load(T, x, y, l) {
    const L = T.levels[l];
    if (x < 0 || y < 0 || x >= L.w || y >= L.h) { warn(`textureLoad outside ${T.t.label}: ${x},${y} of ${L.w}x${L.h}`); x = Math.min(Math.max(x, 0), L.w - 1); y = Math.min(Math.max(y, 0), L.h - 1); }
    const d = dataOf(L), i = (y * L.w + x) * 4;
    R[0] = d[i]; R[1] = d[i + 1]; R[2] = d[i + 2]; R[3] = d[i + 3];
  },
  sample(T, S, u, v, l) {
    if (l < 0) { if (T.levels.length > 1) throw new Error('mip levels by derivative: ' + T.t.label); l = 0; }
    const top = T.levels.length - 1;
    l = Math.min(Math.max(l, 0), top);
    const l0 = S.mipmapFilter === 'linear' ? Math.floor(l) : Math.round(l), f = S.mipmapFilter === 'linear' ? l - l0 : 0;
    X.one(T.levels[l0], S, u, v);
    if (f > 0) { const a = R[0], b = R[1], c = R[2], d = R[3]; X.one(T.levels[l0 + 1], S, u, v); R[0] = a + (R[0] - a) * f; R[1] = b + (R[1] - b) * f; R[2] = c + (R[2] - c) * f; R[3] = d + (R[3] - d) * f; }
    for (let i = 0; i < 4; i++) R[i] = fr(R[i]);
  },
  one(L, S, u, v) {
    const { w, h } = L, d = dataOf(L), U = S.addressModeU, V = S.addressModeV;
    if ((S.magFilter ?? 'nearest') === 'nearest') {
      const s = state.filterSteps || 2 ** 30; // the place is rounded first, here too
      const i = (wrap(Math.floor(Math.floor(v * h * s + 0.5) / s), h, V) * w + wrap(Math.floor(Math.floor(u * w * s + 0.5) / s), w, U)) * 4;
      R[0] = d[i]; R[1] = d[i + 1]; R[2] = d[i + 2]; R[3] = d[i + 3];
      return;
    }
    let x = u * w - 0.5, y = v * h - 0.5;
    const n = state.filterSteps;
    if (n) { x = Math.floor(x * n + 0.5) / n; y = Math.floor(y * n + 0.5) / n; }
    const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    const a = wrap(x0, w, U), b = wrap(x0 + 1, w, U), c = wrap(y0, h, V) * w, e = wrap(y0 + 1, h, V) * w;
    const i00 = (c + a) * 4, i10 = (c + b) * 4, i01 = (e + a) * 4, i11 = (e + b) * 4;
    const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
    for (let k = 0; k < 4; k++) R[k] = d[i00 + k] * w00 + d[i10 + k] * w10 + d[i01 + k] * w01 + d[i11 + k] * w11;
  },
  gather(T, S, u, v, c) {
    const L = T.levels[0], { w, h } = L, d = dataOf(L);
    const x = Math.floor(u * w - 0.5), y = Math.floor(v * h - 0.5);
    const at = (i, j) => d[(wrap(j, h, S.addressModeV) * w + wrap(i, w, S.addressModeU)) * 4 + c];
    R[0] = at(x, y + 1); R[1] = at(x + 1, y + 1); R[2] = at(x + 1, y); R[3] = at(x, y);
  },
};

function binder(groups, name, pipeline, stage) {
  const get = (g, b, kind) => {
    const seen = pipeline.layout?.bindGroupLayouts?.[g]?.entries.find((x) => x.binding === b);
    if (!seen) warn(`${name}: no layout for ${g}/${b}`); else if (!(seen.visibility & stage)) throw new Error(`${name}: ${g}/${b} is not visible to stage ${stage}`);
    const e = groups[g]?.entries.find((x) => x.binding === b);
    if (!e) throw new Error(`${name}: nothing bound at ${g}/${b}`);
    const r = e.resource;
    if (kind === 'buffer') { const off = r.offset ?? 0; return { f: new Float32Array(r.buffer.bytes, off), i: new Int32Array(r.buffer.bytes, off), u: new Uint32Array(r.buffer.bytes, off) }; }
    if (kind === 'tex') { const v = r.texture ? r : r.createView(); if (v.texture.dead) throw new Error(`${name} reads the destroyed texture ${v.texture.label}`); return new View(v); }
    return r.sampler;
  };
  return get;
}
const parts = (t) => (t.k === 'vec' ? t.n : t.k === 'mat' ? t.c * t.r : 1);

/** Text of every shader that ran, by pass and stage. */
export const shaders = new Map();

function fullScreen(pass, pipeline, groups, buffers) {
  const name = pipeline.label ?? '';
  const short = name.replace(/^renderPipeline_/, '').replace(/_\d+$/, '').replace(/ /g, '_');
  shaders.set(short + '.vs', pipeline.vertex.module.code); shaders.set(short + '.fs', pipeline.fragment.module.code);
  const vs = compile(pipeline.vertex.module.code, 'vertex');
  const fs = compile(pipeline.fragment.module.code, 'fragment');
  const start = performance.now();
  const bind = binder(groups, name, pipeline, 2), bindV = binder(groups, name, pipeline, 1);
  const nv = new Float64Array(vs.blocks.length), nf = new Float64Array(fs.blocks.length);
  const limits = state.nanStays ? LIMITS.stays : LIMITS.goes;
  const V = vs.factory({ ...X, ...limits, bind: bindV }, nv), P = fs.factory({ ...X, ...limits, bind }, nf);
  // --- three corners
  const vin = (i) => vs.main.params.flatMap((p) => { if (p.a.builtin?.[0] === 'vertex_index') return [i]; if (p.a.builtin?.[0] === 'instance_index') return [0]; const loc = Number(p.a.location?.[0]);
    for (const [slot, layout] of [...pipeline.vertex.buffers].entries()) for (const at of layout?.attributes ?? []) if (at.shaderLocation === loc) {
      const m = /^float32(?:x(\d))?$/.exec(at.format); if (!m) throw new Error(`${name}: ${at.format}`);
      const f = new Float32Array(buffers[slot].buffer.bytes, 0), from = (buffers[slot].offset + i * layout.arrayStride + at.offset) / 4;
      return Array.from({ length: parts(p.t) }, (_, k) => (k < Number(m[1] ?? 1) ? f[from + k] : k === 3 ? 1 : 0));
    }
    throw new Error(`${name}: vertex input ${p.name}`); });
  const corners = [0, 1, 2].map((i) => V(...vin(i)));
  const fields = []; let at = 0;
  for (const f of vs.main.ret.fields) { fields.push({ ...f, at, n: parts(f.t) }); at += parts(f.t); }
  const pos = fields.find((f) => f.a.builtin?.[0] === 'position');
  const out = pass.colors, W = out[0].level.w, H = out[0].level.h;
  const px = corners.map((c) => [(c[pos.at] / c[pos.at + 3] * 0.5 + 0.5) * W, (0.5 - c[pos.at + 1] / c[pos.at + 3] * 0.5) * H]);
  const det = (px[1][0] - px[0][0]) * (px[2][1] - px[0][1]) - (px[2][0] - px[0][0]) * (px[1][1] - px[0][1]);
  // --- what the fragment shader wants, in order
  const plan = [];
  for (const p of fs.main.params) {
    if (p.a.builtin?.[0] === 'position') { plan.push({ kind: 'x' }, { kind: 'y' }, { kind: 'c', v: corners[0][pos.at + 2] }, { kind: 'c', v: corners[0][pos.at + 3] }); continue; }
    if (p.a.builtin?.[0] === 'front_facing') { plan.push({ kind: 'c', v: true }); continue; }
    const f = fields.find((x) => x.a.location?.[0] === p.a.location?.[0]);
    if (!f) throw new Error(`${name}: no varying ${p.name}`);
    if ((p.a.interpolate?.[0] ?? '') !== (f.a.interpolate?.[0] ?? '')) throw new Error(`${name}: ${p.name} is interpolated differently in the two stages`);
    for (let k = 0; k < f.n; k++) {
      const [a, b, c] = corners.map((x) => x[f.at + k]);
      if (p.a.interpolate?.[0] === 'flat') { if (a !== b && !(a !== a)) throw new Error(`${name}: flat ${p.name} differs between corners`); plan.push({ kind: 'c', v: fr(a) }); continue; }
      const dx = ((b - a) * (px[2][1] - px[0][1]) - (c - a) * (px[1][1] - px[0][1])) / det;
      const dy = ((c - a) * (px[1][0] - px[0][0]) - (b - a) * (px[2][0] - px[0][0])) / det;
      plan.push({ kind: 'p', a, dx, dy });
    }
  }
  const [x0, y0] = px[0];
  const ret = fs.main.ret;
  const outs = []; let o = 0;
  for (const f of ret.fields) { const n = parts(f.t); const slot = Number(f.a.location?.[0] ?? 0); if (out[slot]) outs.push({ at: o, n, data: dataOf(out[slot].level), write: WRITE[out[slot].texture.format] ?? (() => { throw new Error('format ' + out[slot].texture.format); }), canvas: out[slot].texture.label === 'canvas' }); o += n; }
  if (pipeline.fragment.targets.some((t) => t?.blend)) throw new Error(name + ' blends');
  const args = plan.map((p) => p.v);
  const tmp = [0, 0, 0, 1];
  let raw = null;
  if (outs.some((x) => x.canvas)) raw = new Float32Array(W * H * 3);
  let bad = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const X0 = x + 0.5, Y0 = y + 0.5;
    for (let k = 0; k < plan.length; k++) { const p = plan[k]; if (p.kind === 'p') args[k] = fr(p.a + (X0 - x0) * p.dx + (Y0 - y0) * p.dy); else if (p.kind === 'x') args[k] = X0; else if (p.kind === 'y') args[k] = Y0; }
    const r = P(...args);
    if (r === null) continue;
    for (const t of outs) {
      for (let k = 0; k < 4; k++) { tmp[k] = k < t.n ? r[t.at + k] : k === 3 ? 1 : 0; if (tmp[k] !== tmp[k]) bad++; }
      t.write(t.data, (y * W + x) * 4, tmp);
      if (t.canvas) { raw[(y * W + x) * 3] = tmp[0]; raw[(y * W + x) * 3 + 1] = tmp[1]; raw[(y * W + x) * 3 + 2] = tmp[2]; }
    }
  }
  if (raw) state.raw = { w: W, h: H, data: raw };
  if (bad) warn(`${name}: ${bad} values are not numbers`);
  const total = { alu: 0, em: 0, uni: 0, sample: 0, load: 0, size: 0 };
  fs.blocks.forEach((b, i) => { for (const k in total) total[k] += b[k] * nf[i]; });
  if (state.record) state.passes.push({ name: name.replace(/^renderPipeline_/, '').replace(/_\d+$/, ''), w: W, h: H, targets: out.map((c) => c.texture.label), bytes: out.reduce((s, c) => s + (BYTES[c.texture.format] ?? 0), 0) * W * H, ms: performance.now() - start, total, lines: state.lines ? [...fs.lines].map(([k, [alu, em]]) => { const b = k.indexOf('|'); return [nf[+k.slice(0, b)] * alu / (W * H), nf[+k.slice(0, b)] * em / (W * H), k.slice(b + 1)]; }) : undefined });
}

/** `later`: what the pass will do when its commands are submitted. Only then do uniforms hold what it reads. */
function drawer(pass, later) {
  let pipeline = null; const groups = [], buffers = [];
  const one = () => {
    const [p, g, b] = [pipeline, [...groups], [...buffers]];
    later.push(() => {
      const name = p?.label ?? '';
      if (state.record) state.draws.push({ name, targets: pass.colors.map((c) => c.texture.label) });
      if (!pass.isScene && state.runs.test(name)) fullScreen(pass, p, g, b);
    });
  };
  return {
    setPipeline(p) { pipeline = p; }, setBindGroup(i, g) { groups[i] = g; }, setVertexBuffer(i, b, o = 0) { buffers[i] = { buffer: b, offset: o }; }, setIndexBuffer: noop,
    setViewport: noop, setScissorRect: noop, setBlendConstant: noop, setStencilReference: noop, beginOcclusionQuery: noop, endOcclusionQuery: noop,
    pushDebugGroup: noop, popDebugGroup: noop, insertDebugMarker: noop, draw: one, drawIndexed: one, drawIndirect: noop, drawIndexedIndirect: noop, executeBundles: noop,
  };
}
function encoder() {
  const later = [];
  return {
    beginRenderPass(d) {
      const colors = [...(d.colorAttachments ?? [])].filter(Boolean).map((c) => {
        const v = c.view, t = v.texture;
        if (t.dead) throw new Error('pass into a destroyed texture ' + t.label);
        return { texture: t, level: levelsOf(t)[v.baseMipLevel], load: c.loadOp, clear: { r: 0, g: 0, b: 0, a: 0, ...c.clearValue } };
      });
      const isScene = colors[0]?.texture.label === 'output';
      const depth = d.depthStencilAttachment?.view.texture;
      const pass = { label: d.label ?? '', colors, isScene };
      later.push(() => {
        for (const { level, load, clear } of colors) if (load === 'clear') { const D = dataOf(level); for (let i = 0; i < D.length; i += 4) { D[i] = clear.r; D[i + 1] = clear.g; D[i + 2] = clear.b; D[i + 3] = clear.a; } }
        if (isScene && state.scene) state.scene(colors[0].texture, colors[1].texture, depth);
        if (colors.some((c) => c.texture.label === 'canvas')) state.canvas = colors[0].texture;
      });
      return { ...drawer(pass, later), end: noop };
    },
    beginComputePass: () => ({ setPipeline: noop, setBindGroup: noop, dispatchWorkgroups: noop, end: noop }),
    copyTextureToTexture: noop, copyTextureToBuffer: noop, copyBufferToBuffer: noop, copyBufferToTexture: noop, resolveQuerySet: noop, clearBuffer: noop,
    pushDebugGroup: noop, popDebugGroup: noop, insertDebugMarker: noop, writeTimestamp: noop, finish: () => ({ later }),
  };
}

export function install({ width, height }) {
  const pipe = (d) => ({ id: ++id, ...d, vertex: { ...d.vertex }, fragment: d.fragment ? { ...d.fragment, targets: [...(d.fragment.targets ?? [])] } : undefined, getBindGroupLayout: () => ({}) });
  const device = {
    features: new Set(['core-features-and-limits', 'float32-filterable', 'float32-blendable', 'timestamp-query', 'rg11b10ufloat-renderable', 'depth32float-stencil8', 'bgra8unorm-storage', 'indirect-first-instance']),
    limits: new Proxy({}, { get: (_t, k) => (k === 'minUniformBufferOffsetAlignment' || k === 'minStorageBufferOffsetAlignment' ? 256 : k === 'maxUniformBufferBindingSize' ? 65536 : k === 'maxTextureDimension2D' ? 8192 : k === 'maxColorAttachmentBytesPerSample' ? 128 : 1 << 27) }),
    lost: new Promise(noop), addEventListener: noop, removeEventListener: noop, destroy: noop, pushErrorScope: noop, popErrorScope: async () => null,
    queue: {
      submit: (list) => { for (const commands of list) for (const step of commands.later ?? []) step(); }, onSubmittedWorkDone: async () => {}, copyExternalImageToTexture: noop,
      writeBuffer(b, off, data, from = 0, n) {
        const view = ArrayBuffer.isView(data);
        const unit = view ? data.BYTES_PER_ELEMENT ?? 1 : 1;
        const src = view ? new Uint8Array(data.buffer, data.byteOffset + from * unit, n === undefined ? data.byteLength - from * unit : n * unit) : new Uint8Array(data, from, n);
        new Uint8Array(b.bytes).set(src.subarray(0, b.bytes.byteLength - off), off);
      },
      writeTexture(dst, data, layout, s) {
        const t = dst.texture; if ((s.depthOrArrayLayers ?? 1) > 1 || (dst.origin?.z ?? 0) > 0) return;
        const L = levelsOf(t)[dst.mipLevel ?? 0];
        if (!/^(rgba8unorm|r8unorm|rgba32float)$/.test(t.format)) return;
        const D = dataOf(L), w = s.width, h = s.height ?? 1;
        const bytes = new Uint8Array(data.buffer ?? data, data.byteOffset ?? 0, data.byteLength), row = layout.bytesPerRow ?? w * 4, off = layout.offset ?? 0;
        if (t.format === 'rgba32float') { const f = new Float32Array(data.buffer ?? data, (data.byteOffset ?? 0) + off); for (let y = 0; y < h; y++) D.set(f.subarray(y * row / 4, y * row / 4 + w * 4), y * L.w * 4); }
        if (t.format === 'rgba8unorm') for (let y = 0; y < h; y++) for (let x = 0; x < w * 4; x++) D[y * L.w * 4 + x] = bytes[off + y * row + x] / 255;
      },
    },
    createShaderModule: (d) => ({ code: d.code, label: d.label, getCompilationInfo: async () => ({ messages: [] }) }),
    createTexture: texture, createBuffer: buffer, createSampler: (d) => ({ sampler: { addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge', ...d } }),
    createBindGroupLayout: (d) => ({ entries: [...d.entries].map((e) => ({ ...e })) }), createPipelineLayout: (d) => ({ bindGroupLayouts: [...d.bindGroupLayouts] }),
    createBindGroup: (d) => ({ entries: [...(d.entries ?? [])].map((e) => ({ ...e })) }),
    createRenderPipeline: pipe, createRenderPipelineAsync: async (d) => pipe(d), createComputePipeline: pipe, createComputePipelineAsync: async (d) => pipe(d),
    createCommandEncoder: encoder,
    createRenderBundleEncoder: () => ({ ...drawer({ colors: [], isScene: true }, []), finish: () => ({ draws: [] }) }),
    createQuerySet: () => ({ destroy: noop }), importExternalTexture: noop,
  };
  const adapter = { features: device.features, limits: device.limits, info: { vendor: 'none', architecture: 'none', device: '', description: '' }, isFallbackAdapter: false, requestDevice: async () => device };
  Object.defineProperty(G, 'navigator', { value: { gpu: { requestAdapter: async () => adapter, getPreferredCanvasFormat: () => 'bgra8unorm', wgslLanguageFeatures: new Set() }, userAgent: 'node', platform: 'Win32', maxTouchPoints: 0, hardwareConcurrency: 4 }, configurable: true });
  G.self = globalThis; G.window = globalThis; G.devicePixelRatio = 1; G.innerWidth = width; G.innerHeight = height;
  G.requestAnimationFrame = (f) => setTimeout(() => f(performance.now()), 0); G.cancelAnimationFrame = clearTimeout;
  G.addEventListener ??= noop; G.removeEventListener ??= noop;
  G.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
  G.GPUTextureUsage = { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16, TRANSIENT_ATTACHMENT: 32 };
  G.GPUBufferUsage = { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512 };
  G.GPUMapMode = { READ: 1, WRITE: 2 }; G.GPUColorWrite = { RED: 1, GREEN: 2, BLUE: 4, ALPHA: 8, ALL: 15 };
  const canvas = (w, h) => {
    const c = { width: w, height: h, clientWidth: w, clientHeight: h, style: {}, addEventListener: noop, removeEventListener: noop, setAttribute: noop, getAttribute: () => null };
    const ctx = { configure: noop, unconfigure: noop, getCurrentTexture: () => texture({ label: 'canvas', size: { width: c.width, height: c.height }, format: 'bgra8unorm', usage: 16 }), canvas: c };
    c.getContext = () => ctx;
    return c;
  };
  G.document = { createElement: () => canvas(300, 150), createElementNS: () => canvas(300, 150), addEventListener: noop, removeEventListener: noop, hidden: false, body: { append: noop }, visibilityState: 'visible' };
  for (const n of ['HTMLCanvasElement', 'HTMLImageElement', 'ImageBitmap', 'HTMLVideoElement', 'GPURenderBundleEncoder', 'GPURenderPassEncoder', 'GPUTexture']) G[n] ??= class {};
  G.ProgressEvent ??= class { constructor(type, o = {}) { this.type = type; Object.assign(this, o); } };
  return { device, canvas: canvas(width, height) };
}
