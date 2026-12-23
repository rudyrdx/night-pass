/**
 * The part of the recorder that runs inside the game's page (injected by record.mjs). It drives the game by
 * hand through `window.__boot`: nothing here waits for a clock, so a frame may take as long as it likes.
 */
window.__rec = (() => {
  const RATE = 48000;
  /** Frames over which the camera is led back at the end of the round. */
  const SWAY = 240;
  let grab = null;

  /** The module a built file exports `name` from. The files have loaded already: this only finds them again. */
  async function moduleWith(name) {
    for (const { name: url } of performance.getEntriesByType('resource')) {
      if (!/\/assets\/[^/]+\.js$/.test(url) || /worker|worklet/.test(url)) continue;
      const m = await import(url);
      if (typeof m[name] === 'function') return m;
    }
    throw new Error(`no loaded file exports ${name}`);
  }

  /** The lap, stretched by a few millionths so that it is a whole, even number of frames long. */
  async function openLap(map, fps) {
    const { track } = window.__boot;
    const { loadDemoLap } = await moduleWith('loadDemoLap');
    const base = new URL('.', document.baseURI).pathname;
    const lap = await loadDemoLap(map, base, track);
    const frames = 2 * Math.round((lap.duration * fps) / 2);
    const k = lap.duration / (frames / fps);
    const roof = (t) => {
      const { state } = window.__boot.sim;
      lap.sample(t, state);
      const { length } = track;
      return track.zones.some((z) => z.kind !== 'bridge' && (state.s - z.startS + length) % length < (z.endS - z.startS + length) % length);
    };
    return { lap, frames, k, duration: frames / fps, lineAt: lap.lineAt / k, roof };
  }

  /** As the game's own demo does, but from `lead` seconds before the picture's first frame. */
  async function play(open, start, lead) {
    const { game } = window.__boot;
    const { lap, k, duration } = open;
    const from = (((start - lead) % duration) + duration) % duration;
    game.playStates({
      duration,
      lineAt: from + 2, // the game begins 2 s before this
      sample: (t, out) => lap.sample(t * k, out),
      controls: (t, out) => lap.controls(t * k, out),
      events: (a, b, out) => lap.events(a * k, b * k, out),
    });
    // Starting anything also starts the game's own loop and its sound, in real time. The tape in the live stereo
    // would play on by the clock on the wall, and the number on its display with it.
    game.stop();
    await window.__boot.audio.context?.suspend();
  }

  /**
   * The driver's head sways, and is not back where it was one round later: some 8 px at the seam. Over the last
   * two seconds it is led to where it was before the first frame. `at` is the number of the frame about to be drawn.
   */
  function closeSway(count, at) {
    const { camera } = window.__boot;
    const own = camera.update;
    const before = [];
    const spans = { position: 3, velocity: 3, angularVelocity: 3 };
    camera.update = function (vehicle, pose, controls, dt, out) {
      own.call(camera, vehicle, pose, controls, dt, out);
      const i = at();
      if (i < 0 && i >= -SWAY) before[i + SWAY] = structuredClone(out);
      const j = i - count + SWAY; // 0 .. SWAY - 1 over the last frames; the last one is the one before the first
      if (j < 0) return out;
      const to = before[j];
      const x = (j + 1) / SWAY;
      const k = x * x * (3 - 2 * x);
      for (const [name, n] of Object.entries(spans)) for (let c = 0; c < n; c++) out[name][c] += (to[name][c] - out[name][c]) * k;
      const q = out.orientation;
      const sign = q.reduce((sum, v, c) => sum + v * to.orientation[c], 0) < 0 ? -1 : 1;
      for (let c = 0; c < 4; c++) q[c] += (sign * to.orientation[c] - q[c]) * k;
      const length = Math.hypot(...q);
      for (let c = 0; c < 4; c++) q[c] /= length;
      out.fovY += (to.fovY - out.fovY) * k;
      out.shake += (to.shake - out.shake) * k;
      return out;
    };
    return () => (camera.update = own);
  }

  // --- pictures ---------------------------------------------------------------------------------------------

  /** Reads the canvas as 8-bit BT.709 4:2:0 in video range, colour sited as H.264 expects it: left, between two lines. */
  function createGrabber(canvas, keep) {
    const { device } = window.__boot.renderer.renderer.backend;
    const context = canvas.getContext('webgpu');
    const { width, height } = canvas;
    if (width % 8 || height % 2) throw new Error(`cannot store ${width}x${height}`);
    const bytes = (width * height * 3) / 2;
    const { format } = context.getCurrentTexture();
    const copy = device.createTexture({ size: [width, height], format, usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING });
    const packed = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const module = device.createShaderModule({
      code: `
        @group(0) @binding(0) var image: texture_2d<f32>;
        @group(0) @binding(1) var<storage, read_write> out: array<u32>;
        const W = ${width}u; const H = ${height}u;
        const LUMA = vec3f(0.2126, 0.7152, 0.0722);
        fn at(x: i32, y: i32) -> vec3f { return textureLoad(image, vec2i(clamp(x, 0, i32(W) - 1), y), 0).rgb; }
        fn byte(v: f32) -> u32 { return u32(clamp(round(v), 0.0, 255.0)); }
        @compute @workgroup_size(8, 8) fn luma(@builtin(global_invocation_id) id: vec3u) {
          if (id.x >= W / 4 || id.y >= H) { return; }
          var word = 0u;
          for (var i = 0u; i < 4; i++) {
            word |= byte(16.0 + 219.0 * dot(at(i32(id.x * 4 + i), i32(id.y)), LUMA)) << (8 * i);
          }
          out[id.y * W / 4 + id.x] = word;
        }
        @compute @workgroup_size(8, 8) fn chroma(@builtin(global_invocation_id) id: vec3u) {
          if (id.x >= W / 8 || id.y >= H / 2) { return; }
          var cb = 0u; var cr = 0u;
          let y = i32(id.y) * 2;
          for (var i = 0u; i < 4; i++) {
            let x = i32(id.x * 4 + i) * 2;
            let c = (at(x - 1, y) + at(x - 1, y + 1) + at(x + 1, y) + at(x + 1, y + 1)) * 0.125 + (at(x, y) + at(x, y + 1)) * 0.25;
            let l = dot(c, LUMA);
            cb |= byte(128.0 + 224.0 * (c.b - l) / 1.8556) << (8 * i);
            cr |= byte(128.0 + 224.0 * (c.r - l) / 1.5748) << (8 * i);
          }
          let u0 = W * H / 4;
          out[u0 + id.y * W / 8 + id.x] = cb;
          out[u0 + W * H / 16 + id.y * W / 8 + id.x] = cr;
        }`,
    });
    const layout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, texture: {} },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      ],
    });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    const [luma, chroma] = ['luma', 'chroma'].map((entryPoint) => device.createComputePipeline({ layout: pipelineLayout, compute: { module, entryPoint } }));
    const group = device.createBindGroup({ layout, entries: [{ binding: 0, resource: copy.createView() }, { binding: 1, resource: { buffer: packed } }] });
    const free = Array.from({ length: keep }, () => device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }));
    return {
      width, height, bytes,
      get waiting() { return keep - free.length; },
      /** Call in the same task as the draw: the canvas keeps its picture no longer. Resolves to the bytes. */
      async take() {
        const buffer = free.pop();
        const e = device.createCommandEncoder();
        e.copyTextureToTexture({ texture: context.getCurrentTexture() }, { texture: copy }, [width, height]);
        const pass = e.beginComputePass();
        pass.setBindGroup(0, group);
        pass.setPipeline(luma);
        pass.dispatchWorkgroups(Math.ceil(width / 32), Math.ceil(height / 8));
        pass.setPipeline(chroma);
        pass.dispatchWorkgroups(Math.ceil(width / 64), Math.ceil(height / 16));
        pass.end();
        e.copyBufferToBuffer(packed, 0, buffer, 0, bytes);
        device.queue.submit([e.finish()]);
        await buffer.mapAsync(GPUMapMode.READ);
        const data = buffer.getMappedRange().slice(0);
        buffer.unmap();
        free.push(buffer);
        return data;
      },
    };
  }

  /** As a Blob: Chrome takes ten times as long to send the same bytes as a buffer. */
  const send = async (address, bytes) => {
    const answer = await fetch(address, { method: 'POST', body: new Blob([bytes]) });
    if (!answer.ok) throw new Error(`${address}: ${answer.status} ${await answer.text()}`);
  };

  const canvasOf = () => window.__boot.renderer.renderer.domElement;
  const facts = () => {
    const { game, effects, sim } = window.__boot;
    const { frame } = game;
    return {
      t: sim.state.time, s: sim.state.s, kmh: sim.state.speed * 3.6, wiper: frame.env.wiper, wiperDirection: frame.env.wiperDirection,
      dt: frame.dt, shutter: frame.camera.shutter, position: [...frame.camera.position], orientation: [...frame.camera.orientation],
      smearFrames: blurFrames(frame, effects), tape: frame.music?.track, sound: window.__boot.audio.context?.state,
    };
  };
  // What src/post/params.ts makes of the shutter; repeated here only to report it.
  const blurFrames = (frame, effects) => {
    const full = effects.params.fullShutter + ((effects.tape.fullShutter ?? effects.params.fullShutter) - effects.params.fullShutter) * effects.params.look;
    const opening = frame.camera.shutter >= 1 ? 1 : Math.min(1, (frame.camera.shutter * frame.dt) / (1 / 72));
    return Math.min((opening * full) / frame.dt, 6);
  };

  return {
    /** The numbers record.mjs plans with. */
    async plan(map, fps) {
      const open = await openLap(map, fps);
      const start = (((open.lineAt - 2) % open.duration) + open.duration) % open.duration;
      // The wipers stop under a roof and set off again behind it: a lead-in from inside the last one before
      // the first frame puts them exactly where they are one round later.
      let lead = 8;
      const under = (back) => open.roof((((start - back) % open.duration) + open.duration) * open.k);
      for (let back = 0; back < 120; back += 0.1) {
        if (!under(back)) continue;
        let into = back;
        while (under(into)) into += 0.1;
        lead = Math.ceil(into + 3);
        break;
      }
      window.__lap = open;
      const { canvas: _c, ...r } = window.__boot.renderer.stats();
      return { frames: open.frames, duration: open.duration, lapDuration: open.lap.duration, lapTime: open.lap.lapTime, start, lead, stretch: open.k - 1, output: [r.outputWidth, r.outputHeight], internal: [r.internalWidth, r.internalHeight] };
    },

    /** Steps the game to the first frame, then sends `count` frames. Numbers below 0 are the lead-in's last ones. */
    async video({ start, lead, before, count, fps, address, pause = 0 }) {
      const { game, renderer } = window.__boot;
      const { device } = renderer.renderer.backend;
      game.stop();
      await play(window.__lap, start, lead);
      const dt = 1 / fps;
      let i = -Math.round(lead * fps);
      const open = before > 0 ? closeSway(count, () => i) : () => {};
      for (; i < -before; i++) {
        game.stepFrames(1, dt);
        if (i % 4 === 0) await device.queue.onSubmittedWorkDone();
      }
      grab ??= createGrabber(canvasOf(), 4);
      const log = [];
      let sent = Promise.resolve();
      const pending = [];
      for (; i < count; i++) {
        game.stepFrames(1, dt);
        const n = i;
        const data = grab.take();
        if (i % 120 === 0 || i === count - 1 || i === -1) log.push({ i, ...facts() });
        sent = Promise.all([sent, data]).then(([, bytes]) => send(`${address}?i=${n}`, bytes));
        pending.push(sent);
        if (pending.length > 3) await pending.shift();
        if (pause) await new Promise((r) => setTimeout(r, pause));
      }
      await sent;
      open();
      return log;
    },

    /**
     * The same moments as the live game shows them: its own loop runs in real time, and the frames nearest to
     * the wanted times (seconds of the round) are sent.
     */
    async live({ start, lead, times, address }) {
      const { game } = window.__boot;
      game.stop();
      await play(window.__lap, start, lead);
      grab ??= createGrabber(canvasOf(), 4);
      const { duration } = window.__lap;
      const todo = [...times];
      const log = [];
      const sent = [];
      await new Promise((done) => {
        const off = game.onFrame(() => {
          const now = window.__boot.sim.state.time % duration;
          if (now < todo[0] || now > todo[0] + 1) return;
          todo.shift();
          const n = log.length;
          log.push(facts());
          sent.push(grab.take().then((bytes) => send(`${address}?i=${n}`, bytes)));
          if (!todo.length) { off(); done(); }
        });
        window.__held = false;
        game.run(); // This time it is wanted.
      });
      game.stop();
      await Promise.all(sent);
      return { log, stats: game.stats().fps };
    },

    // --- sound --------------------------------------------------------------------------------------------------

    /**
     * The same round through the audio module's own offline renderer, with the stereo playing the map's tape from
     * its beginning at the first frame. Returns 16-bit samples from `before` seconds ahead of the first frame.
     */
    async sound({ start, lead, before, seconds, fade, tape, address }) {
      const { game, renderer, modules, effects, audio, sim } = window.__boot;
      game.stop();
      // Nothing is drawn in this pass: only the car, the camera and the weather's numbers go on.
      renderer.render = () => {};
      for (const m of modules) m.update = () => {};
      if (effects) effects.update = () => {};
      const dt = 1 / 120;
      const total = lead + seconds;

      // First the tape, because the stereo's filter follows the speed of the car.
      const { createMusic } = await moduleWith('createMusic');
      const tapeContext = new OfflineAudioContext(2, Math.ceil(seconds * RATE), RATE);
      const music = await createMusic({ context: tapeContext, tape });
      await music.ready;
      const open = music.output.parameters.get('open');
      for (let t = 0; t < seconds; t += 8 / 72) {
        window.__lap.lap.sample((start + t) * window.__lap.k, sim.state);
        open.setValueAtTime(Math.min(1, Math.abs(sim.state.speed) / 44), t);
      }
      music.output.connect(tapeContext.destination);
      music.play();
      const title = music.current.title;
      const musicBuffer = await tapeContext.startRendering();

      await play(window.__lap, start, lead);
      let events = [];
      const off = game.onFrame((_f, e) => (events = e.slice()));
      let steps = 0;
      const t0 = performance.now();
      const { channels, sampleRate } = await audio.renderOffline(
        (i, time) => {
          if (time >= total) return null;
          steps++;
          game.stepFrames(1, dt);
          return Object.assign({}, game.frame, { events });
        },
        total,
        {
          musicVolume: game.settings.musicVolume,
          music(ctx) {
            const source = ctx.createBufferSource();
            source.buffer = musicBuffer;
            const gain = ctx.createGain();
            gain.gain.setValueAtTime(1, lead + seconds - fade);
            gain.gain.linearRampToValueAtTime(0, lead + seconds - 0.05);
            source.connect(gain);
            source.start(lead);
            return gain;
          },
        },
      );
      off();
      const from = Math.round((lead - before) * sampleRate);
      const n = Math.round((before + seconds) * sampleRate);
      const out = new Float32Array(n * 2);
      for (let c = 0; c < 2; c++) for (let i = 0; i < n; i++) out[i * 2 + c] = channels[c][from + i] ?? 0;
      await send(address, out.buffer);
      let peak = 0;
      for (const v of musicBuffer.getChannelData(0)) peak = Math.max(peak, Math.abs(v));
      return { title, steps, sampleRate, musicPeak: peak, standIns: audio.standIns, ms: Math.round(performance.now() - t0) };
    },
  };
})();
