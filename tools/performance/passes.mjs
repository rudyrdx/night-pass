// Runs in the page before the game. The game's own timers name six steps of a frame; most of the work hides in passes
// inside those steps (the mirror, a shadow, the sources of the glare, each level of a smaller picture). This times every
// single pass, by handing WebGPU a pair of timestamps for each, and says which step it belongs to and what it draws into.
//
// In a Chrome started with --enable-webgpu-developer-features the timestamps are exact; without it Chrome rounds them to
// about 0.066 ms, as it does for a player. The game's own timers are switched off meanwhile: two timers in one pass do
// not work, and every frame can be timed instead of every sixth.
export function installPasses() {
  if (typeof GPUCommandEncoder === 'undefined') return;
  const MOST = 256; // passes in one frame
  const drawn = new WeakMap(); // view or texture -> what it is
  const T = (window.__passes = { armed: false, simMs: 0, renderMs: 0, steps: 0, read: null, idle: null, quantum: null });
  let stage = '-', rows = null, device = null, queries = null, gather = null;
  const free = [];

  const describe = (texture, mip = 0, canvas = false) => ({
    name: canvas ? 'canvas' : texture.label || texture.format, width: Math.max(1, texture.width >> mip), height: Math.max(1, texture.height >> mip), mip,
  });
  const createView = GPUTexture.prototype.createView;
  const onScreen = new WeakSet();
  GPUTexture.prototype.createView = function (d) {
    const view = createView.call(this, d);
    drawn.set(view, describe(this, d?.baseMipLevel ?? 0, onScreen.has(this)));
    return view;
  };
  const current = GPUCanvasContext.prototype.getCurrentTexture;
  GPUCanvasContext.prototype.getCurrentTexture = function () {
    const texture = current.call(this);
    onScreen.add(texture);
    return texture;
  };

  const begin = GPUCommandEncoder.prototype.beginRenderPass;
  GPUCommandEncoder.prototype.beginRenderPass = function (d) {
    if (!rows || rows.length >= MOST) return begin.call(this, d);
    const colors = [...(d.colorAttachments ?? [])].filter(Boolean);
    const view = colors[0]?.view ?? d.depthStencilAttachment?.view;
    const what = drawn.get(view) ?? (view instanceof GPUTexture ? describe(view, 0, onScreen.has(view)) : { name: '?', width: 0, height: 0, mip: 0 });
    const i = rows.length * 2;
    rows.push({ stage, ...what, clears: colors[0]?.loadOp === 'clear' });
    // three.js uses one descriptor for all passes, so a copy, not a change.
    return begin.call(this, {
      label: d.label, colorAttachments: d.colorAttachments, depthStencilAttachment: d.depthStencilAttachment,
      occlusionQuerySet: d.occlusionQuerySet, maxDrawCount: d.maxDrawCount,
      timestampWrites: { querySet: queries, beginningOfPassWriteIndex: i, endOfPassWriteIndex: i + 1 },
    });
  };

  /** Waits for the card without timing anything. */
  T.idle = () => device.queue.onSubmittedWorkDone();

  /**
   * Collects the times of the frame just drawn: { start, end, passes: [{ stage, name, width, height, mip, from, ms }] }, all
   * in ms, `from` counted from `start`.
   */
  T.read = async () => {
    const mine = rows;
    rows = null;
    const count = mine.length * 2;
    const encoder = device.createCommandEncoder();
    encoder.resolveQuerySet(queries, 0, count, gather, 0);
    const buffer = free.pop() ?? device.createBuffer({ size: MOST * 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    encoder.copyBufferToBuffer(gather, 0, buffer, 0, count * 8);
    device.queue.submit([encoder.finish()]);
    await buffer.mapAsync(GPUMapMode.READ, 0, count * 8);
    const t = new BigUint64Array(buffer.getMappedRange(0, count * 8).slice(0));
    buffer.unmap();
    free.push(buffer);
    // In the order in which the card did them: a pass can be opened before the ones it needs are sent off.
    const first = t.reduce((least, x, i) => (i % 2 === 0 && x < least ? x : least), t[0]);
    const passes = mine.map((row, i) => ({ ...row, from: Number(t[2 * i] - first) / 1e6, ms: Number(t[2 * i + 1] - t[2 * i]) / 1e6 })).sort((a, b) => a.from - b.from);
    const start = Number(first) / 1e6;
    return { start, end: start + Math.max(...passes.map((p) => p.from + p.ms)), passes };
  };

  /** Called once, when the game has started. */
  T.attach = () => {
    const { renderer, sim } = window.__boot;
    device = renderer.renderer.backend.device;
    if (device.features.has('timestamp-query')) {
      queries = device.createQuerySet({ type: 'timestamp', count: MOST * 2 });
      gather = device.createBuffer({ size: MOST * 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
    }
    const clock = renderer.gpu;
    T.own = { beginFrame: clock?.beginFrame, begin: clock?.begin, end: clock?.end, endFrame: clock?.endFrame };
    const draw = renderer.render;
    renderer.render = function (frame) {
      if (T.armed) {
        rows = [];
        stage = '-';
        if (clock) {
          clock.beginFrame = clock.endFrame = () => {};
          clock.begin = (name) => { stage = name; };
          clock.end = () => { stage = '-'; };
        }
      } else if (clock) for (const k of Object.keys(T.own)) delete clock[k];
      const from = performance.now();
      draw.call(this, frame);
      T.renderMs += performance.now() - from;
      T.armed = false;
    };
    const vehicle = Object.getPrototypeOf(sim), step = vehicle.step;
    vehicle.step = function (controls) {
      const from = performance.now();
      step.call(this, controls);
      T.simMs += performance.now() - from;
      T.steps++;
    };
  };
}
