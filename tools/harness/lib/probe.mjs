// Runs inside the page before any of its own code (page.addInitScript).
// It records what the page really does with WebGPU, so readiness, the adapter
// and the counts do not depend on the page reporting honestly, or at all.
//
// Cost while driving: one property read per frame, plus a little work each time a
// texture or pipeline is created. Draw calls are only counted on request
// (__probe.countDraws), because wrapping every draw would distort a benchmark.
export function installProbe() {
  if (window.top !== window || window.__probe) return;
  const MAX = 200000;
  const P = {
    frameTimes: new Float64Array(MAX), // vsync-aligned time of each frame that drew to a canvas
    frameCpu: new Float64Array(MAX), //   performance.now() when it first touched the canvas
    frames: 0,
    adapters: [],
    contexts: [],
    gpuErrors: [],
    gpuErrorCount: 0,
    deviceLost: null,
    pipelines: [], // { t, kind, label }
    textures: { count: 0, bytes: 0, peakBytes: 0 },
    longFrames: [], // long-animation-frame entries, for naming the cause of a hitch
    audio: [],
    audioErrors: [],
    draws: null,
  };
  Object.defineProperty(window, '__probe', { value: P, enumerable: false });

  const wrap = (proto, name, make) => {
    if (!proto || !proto[name]) return;
    const original = proto[name];
    proto[name] = make(original);
  };

  wrap(HTMLCanvasElement.prototype, 'getContext', (f) => function (type, ...rest) {
    const ctx = f.call(this, type, ...rest);
    if (ctx && !P.contexts.some((c) => c.canvas === this && c.type === type)) P.contexts.push({ canvas: this, type });
    return ctx;
  });

  if (typeof GPU !== 'undefined') {
    wrap(GPU.prototype, 'requestAdapter', (f) => async function (...a) {
      const adapter = await f.apply(this, a);
      const i = adapter?.info;
      P.adapters.push(adapter ? { vendor: i.vendor, architecture: i.architecture, description: i.description, fallback: !!i.isFallbackAdapter } : null);
      return adapter;
    });
    wrap(GPUAdapter.prototype, 'requestDevice', (f) => async function (...a) {
      const device = await f.apply(this, a);
      device.addEventListener('uncapturederror', (e) => {
        P.gpuErrorCount++;
        if (P.gpuErrors.length < 10) P.gpuErrors.push(`${e.error?.constructor?.name ?? 'GPUError'}: ${e.error?.message}`);
      });
      device.lost.then((info) => {
        if (info.reason !== 'destroyed') P.deviceLost = info.message || String(info.reason || 'unknown reason');
      });
      return device;
    });

    const noteFrame = (t) => {
      if (t !== P.frameTimes[P.frames - 1] && P.frames < MAX) {
        P.frameTimes[P.frames] = t;
        P.frameCpu[P.frames] = performance.now();
        P.frames++;
      }
    };
    // timeline.currentTime stays constant within a frame and equals the requestAnimationFrame time.
    wrap(GPUCanvasContext.prototype, 'getCurrentTexture', (f) => function () {
      noteFrame(document.timeline.currentTime);
      return f.call(this);
    });

    for (const [name, kind] of [['createRenderPipeline', 'render'], ['createRenderPipelineAsync', 'render'], ['createComputePipeline', 'compute'], ['createComputePipelineAsync', 'compute']]) {
      wrap(GPUDevice.prototype, name, (f) => function (d) {
        if (P.pipelines.length < 5000) P.pipelines.push({ t: performance.now(), kind, label: d?.label || '' });
        return f.call(this, d);
      });
    }

    // Bytes per 4x4 block for compressed formats, per pixel otherwise.
    const pixelBytes = (fmt) => {
      if (/^(bc1|bc4|etc2-rgb8|eac-r11)/.test(fmt)) return 8 / 16;
      if (/^(bc|etc2|eac|astc-4x4)/.test(fmt)) return 1;
      if (fmt === 'depth32float-stencil8') return 8;
      if (fmt === 'depth16unorm') return 2;
      if (/^depth/.test(fmt) || /^(rgb10a2|rg11b10|rgb9e5)/.test(fmt)) return 4;
      if (fmt === 'stencil8') return 1;
      const m = /^(rgba|bgra|rg|r)(8|16|32)/.exec(fmt);
      return m ? ({ rgba: 4, bgra: 4, rg: 2, r: 1 }[m[1]] * Number(m[2])) / 8 : 4;
    };
    const sizes = new WeakMap();
    wrap(GPUDevice.prototype, 'createTexture', (f) => function (d) {
      const tex = f.call(this, d);
      let bytes = 0;
      const depth = tex.dimension === '3d' ? tex.depthOrArrayLayers : 1;
      const layers = tex.dimension === '3d' ? 1 : tex.depthOrArrayLayers;
      for (let i = 0; i < tex.mipLevelCount; i++) bytes += Math.max(1, tex.width >> i) * Math.max(1, tex.height >> i) * Math.max(1, depth >> i);
      bytes *= layers * tex.sampleCount * pixelBytes(tex.format);
      sizes.set(tex, bytes);
      P.textures.count++;
      P.textures.bytes += bytes;
      P.textures.peakBytes = Math.max(P.textures.peakBytes, P.textures.bytes);
      return tex;
    });
    wrap(GPUTexture.prototype, 'destroy', (f) => function () {
      const b = sizes.get(this);
      if (b !== undefined) {
        sizes.delete(this);
        P.textures.count--;
        P.textures.bytes -= b;
      }
      return f.call(this);
    });

    /** Counts draws and triangles (every draw is taken as a triangle list) over the next `frames` frames, then unhooks. */
    P.countDraws = async (frames = 30, timeoutMs = 5000) => {
      const c = { draws: 0, triangles: 0, dispatches: 0, indirect: 0 };
      let on = true;
      const bundles = new WeakMap();
      const undo = [];
      const patch = (proto, name, make) => {
        const o = proto[name];
        proto[name] = make(o);
        undo.push(() => (proto[name] = o));
      };
      for (const [proto, isBundle] of [[GPURenderPassEncoder.prototype, false], [GPURenderBundleEncoder.prototype, true]]) {
        const add = (self, n, inst) => {
          if (!on) return;
          const target = isBundle ? (bundles.get(self) ?? { draws: 0, triangles: 0 }) : c;
          target.draws++;
          target.triangles += (n / 3) * inst;
          if (isBundle) bundles.set(self, target);
        };
        patch(proto, 'draw', (f) => function (n, i = 1, a = 0, b = 0) { add(this, n, i); return f.call(this, n, i, a, b); });
        patch(proto, 'drawIndexed', (f) => function (n, i = 1, a = 0, b = 0, d = 0) { add(this, n, i); return f.call(this, n, i, a, b, d); });
        for (const name of ['drawIndirect', 'drawIndexedIndirect']) {
          patch(proto, name, (f) => function (...a) { add(this, 0, 1); if (on) c.indirect++; return f.apply(this, a); });
        }
      }
      patch(GPURenderBundleEncoder.prototype, 'finish', (f) => function (...a) {
        const b = f.apply(this, a);
        bundles.set(b, bundles.get(this) ?? { draws: 0, triangles: 0 });
        return b;
      });
      let unknownBundles = 0;
      patch(GPURenderPassEncoder.prototype, 'executeBundles', (f) => function (list) {
        const arr = [...list];
        for (const b of arr) {
          const n = bundles.get(b);
          if (n) { c.draws += n.draws; c.triangles += n.triangles; } else unknownBundles++;
        }
        return f.call(this, arr);
      });
      patch(GPUComputePassEncoder.prototype, 'dispatchWorkgroups', (f) => function (...a) { c.dispatches++; return f.apply(this, a); });
      const start = P.frames;
      const t0 = performance.now();
      while (P.frames - start < frames && performance.now() - t0 < timeoutMs) await new Promise((r) => setTimeout(r, 10));
      const n = P.frames - start;
      on = false;
      for (const u of undo) u();
      if (!n) return null;
      return {
        overFrames: n,
        drawsPerFrame: Math.round(c.draws / n),
        trianglesPerFrame: Math.round(c.triangles / n),
        dispatchesPerFrame: Math.round(c.dispatches / n),
        indirectDraws: c.indirect,
        // Bundles recorded before counting started cannot be looked into.
        uncountedBundles: unknownBundles,
      };
    };
  }

  for (const name of ['AudioContext']) {
    const Original = window[name];
    if (!Original) continue;
    window[name] = class extends Original {
      constructor(...a) {
        super(...a);
        P.audio.push(this);
      }
    };
  }
  if (typeof AudioWorkletNode !== 'undefined') {
    const Original = window.AudioWorkletNode;
    window.AudioWorkletNode = class extends Original {
      constructor(ctx, name, o) {
        super(ctx, name, o);
        this.addEventListener('processorerror', () => P.audioErrors.push(`AudioWorklet processor "${name}" threw`));
      }
    };
  }

  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (P.longFrames.length < 500) {
          P.longFrames.push({
            t: e.startTime,
            ms: e.duration,
            blockingMs: e.blockingDuration,
            scripts: (e.scripts ?? []).map((s) => ({ ms: s.duration, by: s.invoker, fn: s.sourceFunctionName, url: (s.sourceURL || '').replace(location.origin, '') })).slice(0, 3),
          });
        }
      }
    }).observe({ type: 'long-animation-frame', buffered: true });
  } catch { /* not supported */ }

  /** JSON-safe summary for the harness. */
  P.summary = () => {
    const canvases = [...document.querySelectorAll('canvas')].filter((c) => c.width > 0 && c.height > 0);
    const G = window.__game;
    const explicit = (() => {
      if ('__ready' in window) return window.__ready === true ? 'ready' : 'waiting';
      if (document.documentElement.dataset.ready !== undefined) return document.documentElement.dataset.ready === 'true' ? 'ready' : 'waiting';
      if (G && 'ready' in G) return G.ready === true ? 'ready' : 'waiting';
      return null;
    })();
    return {
      explicit,
      pageError: window.__error ? String(window.__error.message ?? window.__error) : null,
      hasGame: !!G,
      gamePhase: G?.race?.phase ?? G?.game?.race?.phase ?? G?.game?.phase ?? G?.phase ?? null,
      canvases: canvases.length,
      contexts: P.contexts.map((c) => c.type),
      frames: P.frames,
      pipelines: P.pipelines.length,
      lastPipelineAgo: P.pipelines.length ? performance.now() - P.pipelines.at(-1).t : null,
      adapters: P.adapters,
      gpuErrors: P.gpuErrors,
      gpuErrorCount: P.gpuErrorCount,
      deviceLost: P.deviceLost,
      textures: { ...P.textures },
      audioStates: P.audio.map((a) => a.state),
      audioErrors: P.audioErrors,
      textLength: (document.body?.innerText ?? '').trim().length,
      elements: document.body?.querySelectorAll('*').length ?? 0,
      loaded: document.readyState === 'complete',
    };
  };
}
