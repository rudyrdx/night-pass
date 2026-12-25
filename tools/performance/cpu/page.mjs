// The parts of a browser the game touches, just real enough that a built game boots and drives in
// Node: a page, a canvas that keeps no pixels, a sound card that plays nothing, files from the build
// folder. Animation frames are handed out by hand (`frame`), so a drive runs as fast as the processor
// can and every run sees the same clock.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import * as counting from './device.mjs';

/** Web Audio calls since `resetSound`, by name. */
export const sound = Object.create(null);
export const resetSound = () => { for (const k in sound) sound[k] = 0; };
const heard = (name) => { sound[name] = (sound[name] ?? 0) + 1; };
/** Writes to the page since `resetPage`. */
export const written = Object.create(null);
export const resetPage = () => { for (const k in written) written[k] = 0; };
const wrote = (name) => { written[name] = (written[name] ?? 0) + 1; };

class Events {
  #on = new Map();
  addEventListener(type, f) { let l = this.#on.get(type); if (!l) this.#on.set(type, (l = new Set())); l.add(f); }
  removeEventListener(type, f) { this.#on.get(type)?.delete(f); }
  dispatchEvent(e) { for (const f of [...(this.#on.get(e.type) ?? [])]) (typeof f === 'function' ? f : f.handleEvent).call(this, e); this['on' + e.type]?.(e); return true; }
}

class Style {
  setProperty(k, v) { wrote('style'); this[k] = v; }
  getPropertyValue(k) { return this[k] ?? ''; }
  removeProperty(k) { delete this[k]; }
}
const NO_PIXELS = new Map();
/** 2D drawing: remembers the settings, draws nothing. */
class Context2D {
  font = '10px sans-serif'; fillStyle = '#000'; strokeStyle = '#000'; globalAlpha = 1; lineWidth = 1; textAlign = 'start'; textBaseline = 'alphabetic';
  globalCompositeOperation = 'source-over'; filter = 'none'; imageSmoothingEnabled = true; shadowBlur = 0; shadowColor = '#000'; letterSpacing = '0px';
  constructor(canvas) { this.canvas = canvas; }
  measureText(t) { const w = String(t).length * (parseFloat(/([\d.]+)px/.exec(this.font)?.[1] ?? 10) * 0.55); return { width: w, actualBoundingBoxLeft: 0, actualBoundingBoxRight: w, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2, fontBoundingBoxAscent: 8, fontBoundingBoxDescent: 2 }; }
  getImageData(_x, _y, w, h) { return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }; }
  createImageData(w, h) { return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }; }
  createLinearGradient() { return { addColorStop() {} }; }
  createRadialGradient() { return { addColorStop() {} }; }
  createConicGradient() { return { addColorStop() {} }; }
  createPattern() { return { setTransform() {} }; }
  getTransform() { return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }; }
  isPointInPath() { return false; }
  getContextAttributes() { return {}; }
}
for (const m of ['save', 'restore', 'translate', 'rotate', 'scale', 'transform', 'setTransform', 'resetTransform', 'beginPath', 'closePath', 'moveTo', 'lineTo', 'arc', 'arcTo',
  'ellipse', 'rect', 'roundRect', 'quadraticCurveTo', 'bezierCurveTo', 'fill', 'stroke', 'clip', 'fillRect', 'strokeRect', 'clearRect', 'fillText', 'strokeText', 'drawImage', 'putImageData', 'setLineDash']) {
  Context2D.prototype[m] = function () { wrote('draw2d'); };
}

class Node extends Events {
  constructor(tag) {
    super();
    this.tagName = this.nodeName = tag.toUpperCase(); this.localName = tag;
    this.children = []; this.parentNode = null; this.style = new Style(); this.dataset = {}; this.attributes = {};
    this.ownerDocument = globalThis.document; this.isConnected = true;
    const own = new Set();
    this.classList = {
      add: (...c) => { wrote('class'); c.forEach((x) => own.add(x)); }, remove: (...c) => { wrote('class'); c.forEach((x) => own.delete(x)); }, contains: (c) => own.has(c),
      toggle: (c, on = !own.has(c)) => { wrote('class'); if (on) own.add(c); else own.delete(c); return on; }, get value() { return [...own].join(' '); },
    };
    this.own = own;
  }
  get className() { return [...this.own].join(' '); }
  set className(v) { wrote('class'); this.own.clear(); String(v).split(/\s+/).filter(Boolean).forEach((x) => this.own.add(x)); }
  get childNodes() { return this.children; }
  get firstChild() { return this.children[0] ?? null; }
  get firstElementChild() { return this.children[0] ?? null; }
  get lastElementChild() { return this.children.at(-1) ?? null; }
  get parentElement() { return this.parentNode; }
  get textContent() { return this.text ?? this.children.map((c) => c.textContent ?? '').join(''); }
  set textContent(v) { wrote('text'); this.children.length = 0; this.text = String(v); }
  get innerText() { return this.textContent; }
  set innerText(v) { this.textContent = v; }
  get innerHTML() { return ''; }
  set innerHTML(_v) { wrote('html'); this.children.length = 0; }
  append(...nodes) { for (const n of nodes) { const c = typeof n === 'string' ? Object.assign(new Node('#text'), { text: n }) : n; c.remove?.(); c.parentNode = this; this.children.push(c); } wrote('tree'); }
  prepend(...nodes) { for (const n of nodes.reverse()) { n.parentNode = this; this.children.unshift(n); } }
  appendChild(n) { this.append(n); if (n.localName === 'link' || n.localName === 'script') queueMicrotask(() => n.dispatchEvent({ type: 'load' })); return n; }
  insertBefore(n) { return this.appendChild(n); }
  removeChild(n) { n.remove(); return n; }
  replaceChildren(...n) { this.children.length = 0; this.append(...n); }
  replaceWith() {}
  after(n) { this.parentNode?.append(n); }
  before(n) { this.parentNode?.append(n); }
  remove() { const i = this.parentNode?.children.indexOf(this) ?? -1; if (i >= 0) this.parentNode.children.splice(i, 1); this.parentNode = null; }
  contains(n) { for (let x = n; x; x = x.parentNode) if (x === this) return true; return false; }
  closest() { return null; }
  matches() { return false; }
  setAttribute(k, v) { wrote('attribute'); this.attributes[k] = String(v); }
  getAttribute(k) { return this.attributes[k] ?? null; }
  removeAttribute(k) { delete this.attributes[k]; }
  toggleAttribute(k, on) { if (on) this.attributes[k] = ''; else delete this.attributes[k]; }
  hasAttribute(k) { return k in this.attributes; }
  querySelector(q) { return this.querySelectorAll(q)[0] ?? null; }
  querySelectorAll(q) {
    const out = [];
    const last = q.trim().split(/[\s>]+/).at(-1);
    const fits = (n) => { const cls = [...last.matchAll(/\.([\w-]+)/g)].map((m) => m[1]); const id = /#([\w-]+)/.exec(last)?.[1]; const tag = /^[a-z][\w-]*/i.exec(last)?.[0]; return (!tag || n.localName === tag) && (!id || n.id === id) && cls.every((c) => n.own.has(c)) && !/\[/.test(last); };
    const walk = (n) => { for (const c of n.children) { if (fits(c)) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
  getBoundingClientRect() { wrote('measured'); return { x: 0, y: 0, left: 0, top: 0, right: size.width, bottom: size.height, width: size.width, height: size.height }; }
  get clientWidth() { wrote('measured'); return size.width; }
  get clientHeight() { wrote('measured'); return size.height; }
  get offsetWidth() { wrote('measured'); return size.width; }
  get offsetHeight() { wrote('measured'); return size.height; }
  focus() {} blur() {} click() { this.dispatchEvent({ type: 'click', target: this }); }
  scrollIntoView() {} setPointerCapture() {} animate() { return { finished: Promise.resolve(), cancel() {} }; } requestFullscreen() { return Promise.resolve(); }
}
const size = { width: 1280, height: 720 };
/** Where the graphics calls go: device.mjs counts them, model.mjs works out what they would draw. */
let device = counting;

class Canvas extends Node {
  constructor(w = 300, h = 150) { super('canvas'); this.width = w; this.height = h; }
  getContext(kind) { return kind === 'webgpu' ? (this.gl ??= device.canvasContext(this)) : kind === '2d' ? (this.flat ??= new Context2D(this)) : null; }
  toDataURL() { return 'data:,'; }
  transferToImageBitmap() { return new globalThis.ImageBitmap(this.width, this.height); }
  convertToBlob() { return Promise.resolve(new Blob([])); }
}

// --- sound ------------------------------------------------------------------------------------------
class Param {
  constructor(v = 0) { this.value = v; }
  setValueAtTime(v) { heard('setValueAtTime'); this.value = v; return this; }
  setTargetAtTime(v) { heard('setTargetAtTime'); this.value = v; return this; }
  linearRampToValueAtTime(v) { heard('ramp'); this.value = v; return this; }
  exponentialRampToValueAtTime(v) { heard('ramp'); this.value = v; return this; }
  cancelScheduledValues() { heard('cancel'); return this; }
  cancelAndHoldAtTime() { heard('cancel'); return this; }
  setValueCurveAtTime() { return this; }
}
class Port extends Events { postMessage(m) { heard('postMessage'); this.last = m; } start() {} close() {} }
class SoundNode extends Events {
  constructor(context) { super(); heard('nodes'); this.context = context; }
  connect(n) { return n; }
  disconnect() {}
}
const PARAMS = ['gain', 'frequency', 'Q', 'detune', 'pan', 'delayTime', 'playbackRate', 'threshold', 'knee', 'ratio', 'attack', 'release', 'offset'];
class AnyNode extends SoundNode {
  constructor(context) { super(context); for (const p of PARAMS) this[p] = new Param(1); }
  start() { heard('start'); } stop() {}
  getFrequencyResponse() {}
}
class WorkletNode extends SoundNode {
  constructor(context, name) { super(context); this.name = name; this.port = new Port(); const own = new Map(); this.parameters = { get(k) { let p = own.get(k); if (!p) own.set(k, (p = new Param())); return p; } }; }
}
class AudioBuffer {
  constructor(channels, length, rate) { if (typeof channels === 'object') ({ numberOfChannels: channels = 1, length, sampleRate: rate } = channels); this.numberOfChannels = channels; this.length = length; this.sampleRate = rate; this.duration = length / rate; this.own = []; }
  getChannelData(c) { return (this.own[c] ??= new Float32Array(this.length).map((_, i) => Math.sin(i * 0.05) * 0.1)); }
  copyToChannel() {} copyFromChannel() {}
}
class AudioContext extends Events {
  state = 'running'; sampleRate = 48000; baseLatency = 0.01; outputLatency = 0.02;
  get currentTime() { return clock.now / 1000; }
  constructor() { super(); this.destination = new SoundNode(this); this.listener = {}; this.audioWorklet = { addModule: async () => {} }; }
  createBuffer(c, l, r) { return new AudioBuffer(c, l, r); }
  async decodeAudioData(data) { return new AudioBuffer(2, Math.max(48000, data.byteLength), 48000); }
  resume() { return Promise.resolve(); } suspend() { return Promise.resolve(); } close() { return Promise.resolve(); }
}
for (const n of ['Gain', 'BiquadFilter', 'StereoPanner', 'Convolver', 'Oscillator', 'BufferSource', 'DynamicsCompressor', 'Delay', 'WaveShaper', 'Analyser', 'ConstantSource', 'ChannelSplitter', 'ChannelMerger', 'Panner']) {
  AudioContext.prototype['create' + n] = function () { return new AnyNode(this); };
}

// --- clock and frames -------------------------------------------------------------------------------
/** The page's clock for animation frames and sound, ms. */
export const clock = { now: 0 };
let waiting = new Map();
let ticket = 0;
/** One screen refresh at `now` ms: everybody who asked for it is called. */
export function frame(now) {
  clock.now = now;
  const due = waiting;
  waiting = new Map();
  for (const f of due.values()) f(now);
}

/**
 * Puts the page in place. `dist` is a build folder, `search` the address's query. `exact`: time stands still but for
 * `frame`, and files arrive in the order they were asked for, so that two runs do the same to the letter.
 */
export function openPage(dist, search, { width = 1280, height = 720, store = {}, graphics = counting, exact = false } = {}) {
  Object.assign(size, { width, height });
  device = graphics;
  const g = globalThis;
  let line = Promise.resolve();
  const inTurn = (work) => (exact ? (line = line.then(work, work)) : work());
  if (exact) {
    const RealDate = Date;
    g.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super('2026-12-23T12:00:00Z'); } };
    performance.now = () => clock.now;
  }
  const set = (o) => { for (const [k, value] of Object.entries(o)) Object.defineProperty(g, k, { value, writable: true, configurable: true }); };
  const document = new Node('document');
  set({ document });
  document.ownerDocument = document;
  const own = new Map([['view', new Canvas(width, height)], ['ui', new Node('div')], ['boot-line', new Node('div')], ['boot-stage', new Node('span')], ['boot-net', new Node('span')]]);
  for (const [id, n] of own) n.id = id;
  Object.assign(document, {
    hidden: false, visibilityState: 'visible', title: '', timeline: { get currentTime() { return clock.now; } }, activeElement: null, fullscreenElement: null, baseURI: 'http://localhost/', fonts: { ready: Promise.resolve(), load: async () => [], check: () => true, add() {} },
    documentElement: new Node('html'), body: new Node('body'), head: new Node('head'),
    createElement: (t) => (t === 'canvas' ? new Canvas() : new Node(t)), createElementNS: (_n, t) => (t === 'canvas' ? new Canvas() : new Node(t)), createTextNode: (t) => Object.assign(new Node('#text'), { text: t }),
    createDocumentFragment: () => new Node('#fragment'), getElementById: (id) => own.get(id) ?? null, getElementsByTagName: () => [], hasFocus: () => true, exitFullscreen: async () => {},
  });
  document.body.append(...own.values());
  const location = new URL('http://localhost/' + search);
  location.replace = location.assign = location.reload = () => {};
  const kept = new Map(Object.entries(store));
  const localStorage = { getItem: (k) => { wrote('storage'); return kept.get(k) ?? null; }, setItem: (k, v) => { wrote('storage'); kept.set(k, String(v)); }, removeItem: (k) => kept.delete(k) };
  class ImageBitmap { constructor(w, h) { this.width = w; this.height = h; } close() {} }
  class Worker extends Events { postMessage() {} terminate() {} }
  const events = new Events();
  set({
    window: g, self: g, location, localStorage, sessionStorage: localStorage, devicePixelRatio: 1, innerWidth: width, innerHeight: height,
    screen: { width: 1920, height: 1080, orientation: { lock: async () => {} } }, history: { state: null, replaceState() {}, pushState() {} },
    navigator: { gpu: graphics.gpu, userAgent: 'Node stand-in (Windows NT 10.0) Chrome/159', maxTouchPoints: 0, language: 'en', languages: ['en'], onLine: true, hardwareConcurrency: 6, platform: 'Win32',
      getGamepads: () => { wrote('getGamepads'); return [null, null, null, null]; }, keyboard: { getLayoutMap: async () => new Map() }, clipboard: { writeText: async () => {} }, userActivation: { hasBeenActive: true, isActive: true }, wakeLock: { request: async () => ({}) } },
    matchMedia: (q) => ({ matches: /any-pointer: fine/.test(q), addEventListener() {}, removeEventListener() {} }),
    requestAnimationFrame: (f) => { waiting.set(++ticket, f); return ticket; }, cancelAnimationFrame: (n) => waiting.delete(n),
    requestIdleCallback: (f) => setTimeout(() => f({ didTimeout: false, timeRemaining: () => 10 }), 0), cancelIdleCallback: clearTimeout,
    addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events), dispatchEvent: events.dispatchEvent.bind(events),
    HTMLElement: Node, HTMLCanvasElement: Canvas, Element: Node, HTMLImageElement: class {}, HTMLVideoElement: class {}, HTMLInputElement: Node, OffscreenCanvas: Canvas, ImageBitmap, Worker, VideoFrame: class {}, ImageData: class {},
    ResizeObserver: class { observe() {} disconnect() {} unobserve() {} }, IntersectionObserver: class { observe() {} disconnect() {} }, MutationObserver: class { observe() {} disconnect() {} },
    AudioContext, OfflineAudioContext: AudioContext, AudioWorkletNode: WorkletNode, AudioBuffer, getComputedStyle: () => new Style(), getSelection: () => ({ isCollapsed: true, anchorNode: null, removeAllRanges() {} }), CSS: { supports: () => true },
    ProgressEvent: class extends Event { constructor(t, o) { super(t); Object.assign(this, o); } },
    createImageBitmap: (blob) => inTurn(async () => { const { width: w, height: h } = blob.width ? blob : await sharp(Buffer.from(await blob.arrayBuffer())).metadata(); return new ImageBitmap(w, h); }),
    // Constants three.js looks up on the page. The others it brings along.
    GPUShaderStage: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 }, GPUBufferUsage: { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512 },
    GPUTextureUsage: { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16, TRANSIENT_ATTACHMENT: 32 }, GPUMapMode: { READ: 1, WRITE: 2 }, GPURenderBundleEncoder: graphics.BundleEncoder, GPUColorWrite: { RED: 1, GREEN: 2, BLUE: 4, ALPHA: 8, ALL: 15 },
  });
  const TYPES = { json: 'application/json', webp: 'image/webp', png: 'image/png', jpg: 'image/jpeg', hdr: 'application/octet-stream', wav: 'audio/wav', ogg: 'audio/ogg', mp3: 'audio/mpeg', bin: 'application/octet-stream', js: 'text/javascript' };
  g.fetch = (what) => inTurn(async () => {
    const { pathname } = new URL(typeof what === 'string' ? what : what.url, location.href);
    try {
      const body = await readFile(join(dist, decodeURIComponent(pathname)));
      return new Response(body, { headers: { 'content-type': TYPES[pathname.split('.').at(-1)] ?? 'application/octet-stream', 'content-length': String(body.length) } });
    } catch {
      return new Response('', { status: 404, headers: { 'content-type': 'text/html' } });
    }
  });
}
